#!/usr/bin/env node
// Data continuity check of the Step 44 (#3561) migration rows.
//
//   node scripts/rehearsal/check-continuity.mjs snapshot --app electron|tauri --vault <dir>
//     --electron-profile <dir> [--app-data <dir>] --notes <id>,<id>,<id> --out <file>
//     [--wait-exit] [--process <name>]
//   node scripts/rehearsal/check-continuity.mjs compare <before.json> <after.json>
//
// `snapshot` reads, without writing to any of them: the vault's note, task and journal day
// counts, the Yjs state vector of the three chosen notes, the tree hash of the Electron profile,
// and whether the app's `memry-config.json` holds a signed-in account. `--app electron` reads the
// vault's `.memry/data.db`, the profile's per-vault y-leveldb store (`crdt-store-path.ts:39-41`)
// and the profile's config; `--app tauri` reads the core database `.memry/core/data.db` and the
// config in `--app-data` (`MEMRY_APP_DATA_DIR`). `compare` exits 0 only when every check holds.
// The snapshot keeps ids and clocks and hashes the account email and device id, so it holds no
// note content and no address.
//
// When. The before snapshot is taken after the old build's last exit, with the update applied on
// that quit, and before the new build's first start; the after snapshot once the new build has
// migrated and quit. The old build's last run (the download, the edit made on the old build)
// rewrites its profile when it exits, so a snapshot taken earlier never matches. Quit it from the
// menu, never with "Restart to update": the restart relaunches into the new build at once
// (`apps/desktop/src/main/updater-backend-velopack.ts:128` `waitExitThenApplyUpdate(.., true,
// true)`, `updater-backend-electron.ts:178` `quitAndInstall(true, true)`). A plain quit applies
// the downloaded update and starts nothing (`updater.ts:363-376`; Velopack `:115` with restart
// false; electron-updater `autoInstallOnAppQuit`, `updater-backend-electron.ts:63`); take the
// snapshot, then start the new build by hand. The NSIS hand-off (row P2) starts the new build
// itself once Setup ends (`installer-handoff-script.ts:202`), so P2 has no quiet moment: run
// `snapshot --wait-exit` before quitting Electron. It waits for the app to exit and reads in the
// gap the uninstall and Setup take.
//
// The app must not run: it writes the profile and the vault. Electron and the Tauri build share
// one process name per OS (`apps/desktop/config/electron-builder.yml:2,46,85`, the
// `mainBinaryName` of `apps/desktop-tauri/src-tauri/tauri.*.conf.json`), `--process` names
// another. A snapshot refuses to start while it runs (`--wait-exit` waits instead) and fails when
// it runs again at the end, so a race lost to the hand-off fails the row instead of passing it.
// The copies of the databases and the store hold vault data, so they go to a directory beside
// the profile, not the system temp dir (as `electron_import/scratch.rs`), removed on every exit.
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { isMain } from '../release/is-main.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// Resolve yjs and y-leveldb from the workspace root (or an explicit VM override) so the check
// stays independent of both apps/desktop and Rust's rusty-leveldb importer.
const moduleBase = process.env.CONTINUITY_MODULES_FROM || path.join(repoRoot, 'package.json')
const continuityRequire = createRequire(moduleBase)
const Y = continuityRequire('yjs')
const { getLevelUpdates, LeveldbPersistence } = continuityRequire('y-leveldb')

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

/** Streams the file, so the event loop runs a signal handler while a large file is read. */
async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * One hash over every entry under `root`: its path, kind and, for a file, size and content hash,
 * for a link its target. Any added, removed, renamed or rewritten entry changes it.
 */
async function treeHash(root) {
  const lines = []
  const walk = async (dir, rel) => {
    for (const name of readdirSync(dir).toSorted()) {
      const full = path.join(dir, name)
      const relPath = rel ? `${rel}/${name}` : name
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) lines.push(`link\0${relPath}\0${readlinkSync(full)}`)
      else if (stat.isDirectory()) {
        lines.push(`dir\0${relPath}`)
        await walk(full, relPath)
      } else lines.push(`file\0${relPath}\0${stat.size}\0${await hashFile(full)}`)
    }
  }
  await walk(root, '')
  return { hash: sha256(lines.join('\n')), entries: lines.length }
}

/**
 * Opens a copy of `file` and its `-wal`: an open of the live file in WAL mode can create `-shm`
 * and checkpoint into it (as `electron_import/vault_evidence.rs` does).
 */
function withDbCopy(file, scratch, read) {
  if (!existsSync(file)) throw new Error(`no database at ${file}`)
  const copy = path.join(scratch, 'data.db')
  copyFileSync(file, copy)
  if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`)
  const db = new DatabaseSync(copy)
  try {
    return read(db)
  } finally {
    db.close()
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
async function electronBlobs(storeDir, scratch, noteIds) {
  if (!existsSync(storeDir)) throw new Error(`no CRDT store at ${storeDir}`)
  const copy = path.join(scratch, 'store')
  cpSync(storeDir, copy, { recursive: true })
  const persistence = new LeveldbPersistence(copy)
  try {
    const out = {}
    for (const id of noteIds) {
      out[id] = await persistence._transact((db) => getLevelUpdates(db, id))
    }
    return out
  } finally {
    await persistence.destroy()
  }
}

/**
 * Scratch directories, removed when the process exits: after the snapshot, on an error, and on a
 * signal, which `main` turns into an exit.
 */
const scratchDirs = new Set()

/** Default per OS: Electron's and the Tauri build's shared executable name. */
const APP_PROCESS = process.platform === 'win32' ? 'Memrynote.exe' : 'memrynote'

/**
 * Whether a process named `name` runs: `tasklist` on Windows, `pgrep -x -i` elsewhere (the
 * process name only, never a command line).
 */
function isRunning(name) {
  if (process.platform === 'win32') {
    const image = name.toLowerCase().endsWith('.exe') ? name : `${name}.exe`
    const result = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/NH', '/FO', 'CSV'], {
      encoding: 'utf8'
    })
    if (result.status !== 0) throw new Error(`tasklist failed: ${result.stderr}`)
    return result.stdout.toLowerCase().includes(`"${image.toLowerCase()}"`)
  }
  const result = spawnSync('pgrep', ['-x', '-i', name])
  if (result.status !== 0 && result.status !== 1) throw new Error(`pgrep failed: ${result.stderr}`)
  return result.status === 0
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
async function snapshot({ app, vault, electronProfile, appData, notes, appProcess, waitExit }) {
  if (app !== 'electron' && app !== 'tauri') {
    throw new Error(`--app is electron or tauri, got "${app}"`)
  }
  if (app === 'tauri' && !appData) throw new Error('--app tauri needs --app-data')
  if (isRunning(appProcess)) {
    if (!waitExit) throw new Error(`${appProcess} is running: quit it before the snapshot`)
    console.error(`waiting for ${appProcess} to exit`)
    while (isRunning(appProcess)) await sleep(200)
  }
  const scratch = mkdtempSync(
    path.join(path.dirname(path.resolve(electronProfile)), '.memry-continuity-')
  )
  scratchDirs.add(scratch)
  const result = await readState({ app, vault, electronProfile, appData, notes, scratch })
  if (isRunning(appProcess)) {
    throw new Error(`${appProcess} started during the snapshot: take this row's snapshot again`)
  }
  return result
}

async function readState({ app, vault, electronProfile, appData, notes, scratch }) {
  const memry = path.join(vault, '.memry')
  let counts, blobs, config
  if (app === 'electron') {
    config = readConfig(electronProfile)
    const vaultDb = withDbCopy(path.join(memry, 'data.db'), scratch, (db) => ({
      counts: electronCounts(db),
      vaultUuid: db.prepare('SELECT vault_uuid FROM vault_metadata LIMIT 1').get()?.vault_uuid
    }))
    if (!vaultDb.vaultUuid) throw new Error('the vault data.db has no vault_metadata row')
    counts = vaultDb.counts
    const storeDir = electronStoreDir(electronProfile, vaultDb.vaultUuid, config)
    blobs = await electronBlobs(storeDir, scratch, notes)
  } else {
    config = readConfig(appData)
    ;({ counts, blobs } = withDbCopy(path.join(memry, CORE_DIR, 'data.db'), scratch, (db) => ({
      counts: coreCounts(db),
      blobs: Object.fromEntries(notes.map((id) => [id, coreBlobs(db, id)]))
    })))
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
    electronProfile: await treeHash(electronProfile),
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
        out: { type: 'string' },
        'wait-exit': { type: 'boolean' },
        process: { type: 'string' }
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
      notes: parseNotes(values.notes),
      appProcess: values.process ?? APP_PROCESS,
      waitExit: values['wait-exit'] ?? false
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
  throw new Error(
    [
      'usage: check-continuity.mjs snapshot --app electron|tauri --vault <dir> --electron-profile <dir>',
      '         [--app-data <dir>] --notes <id>,<id>,<id> --out <file> [--wait-exit] [--process <name>]',
      '       check-continuity.mjs compare <before.json> <after.json>',
      'Take the before snapshot after the old build quit (from the menu, not "Restart to update")',
      'and before the new build first starts; for the NSIS hand-off start it with --wait-exit',
      "before quitting. The after snapshot follows the new build's first launch and quit."
    ].join('\n')
  )
}

if (isMain(import.meta)) {
  process.on('exit', () => {
    for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => process.exit(128 + os.constants.signals[signal]))
  }
  process.exitCode = await main(process.argv.slice(2))
}
