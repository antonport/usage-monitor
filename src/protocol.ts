import type { PluginUpdateResult, PluginUpdateStatus } from './self-update'
import type { ProviderKind, SiResetsSnapshot, UsageMonitorSnapshot } from './types'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Return the current multi-account Usage Monitor snapshot. */
    'usageMonitor.state': { input?: { refresh?: boolean }; output: UsageMonitorSnapshot }
    /** Refresh a single account slot immediately. */
    'usageMonitor.refreshAccount': {
      input: { accountId: string }
      output: UsageMonitorSnapshot
    }
    /** Start an independent login session (OAuth URL / device code) for an account slot. */
    'usageMonitor.startLogin': {
      input: { accountId: string }
      output: UsageMonitorSnapshot
    }
    /** Submit a pasted OAuth authorization code to a waiting login session (Claude or Gemini/agy). */
    'usageMonitor.submitLoginCode': {
      input: { accountId: string; code: string }
      output: UsageMonitorSnapshot
    }
    /** Cancel an in-progress login session. */
    'usageMonitor.cancelLogin': {
      input: { accountId: string }
      output: UsageMonitorSnapshot
    }
    /** Seed an empty isolated slot by copying credentials from the host's existing CLI login (optional shortcut). */
    'usageMonitor.seedFromHost': {
      input: { accountId: string; sourceHint?: string }
      output: UsageMonitorSnapshot
    }
    /** Sign out and delete isolated credentials for a single account slot. */
    'usageMonitor.signOut': {
      input: { accountId: string }
      output: UsageMonitorSnapshot
    }
    /** Add a new independent account slot. */
    'usageMonitor.addAccount': {
      input: { provider: ProviderKind; label: string; emailHint?: string }
      output: UsageMonitorSnapshot
    }
    /** Rename or update an account slot's label/emailHint. */
    'usageMonitor.updateAccount': {
      input: { accountId: string; label?: string; emailHint?: string }
      output: UsageMonitorSnapshot
    }
    /** Remove an account slot and its isolated credentials. */
    'usageMonitor.removeAccount': {
      input: { accountId: string }
      output: UsageMonitorSnapshot
    }
    /** Persist custom order of account slots. */
    'usageMonitor.reorderAccounts': {
      input: { ids: string[] }
      output: UsageMonitorSnapshot
    }
    /** Connect or disconnect the panel from a remote headless Usage Monitor server (e.g. orca://my-dev-box). */
    'usageMonitor.setRemote': {
      input: { url: string; token?: string }
      output: UsageMonitorSnapshot
    }
    /** Persist panel display preferences (e.g. showing third-party Claude/GPT buckets on Gemini cards). */
    'usageMonitor.setDisplayPrefs': {
      input: { showGeminiThirdParty: boolean }
      output: UsageMonitorSnapshot
    }
    /** Fetch community reset history & prognosis from si-resets.com trackers. */
    'usageMonitor.resetIntel': {
      input?: { refresh?: boolean }
      output: SiResetsSnapshot
    }
    /** Check GitHub for a newer plugin commit. */
    'usageMonitor.checkUpdate': { output: PluginUpdateStatus }
    /** Run `orca plugin update` for this plugin. */
    'usageMonitor.applyUpdate': { input: { pluginKey: string }; output: PluginUpdateResult }
    /** Copy text to the desktop clipboard via OS clipboard utility (fallback for sandboxed iframe). */
    'usageMonitor.copyText': { input: { text: string }; output: { copied: boolean } }
  }

  interface PluginPanelEvents {
    'usageMonitor.updated': UsageMonitorSnapshot
  }
}
