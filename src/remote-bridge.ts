import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function resolveOrcaBin(): string {
  return process.env.ORCA_CLI_COMMAND?.trim() || 'orca'
}

const BRIDGE_TITLE = 'usage-monitor-bridge'
const REMOTE_PORT = 17701

const bridgeHandles = new Map<string, { handle: string; cursor: string }>()
let bridgeQueue: Promise<void> = Promise.resolve()

async function withBridgeLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = bridgeQueue
  let release!: () => void
  bridgeQueue = new Promise<void>((resolve) => {
    release = resolve
  })
  await prev
  try {
    return await fn()
  } finally {
    release()
  }
}

async function runOrcaJson<T>(args: string[], timeoutMs = 20_000): Promise<T> {
  const { stdout } = await execFileAsync(resolveOrcaBin(), [...args, '--json'], {
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024
  })
  const parsed = JSON.parse(stdout) as { ok?: boolean; result?: T; error?: { message?: string } }
  if (parsed.ok === false) {
    throw new Error(parsed.error?.message || `orca ${args.join(' ')} failed`)
  }
  return (parsed.result ?? parsed) as T
}

type TerminalReadResult = {
  terminal?: {
    handle?: string
    status?: string
    tail?: string[]
    latestCursor?: string | number
    nextCursor?: string | number | null
    limited?: boolean
  }
}

type BridgeRead = {
  status: string
  tail: string[]
  latestCursor: string
  nextCursor: string
  limited: boolean
}

async function readBridgeTerminal(
  environment: string,
  handle: string,
  cursor?: string,
  limit = 200
): Promise<BridgeRead> {
  const args = [
    'terminal',
    'read',
    '--environment',
    environment,
    '--terminal',
    handle,
    '--limit',
    String(limit)
  ]
  if (cursor !== undefined) args.push('--cursor', cursor)
  const raw = await runOrcaJson<TerminalReadResult>(args)
  const term = raw.terminal
  const latestCursor = String(term?.latestCursor ?? term?.nextCursor ?? cursor ?? '0')
  return {
    status: term?.status ?? 'unknown',
    tail: Array.isArray(term?.tail) ? term.tail : [],
    latestCursor,
    nextCursor: term?.nextCursor != null ? String(term.nextCursor) : latestCursor,
    limited: term?.limited === true
  }
}

async function drainBridgeTerminal(
  environment: string,
  handle: string,
  cursor: string
): Promise<{ lines: string[]; cursor: string }> {
  const lines: string[] = []
  let next = cursor
  for (let page = 0; page < 50; page += 1) {
    const info = await readBridgeTerminal(environment, handle, next, 500)
    lines.push(...info.tail)
    const advanced = info.nextCursor !== next
    next = info.nextCursor
    if (!info.limited || !advanced) break
  }
  return { lines, cursor: next }
}

async function ensureBridgeTerminal(
  environment: string
): Promise<{ handle: string; cursor: string }> {
  const cached = bridgeHandles.get(environment)
  if (cached) {
    try {
      const info = await readBridgeTerminal(environment, cached.handle, undefined, 1)
      if (info.status === 'running') {
        cached.cursor = info.latestCursor
        return cached
      }
    } catch {
      bridgeHandles.delete(environment)
    }
  }

  const wtRes = await runOrcaJson<{
    worktrees?: Array<{ id?: string; isMainWorktree?: boolean }>
  }>(['worktree', 'list', '--environment', environment])
  const worktrees = wtRes.worktrees ?? []
  const target = worktrees.find((w) => w.isMainWorktree && w.id) ?? worktrees.find((w) => w.id)
  if (!target?.id) {
    throw new Error(`No worktree found on environment "${environment}" to host usage-monitor bridge`)
  }

  try {
    const existingList = await runOrcaJson<{
      terminals?: Array<{ handle?: string; title?: string; connected?: boolean }>
    }>([
      'terminal',
      'list',
      '--environment',
      environment,
      '--worktree',
      `id:${target.id}`
    ])
    const existing = (existingList.terminals ?? []).find(
      (t) => t.title === BRIDGE_TITLE && t.handle && t.connected !== false
    )
    if (existing?.handle) {
      const info = await readBridgeTerminal(environment, existing.handle, undefined, 1)
      if (info.status === 'running') {
        const entry = { handle: existing.handle, cursor: info.latestCursor }
        bridgeHandles.set(environment, entry)
        return entry
      }
    }
  } catch {
    // fall through
  }

  const created = await runOrcaJson<{ terminal?: { handle?: string } }>([
    'terminal',
    'create',
    '--environment',
    environment,
    '--worktree',
    `id:${target.id}`,
    '--title',
    BRIDGE_TITLE,
    '--keep-open'
  ])
  const handle = created.terminal?.handle
  if (!handle) {
    throw new Error(`Failed to open usage-monitor bridge terminal on "${environment}"`)
  }
  await new Promise((r) => setTimeout(r, 500))
  const info = await readBridgeTerminal(environment, handle, undefined, 1).catch(() => ({
    status: 'running',
    tail: [],
    latestCursor: '0'
  }))

  const entry = { handle, cursor: info.latestCursor }
  bridgeHandles.set(environment, entry)
  return entry
}

export async function closeAllBridgeTerminals(): Promise<void> {
  const entries = Array.from(bridgeHandles.entries())
  bridgeHandles.clear()
  for (const [env, { handle }] of entries) {
    await execFileAsync(resolveOrcaBin(), [
      'terminal',
      'close',
      '--environment',
      env,
      '--terminal',
      handle,
      '--json'
    ]).catch(() => {})
  }
}

export async function callOrcaEnvApi<T>(
  environment: string,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>
): Promise<T> {
  return withBridgeLock(async () => {
    const bridge = await ensureBridgeTerminal(environment)
    const reqId = randomBytes(6).toString('hex')
    const startMark = `__UMB_${reqId}__`
    const endMark = `__UME_${reqId}__`

    let curlCmd: string
    if (method === 'POST') {
      const payloadB64 = Buffer.from(JSON.stringify(body ?? {}), 'utf8').toString('base64')
      curlCmd =
        `printf '\\n${startMark}\\n'; ` +
        `printf '%s' '${payloadB64}' | base64 -d | ` +
        `curl -sS -X POST -H "Authorization: Bearer $(cat ~/.orca/usage-monitor/api.token)" ` +
        `-H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${REMOTE_PORT}${path}" | base64 -w 120; ` +
        `printf '\\n${endMark}\\n'`
    } else {
      curlCmd =
        `printf '\\n${startMark}\\n'; ` +
        `curl -sS -H "Authorization: Bearer $(cat ~/.orca/usage-monitor/api.token)" ` +
        `"http://127.0.0.1:${REMOTE_PORT}${path}" | base64 -w 120; ` +
        `printf '\\n${endMark}\\n'`
    }

    await runOrcaJson([
      'terminal',
      'send',
      '--environment',
      environment,
      '--terminal',
      bridge.handle,
      '--text',
      curlCmd,
      '--enter'
    ])

    const deadline = Date.now() + (method === 'POST' ? 45_000 : 35_000)
    let cursor = bridge.cursor
    const lines: string[] = []

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 180))
      const drained = await drainBridgeTerminal(environment, bridge.handle, cursor)
      lines.push(...drained.lines)
      cursor = drained.cursor

      const startLineIdx = lines.findIndex((line) => line.trim() === startMark)
      if (startLineIdx < 0) continue

      const endLineIdx = lines.findIndex(
        (line, idx) => idx > startLineIdx && line.trim() === endMark
      )
      if (endLineIdx < 0) continue

      bridge.cursor = cursor
      const b64Payload = lines
        .slice(startLineIdx + 1, endLineIdx)
        .join('')
        .replace(/\s+/g, '')
      const decoded = Buffer.from(b64Payload, 'base64').toString('utf8')
      const parsed = JSON.parse(decoded) as T & { ok?: boolean; error?: string }
      if (parsed.ok === false && parsed.error) {
        throw new Error(parsed.error)
      }
      return parsed
    }

    bridgeHandles.delete(environment)
    throw new Error(`Timed out waiting for Usage Monitor API response on "${environment}"`)
  })
}
