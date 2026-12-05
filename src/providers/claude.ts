import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { platform } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { resolveCliBinary } from '../config-store'
import type { AccountSlotConfig, AccountUsageSnapshot, UsageBucket } from '../types'

const execFileAsync = promisify(execFile)

type ClaudeAuthStatus = {
  loggedIn?: boolean
  email?: string | null
  orgName?: string | null
  subscriptionType?: string | null
}

type ClaudeUsageResponse = {
  five_hour?: { utilization?: number | null; utilization_precise?: number | null; resets_at?: string | null } | null
  seven_day?: { utilization?: number | null; utilization_precise?: number | null; resets_at?: string | null } | null
  seven_day_opus?: { utilization?: number | null; resets_at?: string | null } | null
  seven_day_sonnet?: { utilization?: number | null; resets_at?: string | null } | null
  limits?: Array<{
    kind?: string
    group?: string
    percent?: number | null
    percent_precise?: number | null
    resets_at?: string | null
    scope?: { model?: { display_name?: string | null } | null } | null
  }>
  extra_usage?: {
    is_enabled?: boolean
    used_credits?: number | null
    monthly_limit?: number | null
    currency?: string | null
  } | null
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && ms > 86_400_000 ? ms : null
}

export function formatResetCountdown(resetsAt: number | null, now = Date.now()): string | null {
  if (!resetsAt) return null
  const diffSec = Math.round((resetsAt - now) / 1000)
  if (diffSec <= 0) return 'resetting soon'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `in ${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return remMins > 0 ? `in ${hours}h ${remMins}m` : `in ${hours}h`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours > 0 ? `in ${days}d ${remHours}h` : `in ${days}d`
}

export function parseClaudeUsagePayload(payload: ClaudeUsageResponse, now = Date.now()): {
  buckets: UsageBucket[]
  extraInfo: string | null
} {
  const buckets: UsageBucket[] = []

  if (payload.five_hour && typeof payload.five_hour.utilization === 'number') {
    const used = Math.max(0, Math.min(100, Math.round(payload.five_hour.utilization)))
    const resetsAt = parseIsoMs(payload.five_hour.resets_at)
    buckets.push({
      id: 'claude-5h',
      label: '5-Hour Session',
      group: null,
      window: '5h',
      usedPercent: used,
      remainingPercent: 100 - used,
      resetsAt,
      resetLabel: formatResetCountdown(resetsAt, now)
    })
  }

  if (payload.seven_day && typeof payload.seven_day.utilization === 'number') {
    const used = Math.max(0, Math.min(100, Math.round(payload.seven_day.utilization)))
    const resetsAt = parseIsoMs(payload.seven_day.resets_at)
    buckets.push({
      id: 'claude-weekly',
      label: '7-Day Weekly',
      group: null,
      window: 'weekly',
      usedPercent: used,
      remainingPercent: 100 - used,
      resetsAt,
      resetLabel: formatResetCountdown(resetsAt, now)
    })
  }

  // Include any model-scoped weekly buckets that have non-zero utilization (e.g., Opus/Sonnet/Fable)
  if (Array.isArray(payload.limits)) {
    for (const lim of payload.limits) {
      if (lim.kind !== 'weekly_scoped' || typeof lim.percent !== 'number') continue
      const modelName = lim.scope?.model?.display_name?.trim()
      if (!modelName) continue
      const used = Math.max(0, Math.min(100, Math.round(lim.percent)))
      if (used === 0) continue
      const resetsAt = parseIsoMs(lim.resets_at)
      buckets.push({
        id: `claude-weekly-${modelName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        label: `Weekly (${modelName})`,
        group: modelName,
        window: 'weekly',
        usedPercent: used,
        remainingPercent: 100 - used,
        resetsAt,
        resetLabel: formatResetCountdown(resetsAt, now)
      })
    }
  }

  let extraInfo: string | null = null
  if (payload.extra_usage?.is_enabled) {
    const cur = payload.extra_usage.currency || 'USD'
    const spent = Number(payload.extra_usage.used_credits ?? 0)
    const cap = Number(payload.extra_usage.monthly_limit ?? 0)
    if (spent > 0 || cap > 0) {
      extraInfo = `Extra usage: ${spent.toFixed(2)}${cap > 0 ? ` / ${cap.toFixed(2)}` : ''} ${cur}`
    }
  }

  return { buckets, extraInfo }
}

async function readClaudeAccessToken(profileDir: string): Promise<string | null> {
  const credFile = join(profileDir, '.credentials.json')
  if (existsSync(credFile)) {
    try {
      const parsed = JSON.parse(readFileSync(credFile, 'utf8')) as {
        claudeAiOauth?: { accessToken?: string }
      }
      if (parsed.claudeAiOauth?.accessToken) {
        return parsed.claudeAiOauth.accessToken
      }
    } catch {
      // fall through
    }
  }

  // On macOS, Claude CLI may store credentials in Keychain scoped by a hash of CLAUDE_CONFIG_DIR
  if (platform() === 'darwin') {
    const hash = createHash('sha256').update(profileDir).digest('hex').slice(0, 8)
    for (const service of [`Claude Code-credentials-${hash}`, 'Claude Code-credentials']) {
      try {
        const { stdout } = await execFileAsync(
          'security',
          ['find-generic-password', '-s', service, '-w'],
          { timeout: 4_000 }
        )
        const parsed = JSON.parse(stdout.trim()) as { claudeAiOauth?: { accessToken?: string } }
        if (parsed.claudeAiOauth?.accessToken) return parsed.claudeAiOauth.accessToken
      } catch {
        // try next
      }
    }
  }
  return null
}

async function readClaudeAuthStatus(claudeBin: string, profileDir: string): Promise<ClaudeAuthStatus | null> {
  try {
    const { stdout } = await execFileAsync(claudeBin, ['auth', 'status'], {
      timeout: 12_000,
      env: { ...process.env, CLAUDE_CONFIG_DIR: profileDir }
    })
    const start = stdout.indexOf('{')
    const end = stdout.lastIndexOf('}')
    if (start >= 0 && end > start) {
      return JSON.parse(stdout.slice(start, end + 1)) as ClaudeAuthStatus
    }
  } catch {
    // ignore
  }
  return null
}

export function parseClaudeCliUsageText(
  text: string,
  now = Date.now()
): { buckets: UsageBucket[]; extraInfo: string | null } {
  const buckets: UsageBucket[] = []
  const extras: string[] = []
  const currentYear = new Date(now).getUTCFullYear()

  const parseResetText = (raw: string | undefined): { resetsAt: number | null; resetLabel: string | null } => {
    if (!raw) return { resetsAt: null, resetLabel: null }
    const cleaned = raw.trim()
    // Match "Dec 5, 8:10pm (UTC)" or "Dec 10, 10pm (UTC)"
    const m = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:\(([^)]+)\))?$/i.exec(cleaned)
    if (m) {
      const monthStr = m[1]
      const day = Number(m[2])
      let hour = Number(m[3]) % 12
      const minute = m[4] ? Number(m[4]) : 0
      if (m[5].toLowerCase() === 'pm') hour += 12
      const tz = (m[6] || 'UTC').trim().toUpperCase()
      if (tz === 'UTC' || tz === 'GMT') {
        let candidate = Date.parse(`${monthStr} ${day}, ${currentYear} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00 UTC`)
        if (Number.isFinite(candidate)) {
          // Handle year rollover (e.g. Dec -> Jan)
          if (candidate < now - 7 * 86_400_000) {
            candidate = Date.parse(`${monthStr} ${day}, ${currentYear + 1} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00 UTC`)
          }
          if (Number.isFinite(candidate)) {
            return { resetsAt: candidate, resetLabel: formatResetCountdown(candidate, now) }
          }
        }
      }
    }
    return { resetsAt: null, resetLabel: cleaned }
  }

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    // e.g. "Current session: 4% used · resets Dec 5, 8:10pm (UTC)"
    // e.g. "Current week (all models): 98% used · resets Dec 8, 7:59am (UTC)"
    // e.g. "Current week (Fable): 0% used · resets Dec 8, 8am (UTC)"
    const m = /^([^:]+):\s*(\d+(?:\.\d+)?)%\s*used(?:\s*[·•-]\s*resets?\s+(.+))?$/i.exec(line)
    if (!m) {
      if (/extra usage|spend|credit/i.test(line)) {
        extras.push(line)
      }
      continue
    }
    const rawLabel = m[1].trim()
    const used = Math.max(0, Math.min(100, Math.round(Number(m[2]))))
    const { resetsAt, resetLabel } = parseResetText(m[3])

    if (/current session/i.test(rawLabel)) {
      buckets.push({
        id: 'claude-5h',
        label: '5-Hour Session',
        group: null,
        window: '5h',
        usedPercent: used,
        remainingPercent: 100 - used,
        resetsAt,
        resetLabel
      })
    } else if (/current week\s*\(all models\)/i.test(rawLabel) || /^current week$/i.test(rawLabel)) {
      buckets.push({
        id: 'claude-weekly',
        label: '7-Day Weekly',
        group: null,
        window: 'weekly',
        usedPercent: used,
        remainingPercent: 100 - used,
        resetsAt,
        resetLabel
      })
    } else {
      const scoped = /current week\s*\(([^)]+)\)/i.exec(rawLabel)
      const modelName = scoped ? scoped[1].trim() : rawLabel
      if (used === 0) continue
      buckets.push({
        id: `claude-weekly-${modelName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        label: scoped ? `Weekly (${modelName})` : modelName,
        group: modelName,
        window: 'weekly',
        usedPercent: used,
        remainingPercent: 100 - used,
        resetsAt,
        resetLabel
      })
    }
  }

  return {
    buckets,
    extraInfo: extras.length > 0 ? extras.join(' · ') : null
  }
}

async function runClaudeCliUsage(
  claudeBin: string,
  profileDir: string
): Promise<{
  ok: boolean
  resultText: string | null
  rateLimited: boolean
  authFailed: boolean
  error: string | null
}> {
  try {
    const { stdout, stderr } = await execFileAsync(
      claudeBin,
      ['-p', '--output-format', 'json', '/usage'],
      {
        timeout: 20_000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, CLAUDE_CONFIG_DIR: profileDir }
      }
    )
    const raw = stdout.trim()
    const start = raw.lastIndexOf('{"')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as {
        is_error?: boolean
        result?: string
      }
      const text = typeof parsed.result === 'string' ? parsed.result : ''
      const rateLimited = /rate.?limit|429|too many requests/i.test(text)
      const authFailed = /not logged in|sign in|please log in|authentication|401|expired/i.test(text)
      if (!parsed.is_error && text) {
        return { ok: !rateLimited && !authFailed, resultText: text, rateLimited, authFailed, error: null }
      }
      return { ok: false, resultText: text || null, rateLimited, authFailed, error: text || stderr.trim() || null }
    }
    return { ok: false, resultText: null, rateLimited: false, authFailed: false, error: stderr.trim() || null }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    const combined = `${e.stdout ?? ''} ${e.stderr ?? ''} ${e.message ?? ''}`
    return {
      ok: false,
      resultText: null,
      rateLimited: /rate.?limit|429/i.test(combined),
      authFailed: /not logged in|sign in|authentication|401/i.test(combined),
      error: combined.trim().slice(0, 220)
    }
  }
}

export async function fetchClaudeAccountUsage(
  slot: AccountSlotConfig,
  profileDir: string
): Promise<AccountUsageSnapshot> {
  const claudeBin = resolveCliBinary('claude')
  const base: Omit<AccountUsageSnapshot, 'status' | 'buckets' | 'error'> = {
    id: slot.id,
    provider: 'claude',
    label: slot.label,
    profileDir,
    email: null,
    orgName: null,
    planType: null,
    extraInfo: null,
    updatedAt: Date.now(),
    loginSession: null
  }

  if (!claudeBin) {
    return {
      ...base,
      status: 'cli_missing',
      buckets: [],
      error: 'Claude CLI (`claude`) not found on this host.'
    }
  }

  const auth = await readClaudeAuthStatus(claudeBin, profileDir)
  let token = await readClaudeAccessToken(profileDir)

  if (!token && !auth?.loggedIn) {
    return {
      ...base,
      status: 'signed_out',
      buckets: [],
      error: null
    }
  }

  base.email = auth?.email ?? null
  base.orgName = auth?.orgName ?? null
  base.planType = auth?.subscriptionType ?? null

  // Primary path: `claude -p --output-format json "/usage"`
  // Automatically refreshes expired 8h access tokens via Claude's own OAuth refresh token
  // with zero inference cost (num_turns: 0) and returns official usage directly.
  const cliRes = await runClaudeCliUsage(claudeBin, profileDir)
  if (cliRes.ok && cliRes.resultText) {
    const parsed = parseClaudeCliUsageText(cliRes.resultText)
    if (parsed.buckets.length > 0) {
      return {
        ...base,
        extraInfo: parsed.extraInfo,
        status: 'ok',
        buckets: parsed.buckets,
        error: null
      }
    }
  }
  if (cliRes.rateLimited) {
    return {
      ...base,
      status: 'error',
      buckets: [],
      rateLimitedUntil: Date.now() + 5 * 60_000,
      error: 'Anthropic rate limit (HTTP 429) — backing off 5m.'
    }
  }
  if (cliRes.authFailed) {
    return {
      ...base,
      status: 'needs_reauth',
      buckets: [],
      error: 'Claude session expired. Click Sign In to re-authenticate.'
    }
  }

  // Fallback: re-read (possibly just refreshed) OAuth token and query usage API directly
  token = await readClaudeAccessToken(profileDir)
  if (!token) {
    return {
      ...base,
      status: 'needs_reauth',
      buckets: [],
      error: 'Signed in, but OAuth credentials file was not found in this isolated profile. Sign in again.'
    }
  }

  try {
    const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'claude-code/2.1.0',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(15_000)
    })

    if (res.status === 401 || res.status === 403) {
      return {
        ...base,
        status: 'needs_reauth',
        buckets: [],
        error: `OAuth token expired or rejected (HTTP ${res.status}). Click Sign In to refresh.`
      }
    }
    if (res.status === 429) {
      const retryAfterRaw = res.headers.get('retry-after')
      const retrySec = retryAfterRaw ? Number(retryAfterRaw) : Number.NaN
      const cooldownMs =
        Number.isFinite(retrySec) && retrySec > 0
          ? Math.min(15 * 60_000, Math.max(60_000, Math.round(retrySec * 1000)))
          : 5 * 60_000
      return {
        ...base,
        status: 'error',
        buckets: [],
        rateLimitedUntil: Date.now() + cooldownMs,
        error: `Anthropic rate limit (HTTP 429) — backing off ${Math.round(cooldownMs / 60_000)}m.`
      }
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200)
      return {
        ...base,
        status: 'error',
        buckets: [],
        error: `Anthropic usage HTTP ${res.status}: ${body}`
      }
    }

    const payload = (await res.json()) as ClaudeUsageResponse
    const { buckets, extraInfo } = parseClaudeUsagePayload(payload)
    return {
      ...base,
      extraInfo,
      status: 'ok',
      buckets,
      error: null
    }
  } catch (err) {
    return {
      ...base,
      status: 'error',
      buckets: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
