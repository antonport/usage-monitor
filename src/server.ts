import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  addAccountSlot,
  clearProfileCredentials,
  loadAccountSlots,
  profileDirForAccount,
  removeAccountSlot,
  reorderAccountSlots,
  resolveUsagePaths,
  seedProfileFromHost,
  updateAccountSlot
} from './config-store'
import { finishPendingDeploy } from './deploy-finalize'
import {
  cancelLoginSession,
  startLoginSession,
  submitLoginCode
} from './login-manager'
import { fetchSiResetsSnapshot } from './providers/si-resets'
import { buildUsageSnapshot, invalidateAccountCache } from './snapshot'
import type { ProviderKind } from './types'

const DEFAULT_HOST = process.env.USAGE_MONITOR_HOST?.trim() || '127.0.0.1'
const DEFAULT_PORT = Number(process.env.USAGE_MONITOR_PORT || '17701')

async function ensureApiToken(tokenPath: string): Promise<string> {
  const fromEnv = process.env.USAGE_MONITOR_TOKEN?.trim()
  if (fromEnv) return fromEnv
  try {
    const existing = (await readFile(tokenPath, 'utf8')).trim()
    if (existing.length >= 24) return existing
  } catch {
    // generate
  }
  const token = randomBytes(32).toString('hex')
  await mkdir(dirname(tokenPath), { recursive: true })
  await writeFile(tokenPath, token + '\n', { encoding: 'utf8', mode: 0o600 })
  await chmod(tokenPath, 0o600).catch(() => {})
  return token
}

function isAuthorized(req: IncomingMessage, expectedToken: string): boolean {
  const header = req.headers.authorization ?? ''
  if (!header.startsWith('Bearer ')) return false
  const provided = header.slice('Bearer '.length).trim()
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expectedToken, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  return JSON.parse(text) as Record<string, unknown>
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data)
  })
  res.end(data)
}

function asProvider(v: unknown): ProviderKind | null {
  if (v === 'claude' || v === 'codex' || v === 'gemini' || v === 'copilot') return v
  return null
}

export async function startServer(): Promise<void> {
  const paths = resolveUsagePaths()
  const token = await ensureApiToken(paths.tokenPath)

  const installedDist = join(homedir(), 'usage-monitor', 'deploy', 'dist')
  const unitDir = join(homedir(), '.config', 'systemd', 'user')
  const markerPath = join(paths.homeDir, '.applied-build-hash')
  const deployTimer = setInterval(() => {
    if (process.env.INVOCATION_ID) {
      void finishPendingDeploy({ distDir: installedDist, unitDir, markerPath }).catch(() => {})
    }
  }, 60_000)
  deployTimer.unref()

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true, service: 'usage-monitor-api' })
        return
      }

      if (!isAuthorized(req, token)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' })
        return
      }

      if (req.method === 'GET' && url.pathname === '/state') {
        const snap = await buildUsageSnapshot(paths, {
          forceRefresh: url.searchParams.get('refresh') === '1'
        })
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'GET' && url.pathname === '/resets') {
        const resets = await fetchSiResetsSnapshot({
          forceRefresh: url.searchParams.get('refresh') === '1'
        })
        sendJson(res, 200, resets)
        return
      }

      if (req.method === 'POST' && url.pathname === '/account/refresh') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        if (!accountId) {
          sendJson(res, 400, { ok: false, error: 'Missing accountId' })
          return
        }
        const snap = await buildUsageSnapshot(paths, { refreshAccountId: accountId })
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/login/start') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        const slot = loadAccountSlots(paths).find((a) => a.id === accountId)
        if (!slot) {
          sendJson(res, 404, { ok: false, error: `Unknown account ${accountId}` })
          return
        }
        const profileDir = profileDirForAccount(paths, slot.id)
        await startLoginSession({
          slot,
          profileDir,
          onComplete: () => invalidateAccountCache(slot.id)
        })
        const snap = await buildUsageSnapshot(paths)
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/login/code') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        const code = typeof body.code === 'string' ? body.code : ''
        if (!accountId || !code.trim()) {
          sendJson(res, 400, { ok: false, error: 'Missing accountId or code' })
          return
        }
        submitLoginCode(accountId, code)
        // Give CLI a moment to exchange the code and write credentials
        await new Promise((r) => setTimeout(r, 2_500))
        invalidateAccountCache(accountId)
        const snap = await buildUsageSnapshot(paths, { refreshAccountId: accountId })
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/login/cancel') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        if (accountId) cancelLoginSession(accountId)
        const snap = await buildUsageSnapshot(paths)
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/account/seed') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        const sourceHint = typeof body.sourceHint === 'string' ? body.sourceHint.trim() : undefined
        const slot = loadAccountSlots(paths).find((a) => a.id === accountId)
        if (!slot) {
          sendJson(res, 404, { ok: false, error: `Unknown account ${accountId}` })
          return
        }
        const seeded = seedProfileFromHost(paths, slot, sourceHint)
        if (!seeded.seeded) {
          sendJson(res, 400, { ok: false, error: seeded.detail })
          return
        }
        invalidateAccountCache(slot.id)
        const snap = await buildUsageSnapshot(paths, { refreshAccountId: slot.id })
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/account/signout') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        if (!accountId) {
          sendJson(res, 400, { ok: false, error: 'Missing accountId' })
          return
        }
        cancelLoginSession(accountId)
        clearProfileCredentials(paths, accountId)
        invalidateAccountCache(accountId)
        const snap = await buildUsageSnapshot(paths, { refreshAccountId: accountId })
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/account/add') {
        const body = await readBody(req)
        const provider = asProvider(body.provider)
        const label = typeof body.label === 'string' ? body.label.trim() : ''
        const emailHint = typeof body.emailHint === 'string' ? body.emailHint.trim() : undefined
        if (!provider) {
          sendJson(res, 400, { ok: false, error: 'Invalid provider' })
          return
        }
        addAccountSlot(paths, { provider, label, emailHint })
        const snap = await buildUsageSnapshot(paths)
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/account/update') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        if (!accountId) {
          sendJson(res, 400, { ok: false, error: 'Missing accountId' })
          return
        }
        updateAccountSlot(paths, accountId, {
          label: typeof body.label === 'string' ? body.label : undefined,
          emailHint: typeof body.emailHint === 'string' ? body.emailHint : undefined
        })
        const snap = await buildUsageSnapshot(paths)
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/account/remove') {
        const body = await readBody(req)
        const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
        if (!accountId) {
          sendJson(res, 400, { ok: false, error: 'Missing accountId' })
          return
        }
        cancelLoginSession(accountId)
        removeAccountSlot(paths, accountId)
        invalidateAccountCache(accountId)
        const snap = await buildUsageSnapshot(paths)
        sendJson(res, 200, snap)
        return
      }

      if (req.method === 'POST' && url.pathname === '/account/reorder') {
        const body = await readBody(req)
        const ids = Array.isArray(body.ids)
          ? (body.ids as unknown[]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          : []
        reorderAccountSlots(paths, ids)
        const snap = await buildUsageSnapshot(paths)
        sendJson(res, 200, snap)
        return
      }

      sendJson(res, 404, { ok: false, error: 'Not found' })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })

  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    process.stdout.write(
      `[usage-monitor-api] listening on http://${DEFAULT_HOST}:${DEFAULT_PORT}\n`
    )
  })
}

const isDirectEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.js'))

if (isDirectEntry) {
  void startServer()
}
