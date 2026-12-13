// Tab-state priming of the launch bench for a release build (Step 41, #3558). The note-readable
// mark fires only for a note tab the launch restores (`lib/launch-restore.ts`), and a release
// build has no WebDriver to open one (`launch-bench-e2e.mjs` does it on an e2e build). So the
// bench writes the tab state through the Step 37 localStorage import: `<profile>/
// electron-localstorage.json` `{version, origin, pending, entries}` (`electron_import::app_state`),
// whose entries the main window sets once, before the page's scripts, in a web view that has no
// such key yet (`windows/scripts/local-storage-import.js`).
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

import { seedVaultRegistry } from '../apps/desktop-tauri/e2e/harness/seed-registry.mjs'
import { launch, quit } from './launch-bench-app.mjs'
import { TAB_STATE_PREFIX } from './launch-bench-e2e.mjs'

// `memry_desktop::electron_import::app_state::LOCAL_STORAGE_FILE` and its version.
export const LOCAL_STORAGE_FILE = 'electron-localstorage.json'
const LOCAL_STORAGE_VERSION = 1
// `electron_import::local_storage::PACKAGED_ORIGIN`.
const PACKAGED_ORIGIN = 'file://'
// `STORAGE_VERSION` of the renderer's tab persistence (`contexts/tabs/persistence/types.ts`).
const TAB_STATE_VERSION = 2
const INDEX_DEADLINE_MS = 60_000
// `.memry/config.json` title of a vault `cargo xtask seed bench` wrote (`xtask::seed::BENCH_TITLE`).
const SEED_TITLE = 'memrynote Benchmark Vault'
const IDENTIFIER = 'com.memrynote.memry'
const POLL_MS = 250

/** The persisted tab state of one group holding one note tab (`PersistedTabState`). */
export function noteTabState(note, savedAt) {
  return {
    version: TAB_STATE_VERSION,
    tabGroups: {
      main: {
        id: 'main',
        activeTabId: 'bench-note',
        tabs: [
          {
            id: 'bench-note',
            type: 'note',
            title: note.title,
            icon: 'file-text',
            path: `/notes/${note.id}`,
            entityId: note.id,
            isPinned: false
          }
        ]
      }
    },
    layout: { type: 'leaf', tabGroupId: 'main' },
    activeGroupId: 'main',
    settings: { restoreSessionOnStart: true, tabCloseButton: 'hover' },
    savedAt
  }
}

/**
 * The pending import file restoring `note` in the vault under each of its spellings: the renderer
 * keys tab state by the path the shell opened, which may be the canonical one.
 */
export function primingFile(spellings, note, savedAt) {
  const state = JSON.stringify(noteTabState(note, savedAt))
  return {
    version: LOCAL_STORAGE_VERSION,
    origin: PACKAGED_ORIGIN,
    pending: true,
    entries: Object.fromEntries(spellings.map((vault) => [`${TAB_STATE_PREFIX}${vault}`, state]))
  }
}

export function vaultPaths(vault) {
  return [...new Set([vault, realpathSync.native(vault)])]
}

/**
 * The first live markdown note of the vault's core database, or null before the app indexed it.
 * Read from a copy: the database is WAL, and a read-only open of the original leaves `-wal` and
 * `-shm` beside it, in the user's vault.
 */
export function firstNote(vault) {
  const file = path.join(vault, '.memry', 'core', 'data.db')
  if (!existsSync(file)) {
    return null
  }
  const copy = mkdtempSync(path.join(tmpdir(), 'memry-launch-bench-db-'))
  let db
  try {
    copyFileSync(file, path.join(copy, 'data.db'))
    if (existsSync(`${file}-wal`)) {
      copyFileSync(`${file}-wal`, path.join(copy, 'data.db-wal'))
    }
    db = new DatabaseSync(path.join(copy, 'data.db'))
    const row = db
      .prepare(
        "SELECT id, title FROM notes WHERE deleted_at IS NULL AND file_type = 'markdown' ORDER BY id LIMIT 1"
      )
      .get()
    return row ? { id: row.id, title: row.title } : null
  } catch {
    // Not created or migrated yet, or copied mid-write: the caller polls.
    return null
  } finally {
    db?.close()
    rmSync(copy, { recursive: true, force: true })
  }
}

/** The data dirs of an installed Electron or Tauri app, whose `memry-config.json` lists real vaults. */
function installedProfiles(env, platform, home) {
  if (platform === 'darwin') {
    const support = path.join(home, 'Library/Application Support')
    return ['memrynote', '@memry/desktop', IDENTIFIER].map((name) => path.join(support, name))
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming')
    return ['memrynote', '@memry/desktop', IDENTIFIER].map((name) => path.join(appData, name))
  }
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config')
  const data = env.XDG_DATA_HOME || path.join(home, '.local/share')
  return [
    path.join(config, 'memrynote'),
    path.join(config, '@memry/desktop'),
    path.join(data, IDENTIFIER)
  ]
}

function realOrResolved(dir) {
  try {
    return realpathSync.native(dir)
  } catch {
    return path.resolve(dir)
  }
}

function listedVaults(profiles) {
  return profiles.flatMap((dir) => {
    try {
      const config = JSON.parse(readFileSync(path.join(dir, 'memry-config.json'), 'utf8'))
      return [config.currentVault, ...(config.vaults ?? []).map((vault) => vault?.path)]
        .filter((vault) => typeof vault === 'string')
        .map(realOrResolved)
    } catch {
      return []
    }
  })
}

function isInside(dir, parent) {
  return dir === parent || dir.startsWith(`${parent}${path.sep}`)
}

/**
 * Refuses a vault an installed app lists or one under `~/Documents/Memry`: the bench app indexes
 * and writes into the vault it opens. Any other vault outside the temp dir that `cargo xtask seed
 * bench` did not write needs `allow` (`--allow-vault`).
 */
export function checkBenchVault(
  vault,
  {
    allow = false,
    env = process.env,
    platform = process.platform,
    home = homedir(),
    tmp = tmpdir()
  } = {}
) {
  if (!existsSync(path.join(vault, '.memry'))) {
    throw new Error(`${vault} is not a vault; seed one (cd crates && cargo xtask seed bench)`)
  }
  const real = realOrResolved(vault)
  if (listedVaults(installedProfiles(env, platform, home)).includes(real)) {
    throw new Error(`${vault} is a vault of the installed app; pass a copy`)
  }
  if (isInside(real, realOrResolved(path.join(home, 'Documents', 'Memry')))) {
    throw new Error(`${vault} is under ~/Documents/Memry; pass a copy`)
  }
  let title = null
  try {
    title = JSON.parse(readFileSync(path.join(vault, '.memry', 'config.json'), 'utf8')).title
  } catch {
    // No config: not a seeded vault.
  }
  if (!allow && title !== SEED_TITLE && !isInside(real, realOrResolved(tmp))) {
    throw new Error(
      `${vault} is neither a seeded bench vault nor under ${tmp}; pass --allow-vault if it is a copy`
    )
  }
}

/**
 * Opens the vault once on a throwaway profile, so the app indexes it into the vault's core
 * database, and resolves with its first note. Not on the bench profile: that launch would store a
 * home tab in the bench web view, and the import never replaces a key the page has.
 */
async function indexVault(executable, env, vault, track) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'memry-launch-bench-index-'))
  try {
    seedVaultRegistry(scratch, vault)
    const app = launch(executable, { ...env, MEMRY_APP_DATA_DIR: scratch })
    track(app)
    let note = null
    try {
      const deadline = Date.now() + INDEX_DEADLINE_MS
      while (!note && Date.now() < deadline && app.child.exitCode === null) {
        await delay(POLL_MS)
        note = firstNote(vault)
      }
    } finally {
      await quit(app)
      track(null)
    }
    return note
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Writes the import file that restores one note of `vault` on the next launch on `profile`. A
 * profile that has the file already is left alone: once applied, its web view holds the import
 * marker and the restored tab, and a new file would not be applied.
 */
export async function primeTabState({ executable, env, profile, vault, track = () => {} }) {
  const file = path.join(profile, LOCAL_STORAGE_FILE)
  if (existsSync(file)) {
    return
  }
  const note = firstNote(vault) ?? (await indexVault(executable, env, vault, track))
  if (!note) {
    throw new Error(
      `priming: ${vault} listed no markdown note within ${INDEX_DEADLINE_MS} ms; seed it with cd crates && cargo xtask seed bench`
    )
  }
  const temp = `${file}.tmp`
  writeFileSync(temp, `${JSON.stringify(primingFile(vaultPaths(vault), note, Date.now()))}\n`)
  renameSync(temp, file)
  console.error(`primed the profile: ${file} restores note ${note.id}`)
}
