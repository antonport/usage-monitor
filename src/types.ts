export type ProviderKind = 'claude' | 'codex' | 'gemini'

export type StatusTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export type AccountSlotConfig = {
  id: string
  provider: ProviderKind
  label: string
  /** Optional hint email passed to claude auth login --email. */
  emailHint?: string
}

export type UsageBucket = {
  id: string
  label: string
  group?: string | null
  window: '5h' | 'weekly' | 'monthly' | 'other'
  /** Percentage used (0..100). */
  usedPercent: number
  /** Percentage remaining (0..100). */
  remainingPercent: number
  resetsAt: number | null
  resetLabel: string | null
}

export type LoginSessionState = {
  accountId: string
  provider: ProviderKind
  status: 'starting' | 'awaiting_browser' | 'awaiting_code' | 'completed' | 'failed'
  authUrl: string | null
  deviceCode: string | null
  needsCodePaste: boolean
  message: string
  startedAt: number
}

export type AccountUsageSnapshot = {
  id: string
  provider: ProviderKind
  label: string
  profileDir: string
  status: 'ok' | 'signed_out' | 'needs_reauth' | 'error' | 'cli_missing'
  email: string | null
  orgName: string | null
  planType: string | null
  buckets: UsageBucket[]
  extraInfo: string | null
  error: string | null
  updatedAt: number | null
  rateLimitedUntil?: number | null
  loginSession: LoginSessionState | null
}

export type UsageMonitorSnapshot = {
  collectedAt: number
  statusText: string
  statusTone: StatusTone
  accounts: AccountUsageSnapshot[]
  cliStatus: {
    claude: boolean
    codex: boolean
    agy: boolean
  }
  mode?: 'local' | 'remote'
  remoteUrl?: string
  remoteConnected?: boolean
  remoteError?: string | null
  showGeminiThirdParty?: boolean
}
