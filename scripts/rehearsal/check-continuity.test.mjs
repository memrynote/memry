import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const script = path.join(here, 'check-continuity.mjs')
const desktopRequire = createRequire(path.join(repoRoot, 'apps/desktop/package.json'))
const Y = desktopRequire('yjs')
const { LeveldbPersistence } = desktopRequire('y-leveldb')

const VAULT_UUID = '6f1c2a40-8d1e-4c55-9b0e-2f3a4b5c6d7e'
const NOTES = ['note-a', 'note-b', 'note-c']
const SIGNED_IN = { sync: { email: 'rehearsal@example.com', deviceId: 'device-1' } }

const roots = []
after(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const templates = mkdtempSync(path.join(os.tmpdir(), 'memry-continuity-schema-'))
roots.push(templates)

/**
 * The real schemas, Electron's drizzle migrations and the core's data.db migrations, applied once
 * and copied per test. The rows reference no project, so foreign keys stay off.
 */
const schemas = new Map()
function migrated(file, dir, breakpoint) {
  if (!schemas.has(dir)) {
    const template = path.join(templates, `${schemas.size}.db`)
    const db = new DatabaseSync(template)
    for (const name of readdirSync(dir)
      .filter((n) => n.endsWith('.sql'))
      .toSorted()) {
      const sql = readFileSync(path.join(dir, name), 'utf8')
      for (const statement of breakpoint ? sql.split(breakpoint) : [sql]) db.exec(statement)
    }
    db.close()
    schemas.set(dir, template)
  }
  copyFileSync(schemas.get(dir), file)
  return new DatabaseSync(file, { enableForeignKeyConstraints: false })
}

/** Each note's edits as separate v1 updates from two clients, the way a log stores them. */
function noteEdits() {
  return Object.fromEntries(
    NOTES.map((id, n) => {
      const updates = []
      for (const client of [100 + n, 200 + n]) {
        const doc = new Y.Doc()
        doc.clientID = client
        for (const update of updates) Y.applyUpdate(doc, update)
        doc.on('update', (update) => updates.push(update))
        for (const word of ['one ', 'two ']) doc.getText('body').insert(0, `${id} ${word}`)
        doc.destroy()
      }
      return [id, updates]
    })
  )
}

/**
 * A vault Electron wrote and the core the Tauri app imported it into, both holding 3 notes,
 * 2 journal days and 2 tasks; the core also holds a tombstone of each.
 */
async function fixture({ renamedFrom } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'memry-continuity-test-'))
  roots.push(root)
  const [vault, profile, appData] = ['vault', 'profile', 'app-data'].map((name) =>
    path.join(root, name)
  )
  mkdirSync(path.join(vault, '.memry', 'core'), { recursive: true })
  mkdirSync(appData)
  const edits = noteEdits()

  const electron = migrated(
    path.join(vault, '.memry', 'data.db'),
    path.join(repoRoot, 'apps/desktop/src/main/database/drizzle-data'),
    '--> statement-breakpoint'
  )
  electron
    .prepare(
      'INSERT INTO vault_metadata (id, vault_uuid, created_at, updated_at) VALUES (?, ?, 0, 0)'
    )
    .run('singleton', VAULT_UUID)
  const noteRow = electron.prepare(
    "INSERT INTO note_metadata (id, path, title, journal_date, created_at, modified_at) VALUES (?, ?, 't', ?, '0', '0')"
  )
  NOTES.forEach((id) => noteRow.run(id, `${id}.md`, null))
  for (const day of ['2026-01-01', '2026-01-02']) noteRow.run(`j-${day}`, `journal/${day}.md`, day)
  const electronTask = electron.prepare(
    "INSERT INTO tasks (id, project_id, title, created_at, modified_at) VALUES (?, 'p', 't', '0', '0')"
  )
  for (const id of ['t1', 't2']) electronTask.run(id)
  electron.close()

  mkdirSync(profile)
  writeFileSync(
    path.join(profile, 'memry-config.json'),
    JSON.stringify({
      ...SIGNED_IN,
      ...(renamedFrom && { crdtStore: { pendingRenames: { [VAULT_UUID]: renamedFrom } } })
    })
  )
  const store = new LeveldbPersistence(path.join(profile, 'crdt-stores', renamedFrom ?? VAULT_UUID))
  for (const id of NOTES) for (const update of edits[id]) await store.storeUpdate(id, update)
  await store.destroy()

  const core = migrated(
    path.join(vault, '.memry', 'core', 'data.db'),
    path.join(repoRoot, 'crates/memry-core/src/storage/migrations/data')
  )
  const coreNote = core.prepare('INSERT INTO notes (id, title, deleted_at) VALUES (?, ?, ?)')
  NOTES.forEach((id) => coreNote.run(id, 't', null))
  coreNote.run('note-gone', 't', 1)
  const day = core.prepare('INSERT INTO journal_entries (id, date, deleted_at) VALUES (?, ?, ?)')
  day.run('j-2026-01-01', '2026-01-01', null)
  day.run('j-2026-01-02', '2026-01-02', null)
  day.run('j-2025-12-31', '2025-12-31', 1)
  const coreTask = core.prepare(
    "INSERT INTO tasks (id, title, project_id, deleted_at) VALUES (?, 't', 'p', ?)"
  )
  coreTask.run('t1', null)
  coreTask.run('t2', null)
  coreTask.run('t-gone', 1)
  // The three places a core document lives: a server snapshot with updates past its fold, the
  // `local.` namespace, and server updates alone.
  const snapshot = core.prepare(
    'INSERT INTO yjs_snapshots (doc_id, snapshot, last_seq, compacted_at) VALUES (?, ?, ?, 0)'
  )
  const update = core.prepare(
    'INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES (?, ?, ?, 0)'
  )
  const [a, b, c] = NOTES.map((id) => edits[id])
  snapshot.run('note-a', Y.mergeUpdates(a.slice(0, 2)), 2)
  a.slice(2).forEach((blob, i) => update.run('note-a', 3 + i, blob))
  snapshot.run('local.note-b', Y.mergeUpdates(b.slice(0, 3)), 3)
  update.run('local.note-b', 4, b[3])
  c.forEach((blob, i) => update.run('note-c', 1 + i, blob))
  core.close()
  writeFileSync(path.join(appData, 'memry-config.json'), JSON.stringify(SIGNED_IN))
  return { root, vault, profile, appData, core: path.join(vault, '.memry', 'core', 'data.db') }
}

function exec(file, sql) {
  const db = new DatabaseSync(file)
  db.exec(sql)
  db.close()
}

function cli(...args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
  return { status: result.status, output: result.stdout + result.stderr }
}

/**
 * The app process a snapshot waits for: a name no process on the host has, since other sessions
 * on a shared host run MemryNote builds.
 */
const NO_APP = `mca${process.pid}`

function snapshotArgs(app, { root, vault, profile, appData }, notes = NOTES, appProcess = NO_APP) {
  const tauri = app === 'tauri' ? ['--app-data', appData] : []
  const out = path.join(root, `${app}.json`)
  return [
    'snapshot',
    '--app',
    app,
    '--vault',
    vault,
    '--electron-profile',
    profile,
    '--notes',
    notes.join(','),
    '--out',
    out,
    '--process',
    appProcess,
    ...tauri
  ]
}

function snapshotOf(app, env) {
  const result = cli(...snapshotArgs(app, env))
  assert.equal(result.status, 0, result.output)
  return path.join(env.root, `${app}.json`)
}

/** Whatever a snapshot left beside the profile: its scratch copies hold vault data. */
const scratchLeft = ({ root }) => readdirSync(root).filter((name) => name.startsWith('.memry-'))

/**
 * A running process named like the app: node started through a symlink of that name, which names
 * the process on macOS and Linux (a copied system binary is killed on macOS).
 */
async function fakeApp(root) {
  const name = `mcr${process.pid}`
  const binary = path.join(root, name)
  symlinkSync(process.execPath, binary)
  const child = spawn(binary, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' })
  await once(child, 'spawn')
  return { name, child }
}

/** Every file of the profile with its bytes, read independently of the script's tree hash. */
function filesOf(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .toSorted()
    .map((file) => [file, readFileSync(file).toString('base64')])
}

describe('check-continuity', () => {
  for (const [name, options] of [
    ['an import that kept everything passes', {}],
    [
      'the store a pending rename names is read',
      { renamedFrom: 'b1d0c9a8-0000-4000-8000-000000000001' }
    ]
  ]) {
    it(name, async () => {
      const env = await fixture(options)
      const profileBefore = filesOf(env.profile)
      const before = snapshotOf('electron', env)
      assert.deepEqual(filesOf(env.profile), profileBefore, 'the snapshot wrote to the profile')

      const result = cli('compare', before, snapshotOf('tauri', env))
      assert.equal(result.status, 0, result.output)
      assert.deepEqual(scratchLeft(env), [])
      assert.doesNotMatch(result.output, /FAIL/)
      assert.match(result.output, /ok {3}notes count: 3 -> 3/)
      assert.match(result.output, /ok {3}tasks count: 2 -> 2/)
      assert.match(result.output, /ok {3}journalDays count: 2 -> 2/)
      for (const id of NOTES) assert.match(result.output, new RegExp(`ok {3}state vector ${id}:`))
    })
  }

  const breaks = [
    [
      'a task the update added',
      /FAIL tasks count: 2 -> 3/,
      ({ core }) => exec(core, "INSERT INTO tasks (id, title, project_id) VALUES ('t3', 't', 'p')")
    ],
    [
      'an edit the update lost',
      /FAIL state vector note-c:/,
      ({ core }) =>
        exec(
          core,
          "DELETE FROM yjs_updates WHERE doc_id = 'note-c' AND seq = (SELECT MAX(seq) FROM yjs_updates WHERE doc_id = 'note-c')"
        )
    ],
    [
      'a write to the Electron profile',
      /FAIL Electron profile tree hash/,
      ({ profile }) => writeFileSync(path.join(profile, 'Preferences'), '{}')
    ],
    [
      'a signed-out app',
      /FAIL still signed in: signed in true -> false/,
      ({ appData }) => writeFileSync(path.join(appData, 'memry-config.json'), '{"sync":{}}')
    ],
    [
      'another device id',
      /FAIL still signed in: .*same device false/,
      ({ appData }) =>
        writeFileSync(
          path.join(appData, 'memry-config.json'),
          JSON.stringify({ sync: { ...SIGNED_IN.sync, deviceId: 'device-2' } })
        )
    ]
  ]
  for (const [name, failure, breakIt] of breaks) {
    it(`fails on ${name}`, async () => {
      const env = await fixture()
      const before = snapshotOf('electron', env)
      breakIt(env)
      const result = cli('compare', before, snapshotOf('tauri', env))
      assert.equal(result.status, 1, result.output)
      assert.match(result.output, failure)
    })
  }

  it('refuses a chosen note without Yjs state and a wrong number of notes', async () => {
    const env = await fixture()
    const missing = cli(...snapshotArgs('tauri', env, ['note-a', 'note-b', 'note-x']))
    assert.notEqual(missing.status, 0)
    assert.match(missing.output, /note note-x has no Yjs state/)
    assert.deepEqual(scratchLeft(env), [], 'a failed snapshot left its copies')
    const two = cli(...snapshotArgs('tauri', env, ['note-a', 'note-b']))
    assert.notEqual(two.status, 0)
    assert.match(two.output, /three distinct note ids, got 2/)
  })

  it('refuses to read while the app runs, and with --wait-exit reads once it quits', async () => {
    const env = await fixture()
    const app = await fakeApp(env.root)
    try {
      const refused = cli(...snapshotArgs('electron', env, NOTES, app.name))
      assert.notEqual(refused.status, 0)
      assert.match(
        refused.output,
        new RegExp(`${app.name} is running: quit it before the snapshot`)
      )

      const waiting = spawn(process.execPath, [
        script,
        ...snapshotArgs('electron', env, NOTES, app.name),
        '--wait-exit'
      ])
      const exited = once(waiting, 'exit')
      app.child.kill()
      const [status] = await exited
      assert.equal(status, 0)
      assert.ok(existsSync(path.join(env.root, 'electron.json')))
    } finally {
      app.child.kill()
    }
  })
})
