import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  LOCAL_STORAGE_FILE,
  checkBenchVault,
  firstNote,
  primeTabState
} from './launch-bench-prime.mjs'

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

  it('leaves no WAL side file in the vault, open or closed', () => {
    const vault = vaultWithNotes(null)
    const core = path.join(vault, '.memry', 'core')
    // The core database is WAL (`storage/connection.rs`); an app holding it keeps -wal and -shm.
    const app = new DatabaseSync(path.join(core, 'data.db'))
    app.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
    app.exec(NOTES_TABLE)
    app.prepare('INSERT INTO notes VALUES (?, ?, ?, ?)').run('w1', 'In the WAL', 'markdown', null)
    const open = readdirSync(core).toSorted()
    assert.deepEqual(firstNote(vault), { id: 'w1', title: 'In the WAL' })
    assert.deepEqual(readdirSync(core).toSorted(), open)

    app.close()
    assert.deepEqual(readdirSync(core), ['data.db'])
    assert.deepEqual(firstNote(vault), { id: 'w1', title: 'In the WAL' })
    assert.deepEqual(readdirSync(core), ['data.db'], 'a closed vault gets no -wal or -shm')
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

describe('checkBenchVault', () => {
  // A home with an installed Electron and Tauri profile, and a temp dir apart from it.
  const home = scratch('home')
  const tmp = scratch('tmp')
  const env = {}
  const listed = scratch('listed')
  mkdirSync(path.join(listed, '.memry'))
  const electron = path.join(home, '.config', 'memrynote')
  const tauri = path.join(home, '.local/share', 'com.memrynote.memry')
  mkdirSync(electron, { recursive: true })
  mkdirSync(tauri, { recursive: true })
  writeFileSync(path.join(electron, 'memry-config.json'), JSON.stringify({ currentVault: null }))
  writeFileSync(
    path.join(tauri, 'memry-config.json'),
    JSON.stringify({ currentVault: null, vaults: [{ path: listed }] })
  )
  const options = { env, platform: 'linux', home, tmp }
  const vault = (parent, title) => {
    const dir = path.join(parent, `vault-${(count += 1)}`)
    mkdirSync(path.join(dir, '.memry'), { recursive: true })
    if (title) {
      writeFileSync(path.join(dir, '.memry', 'config.json'), JSON.stringify({ title }))
    }
    return dir
  }

  it('refuses a vault an installed app lists, or one under ~/Documents/Memry, even when allowed', () => {
    assert.throws(() => checkBenchVault(listed, { ...options, allow: true }), /installed app/)
    const documents = path.join(home, 'Documents', 'Memry')
    mkdirSync(documents, { recursive: true })
    assert.throws(
      () => checkBenchVault(vault(documents), { ...options, allow: true }),
      /Documents\/Memry/
    )
  })

  it('takes a temp or seeded vault, and any other only with --allow-vault', () => {
    checkBenchVault(vault(tmp), options)
    const outside = scratch('outside')
    checkBenchVault(vault(outside, 'memrynote Benchmark Vault'), options)
    const plain = vault(outside, 'Personal')
    assert.throws(() => checkBenchVault(plain, options), /--allow-vault/)
    checkBenchVault(plain, { ...options, allow: true })
    assert.throws(() => checkBenchVault(outside, options), /not a vault/)
  })
})

describe(
  'the bench CLI on a release build',
  { skip: process.platform === 'win32' && 'the fake app is a shebang script' },
  () => {
    // A finished launch as the shell logs it, and the renderer's marks with a note-readable mark.
    const LOG = `2026-12-11 10:00:00.100 [info] MemryNote 2026.1211.0 starting (packaged)
2026-12-11 10:00:00.700 [info] main window shown (ready-to-show)
2026-12-11 10:00:00.701 [info] launch timeline {
  appReadyMs: 120,
  rendererLoadedMs: 560
}
2026-12-11 10:00:01.200 [info] renderer launch marks {"fcpMs":500,"noteReadableMs":900}
`

    it('discards one launch after priming, so run 1 does not pay the import', async () => {
      const dir = scratch('cli')
      const vault = vaultWithNotes([['n1', 'First', 'markdown', null]])
      const launches = path.join(dir, 'launches')
      const app = path.join(dir, 'fake-app.cjs')
      writeFileSync(
        app,
        `#!${process.execPath}
const fs = require('node:fs')
fs.mkdirSync(process.env.MEMRY_TEST_LOG_DIR, { recursive: true })
fs.appendFileSync(process.env.MEMRY_TEST_LOG_DIR + '/main.log', process.env.FAKE_LOG)
fs.appendFileSync(process.env.FAKE_LAUNCHES, 'launch\\n')
process.on('SIGTERM', () => process.exit(0))
setInterval(() => {}, 1000)
`,
        { mode: 0o755 }
      )
      const env = { ...process.env, TMPDIR: dir, MEMRY_DEVICE: '' }
      delete env.MEMRY_E2E
      const bench = fileURLToPath(new URL('./launch-bench.mjs', import.meta.url))
      const args = [bench, '--app', app, '--vault', vault, '--profile', path.join(dir, 'profile')]
      const child = spawn(process.execPath, [...args, '--allow-vault', '--runs', '1'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...env,
          MEMRY_TEST_LOG_DIR: path.join(dir, 'logs'),
          FAKE_LAUNCHES: launches,
          FAKE_LOG: LOG
        }
      })
      let output = ''
      child.stdout.on('data', (chunk) => (output += chunk))
      child.stderr.on('data', (chunk) => (output += chunk))
      const code = await new Promise((resolve) => child.once('close', resolve))

      assert.equal(code, 0, output)
      assert.equal(readFileSync(launches, 'utf8').trim().split('\n').length, 2, output)
      const records = output.split('\n').filter((line) => line.startsWith('{"run"'))
      assert.deepEqual(
        records.map((line) => JSON.parse(line).run),
        [1],
        'the warm-up is not a run'
      )
    })
  }
)
