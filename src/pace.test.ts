import assert from 'node:assert/strict'
import { it } from 'node:test'
import { formatDuration, splitTimeLeft, weeklyPace } from './pace'
import { statusBar } from './status-bar'
import type { AccountUsageSnapshot } from './types'

const HOUR = 3_600_000
const NOW = new Date(2026, 11, 24, 12).getTime()
const pace = (usedPercent: number, hoursLeft: number) =>
  weeklyPace({ usedPercent, resetsAt: NOW + hoursLeft * HOUR }, NOW)

it('compares what is used with how much of the week is over', () => {
  assert.equal(pace(50, 84).elapsedPercent, 50)
  assert.deepEqual(
    [39, 41, 55, 56, 60, 61, 100].map((used) => pace(used, 84).state),
    ['spare', 'on-track', 'on-track', 'ahead', 'ahead', 'fast', 'limit']
  )
})

it('says on hover when the limit runs out', () => {
  // 80% in 84 hours: the rest is gone in 21 hours.
  assert.equal(
    pace(80, 84).detail,
    '50% of the week is over. At this pace it runs out tomorrow 09:00.'
  )
  assert.equal(pace(50, 84).detail, '50% of the week is over.')
})

it('stays calm without a usable reset time and right after a reset', () => {
  assert.equal(weeklyPace({ usedPercent: 0, resetsAt: null }, NOW).title, 'Not used yet')
  assert.equal(weeklyPace({ usedPercent: 40, resetsAt: null }, NOW).state, 'unknown')
  assert.equal(pace(90, -1).title, 'Just reset')
  assert.equal(pace(0, 168).state, 'on-track')
  assert.equal(pace(4, 168).state, 'on-track')
  assert.equal(pace(8, 168).state, 'ahead')
})

it('writes durations with at most two units', () => {
  assert.deepEqual(
    [0, 5, 60, 126, 1440, 1500, 1445].map((minutes) => formatDuration(minutes * 60_000)),
    ['1m', '5m', '1h', '2h\u00a06m', '1d', '1d\u00a01h', '1d']
  )
})

it('spells out the large unit of the time left and keeps the rest', () => {
  assert.deepEqual(
    [0, 0.75, 1, 3.25, 17.75, 24, 87, 168].map((hours) => {
      const { main, rest } = splitTimeLeft(hours * HOUR)
      return `${main}|${rest}`
    }),
    [
      '1 minute|',
      '45 minutes|',
      '1 hour|',
      '3 hours|15m',
      '17 hours|45m',
      '1 day|',
      '3 days|15h',
      '7 days|'
    ]
  )
})

it('puts only weekly limits in the status bar', () => {
  const account = (
    provider: AccountUsageSnapshot['provider'],
    label: string,
    weekly: number | null
  ) => {
    const bucket = { id: 'x', label: 'x', remainingPercent: 0, resetLabel: null }
    return {
      provider,
      label,
      status: 'ok',
      buckets: [
        { ...bucket, window: '5h', usedPercent: 99, resetsAt: NOW + HOUR },
        ...(weekly === null
          ? []
          : [{ ...bucket, window: 'weekly', usedPercent: weekly, resetsAt: NOW + 84 * HOUR }])
      ]
    } as unknown as AccountUsageSnapshot
  }
  const calm = [account('codex', 'Work', 50), account('copilot', 'Work', null)]
  assert.deepEqual(
    [statusBar(calm, NOW).text, statusBar(calm, NOW).tone],
    ['Codex 50%', 'success']
  )
  const two = [...calm, account('claude', 'Work', 58), account('claude', 'Home', 20)]
  assert.equal(
    statusBar(two, NOW).text,
    'Codex 50% · Claude Work 58% · Claude Home 20%'
  )
  assert.equal(
    statusBar(two, NOW).tooltip,
    'Codex 50%: On track\nClaude Work 58%: A little fast\nClaude Home 20%: Room to spare'
  )
  assert.equal(statusBar(two, NOW).tone, 'warning')
  assert.equal(statusBar([], NOW).text, 'Usage: Add account')
  const many = statusBar(Array.from({ length: 20 }, () => account('claude', 'Work', 50)), NOW)
  assert.deepEqual([many.text.length, many.tooltip.length], [64, 256])
})
