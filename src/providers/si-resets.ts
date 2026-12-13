import type {
  ProviderKind,
  SiProviderResetSummary,
  SiResetEntry,
  SiResetForecast,
  SiResetsSnapshot
} from '../types'

type TrackedResetProvider = 'claude' | 'codex' | 'gemini'

const TRACKERS: Record<TrackedResetProvider, { name: string; baseUrl: string }> = {
  claude: { name: 'Claude Code Resets', baseUrl: 'https://claude-reset.com' },
  codex: { name: 'Codex Resets', baseUrl: 'https://codex.si-resets.com' },
  gemini: { name: 'Gemini Resets', baseUrl: 'https://gemini-resets.com' }
}

const CACHE_TTL_MS = 15 * 60_000
const FETCH_TIMEOUT_MS = 10_000
const USER_AGENT = 'usage-monitor-orca-plugin/0.1 (+https://github.com/antonport/usage-monitor)'

let cachedSnapshot: SiResetsSnapshot | null = null
let inFlight: Promise<SiResetsSnapshot> | null = null

type RawSiReset = {
  id?: string
  reset_type?: string
  scope?: string | null
  announced_at?: string
  usable_until?: string | null
  text?: string
  source?: { author?: string | null; url?: string | null } | null
}

type RawSiStatusResponse = {
  data?: {
    latest_reset?: RawSiReset | null
    active_watch?: unknown
    scheduled_reset?: unknown
    forecast?: {
      days?: number
      claim?: number
      by?: string | null
    } | null
    stats?: {
      total?: number
      days_since_last?: number | null
      avg_interval_days?: number | null
      longest_wait_days?: number | null
    } | null
  }
}

type RawSiResetsResponse = {
  data?: RawSiReset[]
}

function normalizeEntry(provider: ProviderKind, raw: RawSiReset | null | undefined): SiResetEntry | null {
  if (!raw || !raw.announced_at) return null
  return {
    id: String(raw.id || `${provider}:${raw.announced_at}`),
    provider,
    resetType: String(raw.reset_type || 'full'),
    scope: raw.scope ?? null,
    announcedAt: raw.announced_at,
    usableUntil: raw.usable_until ?? null,
    text: String(raw.text || '').trim(),
    author: raw.source?.author ?? null,
    sourceUrl: raw.source?.url ?? null
  }
}

function summarizeWatchOrSchedule(val: unknown): string | null {
  if (!val) return null
  if (typeof val === 'string') return val.trim() || null
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    const parts = [obj.label, obj.reason, obj.summary, obj.text, obj.date, obj.at, obj.expected_at]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    if (parts.length > 0) return parts.join(' · ')
  }
  return null
}

export function parseSiProviderData(
  provider: TrackedResetProvider,
  statusPayload: RawSiStatusResponse | null,
  resetsPayload: RawSiResetsResponse | null
): SiProviderResetSummary {
  const tracker = TRACKERS[provider]
  const data = statusPayload?.data
  const stats = data?.stats
  const latestReset = normalizeEntry(provider, data?.latest_reset)

  let forecast: SiResetForecast | null = null
  if (
    data?.forecast &&
    typeof data.forecast.days === 'number' &&
    typeof data.forecast.claim === 'number'
  ) {
    forecast = {
      days: data.forecast.days,
      claim: data.forecast.claim,
      by: data.forecast.by ?? null
    }
  }

  const history = (resetsPayload?.data ?? [])
    .map((item) => normalizeEntry(provider, item))
    .filter((e): e is SiResetEntry => e !== null)

  if (history.length === 0 && latestReset) {
    history.push(latestReset)
  }

  return {
    provider,
    trackerName: tracker.name,
    trackerUrl: tracker.baseUrl,
    daysSinceLast: typeof stats?.days_since_last === 'number' ? stats.days_since_last : null,
    avgIntervalDays: typeof stats?.avg_interval_days === 'number' ? stats.avg_interval_days : null,
    longestWaitDays: typeof stats?.longest_wait_days === 'number' ? stats.longest_wait_days : null,
    totalResets: typeof stats?.total === 'number' ? stats.total : history.length,
    latestReset,
    forecast,
    activeWatch: summarizeWatchOrSchedule(data?.active_watch),
    scheduledReset: summarizeWatchOrSchedule(data?.scheduled_reset),
    history
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

async function fetchProviderSummary(provider: TrackedResetProvider): Promise<SiProviderResetSummary | null> {
  const { baseUrl } = TRACKERS[provider]
  const [statusPayload, resetsPayload] = await Promise.all([
    fetchJson<RawSiStatusResponse>(`${baseUrl}/api/v1/status`),
    fetchJson<RawSiResetsResponse>(`${baseUrl}/api/v1/resets?limit=100`)
  ])
  if (!statusPayload && !resetsPayload) return null
  return parseSiProviderData(provider, statusPayload, resetsPayload)
}

export async function fetchSiResetsSnapshot(options?: { forceRefresh?: boolean }): Promise<SiResetsSnapshot> {
  const now = Date.now()
  if (!options?.forceRefresh && cachedSnapshot && now - cachedSnapshot.fetchedAt < CACHE_TTL_MS) {
    return cachedSnapshot
  }
  if (inFlight) return inFlight

  inFlight = (async () => {
    try {
      const [claude, codex, gemini] = await Promise.all([
        fetchProviderSummary('claude'),
        fetchProviderSummary('codex'),
        fetchProviderSummary('gemini')
      ])
      const anyOk = Boolean(claude || codex || gemini)
      if (!anyOk && cachedSnapshot) {
        return cachedSnapshot
      }
      const next: SiResetsSnapshot = {
        fetchedAt: Date.now(),
        providers: { claude, codex, gemini, copilot: null },
        error: anyOk ? null : 'Could not reach si-resets.com trackers.'
      }
      cachedSnapshot = next
      return next
    } finally {
      inFlight = null
    }
  })()

  return inFlight
}
