import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findApproveCommand, findOwnPluginInstall } from './self-update'

describe('self-update', () => {
  it('finds git-installed usage-monitor plugin and ignores local dev entries', () => {
    const sha = 'b'.repeat(40)
    const found = findOwnPluginInstall({
      plugins: [
        { pluginKey: 'local.usage-monitor', resolvedCommit: sha },
        {
          pluginKey: 'antonport.usage-monitor',
          source: {
            url: 'https://github.com/antonport/usage-monitor.git',
            ref: 'main',
            resolvedCommit: sha
          }
        }
      ]
    })
    assert.ok(found)
    assert.equal(found.pluginKey, 'antonport.usage-monitor')
    assert.equal(found.ref, 'main')
  })

  it('extracts approval command from error payload', () => {
    assert.equal(
      findApproveCommand({
        message: 'Run `orca plugin update antonport.usage-monitor --approve ap1-xyz`.'
      }),
      'orca plugin update antonport.usage-monitor --approve ap1-xyz'
    )
  })
})
