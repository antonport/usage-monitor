import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  extractAgyAuthUrl,
  extractClaudeAuthUrl,
  extractCodexDeviceAuth,
  extractGitHubDeviceAuth
} from './login-manager'

describe('login-manager URL and device-code extractors', () => {
  it('extracts Codex device auth URL and one-time code', () => {
    const sample = `
1. Open this link in your browser and sign in to your account
   https://auth.openai.com/codex/device

2. Enter this one-time code (expires in 15 minutes)
   J5O7-D4OSQ
`
    const parsed = extractCodexDeviceAuth(sample)
    assert.equal(parsed.authUrl, 'https://auth.openai.com/codex/device')
    assert.equal(parsed.deviceCode, 'J5O7-D4OSQ')
  })

  it('extracts Claude OAuth authorize URL', () => {
    const sample = `Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?z-test123\nPaste code here if prompted > `
    assert.equal(extractClaudeAuthUrl(sample), 'https://claude.ai/oauth/authorize?z-test123')
  })

  it('extracts wrapped agy Google OAuth URL', () => {
    const sample = [
      'Open the URL below in your browser:',
      '────────────────────────────────────',
      'https://accounts.google.com/o/oauth2/auth?access_type=offline&',
      'client_id=12345&response_type=code&state=abcXYZ',
      '────────────────────────────────────',
      '(1–20 of 26 lines)'
    ].join('\n')
    assert.equal(
      extractAgyAuthUrl(sample),
      'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=12345&response_type=code&state=abcXYZ'
    )
  })

  it('extracts GitHub CLI device auth URL and one-time code for Copilot login', () => {
    const sample = [
      '! First copy your one-time code: 144F-4164',
      'Press Enter to open https://github.com/login/device in your browser...'
    ].join('\n')
    const parsed = extractGitHubDeviceAuth(sample)
    assert.equal(parsed.authUrl, 'https://github.com/login/device')
    assert.equal(parsed.deviceCode, '144F-4164')
  })
})
