// The first launch after the Electron app (Step 37, #3554) over the captured Electron profile
// fixture: the import runs before any vault opens, the fixture's notes, journal day and task open
// in the vault Electron had open, the account is signed in as the same device, the profile stays
// untouched, and a relaunch does not migrate again. The run decrypts the fixture's secrets with
// `MEMRY_TEST_ELECTRON_SAFE_STORAGE` (HOOKS.md), never with the host's key stores.
import { createCipheriv, createHash, pbkdf2Sync, randomUUID } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { browser } from '@wdio/globals'

import { test as base, expect } from '../../harness/test'
import { listedNotes } from '../../harness/notes'
import { waitForWritebackToSettle } from '../../harness/seeded-note'
import { taskTitle } from '../../harness/tasks'
import {
  type TauriApp,
  dispose,
  fresh,
  gracefulClose,
  restart
} from '../../harness/tauri-lifecycle'
import { invoke, vaultStatus } from '../../harness/vault-commands'

const FIXTURES = fileURLToPath(
  new URL('../../../../../crates/memry-desktop/tests/fixtures/', import.meta.url)
)
const FIXTURE = join(FIXTURES, 'electron-profile')
const REPORT_FILE = 'electron-import-report.json'

interface Expected {
  macosPassword: string
  profilePlaceholder: string
  vaultPlaceholder: string
  plaintexts: Record<string, Record<string, string>>
  deviceId: string
  notes: { id: string; path: string; title: string }[]
  offlineDocId: string
  journalDocId: string
}

const expected = JSON.parse(readFileSync(join(FIXTURE, 'expected.json'), 'utf8')) as Expected
const email = (
  JSON.parse(readFileSync(join(FIXTURE, 'profile', 'memry-config.json'), 'utf8')) as {
    sync: { email: string }
  }
).sync.email

const root = mkdtempSync(join(tmpdir(), 'memry-e2e-electron-'))
const profile = join(root, 'Application Support', 'memrynote')
const vault = join(root, 'Documents', 'Fixture Vault ğ')
/** The app's `MEMRY_DEVICE`, fixed before launch so the profile's sync accounts can carry it. */
const device = `e2e-${randomUUID()}`
/**
 * Electron's sync service (`KEYCHAIN_ENTRIES`). `expected.plaintexts` holds each item as Electron
 * stored it: the tokens are already base64 of their text (`storeToken` -> `storeKey`).
 */
const SYNC_SERVICE = 'com.memry.sync'
const TOKENS = ['access-token', 'refresh-token', 'setup-token']
/** The e2e build's credential file (`seams/secure_store/e2e_file.rs`): `service\0account` -> bytes. */
const E2E_SECURE_STORE = 'e2e-secure-store.json'

/**
 * Electron's macOS safeStorage ciphertext of `plain`, base64 as `secure-secrets.json` holds it:
 * `v10` + AES-128-CBC under PBKDF2-SHA1(password, `saltysalt`, 1003) with an IV of 16 spaces.
 */
function sealed(plain: string): string {
  const key = pbkdf2Sync(expected.macosPassword, 'saltysalt', 1003, 16, 'sha1')
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from('v10'), body]).toString('base64')
}

/**
 * The profile and its vault laid out as an installed Electron app has them, as
 * `tests/electron_profile/mod.rs` `ElectronProfileFixture::install` does, with the frozen
 * Electron migrations the capture predates applied. The unsynced Inbox capture is removed; the
 * Rust first-launch tests cover a vault that still owes it (#3554, `electron_first_launch/owed.rs`).
 * The sync secrets are re-sealed under this run's `MEMRY_DEVICE` accounts, as an Electron
 * started with that device names them, each sealed as the fixture stored it.
 * Returns the fixture's task.
 */
function installFixture(): { id: string; title: string } {
  cpSync(join(FIXTURE, 'profile'), profile, { recursive: true })
  cpSync(join(FIXTURE, 'vault'), vault, { recursive: true })
  for (const db of ['data.db', 'index.db']) {
    const packed = join(vault, '.memry', `${db}.gz`)
    writeFileSync(join(vault, '.memry', db), gunzipSync(readFileSync(packed)))
    rmSync(packed)
  }

  const config = join(profile, 'memry-config.json')
  let text = readFileSync(config, 'utf8')
  for (const [placeholder, real] of [
    [expected.vaultPlaceholder, vault],
    [expected.profilePlaceholder, profile]
  ]) {
    text = text.replaceAll(JSON.stringify(placeholder), JSON.stringify(real))
  }
  writeFileSync(config, text)

  const journalFile = join(profile, 'sync-bulk-apply-journal.json')
  const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as {
    entries: { absolutePath: string }[]
  }
  const prefix = `${expected.vaultPlaceholder}/`
  for (const entry of journal.entries) {
    entry.absolutePath = join(vault, ...entry.absolutePath.slice(prefix.length).split('/'))
  }
  writeFileSync(journalFile, JSON.stringify(journal, null, 2))

  const secretsFile = join(profile, 'secure-secrets.json')
  const secrets = JSON.parse(readFileSync(secretsFile, 'utf8')) as {
    entries: Record<string, Record<string, string>>
  }
  secrets.entries[SYNC_SERVICE] = Object.fromEntries(
    Object.entries(expected.plaintexts[SYNC_SERVICE]).map(([account, plain]) => [
      `${account}-${device}`,
      sealed(plain)
    ])
  )
  writeFileSync(secretsFile, JSON.stringify(secrets, null, 2))

  for (const [db, dir] of [
    ['data.db', 'drizzle-data'],
    ['index.db', 'drizzle-index']
  ]) {
    upgrade(join(vault, '.memry', db), join(FIXTURES, 'electron-schema', dir))
  }
  const data = new DatabaseSync(join(vault, '.memry', 'data.db'))
  data.exec(`DELETE FROM sync_state WHERE key = 'lastCursor';
    DELETE FROM inbox_items; DELETE FROM settings; DELETE FROM sync_pending_deletes;
    DELETE FROM sync_queue WHERE type IN ('inbox', 'settings');`)
  const task = data.prepare('SELECT id, title FROM tasks').get() as { id: string; title: string }
  data.close()
  return task
}

/** Applies the journal's migrations newer than the database's drizzle ledger. */
function upgrade(path: string, schema: string): void {
  const db = new DatabaseSync(path)
  const { end } = db
    .prepare('SELECT max(CAST(created_at AS INTEGER)) AS end FROM __drizzle_migrations')
    .get() as { end: number }
  const { entries } = JSON.parse(readFileSync(join(schema, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string; when: number }[]
  }
  for (const { tag, when } of entries.filter((entry) => entry.when > end)) {
    for (const statement of readFileSync(join(schema, `${tag}.sql`), 'utf8').split(
      '--> statement-breakpoint'
    )) {
      db.exec(statement)
    }
    db.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run(tag, when)
  }
  const mode = db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode: string }
  if (mode.journal_mode !== 'wal') {
    throw new Error(`expected WAL journal mode for ${path}, got ${mode.journal_mode}`)
  }
  db.close()
}

/**
 * Shared `.memry/` files outside `core/` that the running Tauri app legitimately writes on open:
 * - `config.json` and `config.json.lock`: `SettingsService::on_open` seeds `preferences.language`
 *   from the migrated `memry-config.json` locale when the vault config has no `preferences` yet.
 * - `activity.jsonl` and `activity-settings.json`: `VaultTier` records the open walk's adoption of
 *   the two replayed bulk-apply journal files.
 * - `properties.md`: `PropertyDefinitions` folds any learned property definitions.
 */
const RUNTIME_MEMRY_FILES = new Set([
  'config.json',
  'config.json.lock',
  'activity.jsonl',
  'activity-settings.json',
  'properties.md'
])

/** Expected files written into the vault outside `.memry/` by `sync-bulk-apply-journal.json`. */
const REPLAYED_VAULT_FILES = ['notes/Replayed one.md', 'notes/Replayed two.md']

/**
 * Every file of `dir` with the SHA-256 of its bytes: the "Electron data untouched" check.
 * `exclude` runs before recursing into a directory or reading a file so locked runtime directories
 * (`.memry/core`) and runtime-owned files are never opened or hashed on Windows/macOS/Linux.
 */
function snapshot(
  dir: string,
  exclude?: (rel: string, isDir: boolean) => boolean
): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      const rel = relative(dir, path).replaceAll('\\', '/')
      if (entry.isDirectory()) {
        if (!exclude?.(rel, true)) walk(path)
      } else if (entry.isFile()) {
        if (!exclude?.(rel, false)) {
          out[rel] = createHash('sha256').update(readFileSync(path)).digest('hex')
        }
      }
    }
  }
  walk(dir)
  return out
}

/**
 * Every file under `vault/.memry/` excluding `core/` and Tauri's shared runtime files: covers
 * Electron's `data.db` and `index.db` plus catches any `-wal`/`-shm`/`-journal` sidecars or
 * leftover staging files without ever entering `.memry/core` or reading locked runtime files.
 */
function snapshotElectronMemry(vaultDir: string): Record<string, string> {
  return snapshot(
    join(vaultDir, '.memry'),
    (rel, isDir) => (isDir && rel === 'core') || (!isDir && RUNTIME_MEMRY_FILES.has(rel))
  )
}

/**
 * Every file in `vault` outside `.memry/` and excluding `offlineNotePath`, which carries an
 * un-written-back Yjs edit that `WriteBack` reconciles on open.
 */
function snapshotSyncedVaultFiles(vaultDir: string, offlinePath: string): Record<string, string> {
  return snapshot(
    vaultDir,
    (rel, isDir) => (isDir && rel === '.memry') || (!isDir && rel === offlinePath)
  )
}

/** A loopback port nothing listens on: the signed-in app reaches no sync server. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

const task = installFixture()
const offlineNotePath = expected.notes.find((note) => note.id === expected.offlineDocId)?.path
if (!offlineNotePath) throw new Error(`missing offlineDocId ${expected.offlineDocId} in expected`)
const beforeProfile = snapshot(profile)
const beforeMemry = snapshotElectronMemry(vault)
const beforeSyncedVaultFiles = snapshotSyncedVaultFiles(vault, offlineNotePath)
const beforeVaultPaths = new Set([...Object.keys(beforeSyncedVaultFiles), offlineNotePath])

/** The first-run app under `device`, which `test.use` cannot choose. */
const test = base.extend<{ app: TauriApp }>({
  app: async (_deps, use) => {
    const app = await fresh(browser as never, {
      deviceId: device,
      testVaultPath: null,
      syncServerUrl: `http://127.0.0.1:${await closedPort()}`,
      extraEnv: {
        MEMRY_ELECTRON_PROFILE_DIR: profile,
        MEMRY_TEST_ELECTRON_SAFE_STORAGE: expected.macosPassword
      }
    })
    await use(app)
    await dispose(app)
  }
})

interface AccountInfo {
  signedIn: boolean
  email: string | null
  deviceId: string | null
}

test.afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

test('the first launch imports the Electron profile once and leaves it untouched', async ({
  app,
  page
}) => {
  const report = join(app.dirs.appDataDir, REPORT_FILE)
  const opened = async () => {
    await expect
      .poll(async () => vaultStatus(page), { timeout: 45_000 })
      .toMatchObject({ isOpen: true, path: vault })
  }
  const wanted = expected.notes
    .filter((note) => note.path.startsWith('notes/'))
    .map((note) => note.path)
  // The fixture's notes the vault lists, in `wanted` order.
  const migrated = async () => {
    const listed = new Set((await listedNotes(page)).map((note) => note.path))
    return wanted.filter((path) => listed.has(path))
  }

  const signedIn = async () => {
    expect(await invoke<AccountInfo>(page, 'account_get_info')).toMatchObject({
      signedIn: true,
      email,
      deviceId: expected.deviceId
    })
  }

  const assertElectronIntact = () => {
    expect(snapshot(profile)).toEqual(beforeProfile)
    expect(snapshotElectronMemry(vault)).toEqual(beforeMemry)
    const currentVaultFiles = snapshotSyncedVaultFiles(vault, offlineNotePath)
    for (const [rel, hash] of Object.entries(beforeSyncedVaultFiles)) {
      expect(currentVaultFiles[rel], `pre-existing vault file changed: ${rel}`).toBe(hash)
    }
    const added = Object.keys(currentVaultFiles)
      .filter((rel) => !beforeVaultPaths.has(rel))
      .toSorted()
    expect(added).toEqual(REPLAYED_VAULT_FILES)
    expect(readFileSync(join(vault, offlineNotePath), 'utf8')).toContain(
      'Edited offline, never pushed.'
    )
  }

  expect(Object.keys(beforeMemry).toSorted()).toEqual(['data.db', 'index.db'])
  await opened()
  await expect.poll(migrated, { timeout: 30_000 }).toEqual(wanted)
  await waitForWritebackToSettle(app, expected.offlineDocId)
  expect(await taskTitle(page, task.id)).toBe(task.title)
  await signedIn()
  const day = await invoke<{ id: string } | null>(page, 'journal_get_entry', {
    date: '2025-01-01'
  })
  expect(day?.id).toBe(expected.journalDocId)

  const saved = JSON.parse(readFileSync(report, 'utf8')) as Record<string, unknown>
  expect(saved.failure).toBeUndefined()
  expect(saved.vaults).toMatchObject([{ status: 'imported' }])
  // Decrypted with the fixture's key on every OS: the master key and three tokens, Google
  // Calendar's and Readwise's secrets, and the device key, checked against the account verifier
  // and the device's registered public key.
  expect(saved.secrets).toMatchObject({
    mode: 'Full',
    written: 7,
    verified: 'AccountKeyVerifier',
    deviceKey: 'Adopted',
    deviceChecked: true,
    signInRequired: false,
    skipped: []
  })
  // The import decodes Electron's base64 once to the token's bytes, and `KeyringStore::set`
  // stores base64 of the bytes (`seams/secure_store/mod.rs`), so each slot holds the fixture's
  // value exactly and decodes to the token's text. A profile sealed with a second base64 would
  // import the fixture's base64 text as the token, and the slot would hold base64 of that.
  const store = JSON.parse(
    readFileSync(join(app.dirs.appDataDir, E2E_SECURE_STORE), 'utf8')
  ) as Record<string, number[]>
  for (const account of TOKENS) {
    const stored = expected.plaintexts[SYNC_SERVICE][account]
    const held = store[`com.memrynote.memry\0${account}-${device}`]
    expect(held && Buffer.from(held).toString('utf8')).toBe(stored)
    expect(Buffer.from(stored, 'base64').toString('utf8')).toMatch(/^fixture[.-]/)
  }

  const savedText = readFileSync(report, 'utf8')
  await restart(app, async () => {
    assertElectronIntact()
  })
  await opened()
  await expect.poll(migrated, { timeout: 30_000 }).toEqual(wanted)
  expect(await taskTitle(page, task.id)).toBe(task.title)
  await signedIn()
  expect(readFileSync(report, 'utf8')).toBe(savedText)
  await gracefulClose(app)
  assertElectronIntact()
})
