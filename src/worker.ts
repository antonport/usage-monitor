import { spawn } from 'node:child_process'
import { platform } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  addAccountSlot,
  clearProfileCredentials,
  loadAccountSlots,
  profileDirForAccount,
  removeAccountSlot,
  reorderAccountSlots,
  resolveUsagePaths,
  seedProfileFromHost,
  updateAccountSlot
} from './config-store'
import {
  cancelLoginSession,
  startLoginSession,
  submitLoginCode
} from './login-manager'
import './protocol'
import { fetchSiResetsSnapshot } from './providers/si-resets'
import { callOrcaEnvApi, closeAllBridgeTerminals } from './remote-bridge'
import { applyPluginUpdate, checkForPluginUpdate } from './self-update'
import { buildUsageSnapshot, invalidateAccountCache } from './snapshot'
import type { SiResetsSnapshot, UsageMonitorSnapshot } from './types'

const SECRET_REMOTE_TOKEN_KEY = 'usageMonitor.remoteToken'
const STATUS_BAR_ID = 'usage-monitor-status'

let activeTimer: ReturnType<typeof setInterval> | null = null

async function getRemoteConfig(orca: OrcaWorkerApi): Promise<{ url: string; token: string } | null> {
  const rawUrl = await orca.settings.get('remoteUrl')
  const url = typeof rawUrl === 'string' ? rawUrl.trim().replace(/\/+$/, '') : ''
  if (!url) return null
  const token = (await orca.secrets.get(SECRET_REMOTE_TOKEN_KEY))?.trim() ?? ''
  return { url, token }
}

async function getPollIntervalMs(orca: OrcaWorkerApi): Promise<number> {
  const raw = await orca.settings.get('pollIntervalSec')
  const sec = typeof raw === 'number' && Number.isFinite(raw) ? raw : 300
  return Math.max(60, Math.min(3600, Math.round(sec))) * 1000
}

async function callRemoteApi<T>(
  remote: { url: string; token: string },
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>
): Promise<T> {
  if (remote.url.startsWith('orca://')) {
    const envName = remote.url.slice('orca://'.length).replace(/\/+$/, '')
    return callOrcaEnvApi<T>(envName, method, path, body)
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (remote.token) headers.Authorization = `Bearer ${remote.token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${remote.url}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(45_000)
  })
  const text = await res.text()
  if (!res.ok) {
    let detail = text
    try {
      const parsed = JSON.parse(text) as { error?: string }
      if (parsed.error) detail = parsed.error
    } catch {
      // keep raw
    }
    throw new Error(`Remote server HTTP ${res.status}: ${detail}`)
  }
  return JSON.parse(text) as T
}

async function getShowGeminiThirdParty(orca: OrcaWorkerApi): Promise<boolean> {
  return Boolean(await orca.settings.get('showGeminiThirdParty'))
}

function attachRemoteMeta(
  snap: UsageMonitorSnapshot,
  remoteUrl: string,
  showGeminiThirdParty: boolean
): UsageMonitorSnapshot {
  return {
    ...snap,
    mode: 'remote',
    remoteUrl,
    remoteConnected: true,
    remoteError: null,
    showGeminiThirdParty
  }
}

async function fetchSnapshot(
  orca: OrcaWorkerApi,
  options?: { forceRefresh?: boolean; refreshAccountId?: string }
): Promise<UsageMonitorSnapshot> {
  const [remote, showGeminiThirdParty] = await Promise.all([
    getRemoteConfig(orca),
    getShowGeminiThirdParty(orca)
  ])
  if (remote) {
    try {
      const snap = options?.refreshAccountId
        ? await callRemoteApi<UsageMonitorSnapshot>(remote, 'POST', '/account/refresh', {
            accountId: options.refreshAccountId
          })
        : await callRemoteApi<UsageMonitorSnapshot>(
            remote,
            'GET',
            options?.forceRefresh ? '/state?refresh=1' : '/state'
          )
      return attachRemoteMeta(snap, remote.url, showGeminiThirdParty)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        collectedAt: Date.now(),
        statusText: 'Usage: Offline',
        statusTone: 'danger',
        accounts: [],
        cliStatus: { claude: false, codex: false, agy: false, gh: false },
        mode: 'remote',
        remoteUrl: remote.url,
        remoteConnected: false,
        remoteError: message,
        showGeminiThirdParty
      }
    }
  }

  const paths = resolveUsagePaths()
  const snap = await buildUsageSnapshot(paths, options)
  return {
    ...snap,
    mode: 'local',
    remoteUrl: '',
    remoteConnected: true,
    remoteError: null,
    showGeminiThirdParty
  }
}

function formatLocalResetShort(resetsAt: number, now = Date.now()): string {
  const d = new Date(resetsAt)
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const dayDiff = Math.round((startOfTarget - startOfToday) / 86_400_000)
  const timeStr = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(d)
  if (dayDiff === 0) return `Today ${timeStr}`
  if (dayDiff === 1) return `Tmrw ${timeStr}`
  if (dayDiff > 6) {
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(d)
  }
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(d)
  return `${weekday} ${timeStr}`
}

async function syncStatusBar(orca: OrcaWorkerApi, snap: UsageMonitorSnapshot): Promise<void> {
  if (!orca.host.has('statusBar.update')) return
  try {
    const now = Date.now()
    const lines = [snap.statusText]
    for (const acc of snap.accounts) {
      if (acc.status === 'ok' && acc.buckets.length > 0) {
        const summary = acc.buckets
          .map((b) => {
            const when =
              (b.window === 'weekly' || b.window === 'monthly') && b.resetsAt
                ? `resets ${formatLocalResetShort(b.resetsAt, now)}${b.resetLabel ? ` (${b.resetLabel})` : ''}`
                : b.resetLabel
            return `${b.label}: ${b.usedPercent}% used${when ? ` · ${when}` : ''}`
          })
          .join(', ')
        lines.push(`${acc.label}${acc.email ? ` (${acc.email})` : ''} — ${summary}`)
      } else {
        lines.push(`${acc.label} — ${acc.status}`)
      }
    }
    await orca.host.call('statusBar.update', {
      id: STATUS_BAR_ID,
      text: snap.statusText,
      tone: snap.statusTone,
      tooltip: lines.join('\n')
    })
  } catch {
    // ignore
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  let refreshInFlight = false
  let lastScheduleKey = ''

  const publish = async (options?: {
    forceRefresh?: boolean
    refreshAccountId?: string
  }): Promise<UsageMonitorSnapshot> => {
    const snap = await fetchSnapshot(orca, options)
    await syncStatusBar(orca, snap)
    orca.panels.post('usageMonitor.updated', snap)
    return snap
  }

  const rescheduleTimer = async (): Promise<void> => {
    const remote = await getRemoteConfig(orca)
    const intervalMs = await getPollIntervalMs(orca)
    const key = `${remote?.url ?? 'local'}:${intervalMs}`
    if (key === lastScheduleKey) return
    lastScheduleKey = key

    if (activeTimer) {
      clearInterval(activeTimer)
      activeTimer = null
    }
    activeTimer = setInterval(() => {
      if (refreshInFlight) return
      refreshInFlight = true
      void publish({ forceRefresh: false }).finally(() => {
        refreshInFlight = false
      })
    }, intervalMs)
  }

  const forwardOrLocal = async (
    remotePath: string,
    remoteBody: Record<string, unknown>,
    localFn: () => Promise<UsageMonitorSnapshot>
  ): Promise<UsageMonitorSnapshot> => {
    const [remote, showGeminiThirdParty] = await Promise.all([
      getRemoteConfig(orca),
      getShowGeminiThirdParty(orca)
    ])
    if (remote) {
      const snap = attachRemoteMeta(
        await callRemoteApi<UsageMonitorSnapshot>(remote, 'POST', remotePath, remoteBody),
        remote.url,
        showGeminiThirdParty
      )
      await syncStatusBar(orca, snap)
      orca.panels.post('usageMonitor.updated', snap)
      return snap
    }
    return localFn()
  }

  orca.panels.handle('usageMonitor.state', async (input) =>
    publish({ forceRefresh: Boolean(input?.refresh) })
  )

  orca.panels.handle('usageMonitor.refreshAccount', async ({ accountId }) =>
    publish({ refreshAccountId: accountId })
  )

  orca.panels.handle('usageMonitor.startLogin', async ({ accountId }) =>
    forwardOrLocal('/login/start', { accountId }, async () => {
      const paths = resolveUsagePaths()
      const slot = loadAccountSlots(paths).find((a) => a.id === accountId)
      if (!slot) throw new Error(`Unknown account ${accountId}`)
      const profileDir = profileDirForAccount(paths, slot.id)
      await startLoginSession({
        slot,
        profileDir,
        onComplete: () => {
          invalidateAccountCache(slot.id)
          void publish({ refreshAccountId: slot.id })
        }
      })
      return publish()
    })
  )

  orca.panels.handle('usageMonitor.submitLoginCode', async ({ accountId, code }) =>
    forwardOrLocal('/login/code', { accountId, code }, async () => {
      submitLoginCode(accountId, code)
      await new Promise((r) => setTimeout(r, 2_500))
      invalidateAccountCache(accountId)
      return publish({ refreshAccountId: accountId })
    })
  )

  orca.panels.handle('usageMonitor.cancelLogin', async ({ accountId }) =>
    forwardOrLocal('/login/cancel', { accountId }, async () => {
      cancelLoginSession(accountId)
      return publish()
    })
  )

  orca.panels.handle('usageMonitor.seedFromHost', async ({ accountId, sourceHint }) =>
    forwardOrLocal('/account/seed', { accountId, sourceHint }, async () => {
      const paths = resolveUsagePaths()
      const slot = loadAccountSlots(paths).find((a) => a.id === accountId)
      if (!slot) throw new Error(`Unknown account ${accountId}`)
      const res = seedProfileFromHost(paths, slot, sourceHint)
      if (!res.seeded) throw new Error(res.detail)
      invalidateAccountCache(slot.id)
      return publish({ refreshAccountId: slot.id })
    })
  )

  orca.panels.handle('usageMonitor.signOut', async ({ accountId }) =>
    forwardOrLocal('/account/signout', { accountId }, async () => {
      const paths = resolveUsagePaths()
      cancelLoginSession(accountId)
      clearProfileCredentials(paths, accountId)
      invalidateAccountCache(accountId)
      return publish({ refreshAccountId: accountId })
    })
  )

  orca.panels.handle('usageMonitor.addAccount', async ({ provider, label, emailHint }) =>
    forwardOrLocal('/account/add', { provider, label, emailHint }, async () => {
      const paths = resolveUsagePaths()
      addAccountSlot(paths, { provider, label, emailHint })
      return publish()
    })
  )

  orca.panels.handle('usageMonitor.updateAccount', async ({ accountId, label, emailHint }) =>
    forwardOrLocal('/account/update', { accountId, label, emailHint }, async () => {
      const paths = resolveUsagePaths()
      updateAccountSlot(paths, accountId, { label, emailHint })
      return publish()
    })
  )

  orca.panels.handle('usageMonitor.removeAccount', async ({ accountId }) =>
    forwardOrLocal('/account/remove', { accountId }, async () => {
      const paths = resolveUsagePaths()
      cancelLoginSession(accountId)
      removeAccountSlot(paths, accountId)
      invalidateAccountCache(accountId)
      return publish()
    })
  )

  orca.panels.handle('usageMonitor.reorderAccounts', async ({ ids }) =>
    forwardOrLocal('/account/reorder', { ids }, async () => {
      const paths = resolveUsagePaths()
      reorderAccountSlots(paths, ids)
      return publish()
    })
  )

  orca.panels.handle('usageMonitor.setRemote', async ({ url, token }) => {
    await orca.settings.set('remoteUrl', url.trim())
    if (typeof token === 'string') {
      if (token.trim().length === 0) await orca.secrets.delete(SECRET_REMOTE_TOKEN_KEY)
      else await orca.secrets.set(SECRET_REMOTE_TOKEN_KEY, token.trim())
    }
    await rescheduleTimer()
    return publish({ forceRefresh: true })
  })

  orca.panels.handle('usageMonitor.setDisplayPrefs', async ({ showGeminiThirdParty }) => {
    await orca.settings.set('showGeminiThirdParty', Boolean(showGeminiThirdParty))
    return publish({ forceRefresh: false })
  })

  orca.panels.handle('usageMonitor.resetIntel', async (input) => {
    const forceRefresh = Boolean(input?.refresh)
    try {
      return await fetchSiResetsSnapshot({ forceRefresh })
    } catch {
      const remote = await getRemoteConfig(orca)
      if (remote) {
        return callRemoteApi<SiResetsSnapshot>(
          remote,
          'GET',
          forceRefresh ? '/resets?refresh=1' : '/resets'
        )
      }
      return {
        fetchedAt: Date.now(),
        providers: { claude: null, codex: null, gemini: null, copilot: null },
        error: 'Could not reach si-resets.com.'
      }
    }
  })

  orca.panels.handle('usageMonitor.checkUpdate', async () => checkForPluginUpdate())
  orca.panels.handle('usageMonitor.applyUpdate', async ({ pluginKey }) =>
    applyPluginUpdate(pluginKey)
  )
  orca.panels.handle('usageMonitor.copyText', async ({ text }) => {
    const cmd =
      platform() === 'darwin'
        ? { bin: 'pbcopy', args: [] }
        : platform() === 'win32'
          ? { bin: 'clip', args: [] }
          : { bin: 'xclip', args: ['-selection', 'clipboard'] }
    const copied = await new Promise<boolean>((resolve) => {
      const child = spawn(cmd.bin, cmd.args, { stdio: ['pipe', 'ignore', 'ignore'] })
      child.on('error', () => resolve(false))
      child.on('exit', (code) => resolve(code === 0))
      child.stdin.end(text)
    })
    return { copied }
  })

  orca.commands.register('usageMonitor.refresh', async () => {
    const snap = await publish({ forceRefresh: true })
    return snap.statusText
  })

  orca.settings.onDidChange(() => {
    void rescheduleTimer().then(() => publish())
  })

  void rescheduleTimer().then(() => publish({ forceRefresh: false }))
}

export function deactivate(): void {
  if (activeTimer) {
    clearInterval(activeTimer)
    activeTimer = null
  }
  void closeAllBridgeTerminals()
}
