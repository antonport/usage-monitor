import { formatDuration, formatRough, mainWeekly, weeklyPace } from '../src/pace.ts'

const app = document.getElementById('app')
let state = null
let settingsOpen = false
let resetsOpen = false
let resetsFilter = 'all'
let resetIntel = null
let resetIntelBusy = false
let addOpen = false
let busy = false
let busyAccountId = null
let editingAccountId = null
let editLabelDraft = ''
let confirmRemoveId = null
let dragAccountId = null
let actionError = null
let notice = null
let copiedKey = null
let updateStatus = null
let updateBusy = false
let updateNotice = null
let loginPollTimer = null

const codeDrafts = {}
const drafts = {
  remoteUrl: '',
  remoteToken: '',
  newProvider: 'claude',
  newLabel: '',
  newEmailHint: ''
}

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function providerLabel(p) {
  if (p === 'claude') return 'Claude'
  if (p === 'codex') return 'Codex'
  if (p === 'copilot') return 'GitHub Copilot'
  return 'Gemini'
}

function providerIcon(p) {
  if (p === 'claude') {
    // Claude / Anthropic starburst mark
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1.8l1.65 6.95 5.65-4.35-3.45 6.25 7.05 1.35-7.05 1.35 3.45 6.25-5.65-4.35L12 22.2l-1.65-6.95-5.65 4.35 3.45-6.25L1.1 12l7.05-1.35L4.7 4.4l5.65 4.35L12 1.8z"/></svg>`
  }
  if (p === 'codex') {
    // OpenAI / Codex hexagonal knot mark
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07zM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5zM3.6 18.3a4.47 4.47 0 0 1-.54-3.01l.14.09 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65zM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9zm16.6 3.86L13.1 8.36l2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.4-.66zm2.01-3.02l-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66zM8.31 12.86L6.29 11.7a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.79.79 0 0 0-.39.68zm1.1-2.37l2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5z"/></svg>`
  }
  if (p === 'copilot') {
    // GitHub Copilot visor/goggles mark
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.5c-3.9 0-6.8 1.5-7.8 4.5-.9.3-1.7 1.1-1.7 2.2v3.3c0 1.4 1 2.4 2.3 2.6.8 2.4 3.5 3.9 7.2 3.9s6.4-1.5 7.2-3.9c1.3-.2 2.3-1.2 2.3-2.6v-3.3c0-1.1-.8-1.9-1.7-2.2-1-3-3.9-4.5-7.8-4.5zm-4.2 5.4h2.5c.8 0 1.4.6 1.4 1.4v3.4c0 .8-.6 1.4-1.4 1.4H7.8c-.8 0-1.4-.6-1.4-1.4v-3.4c0-.8.6-1.4 1.4-1.4zm6 0h2.5c.8 0 1.4.6 1.4 1.4v3.4c0 .8-.6 1.4-1.4 1.4h-2.5c-.8 0-1.4-.6-1.4-1.4v-3.4c0-.8.6-1.4 1.4-1.4zm-4.8 1.9a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2zm6 0a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2z"/></svg>`
  }
  // Google Gemini 4-point star mark
  return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1.5c.6 5.6 4.9 9.9 10.5 10.5-5.6.6-9.9 4.9-10.5 10.5-.6-5.6-4.9-9.9-10.5-10.5C7.1 11.4 11.4 7.1 12 1.5z"/></svg>`
}

function renderProviderLogo(p, small = false) {
  const colors = `color:${providerAccentHex(p)}; background:var(--${esc(p)}-bg); border-color:var(--${esc(p)}-border)`
  return `<span class="provider-logo ${small ? 'sm' : ''}" style="${colors}" title="${esc(providerLabel(p))}" aria-label="${esc(providerLabel(p))}">${providerIcon(p)}</span>`
}

function fmtAgo(ms) {
  if (!ms) return ''
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (sec < 60) return `${sec}s ago`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ago`
  return `${Math.floor(min / 60)}h ago`
}

function fmtCountdownParts(resetsAt, now = Date.now()) {
  if (!resetsAt || !Number.isFinite(resetsAt)) return null
  const diff = resetsAt - now
  if (diff <= 0) return { prefix: '', value: 'Resetting', compact: 'now' }
  const totalMin = Math.floor(diff / 60000)
  const days = Math.floor(totalMin / 1440)
  const hours = Math.floor((totalMin % 1440) / 60)
  const mins = totalMin % 60
  let value
  if (days > 0) value = hours > 0 ? `${days}d ${hours}h` : `${days}d`
  else if (hours > 0) value = mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  else value = `${Math.max(1, mins)}m`
  return { prefix: 'in', value, compact: `in ${value}` }
}

function fmtResetDateTime(resetsAt, now = Date.now()) {
  if (!resetsAt || !Number.isFinite(resetsAt)) return ''
  const d = new Date(resetsAt)
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const dayDiff = Math.round((startOfTarget - startOfToday) / 86400000)
  const timeStr = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(d)
  if (dayDiff === 0) return `Today · ${timeStr}`
  if (dayDiff === 1) return `Tomorrow · ${timeStr}`
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(d)
  const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(d)
  return `${weekday}, ${monthDay} · ${timeStr}`
}

function syncLoginPolling() {
  const hasActiveLogin = Boolean(
    state &&
      state.accounts &&
      state.accounts.some(
        (a) =>
          a.loginSession &&
          (a.loginSession.status === 'starting' ||
            a.loginSession.status === 'awaiting_browser' ||
            a.loginSession.status === 'awaiting_code')
      )
  )
  if (hasActiveLogin && !loginPollTimer) {
    loginPollTimer = setInterval(() => {
      void req('usageMonitor.state', { refresh: false }, 20000, true)
    }, 3000)
  } else if (!hasActiveLogin && loginPollTimer) {
    clearInterval(loginPollTimer)
    loginPollTimer = null
  }
}

async function req(name, input, timeoutMs = 45000, silent = false) {
  try {
    if (!silent) actionError = null
    const safeInput = input === undefined ? undefined : JSON.parse(JSON.stringify(input))
    const res = await orca.plugin.request(name, safeInput, { timeoutMs })
    if (res && typeof res === 'object' && 'accounts' in res) {
      state = res
      syncLoginPolling()
    }
    render()
    return res
  } catch (err) {
    if (!silent) {
      actionError = err && err.message ? err.message : String(err)
      render()
    }
    return null
  }
}

async function copyTextReliable(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // blocked by sandboxed iframe; fall through
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    if (ok) return true
  } catch {
    // fall through to native worker pbcopy
  }
  try {
    const res = await orca.plugin.request('usageMonitor.copyText', { text }, { timeoutMs: 5000 })
    return Boolean(res && res.copied)
  } catch {
    return false
  }
}

async function loadResetIntel(refresh = false) {
  if (resetIntelBusy) return
  resetIntelBusy = true
  if (resetsOpen) render()
  try {
    const res = await orca.plugin.request('usageMonitor.resetIntel', { refresh }, { timeoutMs: 20000 })
    if (res && typeof res === 'object' && 'providers' in res) {
      resetIntel = res
    }
  } catch {
    // non-fatal
  } finally {
    resetIntelBusy = false
    render()
  }
}

function fmtShortDate(iso) {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(ms))
}

function fmtRelDays(iso, now = Date.now()) {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const diffSec = Math.round((now - ms) / 1000)
  if (diffSec < 0) {
    const cd = fmtCountdownParts(ms, now)
    return cd ? cd.compact : ''
  }
  if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}m ago`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`
  return `${Math.floor(diffSec / 86400)}d ago`
}

async function checkUpdate() {
  try {
    updateStatus = await orca.plugin.request('usageMonitor.checkUpdate', undefined, { timeoutMs: 25000 })
    render()
  } catch {
    // ignore
  }
}

async function runUpdateButton() {
  if (updateBusy) return
  updateBusy = true
  render()
  try {
    if (updateStatus && updateStatus.updateAvailable && updateStatus.pluginKey) {
      updateNotice = { tone: 'neutral', text: 'Updating Usage Monitor plugin…', approveCommand: null }
      render()
      const res = await orca.plugin.request(
        'usageMonitor.applyUpdate',
        { pluginKey: updateStatus.pluginKey },
        { timeoutMs: 180000 }
      )
      updateNotice = {
        tone: res.ok ? 'ok' : 'warn',
        text: res.approveCommand
          ? 'New code needs approval. Run this in your Mac terminal:'
          : res.detail,
        approveCommand: res.approveCommand || null
      }
      if (res.ok) await checkUpdate()
    } else {
      updateNotice = { tone: 'neutral', text: 'Checking for updates…', approveCommand: null }
      render()
      updateStatus = await orca.plugin.request('usageMonitor.checkUpdate', undefined, { timeoutMs: 25000 })
      updateNotice = {
        tone: 'neutral',
        text: updateStatus.updateAvailable
          ? `Update available (${String(updateStatus.latestCommit).slice(0, 7)}). Click Update to install.`
          : updateStatus.detail || 'Usage Monitor plugin is up to date.',
        approveCommand: null
      }
    }
  } catch (err) {
    const msg = err && err.message ? err.message : String(err)
    updateNotice = {
      tone: /closed|disconnect|restart/i.test(msg) ? 'neutral' : 'danger',
      text: /closed|disconnect|restart/i.test(msg)
        ? 'Update applied — reopening panel…'
        : msg,
      approveCommand: null
    }
  } finally {
    updateBusy = false
    render()
  }
}

function renderAddAccountCard() {
  return `
    <div class="card stack" style="gap:8px; border-color: rgba(59,130,246,0.4);">
      <div class="row between">
        <span class="section-title" style="color:var(--fg);">Add Account</span>
        <button class="xs ghost" id="btn-close-add">Cancel</button>
      </div>
      <label class="field">
        <span>Provider</span>
        <select id="sel-new-provider">
          <option value="claude" ${drafts.newProvider === 'claude' ? 'selected' : ''}>Anthropic (Claude)</option>
          <option value="codex" ${drafts.newProvider === 'codex' ? 'selected' : ''}>OpenAI Codex</option>
          <option value="gemini" ${drafts.newProvider === 'gemini' ? 'selected' : ''}>Google Gemini / Antigravity (agy)</option>
          <option value="copilot" ${drafts.newProvider === 'copilot' ? 'selected' : ''}>GitHub Copilot</option>
        </select>
      </label>
      <label class="field">
        <span>Display Name</span>
        <input type="text" id="inp-new-label" placeholder="e.g. Work, Personal, Team…" value="${esc(drafts.newLabel)}" />
      </label>
      ${
        drafts.newProvider === 'claude'
          ? `
            <label class="field">
              <span>Email hint (optional, pre-fills Claude sign-in)</span>
              <input type="text" id="inp-new-email" placeholder="you@company.com" value="${esc(drafts.newEmailHint)}" />
            </label>
          `
          : ''
      }
      <div class="row">
        <button class="sm primary" id="btn-add-account">+ Add Account</button>
      </div>
    </div>
  `
}

function renderLoginBox(acc) {
  const s = acc.loginSession
  if (!s) return ''
  const isBusy = busyAccountId === acc.id
  return `
    <div class="login-box">
      <div class="row between">
        <span style="font-weight:650; font-size:11.5px;">Sign In — ${esc(acc.label)}</span>
        <button class="xs ghost" data-cancel-login="${esc(acc.id)}">Cancel</button>
      </div>
      <div class="muted" style="color:var(--fg);">${esc(s.message)}</div>
      ${
        s.authUrl
          ? `
            <div class="row" style="gap:6px;">
              <button class="sm primary" data-open-url="${esc(s.authUrl)}">Open Login Link ↗</button>
              <button class="sm" data-copy-text="${esc(s.authUrl)}" data-copy-key="url:${esc(acc.id)}">
                ${copiedKey === `url:${acc.id}` ? '✓ Copied URL' : 'Copy URL'}
              </button>
            </div>
          `
          : `<div class="muted">Waiting for login URL…</div>`
      }
      ${
        s.deviceCode
          ? `
            <div class="row" style="gap:8px; margin-top:2px;">
              <span class="device-code">${esc(s.deviceCode)}</span>
              <button class="sm" data-copy-text="${esc(s.deviceCode)}" data-copy-key="code:${esc(acc.id)}">
                ${copiedKey === `code:${acc.id}` ? '✓ Copied' : 'Copy Code'}
              </button>
            </div>
          `
          : ''
      }
      ${
        s.needsCodePaste && s.authUrl
          ? `
            <div class="row nowrap" style="gap:6px; margin-top:2px;">
              <input type="text" data-code-input="${esc(acc.id)}" placeholder="Paste authorization code from browser…" value="${esc(codeDrafts[acc.id] || '')}" />
              <button class="sm primary" data-submit-code="${esc(acc.id)}" ${isBusy ? 'disabled' : ''}>Submit</button>
            </div>
          `
          : ''
      }
    </div>
  `
}

function visibleBucketsFor(acc) {
  if (!acc || !Array.isArray(acc.buckets)) return []
  let list = acc.buckets
  const showThirdParty = Boolean(state && state.showGeminiThirdParty)
  if (acc.provider === 'gemini' && !showThirdParty) {
    const geminiOnly = list.filter(
      (b) => !String(b.id || '').startsWith('3p-') && !/claude|gpt/i.test(`${b.label || ''} ${b.group || ''}`)
    )
    if (geminiOnly.length > 0) list = geminiOnly
  }
  const rank = (w) => (w === 'weekly' ? 0 : w === 'monthly' ? 1 : 2)
  return [...list].sort((a, b) => rank(a.window) - rank(b.window))
}

/** The marker sits where usage would be if it was spread evenly over the week. */
function renderGauge(used, pace) {
  const target = pace.elapsedPercent
  return `
    <div class="gauge" role="img" aria-label="${used}% of the weekly limit used" style="--value:${used};--target:${target ?? 0}">
      <div class="dial"></div>
      ${target === null ? '' : `<i class="target" title="${Math.round(target)}% of the week is over"></i>`}
      <b>${used}<small>%</small></b>
      <span class="quiet">used</span>
    </div>
  `
}

const timeToReset = (b) =>
  b.resetsAt && b.resetsAt > Date.now() ? formatDuration(b.resetsAt - Date.now()) : ''

function renderWeekly(b, pace) {
  const left = b.resetsAt ? b.resetsAt - Date.now() : 0
  return `
    <div class="weekly" title="${esc(pace.detail)}">
      ${renderGauge(Math.round(b.usedPercent), pace)}
      <div class="advice">
        <span class="pace">${esc(pace.title)}</span>
        ${
          left > 0
            ? `
              <div title="Resets ${esc(fmtResetDateTime(b.resetsAt))}">
                <span class="quiet">Resets in</span> <b class="reset">${esc(formatRough(left))}</b>
                <i class="days" style="--left:${((left / 604800000) * 100).toFixed(1)}%" aria-hidden="true"></i>
              </div>
            `
            : ''
        }
      </div>
    </div>
  `
}

/** Neutral, because color is about the week. */
function renderFiveHours(b) {
  const used = Math.round(b.usedPercent)
  const label = b.label.replace(/^(5-Hour Session|Gemini 5h)$/i, '5h')
  const reset = timeToReset(b)
  return `
    <div class="five-hours">
      <span>${esc(label)}</span>
      <i style="--value:${used}%" aria-hidden="true"></i>
      <b>${used}%</b>
      ${reset ? `<span class="quiet" title="Resets in ${esc(reset)}">↻ ${esc(reset)}</span>` : ''}
    </div>
  `
}

/** Limits for one model or for a month. */
function renderOtherLimits(buckets) {
  if (buckets.length === 0) return ''
  const items = buckets.map((b) => {
    const label = b.label.replace(/^Weekly \((.+)\)$/, '$1')
    const reset = timeToReset(b)
    return `<span title="${esc(reset && `Resets in ${reset}`)}">${esc(label)} ${Math.round(b.usedPercent)}%</span>`
  })
  return `<div class="quiet">${items.join(' · ')}</div>`
}

function renderAccountCard(acc) {
  const isBusy = busyAccountId === acc.id
  const isEditing = editingAccountId === acc.id
  const statusBadge =
    acc.status === 'ok'
      ? ''
      : acc.status === 'signed_out'
        ? `<span class="badge">Signed out</span>`
        : acc.status === 'needs_reauth'
          ? `<span class="badge warn">Re-auth</span>`
          : acc.status === 'cli_missing'
            ? `<span class="badge danger">CLI missing</span>`
            : `<span class="badge danger">Error</span>`

  const metaTip = [providerLabel(acc.provider), acc.email, acc.orgName, acc.planType, acc.updatedAt ? `Updated ${fmtAgo(acc.updatedAt)}` : '']
    .filter(Boolean)
    .join(' · ')

  const buckets = acc.status === 'ok' ? visibleBucketsFor(acc) : []
  const weekly = mainWeekly(buckets)
  const pace = weekly ? weeklyPace(weekly) : null

  return `
    <div class="acc-card ${pace ? pace.state : ''}" draggable="${isEditing ? 'false' : 'true'}" data-acc-card="${esc(acc.id)}">
      <div class="row between nowrap" style="gap:8px;">
        <div class="row grow nowrap" style="gap:8px; overflow:hidden;">
          <span class="drag-handle" title="Drag to reorder">⋮⋮</span>
          ${renderProviderLogo(acc.provider, true)}
          ${
            isEditing
              ? `
                <input type="text" class="inline-rename grow" id="inp-rename-${esc(acc.id)}" data-rename-input="${esc(acc.id)}" value="${esc(editLabelDraft)}" />
                <button class="xs primary" data-save-rename="${esc(acc.id)}">Save</button>
                <button class="xs ghost" data-cancel-rename="1">Cancel</button>
              `
              : `
                <button class="name-btn grow" data-start-rename="${esc(acc.id)}" data-current-label="${esc(acc.label)}" title="${esc(metaTip)} — click to rename">
                  ${esc(acc.label)} <span class="provider-name" style="color:var(--${esc(acc.provider)}-fg)">${esc(providerLabel(acc.provider))}</span>
                </button>
              `
          }
        </div>
        ${
          isEditing
            ? ''
            : `
              <div class="row nowrap" style="gap:4px;">
                ${statusBadge}
                <button class="xs ghost" data-refresh-acc="${esc(acc.id)}" ${isBusy ? 'disabled' : ''} title="${esc(acc.updatedAt ? `Updated ${fmtAgo(acc.updatedAt)} · click to refresh` : 'Refresh')}">
                  <span class="${isBusy ? 'spin' : ''}">↻</span>
                </button>
              </div>
            `
        }
      </div>

      ${acc.loginSession ? renderLoginBox(acc) : ''}

      ${weekly ? renderWeekly(weekly, pace) : ''}
      ${buckets.filter((b) => b.window === '5h').map(renderFiveHours).join('')}
      ${renderOtherLimits(buckets.filter((b) => b !== weekly && b.window !== '5h'))}
      ${acc.rateLimitedUntil ? `<div class="quiet">Saved numbers. ${esc(providerLabel(acc.provider))} allows the next check in ${formatDuration(acc.rateLimitedUntil - Date.now())}.</div>` : ''}
      ${acc.error && !acc.loginSession ? `<div class="callout ${acc.status === 'needs_reauth' ? 'warn' : 'danger'}" style="padding:6px 8px;">${esc(acc.error)}</div>` : ''}

      ${
        acc.status === 'signed_out' || acc.status === 'needs_reauth'
          ? `
            <div class="row" style="gap:5px; justify-content:flex-end;">
              <button class="xs primary" data-start-login="${esc(acc.id)}" ${isBusy || acc.status === 'cli_missing' ? 'disabled' : ''}>Sign In</button>
              <button class="xs" data-seed-host="${esc(acc.id)}" ${isBusy || acc.status === 'cli_missing' ? 'disabled' : ''} title="Copy existing host CLI login into this isolated profile">Copy Host Login</button>
            </div>
          `
          : ''
      }
    </div>
  `
}

function renderSettingsView() {
  const isRemote = state.mode === 'remote'
  const cli = state.cliStatus || { claude: false, codex: false, agy: false, gh: false }
  return `
    <div class="stack">
      <div class="row between">
        <button class="sm" id="btn-close-settings">← Back to Usage</button>
        <div class="row" style="gap:4px;">
          <span class="badge ${cli.claude ? 'ok' : 'danger'}">${providerIcon('claude')}claude</span>
          <span class="badge ${cli.codex ? 'ok' : 'danger'}">${providerIcon('codex')}codex</span>
          <span class="badge ${cli.agy ? 'ok' : 'danger'}">${providerIcon('gemini')}agy</span>
          <span class="badge ${cli.gh ? 'ok' : 'danger'}">${providerIcon('copilot')}gh</span>
        </div>
      </div>

      <div class="card stack" style="gap:4px;">
        <div class="section-title" style="margin-bottom:2px;">Manage Accounts (${state.accounts.length})</div>
        ${
          state.accounts.length === 0
            ? `<div class="muted">No accounts yet. Add one below.</div>`
            : state.accounts
                .map((acc) => {
                  const isBusy = busyAccountId === acc.id
                  const isConfirmRemove = confirmRemoveId === acc.id
                  const isEditing = editingAccountId === acc.id
                  const meta = [acc.email, acc.orgName, acc.planType].filter(Boolean).join(' · ')
                  return `
                    <div class="settings-acc-row">
                      <div class="row between" style="gap:4px 8px;">
                        <div class="row grow nowrap" style="gap:8px; overflow:hidden; min-width:180px;">
                          ${renderProviderLogo(acc.provider, true)}
                          <div class="grow" style="min-width:0;">
                            ${
                              isEditing
                                ? `
                                  <div class="row nowrap" style="gap:5px;">
                                    <input type="text" class="inline-rename grow" id="inp-rename-${esc(acc.id)}" data-rename-input="${esc(acc.id)}" value="${esc(editLabelDraft)}" />
                                    <button class="xs primary" data-save-rename="${esc(acc.id)}">Save</button>
                                    <button class="xs ghost" data-cancel-rename="1">Cancel</button>
                                  </div>
                                `
                                : `
                                  <div class="row nowrap" style="gap:5px;">
                                    <strong style="font-size:12.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(acc.label)}</strong>
                                    <span class="muted">${esc(providerLabel(acc.provider))}</span>
                                  </div>
                                  ${meta ? `<div class="mono muted" style="font-size:10.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(meta)}</div>` : ''}
                                `
                            }
                          </div>
                        </div>
                        ${
                          isEditing
                            ? ''
                            : `
                              <div class="row nowrap" style="gap:4px; flex-shrink:0;">
                                ${
                                  isConfirmRemove
                                    ? `
                                      <button class="xs danger" data-confirm-remove="${esc(acc.id)}" ${isBusy ? 'disabled' : ''}>Confirm Remove</button>
                                      <button class="xs ghost" data-cancel-remove="1">Cancel</button>
                                    `
                                    : `
                                      <button class="xs ghost" data-start-rename="${esc(acc.id)}" data-current-label="${esc(acc.label)}" title="Rename">Rename</button>
                                      <button class="xs ghost" data-start-login="${esc(acc.id)}" ${isBusy ? 'disabled' : ''}>${acc.status === 'signed_out' ? 'Sign In' : 'Re-login'}</button>
                                      ${acc.status !== 'signed_out' ? `<button class="xs ghost" data-signout-acc="${esc(acc.id)}" ${isBusy ? 'disabled' : ''}>Sign Out</button>` : ''}
                                      <button class="xs ghost danger" data-arm-remove="${esc(acc.id)}" title="Remove account">✕</button>
                                    `
                                }
                              </div>
                            `
                        }
                      </div>
                      ${acc.loginSession ? renderLoginBox(acc) : ''}
                    </div>
                  `
                })
                .join('')
        }
      </div>

      ${renderAddAccountCard()}

      <div class="card stack" style="gap:8px;">
        <div class="section-title">Display</div>
        <div class="row between nowrap" style="gap:10px;">
          <div>
            <div style="font-weight:600; font-size:12px;">Show Claude &amp; GPT buckets on Gemini</div>
            <div class="muted">Show their limits on Gemini / Antigravity cards</div>
          </div>
          <div class="switch-wrap" id="sw-gemini-3p" role="switch" aria-checked="${state.showGeminiThirdParty ? 'true' : 'false'}" title="Toggle third-party Claude & GPT buckets on Gemini">
            <span class="switch ${state.showGeminiThirdParty ? 'on' : ''}"></span>
          </div>
        </div>
      </div>

      <div class="card stack" style="gap:8px;">
        <div class="section-title">Server Connection</div>
        <label class="field">
          <span>Remote Usage Monitor URL (e.g. orca://my-dev-box)</span>
          <input type="text" id="inp-remote-url" placeholder="orca://my-dev-box" value="${esc(drafts.remoteUrl || state.remoteUrl || '')}" />
        </label>
        <label class="field">
          <span>Bearer Token (only for direct http:// URLs)</span>
          <input type="password" id="inp-remote-token" placeholder="Not needed for orca:// environments" value="${esc(drafts.remoteToken)}" />
        </label>
        <div class="row">
          <button class="sm primary" id="btn-connect-remote">Connect Server</button>
          ${isRemote ? `<button class="sm ghost" id="btn-disconnect-remote">Use Local</button>` : ''}
        </div>
      </div>

      <div class="row">
        <button class="sm" id="btn-toggle-resets">Bonus reset history</button>
        ${updateStatus && updateStatus.updateAvailable ? '' : `<button class="sm" id="btn-update" ${updateBusy ? 'disabled' : ''}>${updateBusy ? 'Checking…' : 'Check for updates'}</button>`}
      </div>

      <div class="muted" style="font-size:10px; line-height:1.45; padding:2px 4px; opacity:0.85;">
        Independent open-source plugin — not affiliated with or endorsed by Anthropic, OpenAI, Google, GitHub, or Orca. Quotas are best-effort estimates from your local CLIs; credentials stay on your own host.
      </div>
    </div>
  `
}

function providerAccentHex(provider) {
  if (provider === 'claude') return '#e88b6b'
  if (provider === 'codex') return '#34d399'
  if (provider === 'copilot') return '#38bdf8'
  return '#818cf8'
}

function localDateKey(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function renderResetHeatmap(provider, history, weeks = 20) {
  const color = providerAccentHex(provider)
  const byDay = new Map()
  for (const item of history || []) {
    const ms = Date.parse(item.announcedAt)
    if (!Number.isFinite(ms)) continue
    const key = localDateKey(new Date(ms))
    const prev = byDay.get(key)
    if (!prev) {
      byDay.set(key, item)
    } else if (prev.resetType !== 'full' && item.resetType === 'full') {
      byDay.set(key, item)
    }
  }

  const now = new Date()
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const endSunday = new Date(todayMidnight)
  endSunday.setDate(endSunday.getDate() - endSunday.getDay())
  const startDate = new Date(endSunday)
  startDate.setDate(startDate.getDate() - (weeks - 1) * 7)

  const cell = 10
  const gap = 2.6
  const step = cell + gap
  const leftPad = 24
  const topPad = 14
  const width = leftPad + weeks * step
  const height = topPad + 7 * step
  const patId = `pat-banked-${provider}-${weeks}`

  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short' })
  const tipDateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

  let monthLabelsSvg = ''
  let lastMonth = -1
  let lastLabelCol = -3
  let cellsSvg = ''

  for (let col = 0; col < weeks; col++) {
    const colDate = new Date(startDate)
    colDate.setDate(startDate.getDate() + col * 7)
    const m = colDate.getMonth()
    if (m !== lastMonth && col - lastLabelCol >= 2) {
      const x = leftPad + col * step
      monthLabelsSvg += `<text x="${x.toFixed(1)}" y="9" fill="var(--muted)" font-size="8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${esc(monthFmt.format(colDate))}</text>`
      lastLabelCol = col
    }
    lastMonth = m

    for (let row = 0; row < 7; row++) {
      const d = new Date(startDate)
      d.setDate(startDate.getDate() + col * 7 + row)
      if (d > todayMidnight) continue

      const key = localDateKey(d)
      const entry = byDay.get(key)
      const x = (leftPad + col * step).toFixed(1)
      const y = (topPad + row * step).toFixed(1)

      if (!entry) {
        cellsSvg += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.4" fill="var(--cell-empty)"><title>${esc(tipDateFmt.format(d))} · no reset</title></rect>`
      } else {
        const isBanked = entry.resetType === 'banked'
        const isPartial = entry.resetType === 'partial'
        const fill = isBanked ? `url(#${patId})` : isPartial ? `${color}88` : color
        const stroke = 'var(--cell-stroke)'
        const excerpt = entry.text ? ` — ${entry.text.replace(/\s+/g, ' ').slice(0, 90)}` : ''
        const tip = `${tipDateFmt.format(d)} · ${entry.resetType} reset${excerpt}`
        const openAttr = entry.sourceUrl ? ` data-open-url="${esc(entry.sourceUrl)}"` : ''
        const cls = entry.sourceUrl ? 'heatmap-cell clickable' : 'heatmap-cell'
        cellsSvg += `<rect class="${cls}"${openAttr} x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.4" fill="${fill}" stroke="${stroke}" stroke-width="0.9"><title>${esc(tip)}</title></rect>`
      }
    }
  }

  const dayLabels = [
    { row: 1, text: 'Mon' },
    { row: 3, text: 'Wed' },
    { row: 5, text: 'Fri' }
  ]
  const dayLabelsSvg = dayLabels
    .map(
      (dl) =>
        `<text x="0" y="${(topPad + dl.row * step + cell * 0.72).toFixed(1)}" fill="var(--muted)" font-size="7.6" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${dl.text}</text>`
    )
    .join('')

  return `
    <div class="heatmap-box">
      <svg class="heatmap-svg" viewBox="0 0 ${width.toFixed(1)} ${height.toFixed(1)}" role="img" aria-label="${esc(providerLabel(provider))} reset history heatmap">
        <defs>
          <pattern id="${patId}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="4" height="4" fill="var(--stripe-gap)" />
            <rect width="2" height="4" fill="${color}" />
          </pattern>
        </defs>
        ${monthLabelsSvg}
        ${dayLabelsSvg}
        ${cellsSvg}
      </svg>
      <div class="heatmap-legend">
        <span class="heatmap-legend-item"><span class="heatmap-swatch" style="background:${color}; border-color:var(--cell-stroke);"></span>full</span>
        <span class="heatmap-legend-item"><span class="heatmap-swatch" style="background:repeating-linear-gradient(-45deg, ${color}, ${color} 2px, var(--stripe-gap) 2px, var(--stripe-gap) 4px); border-color:var(--cell-stroke);"></span>banked</span>
        <span class="heatmap-legend-item"><span class="heatmap-swatch" style="background:var(--cell-empty);"></span>none</span>
      </div>
    </div>
  `
}

function renderPrognosisCard(provider, weeks = 20) {
  const info = resetIntel && resetIntel.providers ? resetIntel.providers[provider] : null
  const now = Date.now()
  if (!info) {
    return `
      <div class="prog-card">
        <div class="row between">
          <div class="row" style="gap:8px;">
            ${renderProviderLogo(provider, true)}
            <strong>${esc(providerLabel(provider))}</strong>
          </div>
          <span class="muted">Unavailable</span>
        </div>
      </div>
    `
  }

  let tone = ''
  let headline = 'No active forecast'
  let sub = info.avgIntervalDays ? `Historical avg every ${info.avgIntervalDays}d` : ''

  if (info.scheduledReset) {
    tone = 'info'
    headline = 'Scheduled bonus reset'
    sub = info.scheduledReset
  } else if (info.activeWatch) {
    tone = 'warn'
    headline = 'Reset watch active'
    sub = info.activeWatch
  } else if (info.latestReset && Number.isFinite(Date.parse(info.latestReset.announcedAt)) && now - Date.parse(info.latestReset.announcedAt) <= 24 * 3600_000) {
    tone = 'ok'
    headline = `Reset ${fmtRelDays(info.latestReset.announcedAt, now)}`
    sub = info.latestReset.text.split('\n')[0].slice(0, 90)
  } else if (info.latestReset && info.latestReset.usableUntil && Date.parse(info.latestReset.usableUntil) > now) {
    const cd = fmtCountdownParts(Date.parse(info.latestReset.usableUntil), now)
    tone = 'warn'
    headline = `Free banked reset available`
    sub = `Expires ${fmtShortDate(info.latestReset.usableUntil)}${cd ? ` (${cd.compact})` : ''}`
  } else if (info.forecast) {
    const pct = Math.round(info.forecast.claim * 100)
    tone = 'info'
    headline = `${pct}% chance within ${info.forecast.days}d`
    sub = info.forecast.by ? `Forecast window through ${fmtShortDate(info.forecast.by)}` : `Based on ${info.totalResets} past resets`
  } else if (info.daysSinceLast !== null && info.avgIntervalDays && info.daysSinceLast > info.avgIntervalDays) {
    tone = 'warn'
    headline = `${info.daysSinceLast}d since last (above avg)`
    sub = `Typical gap is ${info.avgIntervalDays}d · max ${info.longestWaitDays ?? '—'}d`
  } else if (info.daysSinceLast !== null) {
    headline = `Last reset ${info.daysSinceLast === 0 ? 'today' : `${info.daysSinceLast}d ago`}`
    sub = info.avgIntervalDays ? `Avg every ${info.avgIntervalDays}d` : ''
  }

  return `
    <div class="prog-card">
      <div class="row between nowrap">
        <div class="row nowrap" style="gap:8px; min-width:0;">
          ${renderProviderLogo(provider, true)}
          <strong style="font-size:13px;">${esc(providerLabel(provider))}</strong>
        </div>
        <button class="xs ghost" data-open-url="${esc(info.trackerUrl)}" title="Open ${esc(info.trackerUrl)}">↗</button>
      </div>
      <div class="prog-callout ${tone}">
        <span class="prog-main">${esc(headline)}</span>
        ${sub ? `<span class="muted" style="font-size:10.5px;">${esc(sub)}</span>` : ''}
      </div>
      ${renderResetHeatmap(provider, info.history, weeks)}
      <div class="prog-stats">
        <div class="prog-stat">
          <span class="prog-stat-lbl">Since last</span>
          <span class="prog-stat-val">${info.daysSinceLast !== null ? `${info.daysSinceLast}d` : '—'}</span>
        </div>
        <div class="prog-stat">
          <span class="prog-stat-lbl">Avg gap</span>
          <span class="prog-stat-val">${info.avgIntervalDays !== null ? `${info.avgIntervalDays}d` : '—'}</span>
        </div>
        <div class="prog-stat">
          <span class="prog-stat-lbl">Total</span>
          <span class="prog-stat-val">${info.totalResets}</span>
        </div>
      </div>
    </div>
  `
}

function renderResetsView() {
  const providers = ['claude', 'codex', 'gemini']
  const entries = []
  if (resetIntel && resetIntel.providers) {
    for (const p of providers) {
      if (resetsFilter !== 'all' && resetsFilter !== p) continue
      const info = resetIntel.providers[p]
      if (info && Array.isArray(info.history)) {
        for (const item of info.history) entries.push(item)
      }
    }
  }
  entries.sort((a, b) => Date.parse(b.announcedAt) - Date.parse(a.announcedAt))

  return `
    <div class="stack">
      <div class="row between">
        <button class="sm" id="btn-close-resets">← Back to Usage</button>
        <div class="row" style="gap:4px;">
          <button class="xs ${resetsFilter === 'all' ? 'primary' : 'ghost'}" data-resets-filter="all">All</button>
          <button class="xs ${resetsFilter === 'claude' ? 'primary' : 'ghost'}" data-resets-filter="claude">Claude</button>
          <button class="xs ${resetsFilter === 'codex' ? 'primary' : 'ghost'}" data-resets-filter="codex">Codex</button>
          <button class="xs ${resetsFilter === 'gemini' ? 'primary' : 'ghost'}" data-resets-filter="gemini">Gemini</button>
          <button class="xs ghost" id="btn-refresh-resets" ${resetIntelBusy ? 'disabled' : ''} title="Refresh from si-resets.com">
            <span class="${resetIntelBusy ? 'spin' : ''}">↻</span>
          </button>
        </div>
      </div>

      ${resetIntel && resetIntel.error ? `<div class="callout warn">${esc(resetIntel.error)}</div>` : ''}

      ${
        !resetIntel
          ? `<div class="card muted">Loading reset history &amp; prognosis from si-resets.com…</div>`
          : `
            <div class="${resetsFilter === 'all' ? 'prog-grid' : 'stack'}">
              ${(resetsFilter === 'all' ? providers : [resetsFilter])
                .map((p) => renderPrognosisCard(p, resetsFilter === 'all' ? 18 : 26))
                .join('')}
            </div>

            <div class="card">
              <div class="row between" style="margin-bottom:6px;">
                <span class="section-title">Global Bonus Reset History (${entries.length})</span>
                <button class="xs ghost" data-open-url="https://si-resets.com/">si-resets.com ↗</button>
              </div>
              ${
                entries.length === 0
                  ? `<div class="muted">No reset announcements found for this filter.</div>`
                  : entries
                      .slice(0, 25)
                      .map((item) => {
                        const typeCls = item.resetType === 'banked' ? 'warn' : item.resetType === 'full' ? 'ok' : ''
                        return `
                          <div class="timeline-row">
                            <div class="row between nowrap" style="gap:6px;">
                              <div class="row nowrap" style="gap:6px; min-width:0;">
                                ${renderProviderLogo(item.provider, true)}
                                <strong style="font-size:12px;">${esc(providerLabel(item.provider))}</strong>
                                <span class="badge ${typeCls}" style="font-size:9.5px; padding:1px 6px;">${esc(item.resetType)}</span>
                                ${item.scope ? `<span class="muted" style="font-size:10.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(item.scope)}</span>` : ''}
                              </div>
                              <span class="mono muted" style="flex-shrink:0;" title="${esc(fmtShortDate(item.announcedAt))}">
                                ${esc(fmtRelDays(item.announcedAt))} · ${esc(fmtShortDate(item.announcedAt))}
                              </span>
                            </div>
                            ${item.text ? `<div class="timeline-text">${esc(item.text)}</div>` : ''}
                            <div class="row between" style="gap:6px;">
                              <span class="muted" style="font-size:10.5px;">
                                ${item.author ? `@${esc(item.author)}` : ''}
                                ${item.usableUntil ? ` · usable until ${esc(fmtShortDate(item.usableUntil))}` : ''}
                              </span>
                              ${
                                item.sourceUrl
                                  ? `<button class="xs ghost" data-open-url="${esc(item.sourceUrl)}">Source ↗</button>`
                                  : ''
                              }
                            </div>
                          </div>
                        `
                      })
                      .join('')
              }
            </div>
          `
      }
    </div>
  `
}

function renderResetHistory() {
  if (!resetIntel || !resetIntel.providers) return ''
  const providers = ['claude', 'codex', 'gemini'].filter((p) => resetIntel.providers[p])
  if (providers.length === 0) return ''

  const weeks = 26
  const step = 8.6
  const padX = 3
  const padY = 3
  const width = padX * 2 + (weeks - 1) * step + 4
  const gridH = padY * 2 + 6 * step + 4
  const height = gridH + 11

  const now = new Date()
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const endSunday = new Date(todayMidnight)
  endSunday.setDate(endSunday.getDate() - endSunday.getDay())
  const startDate = new Date(endSunday)
  startDate.setDate(startDate.getDate() - (weeks - 1) * 7)

  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short' })
  const tipDateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

  const colsHtml = providers
    .map((provider) => {
      const info = resetIntel.providers[provider]
      const color = providerAccentHex(provider)
      const byDay = new Map()
      for (const item of info.history || []) {
        const ms = Date.parse(item.announcedAt)
        if (!Number.isFinite(ms)) continue
        const key = localDateKey(new Date(ms))
        const prev = byDay.get(key)
        if (!prev || (prev.resetType !== 'full' && item.resetType === 'full')) {
          byDay.set(key, item)
        }
      }

      let dotsSvg = ''
      let monthsSvg = ''
      let lastMonth = -1
      let lastLabelCol = -4

      for (let col = 0; col < weeks; col++) {
        const colDate = new Date(startDate)
        colDate.setDate(startDate.getDate() + col * 7)
        const m = colDate.getMonth()
        const cx = padX + 2 + col * step
        if (m !== lastMonth && col - lastLabelCol >= 3) {
          monthsSvg += `<text x="${cx.toFixed(1)}" y="${(gridH + 8).toFixed(1)}" fill="var(--muted)" opacity="0.72" font-size="6.8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${esc(monthFmt.format(colDate))}</text>`
          lastLabelCol = col
        }
        lastMonth = m

        for (let row = 0; row < 7; row++) {
          const d = new Date(startDate)
          d.setDate(startDate.getDate() + col * 7 + row)
          if (d > todayMidnight) continue
          const cy = padY + 2 + row * step
          const entry = byDay.get(localDateKey(d))
          if (!entry) {
            dotsSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="1.15" fill="var(--dot-empty)" />`
          } else if (entry.resetType === 'banked') {
            dotsSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.1" fill="none" stroke="${color}" stroke-width="1.25"><title>${esc(tipDateFmt.format(d))} · banked reset</title></circle>`
          } else if (entry.resetType === 'partial') {
            dotsSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="1.8" fill="${color}" fill-opacity="0.7"><title>${esc(tipDateFmt.format(d))} · partial reset</title></circle>`
          } else {
            dotsSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.25" fill="${color}"><title>${esc(tipDateFmt.format(d))} · full reset</title></circle>`
          }
        }
      }

      const last = info.daysSinceLast
      const lastReset = last === null ? '' : last === 0 ? 'today' : `${last}d ago`

      return `
        <div class="history-provider" data-open-resets="${esc(provider)}" title="Open ${esc(providerLabel(provider))} reset history">
          <div class="row between">
            <span class="history-name" style="--provider:${color}">${providerIcon(provider)}${esc(providerLabel(provider))}</span>
            <span class="quiet">${esc(lastReset)}</span>
          </div>
          <svg class="history-chart" viewBox="0 0 ${width.toFixed(1)} ${height.toFixed(1)}" aria-label="${esc(providerLabel(provider))} resets in the last 6 months">
            ${dotsSvg}
            ${monthsSvg}
          </svg>
        </div>
      `
    })
    .join('')

  return `<div class="history">${colsHtml}</div>`
}

function renderLoadingScreen() {
  const cards = [0, 1, 2, 3]
    .map(
      () => `
        <div class="acc-card">
          <div class="skel-block" style="width:110px; height:20px;"></div>
          <div class="weekly">
            <div class="skel-block" style="width:92px; height:92px; border-radius:50%;"></div>
            <div class="advice">
              <div class="skel-block" style="width:80px; height:20px;"></div>
              <div class="skel-block" style="width:100%; height:34px;"></div>
            </div>
          </div>
        </div>
      `
    )
    .join('')

  return `
    <div class="top-loader"><div class="top-loader-bar"></div></div>
    <div class="header">
      <h1 class="title">Usage</h1>
      <span class="quiet">Connecting…</span>
    </div>
    ${
      actionError
        ? `
          <div class="callout danger row between">
            <span><strong>Error:</strong> ${esc(actionError)}</span>
            <button class="xs" id="btn-retry-initial">Retry</button>
          </div>
        `
        : ''
    }
    <div class="accounts-grid">${cards}</div>
  `
}

function render() {
  if (!state) {
    app.innerHTML = renderLoadingScreen()
    const retry = document.getElementById('btn-retry-initial')
    if (retry) retry.addEventListener('click', () => void req('usageMonitor.state', { refresh: false }, 60000))
    return
  }

  const isRemote = state.mode === 'remote'
  const hostLabel = isRemote ? state.remoteUrl.replace(/^orca:\/\//, '') : 'Local'

  app.innerHTML = `
    ${busy || busyAccountId || (resetsOpen && resetIntelBusy) ? `<div class="top-loader"><div class="top-loader-bar"></div></div>` : ''}
    <div class="header">
      <h1 class="title">Usage</h1>
      <div class="row" style="gap:6px;">
        <span class="${state.remoteConnected === false ? 'badge danger' : 'quiet'}">${esc(hostLabel)}</span>
        ${
          updateStatus && updateStatus.updateAvailable
            ? `<button class="sm" id="btn-update" ${updateBusy ? 'disabled' : ''}>${updateBusy ? 'Updating…' : 'Update'}</button>`
            : ''
        }
        <button class="icon-btn" id="btn-refresh" ${busy ? 'disabled' : ''} title="Refresh all accounts" aria-label="Refresh all accounts">
          <span class="${busy ? 'spin' : ''}">↻</span>
        </button>
        <button class="icon-btn ${settingsOpen ? 'active' : ''}" id="btn-settings" title="Settings" aria-label="Settings">⚙</button>
      </div>
    </div>

    ${
      updateNotice
        ? `
          <div class="callout ${updateNotice.tone === 'danger' || updateNotice.tone === 'warn' ? updateNotice.tone : ''}">
            <div>${esc(updateNotice.text)}</div>
            ${
              updateNotice.approveCommand
                ? `
                  <div class="row nowrap" style="margin-top:6px; gap:6px;">
                    <code class="mono grow" style="user-select:text; word-break:break-all;">${esc(updateNotice.approveCommand)}</code>
                    <button class="xs primary" data-copy-text="${esc(updateNotice.approveCommand)}" data-copy-key="approve-cmd">
                      ${copiedKey === 'approve-cmd' ? '✓ Copied' : 'Copy'}
                    </button>
                  </div>
                `
                : ''
            }
          </div>
        `
        : ''
    }
    ${notice ? `<div class="callout">${esc(notice)}</div>` : ''}
    ${actionError ? `<div class="callout danger"><strong>Error:</strong> ${esc(actionError)}</div>` : ''}
    ${state.remoteError ? `<div class="callout danger"><strong>Remote unreachable:</strong> ${esc(state.remoteError)}</div>` : ''}

    ${
      settingsOpen
        ? renderSettingsView()
        : resetsOpen
          ? renderResetsView()
          : `
          ${addOpen ? renderAddAccountCard() : ''}
          ${
            state.accounts.length > 0
              ? `<div class="accounts-grid" id="accounts-list">${state.accounts.map(renderAccountCard).join('')}</div>${renderResetHistory()}`
              : `
                <div class="empty">
                  <div style="font-weight:650;">No accounts configured</div>
                  <div class="muted">Add any Anthropic (Claude), OpenAI Codex, or Google Gemini / Antigravity account to track its usage independently.</div>
                  <button class="sm primary" id="btn-empty-add">+ Add Account</button>
                </div>
              `
          }
        `
    }
  `

  bindEvents()
  if (editingAccountId) {
    const inp = document.getElementById(`inp-rename-${editingAccountId}`)
    if (inp) {
      inp.focus()
      inp.select()
    }
  }
}

function wireCardDragAndDrop() {
  const list = document.getElementById('accounts-list')
  if (!list) return
  list.querySelectorAll('.acc-card').forEach((el) => {
    el.addEventListener('dragstart', (ev) => {
      if (editingAccountId) {
        ev.preventDefault()
        return
      }
      dragAccountId = el.dataset.accCard
      el.classList.add('dragging')
      ev.dataTransfer.effectAllowed = 'move'
      ev.dataTransfer.setData('text/plain', dragAccountId)
    })
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging')
      list.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'))
      dragAccountId = null
    })
    el.addEventListener('dragover', (ev) => {
      ev.preventDefault()
      if (!dragAccountId || dragAccountId === el.dataset.accCard) return
      el.classList.add('drag-over')
    })
    el.addEventListener('dragleave', () => {
      el.classList.remove('drag-over')
    })
    el.addEventListener('drop', async (ev) => {
      ev.preventDefault()
      el.classList.remove('drag-over')
      const fromId = dragAccountId
      const toId = el.dataset.accCard
      dragAccountId = null
      if (!fromId || !toId || fromId === toId || !state) return
      const ids = state.accounts.map((a) => a.id).filter((id) => id !== fromId)
      const idx = ids.indexOf(toId)
      if (idx < 0) return
      ids.splice(idx, 0, fromId)
      const byId = new Map(state.accounts.map((a) => [a.id, a]))
      state.accounts = ids.map((id) => byId.get(id)).filter(Boolean)
      render()
      await req('usageMonitor.reorderAccounts', { ids })
    })
  })
}

async function saveRename(accountId) {
  const nextLabel = editLabelDraft.trim()
  editingAccountId = null
  if (!nextLabel) {
    render()
    return
  }
  // Optimistic update
  if (state) {
    state.accounts = state.accounts.map((a) =>
      a.id === accountId ? { ...a, label: nextLabel } : a
    )
  }
  render()
  await req('usageMonitor.updateAccount', { accountId, label: nextLabel })
}

function bindEvents() {
  const btnSettings = document.getElementById('btn-settings')
  if (btnSettings) {
    btnSettings.addEventListener('click', () => {
      settingsOpen = !settingsOpen
      resetsOpen = false
      addOpen = false
      editingAccountId = null
      notice = null
      render()
    })
  }
  const btnCloseSettings = document.getElementById('btn-close-settings')
  if (btnCloseSettings) {
    btnCloseSettings.addEventListener('click', () => {
      if (updateNotice && !updateNotice.approveCommand) updateNotice = null
      settingsOpen = false
      render()
    })
  }

  const btnToggleResets = document.getElementById('btn-toggle-resets')
  if (btnToggleResets) {
    btnToggleResets.addEventListener('click', () => {
      resetsOpen = !resetsOpen
      settingsOpen = false
      addOpen = false
      if (resetsOpen && !resetIntel) void loadResetIntel(false)
      render()
    })
  }
  const btnCloseResets = document.getElementById('btn-close-resets')
  if (btnCloseResets) {
    btnCloseResets.addEventListener('click', () => {
      resetsOpen = false
      render()
    })
  }
  const btnRefreshResets = document.getElementById('btn-refresh-resets')
  if (btnRefreshResets) {
    btnRefreshResets.addEventListener('click', () => void loadResetIntel(true))
  }
  app.querySelectorAll('[data-resets-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetsFilter = btn.dataset.resetsFilter || 'all'
      render()
    })
  })
  app.querySelectorAll('[data-open-resets]').forEach((chart) => {
    chart.addEventListener('click', () => {
      resetsFilter = chart.dataset.openResets
      resetsOpen = true
      render()
    })
  })

  const btnEmptyAdd = document.getElementById('btn-empty-add')
  if (btnEmptyAdd) {
    btnEmptyAdd.addEventListener('click', () => {
      addOpen = true
      render()
    })
  }
  const btnCloseAdd = document.getElementById('btn-close-add')
  if (btnCloseAdd) {
    btnCloseAdd.addEventListener('click', () => {
      addOpen = false
      render()
    })
  }

  const btnUpdate = document.getElementById('btn-update')
  if (btnUpdate) btnUpdate.addEventListener('click', () => void runUpdateButton())

  const btnRefresh = document.getElementById('btn-refresh')
  if (btnRefresh) {
    btnRefresh.addEventListener('click', async () => {
      if (busy) return
      busy = true
      render()
      await req('usageMonitor.state', { refresh: true }, 60000)
      busy = false
      render()
    })
  }

  // Inline rename handlers
  app.querySelectorAll('[data-start-rename]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingAccountId = btn.dataset.startRename
      editLabelDraft = btn.dataset.currentLabel || ''
      confirmRemoveId = null
      render()
    })
  })
  app.querySelectorAll('[data-rename-input]').forEach((inp) => {
    inp.addEventListener('input', (e) => (editLabelDraft = e.target.value))
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        void saveRename(inp.dataset.renameInput)
      } else if (e.key === 'Escape') {
        editingAccountId = null
        render()
      }
    })
  })
  app.querySelectorAll('[data-save-rename]').forEach((btn) => {
    btn.addEventListener('click', () => void saveRename(btn.dataset.saveRename))
  })
  app.querySelectorAll('[data-cancel-rename]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingAccountId = null
      render()
    })
  })

  // Two-step remove handlers
  app.querySelectorAll('[data-arm-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      confirmRemoveId = btn.dataset.armRemove
      render()
    })
  })
  app.querySelectorAll('[data-cancel-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      confirmRemoveId = null
      render()
    })
  })
  app.querySelectorAll('[data-confirm-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.confirmRemove
      confirmRemoveId = null
      busyAccountId = id
      render()
      await req('usageMonitor.removeAccount', { accountId: id }, 30000)
      busyAccountId = null
      render()
    })
  })

  app.querySelectorAll('[data-refresh-acc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.refreshAcc
      busyAccountId = id
      render()
      await req('usageMonitor.refreshAccount', { accountId: id }, 45000)
      busyAccountId = null
      render()
    })
  })

  app.querySelectorAll('[data-start-login]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.startLogin
      busyAccountId = id
      render()
      await req('usageMonitor.startLogin', { accountId: id }, 45000)
      busyAccountId = null
      render()
    })
  })

  app.querySelectorAll('[data-cancel-login]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void req('usageMonitor.cancelLogin', { accountId: btn.dataset.cancelLogin })
    })
  })

  app.querySelectorAll('[data-code-input]').forEach((inp) => {
    inp.addEventListener('input', (e) => {
      codeDrafts[inp.dataset.codeInput] = e.target.value
    })
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const id = inp.dataset.codeInput
        const code = (codeDrafts[id] || '').trim()
        if (code) {
          busyAccountId = id
          render()
          void req('usageMonitor.submitLoginCode', { accountId: id, code }, 45000).then((res) => {
            if (res) codeDrafts[id] = ''
            busyAccountId = null
            render()
          })
        }
      }
    })
  })

  app.querySelectorAll('[data-submit-code]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.submitCode
      const code = (codeDrafts[id] || '').trim()
      if (!code) return
      busyAccountId = id
      render()
      const res = await req('usageMonitor.submitLoginCode', { accountId: id, code }, 45000)
      if (res) codeDrafts[id] = ''
      busyAccountId = null
      render()
    })
  })

  app.querySelectorAll('[data-seed-host]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.seedHost
      busyAccountId = id
      render()
      await req('usageMonitor.seedFromHost', { accountId: id }, 45000)
      busyAccountId = null
      render()
    })
  })

  app.querySelectorAll('[data-signout-acc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.signoutAcc
      busyAccountId = id
      render()
      await req('usageMonitor.signOut', { accountId: id }, 30000)
      busyAccountId = null
      render()
    })
  })

  app.querySelectorAll('[data-open-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await orca.shell.openExternal(btn.dataset.openUrl)
      } catch (err) {
        actionError = err && err.message ? err.message : String(err)
        render()
      }
    })
  })

  app.querySelectorAll('[data-copy-text]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await copyTextReliable(btn.dataset.copyText)
      if (ok) {
        copiedKey = btn.dataset.copyKey
        render()
        setTimeout(() => {
          if (copiedKey === btn.dataset.copyKey) {
            copiedKey = null
            render()
          }
        }, 1400)
      } else {
        actionError = 'Could not copy automatically — select the text and press ⌘C.'
        render()
      }
    })
  })

  // Add account form bindings (works in both inline card and settings)
  const selProv = document.getElementById('sel-new-provider')
  if (selProv) {
    selProv.addEventListener('change', (e) => {
      drafts.newProvider = e.target.value
      render()
    })
  }
  const inpLabel = document.getElementById('inp-new-label')
  if (inpLabel) inpLabel.addEventListener('input', (e) => (drafts.newLabel = e.target.value))
  const inpEmail = document.getElementById('inp-new-email')
  if (inpEmail) inpEmail.addEventListener('input', (e) => (drafts.newEmailHint = e.target.value))

  const btnAdd = document.getElementById('btn-add-account')
  if (btnAdd) {
    btnAdd.addEventListener('click', async () => {
      const label = drafts.newLabel.trim() || providerLabel(drafts.newProvider)
      const payload = {
        provider: drafts.newProvider,
        label
      }
      if (drafts.newProvider === 'claude' && drafts.newEmailHint.trim()) {
        payload.emailHint = drafts.newEmailHint.trim()
      }
      const res = await req('usageMonitor.addAccount', payload)
      if (res) {
        drafts.newLabel = ''
        drafts.newEmailHint = ''
        addOpen = false
        settingsOpen = false
        render()
      }
    })
  }

  const swGemini3p = document.getElementById('sw-gemini-3p')
  if (swGemini3p) {
    swGemini3p.addEventListener('click', async () => {
      const nextVal = !Boolean(state && state.showGeminiThirdParty)
      if (state) state.showGeminiThirdParty = nextVal
      render()
      await req('usageMonitor.setDisplayPrefs', { showGeminiThirdParty: nextVal }, 25000)
    })
  }

  // Server connection bindings
  const inpUrl = document.getElementById('inp-remote-url')
  if (inpUrl) inpUrl.addEventListener('input', (e) => (drafts.remoteUrl = e.target.value))
  const inpTok = document.getElementById('inp-remote-token')
  if (inpTok) inpTok.addEventListener('input', (e) => (drafts.remoteToken = e.target.value))

  const btnConn = document.getElementById('btn-connect-remote')
  if (btnConn) {
    btnConn.addEventListener('click', async () => {
      const url = (drafts.remoteUrl || state.remoteUrl || '').trim()
      if (!url) return
      const input = drafts.remoteToken.trim() ? { url, token: drafts.remoteToken.trim() } : { url }
      await req('usageMonitor.setRemote', input, 45000)
      drafts.remoteToken = ''
      render()
    })
  }
  const btnDisc = document.getElementById('btn-disconnect-remote')
  if (btnDisc) {
    btnDisc.addEventListener('click', async () => {
      drafts.remoteUrl = ''
      drafts.remoteToken = ''
      await req('usageMonitor.setRemote', { url: '', token: '' }, 45000)
    })
  }

  wireCardDragAndDrop()
}

orca.plugin.on('usageMonitor.updated', (next) => {
  if (!dragAccountId && !editingAccountId) {
    state = next
    syncLoginPolling()
    if (!next.remoteError) actionError = null
    render()
  }
})

function syncThemeFromSurface() {
  const bg = getComputedStyle(document.body).backgroundColor || ''
  const m = bg.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i)
  let isLight = false
  if (m) {
    const lum = (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255
    isLight = lum > 0.55
  } else if (window.matchMedia) {
    isLight = window.matchMedia('(prefers-color-scheme: light)').matches
  }
  const next = isLight ? 'light' : 'dark'
  if (document.documentElement.dataset.theme !== next) {
    document.documentElement.dataset.theme = next
  }
}
syncThemeFromSurface()
new MutationObserver(() => syncThemeFromSurface()).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['style', 'class', 'data-theme']
})
if (document.head) {
  new MutationObserver(() => syncThemeFromSurface()).observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true
  })
}
window.addEventListener('load', syncThemeFromSurface)
if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', syncThemeFromSurface)
}

render()
void req('usageMonitor.state', { refresh: false }, 60000)
void loadResetIntel(false)
void checkUpdate()
setInterval(() => void loadResetIntel(false), 15 * 60 * 1000)
setInterval(() => void checkUpdate(), 6 * 60 * 60 * 1000)
setInterval(() => {
  if (
    state &&
    !settingsOpen &&
    !addOpen &&
    !editingAccountId &&
    !dragAccountId &&
    !confirmRemoveId &&
    !Object.values(codeDrafts).some((v) => v && v.length > 0)
  ) {
    render()
  }
}, 30000)
