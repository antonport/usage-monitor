import {
  loadAccountSlots,
  profileDirForAccount,
  resolveCliBinary,
  type UsagePaths
} from './config-store'
import { getLoginSession } from './login-manager'
import { fetchClaudeAccountUsage } from './providers/claude'
import { fetchCodexAccountUsage } from './providers/codex'
import { fetchGeminiAccountUsage } from './providers/gemini'
import type {
  AccountSlotConfig,
  AccountUsageSnapshot,
  StatusTone,
  UsageMonitorSnapshot
} from './types'

const CACHE_TTL_MS = 45_000
const accountCache = new Map<string, { snap: AccountUsageSnapshot; fetchedAt: number }>()

export function invalidateAccountCache(accountId?: string): void {
  if (accountId) accountCache.delete(accountId)
  else accountCache.clear()
}

async function fetchSingleAccount(
  paths: UsagePaths,
  slot: AccountSlotConfig,
  forceRefresh: boolean
): Promise<AccountUsageSnapshot> {
  const cached = accountCache.get(slot.id)
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return {
      ...cached.snap,
      label: slot.label,
      loginSession: getLoginSession(slot.id)
    }
  }

  const profileDir = profileDirForAccount(paths, slot.id)
  let snap: AccountUsageSnapshot
  if (slot.provider === 'claude') {
    snap = await fetchClaudeAccountUsage(slot, profileDir)
  } else if (slot.provider === 'codex') {
    snap = await fetchCodexAccountUsage(slot, profileDir)
  } else {
    snap = await fetchGeminiAccountUsage(slot, profileDir)
  }

  accountCache.set(slot.id, { snap, fetchedAt: Date.now() })
  return {
    ...snap,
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
  return acc.provider === 'claude' ? 'C' : acc.provider === 'codex' ? 'X' : 'G'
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
    for (const b of acc.buckets) {
      if (b.usedPercent > maxUsed) maxUsed = b.usedPercent
    }

    if (b5h && bWk) {
      parts.push(`${prefix} ${b5h.usedPercent}/${bWk.usedPercent}%`)
    } else if (bWk) {
      parts.push(`${prefix} ${bWk.usedPercent}%`)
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
      agy: Boolean(resolveCliBinary('agy'))
    }
  }
}
