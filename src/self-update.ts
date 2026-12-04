import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const PLUGIN_ID_SUFFIX = '.usage-monitor'
const DEFAULT_REPO_URL = 'https://github.com/antonport/usage-monitor.git'
const COMMIT_RE = /^[0-9a-f]{40}$/

export type PluginInstall = {
  pluginKey: string
  installedCommit: string | null
  repoUrl: string
  ref: string | null
}

export type PluginUpdateStatus = {
  pluginKey: string | null
  installedCommit: string | null
  latestCommit: string | null
  updateAvailable: boolean | null
  canUpdate: boolean
  detail: string | null
}

export type PluginUpdateResult = {
  ok: boolean
  detail: string
  approveCommand: string | null
}

function orcaBin(): string {
  return process.env.ORCA_CLI_COMMAND?.trim() || 'orca'
}

function findField(value: unknown, field: string, accept: (v: string) => boolean): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findField(item, field, accept)
      if (hit) return hit
    }
    return null
  }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const own = record[field]
  if (typeof own === 'string' && accept(own)) return own
  for (const child of Object.values(record)) {
    if (child && typeof child === 'object') {
      const hit = findField(child, field, accept)
      if (hit) return hit
    }
  }
  return null
}

function collectEntries(value: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    for (const item of value) collectEntries(item, out)
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const key = record.pluginKey ?? record.key
    if (typeof key === 'string') out.push(record)
    else for (const child of Object.values(record)) collectEntries(child, out)
  }
  return out
}

export function findOwnPluginInstall(listJson: unknown): PluginInstall | null {
  const entry = collectEntries(listJson).find((e) => {
    const key = String(e.pluginKey ?? e.key)
    return key.endsWith(PLUGIN_ID_SUFFIX) && !key.startsWith('local.')
  })
  if (!entry) return null
  const ref =
    findField(entry, 'ref', (v) => v.trim().length > 0) ??
    findField(entry, 'branch', (v) => v.trim().length > 0) ??
    findField(entry, 'gitRef', (v) => v.trim().length > 0)
  return {
    pluginKey: String(entry.pluginKey ?? entry.key),
    installedCommit: findField(entry, 'resolvedCommit', (v) => COMMIT_RE.test(v)),
    repoUrl: findField(entry, 'url', (v) => /github\.com|^git@|^ssh:/.test(v)) ?? DEFAULT_REPO_URL,
    ref: ref && !COMMIT_RE.test(ref) ? ref : null
  }
}

async function runOrcaJson(args: string[], timeoutMs: number): Promise<unknown> {
  try {
    const { stdout } = await execFileAsync(orcaBin(), [...args, '--json'], {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024
    })
    return JSON.parse(stdout)
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    for (const raw of [e.stdout, e.stderr]) {
      const trimmed = raw?.trim()
      if (!trimmed) continue
      try {
        return JSON.parse(trimmed)
      } catch {
        // fall through
      }
    }
    const combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`.trim()
    const approve = findApproveCommand(combined)
    if (approve) {
      return { ok: false, message: combined.slice(0, 300), approveCommand: approve }
    }
    throw err
  }
}

async function latestCommit(repoUrl: string, ref: string | null): Promise<string | null> {
  try {
    const target = ref ? `refs/heads/${ref}` : 'HEAD'
    const { stdout } = await execFileAsync('git', ['ls-remote', repoUrl, target], {
      timeout: 20_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
    const sha = stdout.trim().split(/\s+/)[0] ?? ''
    return COMMIT_RE.test(sha) ? sha : null
  } catch {
    return null
  }
}

export async function checkForPluginUpdate(): Promise<PluginUpdateStatus> {
  let install: PluginInstall | null = null
  try {
    install = findOwnPluginInstall(await runOrcaJson(['plugin', 'list'], 20_000))
  } catch {
    install = null
  }
  if (!install) {
    return {
      pluginKey: null,
      installedCommit: null,
      latestCommit: null,
      updateAvailable: null,
      canUpdate: false,
      detail: 'Not installed from GitHub (dev folder or unknown); update it from its folder.'
    }
  }
  const latest = await latestCommit(install.repoUrl, install.ref)
  return {
    pluginKey: install.pluginKey,
    installedCommit: install.installedCommit,
    latestCommit: latest,
    updateAvailable:
      install.installedCommit && latest ? install.installedCommit !== latest : null,
    canUpdate: true,
    detail: null
  }
}

const APPROVE_COMMAND_RE = /orca plugin (?:install|update|enable) \S+(?: \S+)*? --approve \S+/

export function findApproveCommand(value: unknown): string | null {
  if (typeof value === 'string') {
    const match = APPROVE_COMMAND_RE.exec(value)
    return match ? match[0].replace(/[.`]+$/, '') : null
  }
  const children = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value as Record<string, unknown>)
      : []
  for (const child of children) {
    const hit = findApproveCommand(child)
    if (hit) return hit
  }
  return null
}

export async function applyPluginUpdate(pluginKey: string): Promise<PluginUpdateResult> {
  let json: unknown
  try {
    json = await runOrcaJson(['plugin', 'update', pluginKey], 180_000)
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      approveCommand: null
    }
  }
  const envelope = json as { ok?: boolean }
  const approveCommand = findApproveCommand(json)
  const msg = findField(json, 'message', (v) => v.trim().length > 0)
  if (envelope.ok === false) {
    return {
      ok: false,
      detail: msg ?? 'Update failed',
      approveCommand
    }
  }
  return {
    ok: true,
    detail: msg ?? 'Updated. The panel reloads with the new version.',
    approveCommand: null
  }
}
