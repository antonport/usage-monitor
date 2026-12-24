import assert from 'node:assert/strict'
import { it } from 'node:test'
import { formatDuration, weeklyPace } from './pace'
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

it('says when it runs out and what still fits', () => {
  // 80% in 84 hours: the rest is gone in 21 hours, 63 before the reset.
  assert.match(
    pace(80, 84).advice,
    /^At this pace it runs out tomorrow 09:00, 2d\u00a015h too early\. To last until the reset, use at most 5% a day\.$/
  )
  assert.equal(pace(98, 84).advice.endsWith('use less than 1% a day.'), true)
  assert.equal(pace(50, 84).advice, 'Up to 14% a day lasts until the reset.')
  assert.equal(pace(30, 84).advice, 'You can use up to 20% a day until the reset.')
  assert.equal(pace(70, 8).advice, 'Use it up: the last 30% expires in 8h.')
  assert.equal(pace(94, 8).advice, 'The last 6% has to last 8h.')
  assert.match(pace(100, 18).advice, /^Works again tomorrow 06:00, in 18h\.$/)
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
