import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  addAccountSlot,
  loadAccountSlots,
  removeAccountSlot,
  reorderAccountSlots,
  resolveUsagePaths,
  updateAccountSlot
} from './config-store'

describe('config-store account CRUD and ordering', () => {
  it('supports add, rename, reorder, and removing down to zero accounts without resurrecting defaults', () => {
    const dir = mkdtempSync(join(tmpdir(), 'usage-cfg-test-'))
    try {
      const paths = resolveUsagePaths(dir)
      // Initial defaults before config.json exists
      assert.equal(loadAccountSlots(paths).length, 4)

      // Add a 5th custom account
      const added = addAccountSlot(paths, { provider: 'claude', label: 'Work Claude' })
      assert.equal(added.length, 5)
      const created = added[4]
      assert.equal(created.label, 'Work Claude')

      // Rename it
      const renamed = updateAccountSlot(paths, created.id, { label: 'Team Claude' })
      assert.equal(renamed.find((a) => a.id === created.id)?.label, 'Team Claude')

      // Reorder: move it to index 0
      const reordered = reorderAccountSlots(paths, [created.id, 'codex-1'])
      assert.equal(reordered[0].id, created.id)
      assert.equal(reordered[1].id, 'codex-1')
      assert.equal(reordered.length, 5)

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
