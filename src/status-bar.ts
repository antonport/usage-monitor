import { mainWeekly, TONES, weeklyPace } from './pace'
import type { AccountUsageSnapshot, ProviderKind, StatusTone } from './types'

const PROVIDER_NAMES: Record<ProviderKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  copilot: 'Copilot'
}
const WORST_FIRST: StatusTone[] = ['danger', 'warning', 'success']

/** Orca refuses a longer text or tooltip. */
const MAX_TEXT = 64
const MAX_TOOLTIP = 256

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

export type StatusBar = { text: string; tone: StatusTone; tooltip: string }

/** Only the weekly limits. The color is that of the account that is furthest off track. */
export function statusBar(
  accounts: readonly AccountUsageSnapshot[],
  now = Date.now()
): StatusBar {
  const nameOf = ({ provider, label }: AccountUsageSnapshot): string => {
    const shared = accounts.filter((other) => other.provider === provider).length > 1
    return shared ? `${PROVIDER_NAMES[provider]} ${label}` : PROVIDER_NAMES[provider]
  }
  const weekly = accounts.flatMap((account) => {
    const limit = account.status === 'ok' ? mainWeekly(account.buckets) : null
    return limit
      ? [{ name: nameOf(account), used: limit.usedPercent, pace: weeklyPace(limit, now) }]
      : []
  })
  const lines = [
    ...weekly.map(
      ({ name, used, pace }) => `${name} ${used}%: ${pace.title}`
    ),
    ...accounts
      .filter(({ status }) => status !== 'ok')
      .map((account) => `${nameOf(account)}: Needs attention`)
  ]
  const tooltip = clip(lines.join('\n') || 'Usage', MAX_TOOLTIP)
  if (weekly.length === 0) {
    if (accounts.some(({ status }) => status === 'needs_reauth')) {
      return { text: 'Usage: Sign in again', tone: 'warning', tooltip }
    }
    const text = accounts.length === 0 ? 'Usage: Add account' : 'Usage: No weekly limits'
    return { text, tone: 'neutral', tooltip }
  }
  const tones = weekly.map(({ pace }) => TONES[pace.state])
  return {
    text: clip(weekly.map(({ name, used }) => `${name} ${used}%`).join(' · '), MAX_TEXT),
    tone: WORST_FIRST.find((tone) => tones.includes(tone)) ?? 'neutral',
    tooltip
  }
}
