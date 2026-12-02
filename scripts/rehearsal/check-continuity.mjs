#!/usr/bin/env node
// Data continuity check of the Step 44 (#3561) migration rows.
//
//   node scripts/rehearsal/check-continuity.mjs snapshot --app electron|tauri --vault <dir>
//     --electron-profile <dir> [--app-data <dir>] --notes <id>,<id>,<id> --out <file>
//   node scripts/rehearsal/check-continuity.mjs compare <before.json> <after.json>
//
// `snapshot` runs with the app quit and reads, without writing to any of them: the vault's note,
// task and journal day counts, the Yjs state vector of the three chosen notes, the tree hash of
// the Electron profile, and whether the app's `memry-config.json` holds a signed-in account.
// `--app electron` reads the vault's `.memry/data.db`, the profile's per-vault y-leveldb store
// (`crdt-store-path.ts:39-41`) and the profile's config; `--app tauri` reads the core database
// `.memry/core/data.db` and the config in `--app-data` (`MEMRY_APP_DATA_DIR`). Take it before the
// update on the old build and after the first launch of the new one, then `compare` exits 0 only
// when every check holds. The snapshot keeps ids and clocks and hashes the account email and
// device id, so it holds no note content and no address.
import { createHash } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { isMain } from '../release/is-main.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// The Electron app's own copies, so the store is read with the code that wrote it.
const desktopRequire = createRequire(path.join(repoRoot, 'apps/desktop/package.json'))
const Y = desktopRequire('yjs')
const { getLevelUpdates, LeveldbPersistence } = desktopRequire('y-leveldb')

const CONFIG_FILE = 'memry-config.json'
/** `crates/memry-desktop/src/electron_import/vault_db/mod.rs:44` `CORE_DIR`. */
const CORE_DIR = 'core'
/** `crates/memry-core/src/crdt/update_log.rs:41` `LOCAL_NAMESPACE_PREFIX`. */
const LOCAL_PREFIX = 'local.'
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** `vaultDirName` (`apps/desktop/src/main/lib/vault-dir-name.ts:15-19`). */
function vaultDirName(vaultUuid) {
  const normalized = vaultUuid.trim().toLowerCase()
  if (UUID_PATTERN.test(normalized)) return normalized
  return createHash('sha256').update(vaultUuid).digest('hex').slice(0, 32)
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

function hashFile(file) {
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(1 << 20)
  const fd = openSync(file, 'r')
  try {
    for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

/**
 * One hash over every entry under `root`: its path, kind and, for a file, size and content hash,
 * for a link its target. Any added, removed, renamed or rewritten entry changes it.
 */
function treeHash(root) {
  const lines = []
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir).toSorted()) {
      const full = path.join(dir, name)
      const relPath = rel ? `${rel}/${name}` : name
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) lines.push(`link\0${relPath}\0${readlinkSync(full)}`)
      else if (stat.isDirectory()) {
        lines.push(`dir\0${relPath}`)
        walk(full, relPath)
      } else lines.push(`file\0${relPath}\0${stat.size}\0${hashFile(full)}`)
    }
  }
  walk(root, '')
  return { hash: sha256(lines.join('\n')), entries: lines.length }
}

/**
 * Opens a copy of `file` and its `-wal`: an open of the live file in WAL mode can create `-shm`
 * and checkpoint into it (as `electron_import/vault_evidence.rs` does).
 */
function withDbCopy(file, read) {
  if (!existsSync(file)) throw new Error(`no database at ${file}`)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'memry-continuity-'))
  try {
    const copy = path.join(dir, 'data.db')
    copyFileSync(file, copy)
    if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`)
    const db = new DatabaseSync(copy)
    try {
      return read(db)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const count = (db, sql) => Number(db.prepare(sql).get().n)

function stateVector(blobs) {
  const doc = new Y.Doc()
  for (const blob of blobs) Y.applyUpdate(doc, blob)
  const vector = [...Y.decodeStateVector(Y.encodeStateVector(doc))].toSorted(([a], [b]) => a - b)
  doc.destroy()
  return Object.fromEntries(vector.map(([client, clock]) => [String(client), clock]))
}

/** The Electron vault: `note_metadata` holds notes and journal days, rows are hard deleted. */
function electronCounts(db) {
  return {
    notes: count(db, 'SELECT COUNT(*) AS n FROM note_metadata WHERE journal_date IS NULL'),
    tasks: count(db, 'SELECT COUNT(*) AS n FROM tasks'),
    journalDays: count(
      db,
      'SELECT COUNT(DISTINCT journal_date) AS n FROM note_metadata WHERE journal_date IS NOT NULL'
    )
  }
}

/** The core vault: tombstoned rows keep `deleted_at`. */
function coreCounts(db) {
  return {
    notes: count(db, 'SELECT COUNT(*) AS n FROM notes WHERE deleted_at IS NULL'),
    tasks: count(db, 'SELECT COUNT(*) AS n FROM tasks WHERE deleted_at IS NULL'),
    journalDays: count(db, 'SELECT COUNT(*) AS n FROM journal_entries WHERE deleted_at IS NULL')
  }
}

/**
 * Both namespaces of a core document in load order: server snapshot, server updates, local
 * snapshot, local updates (`update_log.rs` `LoadPlan::blobs`).
 */
function coreBlobs(db, noteId) {
  const folded = db.prepare('SELECT snapshot, last_seq FROM yjs_snapshots WHERE doc_id = ?')
  const updates = db.prepare(
    'SELECT update_blob FROM yjs_updates WHERE doc_id = ? AND seq > ? ORDER BY seq'
  )
  const blobs = []
  for (const docId of [noteId, `${LOCAL_PREFIX}${noteId}`]) {
    const row = folded.get(docId)
    if (row) blobs.push(row.snapshot)
    blobs.push(...updates.all(docId, row ? row.last_seq : 0).map((update) => update.update_blob))
  }
  return blobs
}

/**
 * The vault's store under the profile: named after the vault uuid in `data.db`, or after the uuid
 * a pending rename still names (`crdt-store-path.ts:39-41` and :223, `store.ts:571-573`).
 * A vault that still reads the legacy global store fails here rather than read another vault's.
 */
function electronStoreDir(profileDir, vaultUuid, config) {
  const pending = config?.crdtStore?.pendingRenames?.[vaultUuid]
  return path.join(
    profileDir,
    'crdt-stores',
    vaultDirName(typeof pending === 'string' ? pending : vaultUuid)
  )
}

/** Reads a copy of the store: opening one writes to it, and y-leveldb compacts as it reads. */
async function electronBlobs(storeDir, noteIds) {
  if (!existsSync(storeDir)) throw new Error(`no CRDT store at ${storeDir}`)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'memry-continuity-store-'))
  try {
    cpSync(storeDir, dir, { recursive: true })
    const persistence = new LeveldbPersistence(dir)
    try {
      const out = {}
      for (const id of noteIds) {
        out[id] = await persistence._transact((db) => getLevelUpdates(db, id))
      }
      return out
    } finally {
      await persistence.destroy()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function readConfig(dir) {
  const file = path.join(dir, CONFIG_FILE)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/**
 * Signed in as both apps record it: sign-in writes `sync.email` and `sync.deviceId`, and sign-out
 * empties `sync` (`apps/desktop/src/main/sync/session-teardown.ts:120`). The tokens sit in the
 * OS keychain, which this never reads.
 */
function accountOf(config) {
  const sync = config?.sync ?? {}
  const text = (key) => (typeof sync[key] === 'string' && sync[key] !== '' ? sync[key] : null)
  const email = text('email')
  const deviceId = text('deviceId')
  return {
    signedIn: email !== null && deviceId !== null,
    email: email && sha256(email),
    deviceId: deviceId && sha256(deviceId)
  }
}

function parseNotes(value) {
  const ids = [...new Set((value ?? '').split(',').map((id) => id.trim()))].filter(Boolean)
  if (ids.length !== 3) throw new Error(`--notes takes three distinct note ids, got ${ids.length}`)
  return ids
}

/** Everything `compare` checks, read from disk with the app quit. */
async function snapshot({ app, vault, electronProfile, appData, notes }) {
  const memry = path.join(vault, '.memry')
  let counts, blobs, config
  if (app === 'electron') {
    config = readConfig(electronProfile)
    const read = withDbCopy(path.join(memry, 'data.db'), (db) => ({
      counts: electronCounts(db),
      vaultUuid: db.prepare('SELECT vault_uuid FROM vault_metadata LIMIT 1').get()?.vault_uuid
    }))
    if (!read.vaultUuid) throw new Error('the vault data.db has no vault_metadata row')
    counts = read.counts
    blobs = await electronBlobs(electronStoreDir(electronProfile, read.vaultUuid, config), notes)
  } else if (app === 'tauri') {
    if (!appData) throw new Error('--app tauri needs --app-data')
    config = readConfig(appData)
    ;({ counts, blobs } = withDbCopy(path.join(memry, CORE_DIR, 'data.db'), (db) => ({
      counts: coreCounts(db),
      blobs: Object.fromEntries(notes.map((id) => [id, coreBlobs(db, id)]))
    })))
  } else {
    throw new Error(`--app is electron or tauri, got "${app}"`)
  }
  const vectors = {}
  for (const id of notes) {
    vectors[id] = stateVector(blobs[id])
    if (Object.keys(vectors[id]).length === 0) throw new Error(`note ${id} has no Yjs state`)
  }
  return {
    app,
    counts,
    stateVectors: vectors,
    electronProfile: treeHash(electronProfile),
    account: accountOf(config)
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** One row per check; the update kept the data when every row is `ok`. */
function compare(before, after) {
  const rows = []
  const check = (name, ok, detail) => rows.push({ name, ok, detail })
  for (const key of ['notes', 'tasks', 'journalDays']) {
    const [a, b] = [before.counts[key], after.counts[key]]
    check(`${key} count`, a === b, `${a} -> ${b}`)
  }
  const ids = Object.keys(before.stateVectors)
  check(
    'chosen notes',
    same(ids.toSorted(), Object.keys(after.stateVectors).toSorted()),
    ids.join(',')
  )
  for (const id of ids) {
    const [a, b] = [before.stateVectors[id], after.stateVectors[id]]
    check(`state vector ${id}`, same(a, b), `${JSON.stringify(a)} -> ${JSON.stringify(b)}`)
  }
  check(
    'Electron profile tree hash',
    before.electronProfile.hash === after.electronProfile.hash,
    `${before.electronProfile.entries} -> ${after.electronProfile.entries} entries`
  )
  const [a, b] = [before.account, after.account]
  check(
    'still signed in',
    a.signedIn && b.signedIn && a.email === b.email && a.deviceId === b.deviceId,
    `signed in ${a.signedIn} -> ${b.signedIn}, same account ${a.email === b.email}, same device ${a.deviceId === b.deviceId}`
  )
  return rows
}

async function main(argv) {
  const [command, ...rest] = argv
  if (command === 'snapshot') {
    const { values } = parseArgs({
      args: rest,
      options: {
        app: { type: 'string' },
        vault: { type: 'string' },
        'electron-profile': { type: 'string' },
        'app-data': { type: 'string' },
        notes: { type: 'string' },
        out: { type: 'string' }
      }
    })
    for (const required of ['vault', 'electron-profile', 'out']) {
      if (!values[required]) throw new Error(`snapshot needs --${required}`)
    }
    const result = await snapshot({
      app: values.app,
      vault: values.vault,
      electronProfile: values['electron-profile'],
      appData: values['app-data'],
      notes: parseNotes(values.notes)
    })
    writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`)
    console.log(`wrote ${values.out}: ${JSON.stringify(result.counts)}`)
    return 0
  }
  if (command === 'compare' && rest.length === 2) {
    const [before, after] = rest.map((file) => JSON.parse(readFileSync(file, 'utf8')))
    const rows = compare(before, after)
    for (const row of rows) console.log(`${row.ok ? 'ok  ' : 'FAIL'} ${row.name}: ${row.detail}`)
    return rows.every((row) => row.ok) ? 0 : 1
  }
  throw new Error('usage: check-continuity.mjs snapshot ... | compare <before.json> <after.json>')
}

if (isMain(import.meta)) {
  process.exitCode = await main(process.argv.slice(2))
}
