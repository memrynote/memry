// The first launch after the Electron app (Step 37, #3554) over the captured Electron profile
// fixture: the import runs before any vault opens, the fixture's notes and journal day open in
// the vault Electron had open, the profile stays untouched, and a relaunch does not migrate
// again. The run decrypts the fixture's secrets with `MEMRY_TEST_ELECTRON_SAFE_STORAGE`
// (HOOKS.md), never with the host's key stores.
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { test, expect } from '../../harness/test'
import { listedNotes } from '../../harness/notes'
import { restart } from '../../harness/tauri-lifecycle'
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
  notes: { id: string; path: string; title: string }[]
  journalDocId: string
}

const expected = JSON.parse(readFileSync(join(FIXTURE, 'expected.json'), 'utf8')) as Expected

const root = mkdtempSync(join(tmpdir(), 'memry-e2e-electron-'))
const profile = join(root, 'Application Support', 'memrynote')
const vault = join(root, 'Documents', 'Fixture Vault ğ')

/**
 * The profile and its vault laid out as an installed Electron app has them, as
 * `tests/electron_profile/mod.rs` `ElectronProfileFixture::install` does, then made the
 * never-synced vault of notes `tests/electron_first_launch.rs` `Launch::notes_only` migrates:
 * the frozen Electron migrations the capture predates applied, and the rows of the tables the
 * import does not take yet (tasks and projects wait for 36d2) removed.
 */
function installFixture(): void {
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

  for (const [db, dir] of [
    ['data.db', 'drizzle-data'],
    ['index.db', 'drizzle-index']
  ]) {
    upgrade(join(vault, '.memry', db), join(FIXTURES, 'electron-schema', dir))
  }
  const data = new DatabaseSync(join(vault, '.memry', 'data.db'))
  data.exec(`DELETE FROM sync_state WHERE key = 'lastCursor';
    DELETE FROM inbox_items; DELETE FROM projects; DELETE FROM tasks;
    DELETE FROM settings; DELETE FROM sync_pending_deletes;
    DELETE FROM sync_queue WHERE type IN ('task', 'project', 'inbox', 'settings');`)
  data.close()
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
  db.close()
}

/** Every file of `dir` with the SHA-256 of its bytes: the "Electron data untouched" check. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    out[relative(dir, path)] = createHash('sha256').update(readFileSync(path)).digest('hex')
  }
  return out
}

installFixture()
const before = snapshot(profile)

test.use({
  firstRun: true,
  extraEnv: {
    MEMRY_ELECTRON_PROFILE_DIR: profile,
    MEMRY_TEST_ELECTRON_SAFE_STORAGE: expected.macosPassword
  }
})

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

  await opened()
  await expect.poll(migrated, { timeout: 30_000 }).toEqual(wanted)
  const day = await invoke<{ id: string } | null>(page, 'journal_get_entry', {
    date: '2025-01-01'
  })
  expect(day?.id).toBe(expected.journalDocId)

  const saved = JSON.parse(readFileSync(report, 'utf8')) as Record<string, unknown>
  expect(saved.failure).toBeUndefined()
  expect(saved.vaults).toMatchObject([{ status: 'imported' }])
  // Google Calendar's and Readwise's secrets, decrypted with the fixture's key on every OS. The
  // fixture's sync accounts carry no `MEMRY_DEVICE` suffix, so this e2e device skips them.
  expect(saved.secrets).toMatchObject({ mode: 'Full', written: 2 })
  expect(snapshot(profile)).toEqual(before)

  const savedText = readFileSync(report, 'utf8')
  await restart(app)
  await opened()
  await expect.poll(migrated, { timeout: 30_000 }).toEqual(wanted)
  expect(readFileSync(report, 'utf8')).toBe(savedText)
  expect(snapshot(profile)).toEqual(before)
})
