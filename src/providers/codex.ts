import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveCliBinary } from '../config-store'
import type { AccountSlotConfig, AccountUsageSnapshot, UsageBucket } from '../types'
import { formatResetCountdown } from './claude'

type CodexRateWindow = {
  usedPercent?: number | null
  windowDurationMins?: number | null
  resetsAt?: number | null
}

type CodexRateLimitsResult = {
  rateLimits?: {
    primary?: CodexRateWindow | null
    secondary?: CodexRateWindow | null
    credits?: { hasCredits?: boolean; unlimited?: boolean; balance?: string | null } | null
    planType?: string | null
  } | null
  rateLimitResetCredits?: { availableCount?: number | null } | null
}

type CodexAccountReadResult = {
  account?: {
    type?: string
    email?: string | null
    planType?: string | null
    workspaceName?: string | null
  } | null
  requiresOpenaiAuth?: boolean
}

function windowKind(mins: number | null | undefined): UsageBucket['window'] {
  if (!mins) return 'other'
  if (mins <= 360) return '5h'
  if (mins <= 10_080) return 'weekly'
  return 'monthly'
}

function windowLabel(mins: number | null | undefined, fallback: string): string {
  if (!mins) return fallback
  if (mins === 300) return '5-Hour Session'
  if (mins === 10_080) return '7-Day Weekly'
  if (mins < 60) return `${mins}m Window`
  if (mins < 1440) return `${Math.round(mins / 60)}-Hour Window`
  return `${Math.round(mins / 1440)}-Day Window`
}

export function parseCodexRateLimits(
  payload: CodexRateLimitsResult,
  now = Date.now()
): { buckets: UsageBucket[]; extraInfo: string | null; planType: string | null } {
  const rl = payload.rateLimits
  const buckets: UsageBucket[] = []

  const addWindow = (id: string, w: CodexRateWindow | null | undefined, fallbackLabel: string) => {
    if (!w || typeof w.usedPercent !== 'number') return
    const used = Math.max(0, Math.min(100, Math.round(w.usedPercent)))
    const resetsAt =
      typeof w.resetsAt === 'number' && w.resetsAt > 0
        ? w.resetsAt > 1e12
          ? w.resetsAt
          : w.resetsAt * 1000
        : null
    buckets.push({
      id,
      label: windowLabel(w.windowDurationMins, fallbackLabel),
      group: null,
      window: windowKind(w.windowDurationMins),
      usedPercent: used,
      remainingPercent: 100 - used,
      resetsAt,
      resetLabel: formatResetCountdown(resetsAt, now)
    })
  }

  addWindow('codex-secondary', rl?.secondary, 'Session Limit')
  addWindow('codex-primary', rl?.primary, 'Primary Limit')

  const extras: string[] = []
  if (rl?.credits?.hasCredits && rl.credits.balance) {
    const bal = Number(rl.credits.balance)
    if (Number.isFinite(bal)) {
      extras.push(`Credits: ${bal.toFixed(0)}`)
    }
  }
  const resets = payload.rateLimitResetCredits?.availableCount ?? 0
  if (resets > 0) {
    extras.push(`${resets} full reset credit${resets === 1 ? '' : 's'}`)
  }

  return {
    buckets,
    extraInfo: extras.length > 0 ? extras.join(' · ') : null,
    planType: rl?.planType ?? null
  }
}

async function queryCodexAppServer(
  codexBin: string,
  profileDir: string
): Promise<{
  account: CodexAccountReadResult | null
  rateLimits: CodexRateLimitsResult | null
  error: string | null
}> {
  return new Promise((resolve) => {
    const child = spawn(codexBin, ['app-server'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CODEX_HOME: profileDir }
    })

    let buf = ''
    let stderr = ''
    let account: CodexAccountReadResult | null = null
    let rateLimits: CodexRateLimitsResult | null = null
    let gotAccount = false
    let gotLimits = false
    let settled = false

    const finish = (error: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill()
      } catch {
        // ignore
      }
      resolve({ account, rateLimits, error })
    }

    const timer = setTimeout(() => {
      finish('Timed out querying `codex app-server`.')
    }, 15_000)

    child.stderr.on('data', (d) => {
      stderr += d.toString()
    })

    child.on('error', (err) => finish(err.message))
    child.on('exit', () => {
      if (!settled) {
        finish(stderr.trim().slice(0, 200) || 'codex app-server exited before responding.')
      }
    })

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString()
      const parts = buf.split('\n')
      buf = parts.pop() ?? ''
      for (const rawLine of parts) {
        const line = rawLine.trim()
        if (!line) continue
        try {
          const msg = JSON.parse(line) as {
            id?: number
            result?: unknown
            error?: { message?: string }
          }
          if (msg.id === 1) {
            child.stdin.write(
              JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/read', params: { refreshToken: false } }) + '\n'
            )
            child.stdin.write(
              JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'account/rateLimits/read', params: {} }) + '\n'
            )
          } else if (msg.id === 2) {
            gotAccount = true
            if (msg.result) account = msg.result as CodexAccountReadResult
          } else if (msg.id === 3) {
            gotLimits = true
            if (msg.result) rateLimits = msg.result as CodexRateLimitsResult
            else if (msg.error?.message) {
              finish(msg.error.message)
              return
            }
          }
          if (gotAccount && gotLimits) {
            finish(null)
            return
          }
        } catch {
          // ignore non-JSON log lines
        }
      }
    })

    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'usage-monitor', version: '0.1.0' } }
      }) + '\n'
    )
  })
}

export async function fetchCodexAccountUsage(
  slot: AccountSlotConfig,
  profileDir: string
): Promise<AccountUsageSnapshot> {
  const codexBin = resolveCliBinary('codex')
  const base: Omit<AccountUsageSnapshot, 'status' | 'buckets' | 'error'> = {
    id: slot.id,
    provider: 'codex',
    label: slot.label,
    profileDir,
    email: null,
    orgName: null,
    planType: null,
    extraInfo: null,
    updatedAt: Date.now(),
    loginSession: null
  }

  if (!codexBin) {
    return {
      ...base,
      status: 'cli_missing',
      buckets: [],
      error: 'Codex CLI (`codex`) not found on this host.'
    }
  }

  if (!existsSync(join(profileDir, 'auth.json'))) {
    return {
      ...base,
      status: 'signed_out',
      buckets: [],
      error: null
    }
  }

  const res = await queryCodexAppServer(codexBin, profileDir)
  base.email = res.account?.account?.email ?? null
  base.orgName = res.account?.account?.workspaceName ?? null
  base.planType = res.account?.account?.planType ?? null

  if (res.error && !res.rateLimits) {
    const authErr = /auth|login|unauthorized|401|sign in/i.test(res.error)
    return {
      ...base,
      status: authErr ? 'needs_reauth' : 'error',
      buckets: [],
      error: res.error
    }
  }

  if (!res.rateLimits) {
    return {
      ...base,
      status: 'signed_out',
      buckets: [],
      error: null
    }
  }

  const parsed = parseCodexRateLimits(res.rateLimits)
  return {
    ...base,
    planType: base.planType ?? parsed.planType,
    extraInfo: parsed.extraInfo,
    status: 'ok',
    buckets: parsed.buckets,
    error: null
  }
}
