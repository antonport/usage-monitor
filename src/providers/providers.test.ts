import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extractClaudeCliJsonResult, parseClaudeCliUsageText, parseClaudeUsagePayload } from './claude'
import { parseCodexRateLimits } from './codex'
import {
  parseCopilotJsonCredentials,
  parseCopilotUserPayload,
  parseGhHostsYamlToken
} from './copilot'
import { parseAgyUsageJson } from './gemini'
import { parseSiProviderData } from './si-resets'

describe('usage providers parsers', () => {
  it('parses Claude OAuth usage payload with 5h, weekly, scoped limits, and extra spend', () => {
    const now = Date.parse('2026-12-04T17:00:00Z')
    const parsed = parseClaudeUsagePayload(
      {
        five_hour: { utilization: 29.0, resets_at: '2026-12-04T18:00:00Z' },
        seven_day: { utilization: 91.0, resets_at: '2026-12-08T08:00:00Z' },
        limits: [
          {
            kind: 'weekly_scoped',
            percent: 42,
            resets_at: '2026-12-08T08:00:00Z',
            scope: { model: { display_name: 'Opus' } }
          },
          {
            kind: 'weekly_scoped',
            percent: 0,
            resets_at: '2026-12-08T08:00:00Z',
            scope: { model: { display_name: 'Fable' } }
          }
        ],
        extra_usage: { is_enabled: true, used_credits: 12.5, monthly_limit: 50, currency: 'EUR' }
      },
      now
    )
    assert.equal(parsed.buckets.length, 3)
    assert.equal(parsed.buckets[0].usedPercent, 29)
    assert.equal(parsed.buckets[0].resetLabel, 'in 1h')
    assert.equal(parsed.buckets[1].usedPercent, 91)
    assert.equal(parsed.buckets[2].label, 'Weekly (Opus)')
    assert.equal(parsed.extraInfo, 'Extra usage: 12.50 / 50.00 EUR')
  })

  it('parses claude -p /usage text output with UTC reset timestamps', () => {
    const now = Date.parse('2026-12-05T19:30:00Z')
    const parsed = parseClaudeCliUsageText(
      [
        'You are currently using your subscription to power your Claude Code usage',
        '',
        'Current session: 4% used · resets Dec 5, 8:10pm (UTC)',
        'Current week (all models): 98% used · resets Dec 8, 7:59am (UTC)',
        'Current week (Fable): 0% used · resets Dec 8, 8am (UTC)'
      ].join('\n'),
      now
    )
    assert.equal(parsed.buckets.length, 2)
    assert.equal(parsed.buckets[0].label, '5-Hour Session')
    assert.equal(parsed.buckets[0].usedPercent, 4)
    assert.equal(parsed.buckets[0].resetLabel, 'in 40m')
    assert.equal(parsed.buckets[1].label, '7-Day Weekly')
    assert.equal(parsed.buckets[1].usedPercent, 98)
  })

  it('parses claude -p /usage lines with intermediate elapsed segments (day X of 7 / Xh Ym of 5h)', () => {
    const now = Date.parse('2026-12-13T01:30:00Z')
    const parsed = parseClaudeCliUsageText(
      [
        'You are currently using your subscription to power your Claude Code usage',
        '',
        'Current session: 65% used · 4h 50m of 5h · resets Dec 13, 1:40am (UTC)',
        'Current week (all models): 52% used · day 3 of 7 · resets Dec 17, 10pm (UTC)',
        'Current week (Fable): 25% used · resets Dec 17, 10pm (UTC)'
      ].join('\n'),
      now
    )
    assert.equal(parsed.buckets.length, 3)
    assert.equal(parsed.buckets[0]!.id, 'claude-5h')
    assert.equal(parsed.buckets[0]!.usedPercent, 65)
    assert.equal(parsed.buckets[0]!.resetLabel, 'in 10m')
    assert.equal(parsed.buckets[1]!.id, 'claude-weekly')
    assert.equal(parsed.buckets[1]!.label, '7-Day Weekly')
    assert.equal(parsed.buckets[1]!.usedPercent, 52)
    assert.equal(parsed.buckets[1]!.resetsAt, Date.parse('2026-12-17T22:00:00Z'))
    assert.equal(parsed.buckets[2]!.id, 'claude-weekly-fable')
    assert.equal(parsed.buckets[2]!.usedPercent, 25)
  })

  it('reads every way claude -p /usage prints the reset time', () => {
    const cases: Array<[now: string, text: string, expected: string | null]> = [
      // The year is only printed when the reset is not in the current one.
      ['2026-12-31T02:15:00Z', 'Jan 5, 2027, 8am (UTC)', '2027-01-05T08:00:00Z'],
      ['2026-12-31T02:15:00Z', 'Jan 5, 2027 at 9am (Europe/Berlin)', '2027-01-05T08:00:00Z'],
      ['2026-12-31T02:15:00Z', 'Dec 31 at 5:30am (Europe/Berlin)', '2026-12-31T04:30:00Z'],
      ['2026-12-31T02:15:00Z', 'Jan 5, 8am (UTC)', '2027-01-05T08:00:00Z'],
      ['2027-01-01T00:05:00Z', 'Dec 31, 11:59pm (UTC)', '2026-12-31T23:59:00Z'],
      ['2026-07-01T00:00:00Z', 'Jul 3 at 12am (America/New_York)', '2026-07-03T04:00:00Z'],
      // Clocks go forward in Berlin on Mar 29, 2026 at 1:00 UTC.
      ['2026-03-27T00:00:00Z', 'Mar 29 at 1:30am (Europe/Berlin)', '2026-03-29T00:30:00Z'],
      ['2026-03-27T00:00:00Z', 'Mar 29 at 3:30am (Europe/Berlin)', '2026-03-29T01:30:00Z'],
      ['2026-12-31T02:15:00Z', 'Jan 5, 2027, 8am (Nowhere/City)', null],
      ['2026-12-31T02:15:00Z', 'Foo 5, 8am (UTC)', null]
    ]
    for (const [now, text, expected] of cases) {
      const { buckets } = parseClaudeCliUsageText(
        `Current week (all models): 10% used · day 2 of 7 · resets ${text}`,
        Date.parse(now)
      )
      assert.equal(buckets[0]!.usedPercent, 10, text)
      assert.equal(buckets[0]!.resetsAt, expected && Date.parse(expected), text)
      if (!expected) assert.equal(buckets[0]!.resetLabel, text)
    }
  })

  it('extracts nested JSON envelope from claude -p --output-format json /usage', () => {
    const stdout =
      '{"is_error":false,"usage":{"output_tokens_details":{"thinking_tokens":0}},"subagent_stats":{"spawned":0},"result":"Current session: 0% used\\nCurrent week (all models): 98% used · resets Dec 8, 7:59am (UTC)"}'
    const extracted = extractClaudeCliJsonResult(stdout)
    assert.ok(extracted)
    assert.equal(extracted.is_error, false)
    assert.match(extracted.result ?? '', /98% used/)
  })

  it('parses Codex app-server rateLimits with primary window, credits, and reset credits', () => {
    const now = 1_796_400_000_000
    const parsed = parseCodexRateLimits(
      {
        rateLimits: {
          planType: 'pro',
          primary: { usedPercent: 94, windowDurationMins: 10080, resetsAt: 1_796_887_704 },
          secondary: null,
          credits: { hasCredits: true, balance: '2491.5037' }
        },
        rateLimitResetCredits: { availableCount: 1 }
      },
      now
    )
    assert.equal(parsed.planType, 'pro')
    assert.equal(parsed.buckets.length, 1)
    assert.equal(parsed.buckets[0].label, '7-Day Weekly')
    assert.equal(parsed.buckets[0].usedPercent, 94)
    assert.equal(parsed.buckets[0].remainingPercent, 6)
    assert.equal(parsed.extraInfo, 'Credits: 2492 · 1 full reset credit')
  })

  it('parses agy usage --json groups for Gemini and Claude/GPT models', () => {
    const now = Date.parse('2026-12-04T16:53:00Z')
    const buckets = parseAgyUsageJson(
      {
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini Models',
                buckets: [
                  {
                    id: 'gemini-weekly',
                    window: 'weekly',
                    remaining_fraction: 0.661,
                    reset_time: '2026-12-10T11:58:51Z'
                  },
                  {
                    id: 'gemini-5h',
                    window: '5h',
                    remaining_fraction: 0.588,
                    reset_time: '2026-12-04T17:49:24Z'
                  }
                ]
              },
              {
                name: 'Claude and GPT models',
                buckets: [
                  {
                    id: '3p-weekly',
                    window: 'weekly',
                    remaining_fraction: 0.482,
                    reset_time: '2026-12-10T13:19:02Z'
                  },
                  {
                    id: '3p-5h',
                    window: '5h',
                    remaining_fraction: 1,
                    reset_time: '1970-01-01T00:00:00Z'
                  }
                ]
              }
            ]
          }
        }
      },
      now
    )
    assert.equal(buckets.length, 4)
    assert.equal(buckets[0].label, 'Gemini Weekly')
    assert.equal(buckets[0].usedPercent, 34)
    assert.equal(buckets[0].remainingPercent, 66)
    assert.equal(buckets[1].label, 'Gemini 5h')
    assert.equal(buckets[1].usedPercent, 41)
    assert.equal(buckets[2].label, 'Claude/GPT Weekly')
    assert.equal(buckets[2].usedPercent, 52)
    assert.equal(buckets[3].usedPercent, 0)
    assert.equal(buckets[3].resetLabel, 'unused')
  })

  it('parses si-resets.com status, forecast, and history payloads', () => {
    const parsed = parseSiProviderData(
      'codex',
      {
        data: {
          latest_reset: {
            id: '123',
            reset_type: 'full',
            scope: 'all',
            announced_at: '2026-12-03T07:47:17.000Z',
            usable_until: null,
            text: 'Reset is done',
            source: { author: 'thsottiaux', url: 'https://x.com/thsottiaux/status/123' }
          },
          forecast: { days: 6, claim: 0.8, by: '2026-12-11T09:09:12.326Z' },
          stats: { total: 77, days_since_last: 2, avg_interval_days: 5.8, longest_wait_days: 67.7 }
        }
      },
      {
        data: [
          {
            id: '123',
            reset_type: 'full',
            scope: 'all',
            announced_at: '2026-12-03T07:47:17.000Z',
            text: 'Reset is done',
            source: { author: 'thsottiaux', url: 'https://x.com/thsottiaux/status/123' }
          }
        ]
      }
    )
    assert.equal(parsed.provider, 'codex')
    assert.equal(parsed.totalResets, 77)
    assert.equal(parsed.daysSinceLast, 2)
    assert.equal(parsed.avgIntervalDays, 5.8)
    assert.equal(parsed.forecast?.days, 6)
    assert.equal(parsed.forecast?.claim, 0.8)
    assert.equal(parsed.history.length, 1)
    assert.equal(parsed.history[0]?.sourceUrl, 'https://x.com/thsottiaux/status/123')
  })

  it('parses GitHub Copilot Pro/Business premium quota snapshots with overage and unlimited chat/completions', () => {
    const now = Date.parse('2026-12-13T00:00:00.000Z')
    const parsed = parseCopilotUserPayload(
      {
        login: 'antonport',
        copilot_plan: 'business',
        access_type_sku: 'copilot_for_business',
        organization_login_list: ['CONA-app'],
        quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
        quota_snapshots: {
          chat: { unlimited: true, percent_remaining: 100, entitlement: 0, remaining: 0 },
          completions: { unlimited: true, percent_remaining: 100, entitlement: 0, remaining: 0 },
          premium_interactions: {
            unlimited: false,
            has_quota: true,
            entitlement: 300,
            remaining: 75,
            percent_remaining: 25,
            overage_count: 5
          }
        }
      },
      now
    )
    assert.equal(parsed.login, 'antonport')
    assert.equal(parsed.orgName, 'CONA-app')
    assert.equal(parsed.planType, 'Business')
    assert.equal(parsed.buckets.length, 1)
    assert.equal(parsed.buckets[0]!.id, 'copilot-premium')
    assert.equal(parsed.buckets[0]!.label, 'Premium')
    assert.equal(parsed.buckets[0]!.window, 'monthly')
    assert.equal(parsed.buckets[0]!.usedPercent, 75)
    assert.equal(parsed.buckets[0]!.remainingPercent, 25)
    assert.equal(parsed.buckets[0]!.resetsAt, Date.parse('2027-01-01T00:00:00.000Z'))
    assert.match(parsed.extraInfo ?? '', /Premium: 75\/300 left/)
    assert.match(parsed.extraInfo ?? '', /\+5 premium overage/)
    assert.match(parsed.extraInfo ?? '', /Chat & Completions unlimited/)
  })

  it('parses GitHub Copilot Free plan without turning 0-entitlement premium_interactions into a fake 100% gauge', () => {
    const now = Date.parse('2026-12-13T00:00:00.000Z')
    const parsed = parseCopilotUserPayload(
      {
        login: 'antonport',
        access_type_sku: 'free_limited_copilot',
        copilot_plan: 'individual',
        quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
        quota_snapshots: {
          chat: {
            unlimited: false,
            has_quota: true,
            entitlement: 200,
            remaining: 150,
            percent_remaining: 75.0
          },
          completions: {
            unlimited: false,
            has_quota: true,
            entitlement: 2000,
            remaining: 1800,
            percent_remaining: 90.0
          },
          premium_interactions: {
            unlimited: false,
            has_quota: false,
            entitlement: 0,
            remaining: 0,
            percent_remaining: 0.0
          }
        }
      },
      now
    )
    assert.equal(parsed.planType, 'Free')
    assert.equal(parsed.buckets.length, 2)
    assert.equal(parsed.buckets[0]!.label, 'Chat')
    assert.equal(parsed.buckets[0]!.usedPercent, 25)
    assert.equal(parsed.buckets[1]!.label, 'Completions')
    assert.equal(parsed.buckets[1]!.usedPercent, 10)
    assert.equal(parsed.extraInfo, 'Chat: 150/200 left · Completions: 1800/2000 left')
  })

  it('parses gh hosts.yml and github-copilot apps.json credentials cleanly', () => {
    const yaml = [
      'github.com:',
      '    users:',
      '        antonport:',
      '            oauth_token: gho_nested123',
      '    git_protocol: https',
      '    oauth_token: gho_top456',
      '    user: antonport'
    ].join('\n')
    const fromYaml = parseGhHostsYamlToken(yaml)
    assert.equal(fromYaml.token, 'gho_top456')
    assert.equal(fromYaml.login, 'antonport')

    const appsJson = JSON.stringify({
      'github.com:Iv1.b507a08c87ecfe98': {
        user: 'antonport',
        oauth_token: 'ghu_copilot789'
      }
    })
    const fromApps = parseCopilotJsonCredentials(appsJson)
    assert.equal(fromApps?.token, 'ghu_copilot789')
    assert.equal(fromApps?.login, 'antonport')
  })
})
