import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { resolveCliBinary } from '../config-store'
import type { AccountSlotConfig, AccountUsageSnapshot, UsageBucket } from '../types'
import { formatResetCountdown } from './claude'

const execFileAsync = promisify(execFile)

type AgyBucket = {
  id?: string
  name?: string
  window?: string
  remaining_fraction?: number
  reset_time?: string
}

type AgyUsagePayload = {
  status?: string
  response?: string
  command?: {
    name?: string
    data?: {
      groups?: Array<{
        name?: string
        description?: string
        buckets?: AgyBucket[]
      }>
    }
  }
}

export function parseAgyUsageJson(payload: AgyUsagePayload, now = Date.now()): UsageBucket[] {
  const groups = payload.command?.data?.groups ?? []
  const buckets: UsageBucket[] = []

  for (const group of groups) {
    const groupName = group.name?.trim() || 'Antigravity'
    const shortGroup = groupName.toLowerCase().includes('gemini')
      ? 'Gemini'
      : groupName.toLowerCase().includes('claude')
        ? 'Claude/GPT'
        : groupName

    for (const b of group.buckets ?? []) {
      const remFrac =
        typeof b.remaining_fraction === 'number' && Number.isFinite(b.remaining_fraction)
          ? Math.max(0, Math.min(1, b.remaining_fraction))
          : null
      if (remFrac === null) continue
      const remainingPercent = Math.round(remFrac * 100)
      const usedPercent = 100 - remainingPercent
      const win: UsageBucket['window'] =
        b.window === '5h' ? '5h' : b.window === 'weekly' ? 'weekly' : 'other'

      let resetsAt: number | null = null
      let resetLabel: string | null = null
      if (b.reset_time) {
        const ms = Date.parse(b.reset_time)
        // agy returns 1970-01-01T00:00:00Z when a 5h bucket is at 100% remaining (unused)
        if (Number.isFinite(ms) && ms > 86_400_000) {
          resetsAt = ms
          resetLabel = formatResetCountdown(ms, now)
        } else if (usedPercent === 0) {
          resetLabel = 'unused'
        }
      }

      const winLabel = win === '5h' ? '5h' : win === 'weekly' ? 'Weekly' : b.name || 'Quota'
      buckets.push({
        id: b.id || `${shortGroup.toLowerCase()}-${win}`,
        label: `${shortGroup} ${winLabel}`,
        group: groupName,
        window: win,
        usedPercent,
        remainingPercent,
        resetsAt,
        resetLabel
      })
    }
  }

  return buckets
}

function readAgyEmailHint(profileDir: string): string | null {
  const statePath = join(profileDir, '.gemini', 'antigravity-cli', 'jetski_state.pbtxt')
  if (!existsSync(statePath)) return null
  try {
    const text = readFileSync(statePath, 'utf8')
    const match = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(text)
    return match ? match[1] : null
  } catch {
    return null
  }
}

export async function fetchGeminiAccountUsage(
  slot: AccountSlotConfig,
  profileDir: string
): Promise<AccountUsageSnapshot> {
  const agyBin = resolveCliBinary('agy')
  const base: Omit<AccountUsageSnapshot, 'status' | 'buckets' | 'error'> = {
    id: slot.id,
    provider: 'gemini',
    label: slot.label,
    profileDir,
    email: readAgyEmailHint(profileDir),
    orgName: 'Antigravity',
    planType: null,
    extraInfo: null,
    updatedAt: Date.now(),
    loginSession: null
  }

  if (!agyBin) {
    return {
      ...base,
      status: 'cli_missing',
      buckets: [],
      error: 'Antigravity CLI (`agy`) not found on this host.'
    }
  }

  const tokenFile = join(profileDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  if (!existsSync(tokenFile)) {
    return {
      ...base,
      status: 'signed_out',
      buckets: [],
      error: null
    }
  }

  try {
    const { stdout, stderr } = await execFileAsync(agyBin, ['usage', '--json'], {
      timeout: 25_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        HOME: profileDir
      }
    })
    const raw = stdout.trim()
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end <= start) {
      const msg = (stderr || raw).trim().slice(0, 220)
      const needsLogin = /sign in|not signed in|unauthenticated|expired/i.test(msg)
      return {
        ...base,
        status: needsLogin ? 'needs_reauth' : 'error',
        buckets: [],
        error: msg || 'agy usage did not return JSON.'
      }
    }
    const payload = JSON.parse(raw.slice(start, end + 1)) as AgyUsagePayload
    const buckets = parseAgyUsageJson(payload)
    return {
      ...base,
      status: 'ok',
      buckets,
      error: null
    }
  } catch (err) {
    const execErr = err as { stdout?: string; stderr?: string; message?: string }
    const combined = `${execErr.stderr ?? ''} ${execErr.stdout ?? ''} ${execErr.message ?? ''}`.trim()
    const needsLogin = /sign in|not signed in|unauthenticated|expired|401/i.test(combined)
    return {
      ...base,
      status: needsLogin ? 'needs_reauth' : 'error',
      buckets: [],
      error: combined.slice(0, 240)
    }
  }
}
