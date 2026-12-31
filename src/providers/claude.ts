import { execFile } from 'node:child_process'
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

/** How far the time zone's clock is ahead of UTC at that moment. */
function zoneOffsetMs(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric'
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'))
  return wall - Math.floor(at / 60_000) * 60_000
}

/**
 * Reads "Dec 5, 8:10pm (UTC)", "Dec 31 at 5:30am (Europe/Berlin)" and "Jan 5, 2027, 8am (UTC)".
 * Claude only prints the year when the reset is not in the current one.
 */
function parseResetMoment(text: string, now: number): number | null {
  const m =
    /^([a-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?(?:,|\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:\(([^)]+)\))?$/i.exec(text)
  if (!m) return null
  const [, month, day, year, hour12, minute = '00', half, zone = 'UTC'] = m
  const hour = (Number(hour12) % 12) + (half!.toLowerCase() === 'pm' ? 12 : 0)
  const inYear = (y: number): number => {
    const wall = Date.parse(`${month} ${day}, ${y} ${String(hour).padStart(2, '0')}:${minute}:00 UTC`)
    // The second pass corrects the offset when a clock change lies in between.
    const guess = wall - zoneOffsetMs(zone.trim(), wall)
    return wall - zoneOffsetMs(zone.trim(), guess)
  }
  try {
    if (year) return inYear(Number(year))
    // Without a year, the closest one is meant.
    const thisYear = new Date(now).getUTCFullYear()
    return [thisYear - 1, thisYear, thisYear + 1]
      .map(inYear)
      .reduce((best, at) => (Math.abs(at - now) < Math.abs(best - now) ? at : best))
  } catch {
    return null // unknown month or time zone
  }
}

export function parseClaudeCliUsageText(
  text: string,
  now = Date.now()
): { buckets: UsageBucket[]; extraInfo: string | null } {
  const buckets: UsageBucket[] = []
  const extras: string[] = []

  const parseResetText = (raw: string | undefined): { resetsAt: number | null; resetLabel: string | null } => {
    if (!raw) return { resetsAt: null, resetLabel: null }
    const cleaned = raw.trim()
    const resetsAt = parseResetMoment(cleaned, now)
    if (resetsAt !== null) return { resetsAt, resetLabel: formatResetCountdown(resetsAt, now) }
    return { resetsAt: null, resetLabel: cleaned }
  }

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    // e.g. "Current session: 4% used · resets Dec 5, 8:10pm (UTC)"
    // e.g. "Current session: 65% used · 4h 50m of 5h · resets Dec 13, 1:40am (UTC)"
    // e.g. "Current week (all models): 100% used · day 5 of 7 · resets Dec 15, 8am (UTC)"
    // e.g. "Current week (Fable): 21% used · resets Dec 15, 8am (UTC)"
    const m = /^([^:]+):\s*(\d+(?:\.\d+)?)%\s*used\b(.*)$/i.exec(line)
    if (!m) {
      if (/extra usage|spend|credit/i.test(line)) {
        extras.push(line)
      }
      continue
    }
    const rawLabel = m[1].trim()
    const used = Math.max(0, Math.min(100, Math.round(Number(m[2]))))
    const tail = m[3] ?? ''
    const resetMatch = /(?:^|[·•-])\s*resets?\s+([^·•]+)/i.exec(tail)
    const { resetsAt, resetLabel } = parseResetText(resetMatch?.[1])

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

export function extractClaudeCliJsonResult(stdout: string): {
  is_error?: boolean
  result?: string
} | null {
  const raw = stdout.trim()
  if (!raw) return null
  try {
    const direct = JSON.parse(raw) as { is_error?: boolean; result?: string }
    if (direct && typeof direct === 'object') return direct
  } catch {
    // fall back to scanning newline-delimited JSON lines from the end
  }
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (!line.startsWith('{')) continue
    try {
      const parsed = JSON.parse(line) as { is_error?: boolean; result?: string }
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      // keep scanning
    }
  }
  return null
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
    const parsed = extractClaudeCliJsonResult(stdout)
    if (parsed) {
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

  if (!auth?.loggedIn) {
    return {
      ...base,
      status: 'signed_out',
      buckets: [],
      error: null
    }
  }

  base.email = auth.email ?? null
  base.orgName = auth.orgName ?? null
  base.planType = auth.subscriptionType ?? null

  // Strictly invoke the official `claude` CLI (`claude -p --output-format json "/usage"`),
  // which automatically refreshes expired access tokens with zero inference cost (num_turns: 0)
  // without ever extracting or replaying raw OAuth tokens outside Claude Code.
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

  return {
    ...base,
    status: 'error',
    buckets: [],
    error: 'Could not read usage from Claude CLI (`/usage`). Try refreshing or re-signing in.'
  }
}
