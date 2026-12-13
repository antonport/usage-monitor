import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseCopilotJsonCredentials, parseGhHostsYamlToken } from './providers/copilot'
import type { AccountSlotConfig, ProviderKind } from './types'

export const DEFAULT_ACCOUNTS: AccountSlotConfig[] = [
  { id: 'anthropic-1', provider: 'claude', label: 'Anthropic #1' },
  { id: 'anthropic-2', provider: 'claude', label: 'Anthropic #2' },
  { id: 'codex-1', provider: 'codex', label: 'Codex' },
  { id: 'gemini-1', provider: 'gemini', label: 'Gemini / Antigravity' },
  { id: 'copilot-1', provider: 'copilot', label: 'GitHub Copilot' }
]

export type UsagePaths = {
  homeDir: string
  configPath: string
  profilesDir: string
  cachePath: string
  tokenPath: string
}

export function resolveUsageHome(override?: string): string {
  const raw = override?.trim() || process.env.ORCA_USAGE_HOME?.trim()
  return raw || join(homedir(), '.orca', 'usage-monitor')
}

export function resolveUsagePaths(homeOverride?: string): UsagePaths {
  const homeDir = resolveUsageHome(homeOverride)
  return {
    homeDir,
    configPath: join(homeDir, 'config.json'),
    profilesDir: join(homeDir, 'profiles'),
    cachePath: join(homeDir, 'cache.json'),
    tokenPath: join(homeDir, 'api.token')
  }
}

export function profileDirForAccount(paths: UsagePaths, accountId: string): string {
  const safeId = accountId.replace(/[^a-zA-Z0-9._-]/g, '_')
  const dir = join(paths.profilesDir, safeId)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    // ignore on non-POSIX
  }
  return dir
}

function readJsonSafe<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, path)
}

export function loadAccountSlots(paths: UsagePaths): AccountSlotConfig[] {
  if (!existsSync(paths.configPath)) {
    return DEFAULT_ACCOUNTS.map((a) => ({ ...a }))
  }
  const raw = readJsonSafe<{ accounts?: unknown }>(paths.configPath, {})
  if (!Array.isArray(raw.accounts)) {
    return DEFAULT_ACCOUNTS.map((a) => ({ ...a }))
  }
  const slots: AccountSlotConfig[] = []
  const seen = new Set<string>()
  for (const item of raw.accounts) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const provider = rec.provider
    const label = typeof rec.label === 'string' ? rec.label.trim() : ''
    if (!id || seen.has(id)) continue
    if (
      provider !== 'claude' &&
      provider !== 'codex' &&
      provider !== 'gemini' &&
      provider !== 'copilot'
    ) {
      continue
    }
    seen.add(id)
    slots.push({
      id,
      provider,
      label: label || id,
      emailHint: typeof rec.emailHint === 'string' && rec.emailHint.trim() ? rec.emailHint.trim() : undefined
    })
  }
  return slots
}

export function saveAccountSlots(paths: UsagePaths, accounts: AccountSlotConfig[]): void {
  writeJsonAtomic(paths.configPath, { accounts })
}

export function addAccountSlot(
  paths: UsagePaths,
  input: { provider: ProviderKind; label: string; emailHint?: string }
): AccountSlotConfig[] {
  const current = loadAccountSlots(paths)
  const prefix = input.provider === 'claude' ? 'anthropic' : input.provider
  let n = 1
  while (current.some((a) => a.id === `${prefix}-${n}`)) n += 1
  const next: AccountSlotConfig = {
    id: `${prefix}-${n}`,
    provider: input.provider,
    label: input.label.trim() || `${prefix} #${n}`,
    emailHint: input.emailHint?.trim() || undefined
  }
  const updated = [...current, next]
  saveAccountSlots(paths, updated)
  return updated
}

export function updateAccountSlot(
  paths: UsagePaths,
  accountId: string,
  patch: { label?: string; emailHint?: string }
): AccountSlotConfig[] {
  const current = loadAccountSlots(paths)
  const updated = current.map((a) => {
    if (a.id !== accountId) return a
    return {
      ...a,
      label: patch.label !== undefined && patch.label.trim() ? patch.label.trim() : a.label,
      emailHint:
        patch.emailHint !== undefined
          ? patch.emailHint.trim() || undefined
          : a.emailHint
    }
  })
  saveAccountSlots(paths, updated)
  return updated
}

export function removeAccountSlot(paths: UsagePaths, accountId: string): AccountSlotConfig[] {
  const current = loadAccountSlots(paths)
  const updated = current.filter((a) => a.id !== accountId)
  saveAccountSlots(paths, updated)
  const dir = join(paths.profilesDir, accountId.replace(/[^a-zA-Z0-9._-]/g, '_'))
  rmSync(dir, { recursive: true, force: true })
  return updated
}

export function reorderAccountSlots(paths: UsagePaths, ids: string[]): AccountSlotConfig[] {
  const current = loadAccountSlots(paths)
  const byId = new Map(current.map((a) => [a.id, a]))
  const ordered: AccountSlotConfig[] = []
  for (const id of ids) {
    const hit = byId.get(id)
    if (hit) {
      ordered.push(hit)
      byId.delete(id)
    }
  }
  for (const remaining of byId.values()) {
    ordered.push(remaining)
  }
  saveAccountSlots(paths, ordered)
  return ordered
}

export function clearProfileCredentials(paths: UsagePaths, accountId: string): void {
  const dir = join(paths.profilesDir, accountId.replace(/[^a-zA-Z0-9._-]/g, '_'))
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
}

/**
 * Optional convenience: copy an already-authenticated host CLI credential file into
 * this slot's isolated profile directory so it remains independent going forward.
 */
export function seedProfileFromHost(
  paths: UsagePaths,
  slot: AccountSlotConfig,
  sourceHint?: string
): { seeded: boolean; detail: string } {
  const dir = profileDirForAccount(paths, slot.id)
  const home = homedir()

  if (slot.provider === 'claude') {
    const candidates: string[] = []
    if (sourceHint && existsSync(sourceHint)) {
      candidates.push(sourceHint)
    }
    // Check Orca managed claude profiles + default ~/.claude
    const orcaProfilesDir = join(home, '.config', 'orca', 'claude-profiles')
    if (existsSync(orcaProfilesDir)) {
      try {
        for (const sub of readdirSync(orcaProfilesDir)) {
          const cred = join(orcaProfilesDir, sub, 'home', '.credentials.json')
          if (existsSync(cred)) candidates.push(cred)
        }
      } catch {
        // ignore
      }
    }
    const defaultCred = join(home, '.claude', '.credentials.json')
    if (existsSync(defaultCred)) candidates.push(defaultCred)

    // Pick candidate matching slot index if multiple exist (e.g. anthropic-1 -> 0, anthropic-2 -> 1)
    const idxMatch = /(\d+)$/.exec(slot.id)
    const preferredIdx = idxMatch ? Math.max(0, Number(idxMatch[1]) - 1) : 0
    const chosen = candidates[preferredIdx] ?? candidates[0]
    if (!chosen) {
      return { seeded: false, detail: 'No existing host Claude credentials found.' }
    }
    const dest = join(dir, '.credentials.json')
    copyFileSync(chosen, dest)
    chmodSync(dest, 0o600)
    // Also copy .claude.json account metadata if sitting alongside .credentials.json
    const metaSrc = join(dirname(chosen), '.claude.json')
    if (existsSync(metaSrc)) {
      try {
        copyFileSync(metaSrc, join(dir, '.claude.json'))
      } catch {
        // optional
      }
    }
    return { seeded: true, detail: `Copied Claude credentials into isolated profile ${slot.id}.` }
  }

  if (slot.provider === 'codex') {
    const src = join(home, '.codex', 'auth.json')
    if (!existsSync(src)) {
      return { seeded: false, detail: 'No host ~/.codex/auth.json found.' }
    }
    const dest = join(dir, 'auth.json')
    copyFileSync(src, dest)
    chmodSync(dest, 0o600)
    const cfgSrc = join(home, '.codex', 'config.toml')
    if (existsSync(cfgSrc)) {
      try {
        copyFileSync(cfgSrc, join(dir, 'config.toml'))
      } catch {
        // optional
      }
    }
    return { seeded: true, detail: `Copied Codex auth.json into isolated profile ${slot.id}.` }
  }

  if (slot.provider === 'gemini') {
    const srcDir = join(home, '.gemini', 'antigravity-cli')
    const tokenSrc = join(srcDir, 'antigravity-oauth-token')
    if (!existsSync(tokenSrc)) {
      return { seeded: false, detail: 'No host ~/.gemini/antigravity-cli/antigravity-oauth-token found.' }
    }
    const destDir = join(dir, '.gemini', 'antigravity-cli')
    mkdirSync(destDir, { recursive: true, mode: 0o700 })
    const tokenDest = join(destDir, 'antigravity-oauth-token')
    copyFileSync(tokenSrc, tokenDest)
    chmodSync(tokenDest, 0o600)
    for (const extra of ['settings.json', 'installation_id', 'jetski_state.pbtxt']) {
      const s = join(srcDir, extra)
      if (existsSync(s)) {
        try {
          copyFileSync(s, join(destDir, extra))
        } catch {
          // optional
        }
      }
    }
    return { seeded: true, detail: `Copied Antigravity OAuth token into isolated profile ${slot.id}.` }
  }

  if (slot.provider === 'copilot') {
    let token: string | null = null
    let login: string | null = null
    let sourceLabel = ''

    const tryJsonFile = (filePath: string, label: string) => {
      if (token || !existsSync(filePath)) return
      try {
        const parsed = parseCopilotJsonCredentials(readFileSync(filePath, 'utf8'))
        if (parsed?.token) {
          token = parsed.token
          login = parsed.login
          sourceLabel = label
        }
      } catch {
        // ignore
      }
    }

    const tryYamlFile = (filePath: string, label: string) => {
      if (token || !existsSync(filePath)) return
      try {
        const parsed = parseGhHostsYamlToken(readFileSync(filePath, 'utf8'))
        if (parsed.token) {
          token = parsed.token
          login = parsed.login
          sourceLabel = label
        }
      } catch {
        // ignore
      }
    }

    if (sourceHint && existsSync(sourceHint)) {
      if (sourceHint.endsWith('.yml') || sourceHint.endsWith('.yaml')) {
        tryYamlFile(sourceHint, sourceHint)
      } else {
        tryJsonFile(sourceHint, sourceHint)
      }
    }

    tryJsonFile(join(home, '.config', 'github-copilot', 'apps.json'), '~/.config/github-copilot/apps.json')
    tryJsonFile(join(home, '.config', 'github-copilot', 'hosts.json'), '~/.config/github-copilot/hosts.json')
    tryYamlFile(join(home, '.config', 'gh', 'hosts.yml'), '~/.config/gh/hosts.yml')

    if (!token) {
      const ghBin = resolveCliBinary('gh')
      if (ghBin) {
        const res = spawnSync(ghBin, ['auth', 'token', '--hostname', 'github.com'], {
          encoding: 'utf8',
          timeout: 5_000
        })
        if (res.status === 0 && res.stdout.trim()) {
          token = res.stdout.trim()
          sourceLabel = 'gh auth token'
          const hostsYml = join(home, '.config', 'gh', 'hosts.yml')
          if (existsSync(hostsYml)) {
            try {
              login = parseGhHostsYamlToken(readFileSync(hostsYml, 'utf8')).login
            } catch {
              // optional
            }
          }
        }
      }
    }

    if (!token) {
      return {
        seeded: false,
        detail: 'No host GitHub Copilot or `gh` CLI login found. Use Sign In instead.'
      }
    }

    // Clear any stale gh hosts.yml in this slot so auth.json is unambiguous
    rmSync(join(dir, 'hosts.yml'), { force: true })
    const dest = join(dir, 'auth.json')
    writeFileSync(
      dest,
      JSON.stringify(
        {
          accessToken: token,
          login,
          source: sourceLabel,
          createdAt: Date.now()
        },
        null,
        2
      ) + '\n',
      { encoding: 'utf8', mode: 0o600 }
    )
    chmodSync(dest, 0o600)
    return {
      seeded: true,
      detail: `Copied GitHub credentials (${sourceLabel}) into isolated profile ${slot.id}.`
    }
  }

  return { seeded: false, detail: 'Unsupported provider.' }
}

export function resolveCliBinary(name: 'claude' | 'codex' | 'agy' | 'gh'): string | null {
  const home = homedir()
  const envOverride =
    name === 'claude'
      ? process.env.CLAUDE_BIN
      : name === 'codex'
        ? process.env.CODEX_BIN
        : name === 'gh'
          ? process.env.GH_BIN
          : process.env.AGY_BIN
  const candidates = [
    envOverride?.trim(),
    join(home, '.local', 'bin', name),
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`
  ].filter((v): v is string => Boolean(v))

  for (const bin of candidates) {
    if (existsSync(bin)) return bin
  }
  const pathDirs = (process.env.PATH ?? '').split(':')
  for (const dir of pathDirs) {
    if (!dir) continue
    const full = join(dir, name)
    if (existsSync(full)) return full
  }
  return null
}
