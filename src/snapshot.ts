import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  loadAccountSlots,
  profileDirForAccount,
  resolveCliBinary,
  type UsagePaths
} from './config-store'
import { getLoginSession } from './login-manager'
import { fetchClaudeAccountUsage, formatResetCountdown } from './providers/claude'
import { fetchCodexAccountUsage } from './providers/codex'
import { fetchCopilotAccountUsage } from './providers/copilot'
import { fetchGeminiAccountUsage } from './providers/gemini'
import type {
  AccountSlotConfig,
  AccountUsageSnapshot,
  ProviderKind,
  StatusTone,
  UsageMonitorSnapshot
} from './types'

const TTL_BY_PROVIDER_MS: Record<ProviderKind, number> = {
  claude: 5 * 60_000, // Anthropic /api/oauth/usage has a strict rate limit
  codex: 2 * 60_000,
  gemini: 2 * 60_000,
  copilot: 2 * 60_000
}

type CacheEntry = {
  snap: AccountUsageSnapshot
  fetchedAt: number
  lastGood: AccountUsageSnapshot | null
  rateLimitedUntil: number | null
  consecutive429s: number
}

const accountCache = new Map<string, CacheEntry>()
let diskCacheLoadedFor: string | null = null

function loadDiskCacheOnce(paths: UsagePaths): void {
  if (diskCacheLoadedFor === paths.cachePath) return
  diskCacheLoadedFor = paths.cachePath
  if (!existsSync(paths.cachePath)) return
  try {
    const raw = JSON.parse(readFileSync(paths.cachePath, 'utf8')) as Record<string, CacheEntry>
    for (const [id, entry] of Object.entries(raw)) {
      if (entry && entry.snap) accountCache.set(id, entry)
    }
  } catch {
    // ignore corrupt cache
  }
}

function saveDiskCache(paths: UsagePaths): void {
  try {
    mkdirSync(dirname(paths.cachePath), { recursive: true })
    const out: Record<string, CacheEntry> = {}
    for (const [id, entry] of accountCache.entries()) {
      out[id] = {
        ...entry,
        snap: { ...entry.snap, loginSession: null },
        lastGood: entry.lastGood ? { ...entry.lastGood, loginSession: null } : null
      }
    }
    const tmp = `${paths.cachePath}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, paths.cachePath)
  } catch {
    // non-fatal
  }
}

export function invalidateAccountCache(accountId?: string): void {
  if (accountId) accountCache.delete(accountId)
  else accountCache.clear()
}

function refreshResetLabels(snap: AccountUsageSnapshot, now = Date.now()): AccountUsageSnapshot {
  return {
    ...snap,
    buckets: snap.buckets.map((b) => ({
      ...b,
      resetLabel: b.resetsAt ? formatResetCountdown(b.resetsAt, now) : b.resetLabel
    }))
  }
}

async function fetchSingleAccount(
  paths: UsagePaths,
  slot: AccountSlotConfig,
  forceRefresh: boolean
): Promise<AccountUsageSnapshot> {
  loadDiskCacheOnce(paths)
  const now = Date.now()
  const cached = accountCache.get(slot.id)
  const ttlMs = TTL_BY_PROVIDER_MS[slot.provider]

  // Never hammer a provider while an active 429 cooldown is running (even on refresh-all)
  if (cached?.rateLimitedUntil && now < cached.rateLimitedUntil) {
    const retryIn = formatResetCountdown(cached.rateLimitedUntil, now) ?? 'soon'
    const base = cached.lastGood ?? cached.snap
    const note = `Rate limited — cached data · retry ${retryIn}`
    return {
      ...refreshResetLabels(base, now),
      label: slot.label,
      extraInfo: base.extraInfo ? `${base.extraInfo} · ${note}` : note,
      error: cached.lastGood ? null : `Rate limited by provider — retrying ${retryIn}.`,
      rateLimitedUntil: cached.rateLimitedUntil,
      loginSession: getLoginSession(slot.id)
    }
  }

  if (!forceRefresh && cached && now - cached.fetchedAt < ttlMs) {
    return {
      ...refreshResetLabels(cached.snap, now),
      label: slot.label,
      loginSession: getLoginSession(slot.id)
    }
  }

  const profileDir = profileDirForAccount(paths, slot.id)
  let fresh: AccountUsageSnapshot
  if (slot.provider === 'claude') {
    fresh = await fetchClaudeAccountUsage(slot, profileDir)
  } else if (slot.provider === 'codex') {
    fresh = await fetchCodexAccountUsage(slot, profileDir)
  } else if (slot.provider === 'copilot') {
    fresh = await fetchCopilotAccountUsage(slot, profileDir)
  } else {
    fresh = await fetchGeminiAccountUsage(slot, profileDir)
  }

  // Handle HTTP 429 with exponential backoff while preserving last-known-good bars
  if (fresh.rateLimitedUntil) {
    const prev429s = cached?.consecutive429s ?? 0
    const next429s = prev429s + 1
    const backoffMs = Math.min(15 * 60_000, 3 * 60_000 * 2 ** Math.min(2, next429s - 1))
    const until = Math.max(fresh.rateLimitedUntil, now + backoffMs)
    const lastGood = cached?.lastGood ?? (cached?.snap.status === 'ok' ? cached.snap : null)
    const retryIn = formatResetCountdown(until, now) ?? 'soon'
    const note = `Rate limited — cached data · retry ${retryIn}`

    const displayed: AccountUsageSnapshot = lastGood
      ? {
          ...refreshResetLabels(lastGood, now),
          label: slot.label,
          extraInfo: lastGood.extraInfo ? `${lastGood.extraInfo} · ${note}` : note,
          error: null,
          rateLimitedUntil: until,
          loginSession: getLoginSession(slot.id)
        }
      : {
          ...fresh,
          rateLimitedUntil: until,
          error: `Rate limited (HTTP 429) — will retry automatically ${retryIn}.`,
          loginSession: getLoginSession(slot.id)
        }

    accountCache.set(slot.id, {
      snap: displayed,
      fetchedAt: now,
      lastGood,
      rateLimitedUntil: until,
      consecutive429s: next429s
    })
    saveDiskCache(paths)
    return displayed
  }

  const lastGood =
    fresh.status === 'ok'
      ? fresh
      : fresh.status === 'signed_out'
        ? null
        : cached?.lastGood ?? null

  accountCache.set(slot.id, {
    snap: fresh,
    fetchedAt: now,
    lastGood,
    rateLimitedUntil: null,
    consecutive429s: 0
  })
  saveDiskCache(paths)

  return {
    ...fresh,
    loginSession: getLoginSession(slot.id)
  }
}

function shortLabelForStatus(acc: AccountUsageSnapshot): string {
  const cleaned = acc.label.trim()
  if (cleaned) {
    const first = cleaned.split(/\s+/)[0]
    if (first && first.length <= 7) return first
    return cleaned.slice(0, 6)
  }
  return acc.provider === 'claude'
    ? 'C'
    : acc.provider === 'codex'
      ? 'X'
      : acc.provider === 'copilot'
        ? 'GH'
        : 'G'
}

export function computeStatusBar(accounts: readonly AccountUsageSnapshot[]): {
  text: string
  tone: StatusTone
} {
  const signedIn = accounts.filter((a) => a.status === 'ok' && a.buckets.length > 0)
  if (signedIn.length === 0) {
    const needsReauth = accounts.some((a) => a.status === 'needs_reauth')
    return needsReauth
      ? { text: 'Usage: Re-auth needed', tone: 'warning' }
      : { text: accounts.length === 0 ? 'Usage: Add account' : 'Usage: Sign in', tone: 'neutral' }
  }

  let maxUsed = 0
  const parts: string[] = []

  for (const acc of signedIn) {
    const prefix = shortLabelForStatus(acc)
    const b5h = acc.buckets.find((b) => b.window === '5h')
    const bWk = acc.buckets.find((b) => b.window === 'weekly')
    const bMo = acc.buckets.find((b) => b.window === 'monthly')
    for (const b of acc.buckets) {
      if (b.usedPercent > maxUsed) maxUsed = b.usedPercent
    }

    if (b5h && bWk) {
      parts.push(`${prefix} ${b5h.usedPercent}/${bWk.usedPercent}%`)
    } else if (bWk) {
      parts.push(`${prefix} ${bWk.usedPercent}%`)
    } else if (bMo) {
      parts.push(`${prefix} ${bMo.usedPercent}%`)
    } else if (b5h) {
      parts.push(`${prefix} ${b5h.usedPercent}%`)
    }
  }

  const tone: StatusTone =
    maxUsed >= 90 ? 'danger' : maxUsed >= 75 ? 'warning' : 'success'

  return {
    text: parts.length > 0 ? `Usage: ${parts.join(' · ')}` : 'Usage: Ready',
    tone
  }
}

export async function buildUsageSnapshot(
  paths: UsagePaths,
  options?: { forceRefresh?: boolean; refreshAccountId?: string }
): Promise<UsageMonitorSnapshot> {
  const slots = loadAccountSlots(paths)
  const accounts = await Promise.all(
    slots.map((slot) =>
      fetchSingleAccount(
        paths,
        slot,
        Boolean(options?.forceRefresh || options?.refreshAccountId === slot.id)
      )
    )
  )

  const status = computeStatusBar(accounts)
  return {
    collectedAt: Date.now(),
    statusText: status.text,
    statusTone: status.tone,
    accounts,
    cliStatus: {
      claude: Boolean(resolveCliBinary('claude')),
      codex: Boolean(resolveCliBinary('codex')),
      agy: Boolean(resolveCliBinary('agy')),
      gh: Boolean(resolveCliBinary('gh'))
    }
  }
}
