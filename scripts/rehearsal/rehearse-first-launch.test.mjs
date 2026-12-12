import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'

import { rewriteProfile } from './rehearse-first-launch.mjs'

const profile = path.join('/', 'Users', 'k', 'Library', 'Application Support', 'memrynote')
const work = path.join('/', 'Users', 'k', 'Documents', 'Work')
const other = path.join('/', 'Volumes', 'Ext', 'Other')
const out = path.join('/', 'tmp', 'rehearsal')
const paths = {
  profile,
  profileCopy: path.join(out, 'profile'),
  vaults: new Map([[work, path.join(out, 'vaults', '1-Work')]])
}

const config = (extra = {}) => ({
  currentVault: work,
  vaults: [
    { path: work, name: 'Work', vaultUuid: 'u-1' },
    { path: other, name: 'Other' },
    { path: path.join(profile, 'Sandbox'), name: 'Sandbox' }
  ],
  locale: 'tr',
  ...extra
})

test('the copy names only the copies, the Sandbox inside the profile copy', () => {
  const journal = {
    writtenAt: 1,
    entries: [
      { absolutePath: path.join(work, 'notes', 'a.md'), content: 'a', sha256: 'x' },
      { absolutePath: path.join(other, 'b.md'), content: 'b', sha256: 'y' }
    ]
  }
  const result = rewriteProfile(config(), journal, paths)
  assert.deepEqual(result.config, {
    currentVault: path.join(out, 'vaults', '1-Work'),
    vaults: [
      { path: path.join(out, 'vaults', '1-Work'), name: 'Work', vaultUuid: 'u-1' },
      { path: path.join(out, 'profile', 'Sandbox'), name: 'Sandbox' }
    ],
    locale: 'tr'
  })
  assert.equal(
    result.journal.entries[0].absolutePath,
    path.join(out, 'vaults', '1-Work', 'notes', 'a.md')
  )
  // Outside every copied vault: the replay counts it `otherVault` and writes nothing.
  assert.equal(result.journal.entries[1].absolutePath, path.join(other, 'b.md'))
})

test('a current vault that was not copied is cleared', () => {
  const result = rewriteProfile(config({ currentVault: other }), null, paths)
  assert.equal(result.config.currentVault, null)
  assert.equal(result.journal, null)
})

test('any other key that still names a real vault or the profile stops the rehearsal', () => {
  for (const leak of [work, path.join(work, 'x'), path.join(profile, 'crdt-stores')]) {
    assert.throws(
      () => rewriteProfile(config({ futureSetting: { dir: leak } }), null, paths),
      /a real path is left/
    )
  }
})

test('a vault whose name only starts like a copied one is not taken for it', () => {
  const sibling = `${work} 2`
  const result = rewriteProfile(
    config({ vaults: [{ path: work }, { path: sibling }], currentVault: sibling }),
    null,
    paths
  )
  assert.deepEqual(
    result.config.vaults.map((v) => v.path),
    [path.join(out, 'vaults', '1-Work')]
  )
  assert.equal(result.config.currentVault, null)
})
