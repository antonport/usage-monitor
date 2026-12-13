import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AccountSlotConfig, AccountUsageSnapshot, UsageBucket } from '../types'
import { formatResetCountdown } from './claude'

export const COPILOT_USER_ENDPOINT = 'https://api.github.com/copilot_internal/user'

const COPILOT_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'GitHubCopilotChat/0.32.4',
  'Editor-Version': 'vscode/1.105.1',
  'Editor-Plugin-Version': 'copilot-chat/0.32.4',
  'X-GitHub-Api-Version': '2025-04-01'
}

export type CopilotQuotaSnapshot = {
  entitlement?: number | null
  remaining?: number | null
  quota_remaining?: number | null
  percent_remaining?: number | null
  overage_count?: number | null
  overage_permitted?: boolean | null
  unlimited?: boolean | null
  has_quota?: boolean | null
  quota_reset_at?: number | null
}

export type CopilotUserPayload = {
  login?: string | null
  access_type_sku?: string | null
  copilot_plan?: string | null
  organization_login_list?: string[] | null
  quota_reset_date?: string | null
  quota_reset_date_utc?: string | null
  limited_user_reset_date?: string | null
  quota_snapshots?: {
    premium_interactions?: CopilotQuotaSnapshot | null
    chat?: CopilotQuotaSnapshot | null
    completions?: CopilotQuotaSnapshot | null
  } | null
  limited_user_quotas?: {
    chat?: number | null
    completions?: number | null
  } | null
  monthly_quotas?: {
    chat?: number | null
    completions?: number | null
  } | null
}

export type CopilotCredentials = {
  token: string
  login: string | null
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * Extracts the `github.com` OAuth token and username from a GitHub CLI `hosts.yml` file.
 */
export function parseGhHostsYamlToken(yaml: string): { token: string | null; login: string | null } {
  let inGithub = false
  let token: string | null = null
  let login: string | null = null

  for (const rawLine of yaml.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue
    // Top-level YAML key (no leading spaces)
    if (!/^\s/.test(rawLine)) {
      const host = rawLine.trim().replace(/:$/, '').toLowerCase()
      inGithub = host === 'github.com'
      continue
    }
    if (!inGithub) continue
    const tokenMatch = /^\s+oauth_token:\s*(.+)$/.exec(rawLine)
    if (tokenMatch) {
      const candidate = unquoteYaml(tokenMatch[1])
      if (candidate) token = candidate
      continue
    }
    const userMatch = /^\s+user:\s*(.+)$/.exec(rawLine)
    if (userMatch) {
      const candidate = unquoteYaml(userMatch[1])
      if (candidate) login = candidate
    }
  }

  return { token, login }
}

/**
 * Extracts a GitHub OAuth token from either our isolated `auth.json` or host
 * `~/.config/github-copilot/{apps,hosts}.json`.
 */
export function parseCopilotJsonCredentials(raw: string): CopilotCredentials | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return null

    const directToken =
      typeof parsed.accessToken === 'string'
        ? parsed.accessToken.trim()
        : typeof parsed.oauth_token === 'string'
          ? parsed.oauth_token.trim()
          : ''
    if (directToken) {
      const login =
        typeof parsed.login === 'string' && parsed.login.trim()
          ? parsed.login.trim()
          : typeof parsed.user === 'string' && parsed.user.trim()
            ? parsed.user.trim()
            : null
      return { token: directToken, login }
    }

    // apps.json / hosts.json keyed by "github.com" or "github.com:<appId>"
    for (const [key, val] of Object.entries(parsed)) {
      if (!key.toLowerCase().startsWith('github.com')) continue
      if (!val || typeof val !== 'object') continue
      const rec = val as Record<string, unknown>
      const tok = typeof rec.oauth_token === 'string' ? rec.oauth_token.trim() : ''
      if (tok) {
        const login = typeof rec.user === 'string' && rec.user.trim() ? rec.user.trim() : null
        return { token: tok, login }
      }
    }
  } catch {
    // ignore malformed JSON
  }
  return null
}

export function readCopilotProfileToken(profileDir: string): CopilotCredentials | null {
  const hostsPath = join(profileDir, 'hosts.yml')
  const authPath = join(profileDir, 'auth.json')
  const candidates: Array<{ path: string; kind: 'yaml' | 'json'; mtime: number }> = []

  for (const [p, kind] of [
    [hostsPath, 'yaml'],
    [authPath, 'json']
  ] as const) {
    if (!existsSync(p)) continue
    let mtime = 0
    try {
      mtime = statSync(p).mtimeMs
    } catch {
      // ignore
    }
    candidates.push({ path: p, kind, mtime })
  }

  candidates.sort((a, b) => b.mtime - a.mtime)

  for (const item of candidates) {
    try {
      const raw = readFileSync(item.path, 'utf8')
      if (item.kind === 'yaml') {
        const parsed = parseGhHostsYamlToken(raw)
        if (parsed.token) return { token: parsed.token, login: parsed.login }
      } else {
        const parsed = parseCopilotJsonCredentials(raw)
        if (parsed?.token) return parsed
      }
    } catch {
      // try next candidate
    }
  }

  return null
}

function parseResetTimestamp(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

export function formatCopilotPlan(
  copilotPlan: string | null | undefined,
  sku: string | null | undefined,
  hasPremiumQuota: boolean
): string | null {
  const skuLower = (sku ?? '').toLowerCase()
  const planLower = (copilotPlan ?? '').toLowerCase()
  if (skuLower.includes('free') || planLower === 'free') return 'Free'
  if (skuLower.includes('pro_plus') || planLower.includes('pro_plus')) return 'Pro+'
  if (skuLower.includes('enterprise') || planLower.includes('enterprise')) return 'Enterprise'
  if (skuLower.includes('business') || planLower.includes('business')) return 'Business'
  if (planLower === 'individual_pro' || skuLower.includes('pro')) return 'Pro'
  if (planLower === 'individual') return hasPremiumQuota ? 'Pro' : 'Individual'
  if (copilotPlan?.trim()) return copilotPlan.trim()
  if (sku?.trim()) return sku.trim()
  return null
}

function formatCount(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

export function parseCopilotUserPayload(
  payload: CopilotUserPayload,
  now = Date.now()
): {
  login: string | null
  orgName: string | null
  planType: string | null
  buckets: UsageBucket[]
  extraInfo: string | null
} {
  const defaultResetAt =
    parseResetTimestamp(payload.quota_reset_date_utc) ??
    parseResetTimestamp(payload.quota_reset_date) ??
    parseResetTimestamp(payload.limited_user_reset_date)

  const buckets: UsageBucket[] = []
  const extras: string[] = []
  const unlimitedNames: string[] = []

  const snapshots = payload.quota_snapshots
  let hasPremiumQuota = false

  const ingestSnapshot = (
    id: string,
    label: string,
    snap: CopilotQuotaSnapshot | null | undefined
  ) => {
    if (!snap) return
    if (snap.unlimited === true) {
      unlimitedNames.push(label)
      return
    }
    const entitlement =
      typeof snap.entitlement === 'number' && Number.isFinite(snap.entitlement)
        ? snap.entitlement
        : 0
    const hasQuota = snap.has_quota === true || entitlement > 0
    if (!hasQuota) return

    if (id === 'copilot-premium') hasPremiumQuota = true

    const remainingRaw =
      typeof snap.remaining === 'number' && Number.isFinite(snap.remaining)
        ? snap.remaining
        : typeof snap.quota_remaining === 'number' && Number.isFinite(snap.quota_remaining)
          ? snap.quota_remaining
          : null

    let pctRemaining: number | null =
      typeof snap.percent_remaining === 'number' && Number.isFinite(snap.percent_remaining)
        ? snap.percent_remaining
        : null
    if (pctRemaining === null && remainingRaw !== null && entitlement > 0) {
      pctRemaining = (remainingRaw / entitlement) * 100
    }
    if (pctRemaining === null) return

    const clampedRemaining = Math.max(0, Math.min(100, pctRemaining))
    const usedPercent = Math.max(0, Math.min(100, Math.round(100 - clampedRemaining)))
    const resetsAt = parseResetTimestamp(snap.quota_reset_at) ?? defaultResetAt

    buckets.push({
      id,
      label,
      group: 'GitHub Copilot',
      window: 'monthly',
      usedPercent,
      remainingPercent: 100 - usedPercent,
      resetsAt,
      resetLabel: formatResetCountdown(resetsAt, now)
    })

    if (entitlement > 0 && remainingRaw !== null) {
      const remClamped = Math.max(0, remainingRaw)
      extras.push(`${label}: ${formatCount(remClamped)}/${formatCount(entitlement)} left`)
    }
    const overage =
      typeof snap.overage_count === 'number' && Number.isFinite(snap.overage_count)
        ? snap.overage_count
        : 0
    if (overage > 0) {
      extras.push(`+${formatCount(overage)} ${label.toLowerCase()} overage`)
    }
  }

  if (snapshots) {
    ingestSnapshot('copilot-premium', 'Premium', snapshots.premium_interactions)
    ingestSnapshot('copilot-chat', 'Chat', snapshots.chat)
    ingestSnapshot('copilot-completions', 'Completions', snapshots.completions)
  } else if (payload.limited_user_quotas && payload.monthly_quotas) {
    const legacyPairs: Array<['chat' | 'completions', string]> = [
      ['chat', 'Chat'],
      ['completions', 'Completions']
    ]
    for (const [key, label] of legacyPairs) {
      const total = payload.monthly_quotas[key]
      const rem = payload.limited_user_quotas[key]
      if (typeof total !== 'number' || total <= 0 || typeof rem !== 'number') continue
      const clampedRemaining = Math.max(0, Math.min(100, (rem / total) * 100))
      const usedPercent = Math.max(0, Math.min(100, Math.round(100 - clampedRemaining)))
      buckets.push({
        id: `copilot-${key}`,
        label,
        group: 'GitHub Copilot',
        window: 'monthly',
        usedPercent,
        remainingPercent: 100 - usedPercent,
        resetsAt: defaultResetAt,
        resetLabel: formatResetCountdown(defaultResetAt, now)
      })
      extras.push(`${label}: ${formatCount(Math.max(0, rem))}/${formatCount(total)} left`)
    }
  }

  if (unlimitedNames.length > 0) {
    extras.push(`${unlimitedNames.join(' & ')} unlimited`)
  }

  if (buckets.length === 0 && unlimitedNames.length > 0) {
    buckets.push({
      id: 'copilot-unlimited',
      label: 'Copilot',
      group: 'GitHub Copilot',
      window: 'monthly',
      usedPercent: 0,
      remainingPercent: 100,
      resetsAt: defaultResetAt,
      resetLabel: 'unlimited'
    })
  }

  const orgName =
    Array.isArray(payload.organization_login_list) && payload.organization_login_list.length > 0
      ? payload.organization_login_list[0]?.trim() || null
      : null

  return {
    login: payload.login?.trim() || null,
    orgName,
    planType: formatCopilotPlan(payload.copilot_plan, payload.access_type_sku, hasPremiumQuota),
    buckets,
    extraInfo: extras.length > 0 ? extras.join(' · ') : null
  }
}

export async function fetchCopilotAccountUsage(
  slot: AccountSlotConfig,
  profileDir: string
): Promise<AccountUsageSnapshot> {
  const creds = readCopilotProfileToken(profileDir)
  const base: Omit<AccountUsageSnapshot, 'status' | 'buckets' | 'error'> = {
    id: slot.id,
    provider: 'copilot',
    label: slot.label,
    profileDir,
    email: creds?.login ? `@${creds.login}` : null,
    orgName: null,
    planType: null,
    extraInfo: null,
    updatedAt: Date.now(),
    loginSession: null
  }

  if (!creds?.token) {
    return {
      ...base,
      status: 'signed_out',
      buckets: [],
      error: null
    }
  }

  try {
    const res = await fetch(COPILOT_USER_ENDPOINT, {
      method: 'GET',
      headers: {
        ...COPILOT_HEADERS,
        Authorization: `token ${creds.token}`
      },
      signal: AbortSignal.timeout(15_000)
    })

    if (res.status === 401 || res.status === 403) {
      return {
        ...base,
        status: 'needs_reauth',
        buckets: [],
        error: `GitHub token expired or lacks Copilot access (HTTP ${res.status}). Sign in again.`
      }
    }

    if (res.status === 404) {
      return {
        ...base,
        status: 'error',
        buckets: [],
        error: 'No GitHub Copilot subscription found on this GitHub account.'
      }
    }

    if (res.status === 429) {
      const retryAfterHeader = res.headers.get('retry-after')
      const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN
      const cooldownMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.max(60_000, Math.min(15 * 60_000, retryAfterSec * 1000))
          : 3 * 60_000
      return {
        ...base,
        status: 'error',
        buckets: [],
        error: 'Rate limited by GitHub API (HTTP 429).',
        rateLimitedUntil: Date.now() + cooldownMs
      }
    }

    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 180)
      return {
        ...base,
        status: 'error',
        buckets: [],
        error: `GitHub Copilot API HTTP ${res.status}${body ? `: ${body}` : ''}`
      }
    }

    const payload = (await res.json()) as CopilotUserPayload
    const parsed = parseCopilotUserPayload(payload)
    return {
      ...base,
      email: parsed.login ? `@${parsed.login}` : base.email,
      orgName: parsed.orgName,
      planType: parsed.planType,
      extraInfo: parsed.extraInfo,
      status: 'ok',
      buckets: parsed.buckets,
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
