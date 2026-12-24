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
  /** Shown on hover. */
  detail: string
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

/** One unit, spelled out, so days and hours look different at a glance: "3½ days", "18 hours". */
export function formatRough(ms: number): string {
  const count = (value: number, unit: string) =>
    `${Math.floor(value) || ''}${value % 1 ? '½' : ''} ${unit}${value > 1 ? 's' : ''}`
  if (ms >= DAY_MS) return count(Math.round((ms / DAY_MS) * 2) / 2, 'day')
  if (ms >= HOUR_MS) return count(Math.round(ms / HOUR_MS), 'hour')
  return count(Math.max(1, Math.round(ms / 60_000)), 'minute')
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
  const timeLeft = resetsAt ? resetsAt - now : 0
  if (!resetsAt || timeLeft <= 0) {
    const title = resetsAt ? 'Just reset' : used === 0 ? 'Not used yet' : 'No reset time'
    return { state: 'unknown', title, detail: '', elapsedPercent: null }
  }
  const elapsedPercent = Math.min(100, Math.max(0, (1 - timeLeft / WEEK_MS) * 100))
  const week = `${Math.round(elapsedPercent)}% of the week is over.`
  if (used >= 100) {
    return { state: 'limit', title: 'Limit reached', detail: week, elapsedPercent }
  }

  const ahead = used - elapsedPercent
  if (ahead > AHEAD_POINTS) {
    const elapsed = Math.max(HOUR_MS, WEEK_MS - timeLeft)
    const runsOutAt = now + (elapsed / used) * (100 - used)
    const detail = `${week} At this pace it runs out ${formatMoment(runsOutAt, now)}.`
    return ahead > FAST_POINTS
      ? { state: 'fast', title: 'Slow down', detail, elapsedPercent }
      : { state: 'ahead', title: 'A little fast', detail, elapsedPercent }
  }
  return -ahead >= SPARE_POINTS
    ? { state: 'spare', title: 'Room to spare', detail: week, elapsedPercent }
    : { state: 'on-track', title: 'On track', detail: week, elapsedPercent }
}

export const TONES: Record<PaceState, StatusTone> = {
  limit: 'danger',
  fast: 'danger',
  ahead: 'warning',
  'on-track': 'success',
  spare: 'success',
  unknown: 'neutral'
}
