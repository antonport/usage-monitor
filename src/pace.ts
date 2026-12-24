import type { StatusTone, UsageBucket } from './types'

// Are we on track for the weekly limit? The panel and the status bar both ask here.

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const WEEK_MS = 7 * DAY_MS

/** Percentage points between what is used and how much of the week is over. */
const AHEAD_POINTS = 5
const FAST_POINTS = 10
const SPARE_POINTS = 10

export type PaceState = 'limit' | 'fast' | 'ahead' | 'on-track' | 'spare' | 'unknown'

export type Pace = {
  state: PaceState
  title: string
  advice: string
  /** How much of the week is over; null when the provider reports no reset time. */
  elapsedPercent: number | null
}

/** The space inside cannot wrap, so "3d 2h" stays on one line. */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const parts = [
    [Math.floor(minutes / 1440), 'd'],
    [Math.floor((minutes % 1440) / 60), 'h'],
    [minutes % 60, 'm']
  ] as const
  const first = parts.findIndex(([value]) => value > 0)
  return parts
    .slice(first, first + 2)
    .filter(([value]) => value > 0)
    .map(([value, unit]) => `${value}${unit}`)
    .join('\u00a0')
}

export function formatMoment(at: number, now: number): string {
  const time = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(at)
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)
  const days = Math.round((midnight(at) - midnight(now)) / DAY_MS)
  if (days === 0) return `today ${time}`
  if (days === 1) return `tomorrow ${time}`
  return `${new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(at)} ${time}`
}

/** The account's main weekly limit; others cover a single model. */
export function mainWeekly(buckets: readonly UsageBucket[]): UsageBucket | null {
  return buckets.find(({ window }) => window === 'weekly') ?? null
}

export function weeklyPace(
  { usedPercent, resetsAt }: Pick<UsageBucket, 'usedPercent' | 'resetsAt'>,
  now = Date.now()
): Pace {
  const used = Math.min(100, Math.max(0, usedPercent))
  if (!resetsAt) {
    const title = used === 0 ? 'Not used yet' : `${Math.round(used)}% used`
    return { state: 'unknown', title, advice: 'No reset time reported yet.', elapsedPercent: null }
  }
  const timeLeft = resetsAt - now
  if (timeLeft <= 0) {
    const advice = 'New numbers come with the next refresh.'
    return { state: 'unknown', title: 'Just reset', advice, elapsedPercent: null }
  }
  const elapsedPercent = Math.min(100, Math.max(0, (1 - timeLeft / WEEK_MS) * 100))
  if (used >= 100) {
    const advice = `Works again ${formatMoment(resetsAt, now)}, in ${formatDuration(timeLeft)}.`
    return { state: 'limit', title: 'Limit reached', advice, elapsedPercent }
  }

  const left = Math.max(1, Math.round(100 - used))
  const lastDay = timeLeft < DAY_MS
  const perDay = Math.floor((100 - used) / (timeLeft / DAY_MS))
  const daily = perDay < 1 ? 'less than 1%' : `${perDay}%`
  const ahead = used - elapsedPercent
  if (ahead > AHEAD_POINTS) {
    const elapsed = Math.max(HOUR_MS, WEEK_MS - timeLeft)
    const runsOutAt = now + (elapsed / used) * (100 - used)
    const early = `At this pace it runs out ${formatMoment(runsOutAt, now)}, ${formatDuration(resetsAt - runsOutAt)} too early.`
    const limit = lastDay
      ? `The last ${left}% has to last ${formatDuration(timeLeft)}.`
      : `To last until the reset, use ${perDay < 1 ? daily : `at most ${daily}`} a day.`
    const fast = ahead > FAST_POINTS
    return {
      state: fast ? 'fast' : 'ahead',
      title: fast ? 'Slow down' : 'A little fast',
      advice: `${early} ${limit}`,
      elapsedPercent
    }
  }
  if (-ahead >= SPARE_POINTS) {
    const advice = lastDay
      ? `Use it up: the last ${left}% expires in ${formatDuration(timeLeft)}.`
      : `You can use up to ${daily} a day until the reset.`
    return { state: 'spare', title: 'Room to spare', advice, elapsedPercent }
  }
  const advice = lastDay
    ? `The last ${left}% has to last ${formatDuration(timeLeft)}.`
    : `${perDay < 1 ? 'Less than 1%' : `Up to ${daily}`} a day lasts until the reset.`
  return { state: 'on-track', title: 'On track', advice, elapsedPercent }
}

export const TONES: Record<PaceState, StatusTone> = {
  limit: 'danger',
  fast: 'danger',
  ahead: 'warning',
  'on-track': 'success',
  spare: 'success',
  unknown: 'neutral'
}
