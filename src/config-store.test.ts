import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  addAccountSlot,
  loadAccountSlots,
  profileDirForAccount,
  removeAccountSlot,
  reorderAccountSlots,
  resolveUsagePaths,
  seedProfileFromHost,
  updateAccountSlot
} from './config-store'
import { readCopilotProfileToken } from './providers/copilot'

describe('config-store account CRUD and ordering', () => {
  it('supports add, rename, reorder, and removing down to zero accounts without resurrecting defaults', () => {
    const dir = mkdtempSync(join(tmpdir(), 'usage-cfg-test-'))
    try {
      const paths = resolveUsagePaths(dir)
      // Initial defaults before config.json exists
      assert.equal(loadAccountSlots(paths).length, 5)
      assert.ok(loadAccountSlots(paths).some((a) => a.provider === 'copilot'))

      // Add a 6th custom account
      const added = addAccountSlot(paths, { provider: 'claude', label: 'Work Claude' })
      assert.equal(added.length, 6)
      const created = added[5]
      assert.equal(created.label, 'Work Claude')

      // Rename it
      const renamed = updateAccountSlot(paths, created.id, { label: 'Team Claude' })
      assert.equal(renamed.find((a) => a.id === created.id)?.label, 'Team Claude')

      // Reorder: move it to index 0
      const reordered = reorderAccountSlots(paths, [created.id, 'codex-1'])
      assert.equal(reordered[0].id, created.id)
      assert.equal(reordered[1].id, 'codex-1')
      assert.equal(reordered.length, 6)

      // Seed a copilot slot from a host apps.json hint
      const copilotSlot = reordered.find((a) => a.provider === 'copilot')!
      const mockApps = join(dir, 'apps.json')
      writeFileSync(
        mockApps,
        JSON.stringify({ 'github.com:Iv1.test': { user: 'octocat', oauth_token: 'gho_seedtest' } }),
        'utf8'
      )
      const seedRes = seedProfileFromHost(paths, copilotSlot, mockApps)
      assert.equal(seedRes.seeded, true)
      const creds = readCopilotProfileToken(profileDirForAccount(paths, copilotSlot.id))
      assert.equal(creds?.token, 'gho_seedtest')
      assert.equal(creds?.login, 'octocat')

      // Remove every account down to 0 — stays empty!
      for (const acc of reordered) {
        removeAccountSlot(paths, acc.id)
      }
      assert.deepEqual(loadAccountSlots(paths), [])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
