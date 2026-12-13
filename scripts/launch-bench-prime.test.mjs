import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'

import { LOCAL_STORAGE_FILE, firstNote, primeTabState } from './launch-bench-prime.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'launch-bench-prime-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

let count = 0
function scratch(name) {
  count += 1
  const dir = path.join(root, `${count}-${name}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

// The columns of the core `notes` table (`0002_projections.sql`) the priming reads.
const NOTES_TABLE =
  "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, file_type TEXT NOT NULL DEFAULT 'markdown', deleted_at INTEGER)"

function vaultWithNotes(rows) {
  const vault = scratch('vault')
  mkdirSync(path.join(vault, '.memry', 'core'), { recursive: true })
  if (rows) {
    const db = new DatabaseSync(path.join(vault, '.memry', 'core', 'data.db'))
    db.exec(NOTES_TABLE)
    const insert = db.prepare('INSERT INTO notes VALUES (?, ?, ?, ?)')
    for (const row of rows) {
      insert.run(...row)
    }
    db.close()
  }
  return vault
}

function readPriming(profile) {
  return JSON.parse(readFileSync(path.join(profile, LOCAL_STORAGE_FILE), 'utf8'))
}

/** The active tab of a stored tab state, as `readRestoredActiveTab` (`lib/launch-restore.ts`) finds it. */
function restoredTab(raw) {
  const state = JSON.parse(raw)
  assert.ok(
    state.version && state.tabGroups && state.layout,
    'the renderer would ignore this state'
  )
  const group = state.tabGroups[state.activeGroupId]
  return group.tabs.find((tab) => tab.id === group.activeTabId)
}

describe('firstNote', () => {
  it('reads the first live markdown note of the core database', () => {
    const vault = vaultWithNotes([
      ['a-deleted', 'Gone', 'markdown', 5],
      ['b-pdf', 'Scan', 'pdf', null],
      ['c-note', 'Kept', 'markdown', null],
      ['d-note', 'Later', 'markdown', null]
    ])
    assert.deepEqual(firstNote(vault), { id: 'c-note', title: 'Kept' })
  })

  it('is null before the app created the database', () => {
    assert.equal(firstNote(vaultWithNotes(null)), null)
  })
})

describe('primeTabState', () => {
  it('writes a pending import file restoring the note under both spellings of the vault', async () => {
    const vault = vaultWithNotes([['n1', 'First', 'markdown', null]])
    const link = path.join(scratch('link'), 'vault')
    symlinkSync(vault, link)
    const profile = scratch('profile')

    await primeTabState({ executable: '/nonexistent', env: {}, profile, vault: link })

    const file = readPriming(profile)
    assert.equal(file.version, 1)
    assert.equal(file.origin, 'file://')
    assert.equal(file.pending, true)
    assert.deepEqual(
      Object.keys(file.entries).toSorted(),
      [`memry_tab_state:${link}`, `memry_tab_state:${realpathSync.native(vault)}`].toSorted()
    )
    for (const raw of Object.values(file.entries)) {
      // localStorage holds strings; the shell sets no other value (`migration::local_storage`).
      assert.equal(typeof raw, 'string')
      assert.deepEqual(
        { type: restoredTab(raw).type, entityId: restoredTab(raw).entityId },
        { type: 'note', entityId: 'n1' }
      )
    }
  })

  it('leaves a profile that has an import file alone', async () => {
    const vault = vaultWithNotes([['n1', 'First', 'markdown', null]])
    const profile = scratch('profile')
    const applied = '{"version":1,"pending":false,"entries":{}}\n'
    writeFileSync(path.join(profile, LOCAL_STORAGE_FILE), applied)

    await primeTabState({ executable: '/nonexistent', env: {}, profile, vault })

    assert.equal(readFileSync(path.join(profile, LOCAL_STORAGE_FILE), 'utf8'), applied)
  })

  it(
    'indexes a vault the app never opened on a throwaway profile, not the bench one',
    { skip: process.platform === 'win32' && 'the fake app is a shebang script' },
    async () => {
      const vault = vaultWithNotes(null)
      const profile = scratch('profile')
      const seen = path.join(scratch('seen'), 'data-dir')
      // Stands in for the app: opens `currentVault` of its data dir, indexes one note, runs
      // until SIGTERM.
      const app = path.join(scratch('app'), 'fake-app.mjs')
      writeFileSync(
        app,
        `#!${process.execPath}
import { writeFileSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
const dataDir = process.env.MEMRY_APP_DATA_DIR
writeFileSync(${JSON.stringify(seen)}, dataDir)
const vault = JSON.parse(readFileSync(dataDir + '/memry-config.json', 'utf8')).currentVault
const db = new DatabaseSync(vault + '/.memry/core/data.db')
db.exec(${JSON.stringify(NOTES_TABLE)})
db.prepare('INSERT INTO notes VALUES (?, ?, ?, ?)').run('indexed', 'Indexed', 'markdown', null)
db.close()
process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1000)
`
      )
      chmodSync(app, 0o755)

      // The bench's launch env names the bench profile (`benchEnv`).
      const env = { ...process.env, MEMRY_APP_DATA_DIR: profile }
      await primeTabState({ executable: app, env, profile, vault })

      const dataDir = readFileSync(seen, 'utf8')
      assert.notEqual(dataDir, profile)
      assert.equal(existsSync(dataDir), false, 'the throwaway profile is removed')
      const [raw] = Object.values(readPriming(profile).entries)
      assert.equal(restoredTab(raw).entityId, 'indexed')
    }
  )
})
