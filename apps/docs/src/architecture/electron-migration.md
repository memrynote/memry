# First-launch migration

<!-- legacy:start -->

This page describes how the first launch of the Tauri app moves the data of the Electron desktop app.

The Electron app keeps its data in places the Tauri app does not use: a Chromium profile folder (`userData`), secrets encrypted with Chromium's key, a Yjs store in LevelDB, and two SQLite databases in each vault's `.memry/`. The Tauri app keeps its data in its own app data folder, its own keychain entries and `<vault>/.memry/core/` ([Local Storage](/architecture/local-storage#the-tauri-app)). A user who updates expects the same vaults, account, device and settings on the first launch, and must still be able to go back to the Electron app if the update goes wrong.

So the first launch runs one import before any vault opens. It reads the Electron data, writes only Tauri locations, checks the result, and records it in a report and a marker. The Electron data stays as it is and is the backup. The code is `crates/memry-desktop/src/electron_import/orchestrator.rs` and the modules under `orchestrator/`. The byte layouts of the Electron files and the readers of each one are in [Electron profile format](/contribute/electron-profile-format). This page does not repeat them.

Example: a Mac with the Electron app, two vaults and sync on. After the update, the first launch finds `~/Library/Application Support/memrynote/memry-config.json` and no `electron-import.json` in the Tauri app data folder, so it migrates. It merges the config, copies the secrets into the `com.memrynote.memry` keychain services, imports both vaults into their `.memry/core/`, writes the report and then the marker. The next launch finds the marker and starts at once.

## When it runs

The Tauri shell runs `run_first_launch` in its `Migration` startup stage (`apps/desktop-tauri/src-tauri/src/migration/mod.rs`), before telemetry starts and before any vault opens. The boot waits while the preboot window shows the progress, and resumes when the run succeeds.

A launch migrates when both hold:

- The Tauri app data folder has no `electron-import.json` (the marker).
- An Electron profile exists that holds a `memry-config.json` or a `secure-secrets.json`. [Where the profile is](/contribute/electron-profile-format#where-the-profile-is) explains the search. `MEMRY_ELECTRON_PROFILE_DIR` replaces it.

Without such a profile the launch is a fresh install. With the marker, an earlier run finished and nothing runs again. A marker or profile that cannot be read counts as a migration (`ElectronBackend::needed` in `migration/electron.rs`): the run then fails on it and shows the check, so no vault opens over data that never moved. A run with an open e2e gate reads only the profile `MEMRY_ELECTRON_PROFILE_DIR` names. A device run (`MEMRY_DEVICE`) reads only that device's Electron profile, `<appData>/@memry/desktop-<device>`.

## What it reads

The run reads, and never writes:

- The Electron profile: `memry-config.json`, `secure-secrets.json`, `Local State` and the legacy keytar items, `Local Storage/leveldb`, `crdt-stores/` and `crdt-store/`, `Custom Dictionary.txt`, `sync-bulk-apply-journal.json`, `crdt-pending-notes.json`, `telemetry.json`, `models/transformers/` and `ocr-languages/`. A LevelDB store is read from a scratch copy, because LevelDB writes when it opens a store.
- The Chromium key that decrypts the secrets: the macOS Keychain item `<appName> Safe Storage`, the DPAPI key in `Local State` on Windows, or the Secret Service or KWallet item on Linux. The readers ask for it and never create or change it.
- Each vault's `.memry/data.db` and `index.db` with their `-wal` and `-journal`. They are copied byte for byte. SQLite opens only the copy and writes it out once more with the online backup API, which folds the WAL into one file (`electron_import/vault_db/source.rs`). SQLite never opens an Electron database, not even read-only, because a read-only open of a WAL database can still write its `-shm`.
- Each vault's files, digested before the import. Verification check 7 compares the digest after the import.

No code in `electron_import/` writes to the Electron profile or to Electron's keychain items (`electron_import/mod.rs`). The tests hash the profile tree before and after every reader and require equality.

## What it writes

| Where                       | What                                                                                                                                                                                                                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tauri app data folder       | `memry-config.json` (merged), `telemetry.json`, `electron-localstorage.json`, `electron-dictionary.json`, `models/transformers/`, `ocr-languages/`, `secrets-import.done`, `electron-import-report.json`, `electron-import.json`. The scratch copies go to `electron-import-scratch/`, which a finished run removes. |
| OS keychain                 | The sync secrets under service `com.memrynote.memry`, every other Electron secret (`com.memry.<x>` or `memry.<x>`) under `com.memrynote.memry.<x>`, and the device signing key through `DeviceIdentityStore::adopt_electron` (`electron_import/secrets_import.rs`).                                                  |
| `<vault>/.memry/`           | The staging directory `core-import-tmp/`, then the verified pair `core/data.db` and `core/index.db` (`core/` is mode 0700 on Unix). `core/data.db` carries the meta row `electron_import.v1`.                                                                                                                        |
| The vault's files           | Note files the bulk-apply journal still owes, written or unlinked as Electron's next pull would (`electron_import/journal_replay.rs`), and `canvases/library.excalidrawlib` when the vault has canvas library rows and no such file.                                                                                 |
| The web view's localStorage | The keys of Electron's renderer localStorage. The main window's init script sets every key the page does not have yet, once (`apps/desktop-tauri/src-tauri/src/migration/local_storage.rs`).                                                                                                                         |

[What the app-state phase carries](#what-the-app-state-phase-carries) lists the rules of each app data file.

## The run

`run_first_launch` runs these steps in order:

1. Preflight (`orchestrator/preflight.rs`) writes nothing. It checks that no running Electron holds the profile (`electron-running`), that the `data.db` of every vault to import is at a schema the table map reads (`electron-schema`), and that each vault's volume has twice its databases and Yjs store free, and the app data volume twice all of them (`disk-space`).
2. `app-state` carries the files of the next section.
3. `secrets` (`orchestrator/secrets.rs`) runs `secrets_import.rs`. Everything that can refuse runs before the first write: unreadable entries, the device key against Electron's device rows, the master key against the vault's key verifier, and a read of every target slot. A failure after the first write deletes exactly the entries this run wrote, and nothing it found in place.
4. `vault` imports the vaults of the Electron config, `currentVault` first. `vault_prep.rs` plans them. For each vault the run digests the vault tree, replays the bulk-apply journal, folds the Yjs store into one state per document, stages the database import into `core-import-tmp/` and runs the checks (`orchestrator/vault.rs`). Every vault is staged and checked before the first one installs, and check 7 runs again right before the first install, so a failed run leaves no vault imported.
5. `finish` saves the report, writes the marker and removes the scratch directory.

The plan (`vault_prep::Disposition`) decides what happens to each vault:

- The sandbox vault `<profile>/Sandbox` is never imported.
- A second entry that names the same folder under another path string (a trailing slash, another letter case, another Unicode normalization) is imported once, under the first entry.
- A vault whose `data.db` SQLite refuses is not imported. Opening it fails until it reads.
- A vault is deferred when its folder is missing or unreachable, when it has no `data.db`, or when its `data.db` cannot be copied now. See [Deferred vaults](#deferred-vaults).
- Vaults that resolve to one Yjs store are all deferred and never imported. Opening one fails with an error that names every path of the group.

Progress goes to a `ProgressSink` as `{phase, current, total, label}` with phases `app-state`, `secrets`, `vault` and `finish`. In the `vault` phase, `current` and `total` count vaults. [Updating from the previous version](/guide/install#updating-from-the-previous-version) shows the screens the user sees.

Telemetry records `migration_started` after the app-state phase has carried Electron's telemetry choice, then `migration_completed` or `migration_failed`. Each event holds a duration, the vault count, the deferred count and, for a failure, the check name. Never a path.

### What the app-state phase carries

`electron_import::app_state::import_app_state` (`app_state.rs`, with the copies in `app_state/copy.rs`) reads every input below and fails before its first write when one is corrupt or unreadable. It then writes only the Tauri app data folder, each file whole (temp file and rename). The model and OCR copies run first and `memry-config.json` last, so a write failure in a large copy (a full disk) leaves no state file. It reads the profile only, so a failure or a crash reruns it from the start with the same result, and a second run changes nothing.

- `memry-config.json`, key by key through the app's own `AppConfig`: Electron's value wins and keys Electron alone knows survive. `crdtStore` is dropped. `vaults` is a union by `path` that keeps every Tauri entry. The sandbox vault `<userData>/Sandbox` (also when named through the legacy link) is not carried, and neither is a `currentVault` that points at it. Any other vault, inside the profile directory or not, is carried, as Electron keeps it. Only a path named `Sandbox` is resolved, so an offline network vault never stalls the merge.
- `telemetry.json`: the install id when it is a UUID, an explicit `false` for `enabled` or `autoSendDiagnostics` always, a `true` only where Tauri has no value. `lastRunVersion` and `diagnosticsSalt` stay behind. A file that is not a JSON object reads as empty, as `readTelemetryConfig` does. A file that cannot be read fails the phase, so an opt-out is never lost.
- localStorage: written to `electron-localstorage.json` (`{version: 1, origin, pending: true, entries}`) for the first web view to apply. A file that is not `pending: true` (applied, or unparseable, which a whole write never leaves) is left alone, so a rerun never applies it twice.
- `Custom Dictionary.txt`: written to `electron-dictionary.json` (`{version: 1, pending: true, words}`) under the same rerun rule, since a spell backend may take seconds per word. The shell calls `app_state::apply_pending_words` once its backend is `ready()`. Words the backend refuses stay pending for the next launch. Words whose file and backup both fail the checksum are counted and not carried, as Chromium drops them.
- `models/transformers/` and `ocr-languages/`: copied under the same paths, each file to a temp sibling, checked by size and sha256 against its source, synced, then renamed. A file the Tauri side already has is kept. Symlinks are not followed. `models/voice-transcription/` is not carried.
- Not carried: `sync-packs/`, the sandbox vault and the updater markers `update-install-attempt.json`, `update-install-health.json` and `pending-update-install.json`.

## The verification report

`electron-import-report.json` in the Tauri app data folder (`electron_import/report.rs`, `VerificationReport`, version 1) records what the run carried and checked. It holds config key names, counts, check numbers and vault paths, never a secret value or note text. **Show details** on the migration page (`migration_open_report`) reveals it in the file manager.

- `appState`: the config keys carried, dropped and replaced, the vault entries carried, and counts for telemetry, localStorage, the dictionary, the models and the OCR files.
- `secrets`: the secrets phase's outcome.
- `vaults`: one section per planned vault in plan order, with its `status`, the vault id, the Yjs store name, the preparation and stage reports, `checksPassed`, `checksNotRun` with a reason, and `sourceFingerprint`.
- `failure`: why the last run stopped, as `{check, message, vault?}`. A finished run clears it.

A vault's `status` is one of `imported`, `already-imported`, `native-first` (the vault was opened natively first; Electron's files stay as they are), `kept`, `sandbox`, `same-folder`, `deferred`, `unreadable` and `no-data`. `prepared` and `staged` mark a run in progress. A status a later build writes reads as `unknown`.

The checks of each imported vault:

| Check | What it proves                                                                                                                     |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Every copied or converted table wrote its source rows, less the named drops.                                                       |
| 2     | The id sets of the record tables match the source.                                                                                 |
| 3     | Every folded Yjs document has the same state vector and text in the staged core.                                                   |
| 4     | The staged outbox holds exactly the source's queued pushes and the pushes Electron's next start would make.                        |
| 5     | Ids, sync clocks, cursors and the vault id are byte-equal to the source.                                                           |
| 6     | `integrity_check` and `foreign_key_check` of both staged databases are clean.                                                      |
| 7     | The vault's files changed only where the journal replay and the import are expected to change them.                                |
| 8     | An agent conversation decrypts with the migrated key. Not run yet: a vault with agent conversations lists it under `checksNotRun`. |

Checks 1, 2, 4, 5 and 6 are the database import's (`electron_import/vault_db/checks.rs`). Checks 3, 7 and 8 are the run's (`orchestrator/vault.rs`). A failed check stops the run before the vault installs.

The report is a format later builds read back, since a deferred vault adds its section later. Every field is additive, and a field this build does not know is written back unchanged. A report of another version is refused, and the run starts over.

## Resume and retry

Every phase is a function of the Electron data, which the run never changes, and the report is saved after every phase. So a run that stops can run again.

- **After a crash.** The next launch finds no marker and runs again. It loads the saved report and skips the phases the report holds, so the app-state phase is never applied again over changes the user made since. A secrets slot that already holds Electron's value is left alone. Each vault keeps its first report section, so the run ends with the report a run without the crash would have written. In the database import, the rename of `core/data.db` is the commit point (`electron_import/vault_db/install.rs`): a crash before it leaves no `core/data.db` and the vault is staged again, and a crash after it reads as already imported.
- **After a failure.** The run stops at the first error. The report's `failure` names the failing check (`orchestrator/error.rs`), the marker stays unwritten, and the Electron data stays as it is. The migration page shows the check with **Try again** (`migration_retry`) and **Show details**. The user may go back to the Electron app before trying again, and it may change its config and secrets meanwhile. So the next run clears `failure`, runs `app-state` again, and first removes the sync secrets the failed run copied (`forget_secrets_import`) before it runs `secrets` again.
- **An installed vault on a rerun.** A `core/data.db` an earlier attempt imported is kept only while the Electron `data.db` and its WAL hash to the `sourceFingerprint` the import read. Otherwise the core is removed and the vault imported again. A core this app has opened since is never removed, because it may hold the user's writes. It is kept with status `kept`, and the completion message names it and says that the Electron app's later changes to it did not move. A native core is never touched.

`secrets-import.done` in the app data folder marks a finished secrets phase. A run that finds it does not read Electron's secrets again: once the Tauri app has refreshed a token or signed out, Electron's copies are stale.

## The marker

`electron-import.json` (`orchestrator/marker.rs`) is written last, by a finished run. With it present, the run never repeats.

```json
{
  "version": 1,
  "completedAt": 1764000000000,
  "electronProfile": "<profile folder>",
  "vaults": [
    {
      "path": "<vault folder>",
      "vaultUuid": "<uuid>",
      "status": "imported",
      "store": "<crdt-stores directory name>",
      "sourceFingerprint": "<sha256 hex>"
    }
  ],
  "legacyStoreReadBy": "<uuid>"
}
```

- `status` and `reason` say what became of each vault. A deferred vault's import later updates its entry.
- `sourceFingerprint` is the sha256 of the Electron `data.db` and its WAL as the import read them, set only for an imported vault. It is taken before the copy, so an Electron write after it makes the fingerprint stale rather than lost.
- `sharedWith` lists the other vaults of a shared-store group.
- `legacyStoreReadBy` names the vault whose import read the unclaimed legacy `crdt-store/`. It is written once, so a crash or a rerun never folds that store into a second vault.

Every field is additive, and a field this build does not know is written back unchanged. A marker of another version is refused: no vault opens until a build that reads it runs. `migrate_vault` reads the marker alone to learn what became of a vault, so a later open of an imported vault costs one file read.

## Deferred vaults

A vault the run deferred, such as one on a drive that was not connected, moves when the session first opens it. The shell installs `migrate_vault` (`orchestrator/deferred.rs`) as the session's open hook, which runs before the open creates `.memry/core`:

- A vault the marker lists as settled opens without work.
- A deferred vault is imported like a first-launch vault, then its report section and marker entry are saved. A vault of a shared-store group is refused with every path of the group.
- While an Electron profile exists and the first-launch run has not finished, every open is refused (`not-migrated`), because a vault opened now would get a native core over Electron's data, which then never moves.
- A folder that holds an Electron `data.db` and no marker entry is refused (`not-moved`). **Move this vault now** (`vault_move_electron`, `move_vault`) adds it to the marker as deferred and imports it. This covers a deferred vault back at another path, a vault added in the Electron app after the move, or a copied-in folder.

A deferred import reads the Electron profile, as the first-launch run does. So the profile must stay on disk until every vault has moved.

A build before #6147 opened an Electron vault that was copied or file-synced to a machine without an Electron profile by creating an empty `.memry/core`. That vault shows no notes. `orchestrator/reimport.rs` detects this state, the open shows the `electronNotImported` notice, and **Re-import from this folder** (`vault_reimport_electron`) moves the empty core aside to `.memry/core-empty-electron` and imports the folder's Electron `data.db`, `index.db` and vault files. It reads no Electron profile. It runs only while the empty core holds no row the user made and nothing queued for the server. Otherwise the notice says why the vault cannot be re-imported.

## Going back to the Electron app

The run never writes the Electron profile, the Electron keychain items or a vault's `.memry/data.db` and `index.db`. So reinstalling the last Electron release opens each vault as it was at the moment of the move.

What the user sees after going back:

- Changes made in the Tauri app afterwards are in `.memry/core/` and in the vault's files. Note files are shared by both apps. Tasks, inbox items, settings and other database records reach the Electron app only through sync. Without sync, the Electron app does not show them.
- The bulk-apply journal is never changed or removed, so the Electron app replays it again at its next pull. Every entry is a no-op the second time.
- Both apps hold the same refresh token, so they share one device's token chain. Reusing a token the other app already rotated, outside the server's grace window, revokes the device and signs both apps out. Local data is safe, and the user signs in again (`electron_import/secrets_import.rs`).

Coming back to the Tauri app after that does not run the import again, because the marker is present. Changes made in the Electron app meanwhile do not move, except what arrives through sync. The marker keeps each vault's `sourceFingerprint` so the app can tell that the Electron app wrote the vault since. This build does not compare it at launch yet (`take_change_notice` in `migration/electron.rs` returns false), so the user is not told. This is a known limitation.

## The backup

The Electron data the run leaves in place is the backup:

- The Electron profile folder: `~/Library/Application Support/memrynote` on macOS, `%APPDATA%\memrynote` on Windows and `~/.config/memrynote` on Linux, or `@memry/desktop` in place of `memrynote` on an older install.
- In each vault, `.memry/data.db` and `.memry/index.db` with their sidecar files.
- After a re-import, the empty core that was moved aside to `.memry/core-empty-electron`.

The completion message names the profile folder (`ElectronBackend::backup`). The app never deletes the backup and does not tell the user when every vault has moved, so the user guide tells the user to keep it ([Where the Electron version's data stays](/guide/install#where-the-electron-version-s-data-stays)).

## Tests and rehearsal

```bash
cd crates
cargo test -p memry-desktop --test electron_first_launch          # the run over the profile fixture, with crash points
cargo test -p memry-desktop --test electron_vault_import          # the vault database import, with crash points
cargo test -p memry-desktop --lib electron_import::orchestrator   # the run over real Electron databases
cargo test -p memry-tauri --lib migration                         # the shell's migration stage
```

A test build with the `import-crash-points` feature panics after the phase or install point `MEMRY_IMPORT_CRASH_AFTER` names. No app build has that feature. An e2e build with an open gate replaces the import with a scripted one when `MEMRY_E2E_MIGRATION` is set (`apps/desktop-tauri/src-tauri/src/e2e/migration.rs`): `done`, `fail:<check>`, `hold:<phase>:<current>:<total>` or `notice`. A rehearsal on a copy of a real profile points the run at the copy with `MEMRY_ELECTRON_PROFILE_DIR` and at a temporary data folder with `MEMRY_APP_DATA_DIR`.

<!-- legacy:end -->
