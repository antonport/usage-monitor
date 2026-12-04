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
  const token = await readClaudeAccessToken(profileDir)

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
