# Electron profile format

The Tauri app imports the data of the Electron app on first launch. The Electron app (`apps/desktop`) still ships, so it keeps writing these files until the cutover. The readers live in `crates/memry-desktop/src/electron_import/` and never write to the Electron profile or to Electron's keychain items (`electron_import/mod.rs`). This page lists the files they read, the byte layouts, the Rust module that reads each one and where each comes from in the Electron app. Every example on this page is a format description or a synthetic fixture, never a user's data.

| File or directory                                  | Read by (`electron_import/`)                     |
| -------------------------------------------------- | ------------------------------------------------ |
| The profile directory and `app-identity.json`      | `profile.rs`                                     |
| `secure-secrets.json`, `Local State`, keytar items | `secrets/`, `secrets_import.rs`                  |
| `memry-config.json`                                | `config.rs`                                      |
| `Local Storage/leveldb`                            | `local_storage.rs`, `scratch.rs`, `leveldb_*.rs` |
| `crdt-stores/<vaultDirName>/`, `crdt-store/`       | `ystore/`, `ystore_import.rs`, `scratch.rs`      |
| `Custom Dictionary.txt`                            | `dictionary.rs`                                  |
| `sync-bulk-apply-journal.json`                     | `journal_replay.rs`                              |
| `telemetry.json`, `models/`, `ocr-languages/`      | `app_state.rs`, `app_state/copy.rs`              |
| `<vault>/.memry/data.db` and `index.db`            | `vault_db/source.rs`, `vault_evidence.rs`        |

## Where the profile is

`profile.rs` reads it. `applyMemrynoteIdentity` in `apps/desktop/src/main/app-identity.ts` puts userData at `<appData>/memrynote` and leaves a symlink or junction at the legacy `<appData>/@memry/desktop`. `<appData>` is `~/Library/Application Support` on macOS, `%APPDATA%` on Windows and `$XDG_CONFIG_HOME` or `~/.config` on Linux. `MEMRY_ELECTRON_PROFILE_DIR` replaces the search.

A directory is a profile when it is a real directory (`lstat`, never a symlink) with an entry other than `logs`, `.DS_Store` and `app-identity.json`. Windows and Linux create `logs` at every start, so an existing directory alone proves nothing. A symlink is followed once and accepted only when its target is a profile. A dangling link finds nothing.

The reader looks at `<appData>/memrynote`, `<appData>/@memry/desktop` and `<appData>/Chromium`. `Chromium` is a generic name, so it counts only when it holds a file this app writes (`memry-config.json`, `secure-secrets.json` or a `crdt-stores` directory). A `memrynote` without such a file does not hide a legacy `@memry/desktop` that has them. Electron boots into any non-empty `memrynote`, so this is a deliberate difference (#3822): another program can leave a stray file there. When `memrynote` and `@memry/desktop` both hold a profile, `memrynote` wins and the reader lists the legacy one in its warning. When `Chromium` and one of the usual directories both hold a profile, the one with secret entries or CRDT stores wins, and between equals the one whose `memry-config.json` or `session-marker.json` changed last. The reader logs a warning that names the others.

`app-identity.json` is `{version: 1, appName, flipped}`. It names the app name that produced the secret store. An unreadable pin, or a pin with another name, is ignored.

The app name matters because Chromium derives its key location from it on macOS and Linux, and not on Windows. The reader lists the names to try, most likely first, and tries each until a decrypt passes the plaintext check below:

- Linux with a ciphertext in the store: `@memry/desktop`, then `memrynote`.
- A pin: the pinned name, then the other.
- Windows: `memrynote` only.
- A store in a profile that was not born at the new path, or that left a legacy symlink behind: `@memry/desktop`, then `memrynote`.
- Otherwise: `memrynote`, then `@memry/desktop`.

## `secure-secrets.json`

`secrets/mod.rs` reads the store, `secrets/chromium.rs` decrypts it, and `secrets/merge.rs` merges the legacy keytar items into one report. `secrets_import.rs` then writes the decrypted values into this app's own keychain services, never into Electron's.

`{version: 1, entries: {<service>: {<account>: <base64 of safeStorage.encryptString(value)>}}}` (`apps/desktop/src/main/secrets/secret-storage.ts`). Every secret of the app lives there: the five `com.memry.sync` keys, calendar providers, Readwise, OneNote, voice transcription, the local AI provider and capture pairing. A missing file reads as no secrets. An unparseable file is an error, and the reader never renames it aside, unlike the app.

The ciphertext is Chromium's synchronous `OSCrypt`, which Electron 43 restores with `patches/chromium/revert_oscrypt_remove_sync_backend.patch` in the Electron source tree. The committed fixtures were captured with Electron 43.1.1; `apps/desktop/package.json` now depends on `^43.8.1`.

| Host    | Prefix | Key                                                                                                                            | Cipher                                          |
| ------- | ------ | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| macOS   | `v10`  | PBKDF2-HMAC-SHA1(Keychain password of `<appName> Safe Storage` / `<appName> Key`, salt `saltysalt`, 1003 iterations, 16 bytes) | AES-128-CBC, PKCS7, IV of sixteen `0x20`        |
| Windows | `v10`  | 32 bytes: `os_crypt.encrypted_key` in `Local State`, base64, prefix `DPAPI`, then `CryptUnprotectData`                         | 12-byte nonce, AES-256-GCM, 16-byte tag, no AAD |
| Linux   | `v11`  | PBKDF2-HMAC-SHA1(libsecret or KWallet secret, `saltysalt`, 1 iteration, 16 bytes)                                              | AES-128-CBC, PKCS7, IV of sixteen `0x20`        |
| Linux   | `v10`  | fixed key `fd621fe5a2b402539dfa147ca9272778`                                                                                   | AES-128-CBC, PKCS7, IV of sixteen `0x20`        |

On Linux a failed CBC decrypt retries with the key of the empty password, `d0d0ec9c7d77d43ac54187fa4818d17f`.

CBC has no authentication, so a wrong key still decrypts about once in 256 tries on padding luck. Electron applies the printable-ASCII test (`looksLikePlaintextSecret` in `secret-storage.ts`) only in `probeSecretStoreIdentity`, to judge the key. `decryptValue` accepts any decrypt. The reader follows both: a candidate key is validated when it decrypts some entry to printable ASCII, and under a validated key every entry that decrypts to valid UTF-8 is accepted, so a value with accented letters survives. A store whose entries are all non-printable validates no key and reads as unreadable. The GCM tag authenticates the key, so a Windows result only has to be UTF-8.

A `version` field other than 1 in `secure-secrets.json` or `app-identity.json` is an error (`UnsupportedVersion`), and a store whose `entries` is not an object is `UnsupportedLayout`. A service that is not an object, or an account whose value is not a string, is reported as `CorruptCiphertext`, never dropped.

Every entry that does not decrypt, and has no legacy keytar copy, is reported as unreadable with a reason (`WrongIdentity`, `KeySourceMissing`, `KeySourceDenied`, `CorruptCiphertext`). The reader never reports a secret as absent when it exists but could not be read. The migration uses this to refuse to mint a new master key over an unreadable one.

## Where the key material comes from

`ChromiumKeySource` (`secrets/key_source.rs`) has one real implementation per OS (`OsKeySource`, in `secrets/macos.rs`, `windows.rs` and `linux.rs`), each read-only:

- macOS: the Keychain generic password with service `<appName> Safe Storage` and account `<appName> Key`, then the legacy account `<appName>`. A refused prompt is `Denied`, a missing item is `None`. Only `SecItemCopyMatching` is used.
- Windows: `Local State` holds `os_crypt.encrypted_key`, base64 of `DPAPI` and a `CryptProtectData` blob. `CryptUnprotectData` runs with `CRYPTPROTECT_UI_FORBIDDEN` and must return 32 bytes.
- Linux: the Secret Service item with `xdg:schema=chrome_libsecret_os_crypt_password_v2` (then the v1 schema Chromium migrates from) and `application=<appName>`. A locked item is unlocked, which makes the service prompt. When no Secret Service answers, KWallet 6 then 5 is asked over D-Bus, but only when its bus name already has an owner, so the reader never starts the daemon itself. (Connecting to the Secret Service can make the session bus D-Bus-activate the keyring daemon, as it does for any client.)

None of them stores a password, writes an entry or creates a collection, wallet or folder. Chromium mints a key when none exists and this code must not. A missing key makes the entries unreadable (`KeySourceMissing`), not absent.

`Guarded` (`secrets/timeout.rs`) wraps a key source or keytar reader with a per-call timeout (5 s by default) and a latch, like `KEYCHAIN_READ_TIMEOUT_MS`: a call that timed out keeps running and holds the latch, so no further prompt piles on, and the latch lifts when it returns. A prompt the user is still answering needs a longer timeout than 5 s; the migration picks it.

A key source that errors (timeout, a pending latch, a panic, D-Bus, DPAPI, Keychain) is `KeySourceFailed` with the message in `UnreadableSecret::detail` and a `tracing` warning, never `KeySourceMissing`. When two reasons compete the report names the one that can still be retried: corrupt, then denied, then failed, then a wrong key, then missing. The second app name is asked only for entries the first did not decrypt, and each name is asked once per run. Keytar is read in two steps, a listing of attributes and then a secret only for an item no safeStorage entry decrypted; a failed listing is `SecretsReport::keytar_error` and a failed read makes that item unreadable, and neither discards the decrypted entries. Use one `Guarded` per kind of source for the whole process, because its latch is what keeps prompts from stacking.

Legacy keytar items (`secrets/keytar.rs`) are read for the services the app wrote (`com.memry.sync`, `com.memry.readwise`, `com.memry.import.onenote`, `memry.voice-transcription`, `memry.agent.local-provider`, `com.memry.capture`) and the prefix `com.memry.calendar.`: a macOS generic password, a Windows `CRED_TYPE_GENERIC` credential with target `service/account`, or a libsecret item with schema `org.freedesktop.Secret.Generic` and attributes `service` and `account`. The macOS and Linux listings read attributes of all generic items to filter by service, and read a secret only for a matching one.

`cargo run -p memry-desktop --example electron_profile_report` prints counts, verdicts and unreadable reasons for the local profile, never a value. It reads the real Keychain item of an installed Electron app, so the OS prompt appears once.

Live tests (`cargo test -p memry-desktop --features live-os-secrets --test electron_secrets_live`) create their own throw-away items under test app names. The keytar ones read the real keytar service names, so they run only with `MEMRY_LIVE_KEYTAR=1`. The `Electron profile readers` steps of `rust-ci.yml` set it and run the tests on macOS, Windows and Linux.

## `memry-config.json`

The electron-store file (`apps/desktop/src/main/store.ts`, `StoredVaultInfo` and the sections beside it), read by `config.rs`. The reader keeps the whole JSON object, so keys it does not know survive. Invalid JSON is an error that carries a byte offset and no content.

## `Local Storage/leveldb`

Chromium's localStorage, read by `local_storage.rs` from a scratch copy. The packaged renderer loads through `loadFile`, so its origin is `file://`. An entry is the LevelDB key `_<origin>`, `0x00`, one format byte, the key text, and a value of one format byte followed by the text. Format `0x01` is Latin-1 and `0x00` is UTF-16LE. An entry that does not decode is skipped and counted.

## `crdt-stores/<vaultDirName>/` and `crdt-store/`

y-leveldb 0.2.0 on classic-level, read by `ystore/mod.rs` from a scratch copy. `ystore_import.rs` folds a vault's store into one full-state update per document. `vaultDirName` (`apps/desktop/src/main/lib/vault-dir-name.ts`) keeps a canonical lower-case uuid and otherwise uses the first 32 hex of the sha256 of the value. `crdt-store/` is the global store every build before per-vault scoping wrote (`apps/desktop/src/main/sync/crdt-store-path.ts`).

The key encoding is y-leveldb's `keyEncoding`: a string is `0x00`, a varuint byte length and the UTF-8 bytes. A number is `0x01` and a big-endian u32. Keys:

- `[v1, <doc>, update, <clock>]` holds one Yjs update.
- `[v1_sv, <doc>]` holds a varuint clock and a var-byte state vector.
- `[v1, <doc>, meta, <key>]` holds a lib0 `encodeAny` value.

Two bookkeeping records in `memry-config.json` (`crdtStore`, `apps/desktop/src/main/store.ts`) decide which directory and which vault a store belongs to, and the migration reads them through `ElectronConfig`:

- `pendingRenames[newUuid] = oldUuid`: device linking rewrote the vault uuid and the store directory is still named after the old one. `YStoreReader::open` takes the old directory when the new one does not exist, as `settlePendingCrdtStoreRename` does. When both exist, the new one wins.
- `legacyStoreClaimedBy` names the one vault that inherited the global `crdt-store/`. `legacyStorePartitionPendingFor` names the vault that still owes it a partition pass, which means the legacy store may hold documents of other vaults.

`ystore_import.rs` reads the legacy `crdt-store/` only for a vault that has no store of its own and that `legacyStoreClaimedBy` names. When it names nobody, the import picks one vault to inherit it, as Electron's next launch would: `currentVault` when it has no store of its own, else the first vault in config order without one. Electron gives an unclaimed store to the next vault the user opens, which the import cannot know, so this is a departure. Every other vault leaves the legacy store unread, so no legacy document lands in two vaults. Journal days the partition still owes setting aside are skipped.

Keys in a store that are none of the three shapes are counted (`ignored_keys`) and reported.

The pseudo document `__memry_crdt_store__` holds `syncEpoch`. A note's meta key `memry.snapshotWatermark.v1` (`packages/sync-client/src/crdt-snapshot-watermark.ts`) holds `{appliedSequence, snapshotRevision?}`. The reader returns it only for a non-negative integer `appliedSequence` and an absent or string `snapshotRevision`, as `decodeSnapshotWatermark` does.

## `Custom Dictionary.txt`

Read by `dictionary.rs`. One word per line, then `checksum_v1 = <lowercase md5 hex of everything before that line>` (`chrome/browser/spellchecker/spellcheck_custom_dictionary.cc`). Chromium drops the words when the checksum fails, and keeps `Custom Dictionary.txt.backup`. The reader falls back to the backup on a checksum failure.

## `sync-bulk-apply-journal.json`

Electron's sync writes this journal in the profile before it applies a batch of note files (`PendingVaultFileOp`, `apps/desktop/src/main/sync/bulk-apply.ts`), and its next pull replays it (`replayBulkApplyJournal`). `journal_replay.rs` reads it and replays it into a vault before the vault is imported, so note files whose rows committed while their bytes never reached the vault are written, and files a remote delete removed are unlinked.

The file is `{writtenAt, entries: [...]}`, or a bare array of entries in older builds (`writtenAt` then reads as 0). An entry has `absolutePath` and `kind`: a write carries `content` and an optional `sha256`, a delete carries `deferredAt` in wall-clock milliseconds. Only the last entry per path counts. An entry of a kind this build does not know is counted, not applied. The file is capped at 256 MiB and is never changed or removed, so going back to Electron replays it again, and every decision is a no-op the second time.

The replay skips and lists a file newer than the journal, as Electron does. It also refuses three cases that Electron applies: a write whose `sha256` does not match its content, a path outside the vault or through a symlink, and a write that failed.

## `<vault>/.memry/data.db` and `index.db`

The Electron app keeps each vault's databases in `<vault>/.memry/`. The Tauri app keeps its own in `<vault>/.memry/core/` and never opens the Electron pair in place. SQLite never opens an Electron file, not even read-only, because a read-only open of a WAL database can still write its `-shm`.

- `vault_db/source.rs` copies `data.db` and `index.db` with their `-wal` and `-journal` byte for byte (not `-shm`: the first connection to the copy rebuilds it from the WAL), opens and checks the copy, and writes it out once more through the SQLite online backup API, which folds the WAL into one file. A missing `data.db` or `index.db` is an error, because an Electron vault always has both.
- `vault_evidence.rs` reads a copy of `data.db` and its `-wal` for the values the secrets phase checks against: the vault uuid, the local vault key verifier, the current device's id and registered public key, and whether the inline AI row holds a key the user must enter again.

## How the first-launch migration runs

`electron_import::orchestrator::run_first_launch` (`orchestrator.rs`) runs the readers above in a fixed order. The Tauri shell calls it from its `Migration` startup stage (`apps/desktop-tauri/src-tauri/src/migration/`), before telemetry starts and before any vault opens. The boot waits while the preboot window shows the progress. Electron has no such import, so this run is the only place where the Electron app's data moves.

A launch migrates when the Tauri data dir has no `electron-import.json` and an Electron profile with a `memry-config.json` or a `secure-secrets.json` exists. Without such a profile the launch is a fresh install. With the marker file, an earlier run finished and nothing runs again.

The run has these steps:

1. Preflight (`orchestrator/preflight.rs`) checks that no running Electron holds the profile, that the `data.db` of every vault to import has the schema the table map reads, and that the disk has room for the copies. It writes nothing.
2. `app-state` carries the files of the next section.
3. `secrets` (`orchestrator/secrets.rs`) runs `secrets_import.rs`, which copies the decrypted secrets into this app's keychain services.
4. `vault` imports the vaults of the Electron config. `vault_prep.rs` plans them. Then for each vault it digests the vault tree, replays the bulk-apply journal and folds the Yjs store, and the database import stages the vault and checks it (`orchestrator/vault.rs`). Every vault is staged and checked before the first one installs its `.memry/core`, so a failed run leaves no vault imported.
5. `finish` saves the report, writes `electron-import.json` and removes the scratch directory.

The plan (`vault_prep::Disposition`) decides what happens to each vault. The sandbox vault `<profile>/Sandbox` is never imported. A second entry that names the same folder under another path string (a trailing slash, another letter case, another Unicode normalization) is imported once, under the first entry. A vault whose `data.db` SQLite refuses is not imported. A vault is deferred when its folder is missing or unreachable, when it has no `data.db`, or when its `data.db` cannot be copied now. `migrate_vault` (`orchestrator/deferred.rs`) imports a deferred vault when the session first opens it. A vault whose CRDT store another planned vault also resolves to is deferred too, but it is never imported, and opening it fails with an error that names every path of the group.

The report `electron-import-report.json` is saved after every phase. A rerun after a crash skips the phases the report holds, so the app-state phase is never applied again over changes the user made since. A rerun after a failure runs `app-state` and `secrets` again and first removes the sync secrets the failed run copied, because the user may have gone back to the Electron app in between. An installed vault is kept only while its Electron `data.db` has the fingerprint the import read, otherwise it is imported again.

Any error stops the run. The report's `failure` names the failing check (`orchestrator/error.rs`), `electron-import.json` stays unwritten, and the Electron data stays as it is. The preboot window shows the check with Try again (`migration_retry`) and Show details (`migration_open_report`, which reveals the report in the file manager). Telemetry records `migration_started` after the app-state phase, then `migration_completed` or `migration_failed` with the check as its error code.

`electron-import.json` (`orchestrator/marker.rs`) is `{version: 1, completedAt, electronProfile, vaults: [{path, vaultUuid, status, ...}], legacyStoreReadBy?}`. Every field is additive, and a field this build does not know is written back unchanged. `migrate_vault` reads the marker alone to learn what became of a vault.

A build before #6147 opened an Electron vault that was copied or file-synced to a machine without an Electron profile by creating an empty `.memry/core`. That vault shows no notes. `orchestrator/reimport.rs` detects this state, the open shows the `electronNotImported` notice, and Re-import from this folder (`vault_reimport_electron`) moves the empty core aside to `.memry/core-empty-electron` and imports the folder's Electron `data.db`, `index.db` and vault files. It reads no Electron profile. It runs only while the empty core holds no row the user made and nothing queued for the server; otherwise the notice says why the vault cannot be re-imported.

The tests of the run:

```bash
cd crates
cargo test -p memry-desktop --test electron_first_launch          # the run over the profile fixture, with crash points
cargo test -p memry-desktop --test electron_vault_import          # the vault database import, with crash points
cargo test -p memry-desktop --lib electron_import::orchestrator   # the run over real Electron databases
cargo test -p memry-tauri --lib migration                         # the shell's migration stage
```

An e2e build with an open gate replaces the import with a scripted one when `MEMRY_E2E_MIGRATION` is set (`apps/desktop-tauri/src-tauri/src/e2e/migration.rs`): `done`, `fail:<check>`, `hold:<phase>:<current>:<total>` or `notice`. A rehearsal on a copy of a real profile points the run at the copy with `MEMRY_ELECTRON_PROFILE_DIR` and at a temp data dir with `MEMRY_APP_DATA_DIR`.

## What the app-state phase carries

`electron_import::app_state::import_app_state` (`app_state.rs`, with the copies in `app_state/copy.rs`) is the first phase of the first-launch migration. It reads every input below and fails before its first write when one is corrupt or unreadable, then writes only the Tauri data dir, each file whole (temp file and rename). The model and OCR copies run first and `memry-config.json` last, so a write failure in a large copy (a full disk) leaves no state file. It reads the profile only, so a failure or a crash reruns it from the start with the same result, and a second run changes nothing.

- `memry-config.json`, key by key through the app's own `AppConfig`: Electron's value wins and keys Electron alone knows survive. `crdtStore` is dropped. `vaults` is a union by `path` that keeps every Tauri entry. The sandbox vault `<userData>/Sandbox` (also when named through the legacy link) is not carried, and neither is a `currentVault` that points at it. Any other vault, inside the profile directory or not, is carried, as Electron keeps it; only a path named `Sandbox` is resolved, so an offline network vault never stalls the merge.
- `telemetry.json`: the install id when it is a UUID, an explicit `false` for `enabled` or `autoSendDiagnostics` always, a `true` only where Tauri has no value. `lastRunVersion` and `diagnosticsSalt` stay behind. A file that is not a JSON object reads as empty, as `readTelemetryConfig` does; a file that cannot be read fails the phase, so an opt-out is never lost.
- localStorage: written to `electron-localstorage.json` (`{version: 1, origin, pending: true, entries}`) for the first webview to apply. A file that is not `pending: true` (applied, or unparseable, which a whole write never leaves) is left alone, so a rerun never applies it twice.
- `Custom Dictionary.txt`: written to `electron-dictionary.json` (`{version: 1, pending: true, words}`) under the same rerun rule, since a spell backend may take seconds per word. The shell calls `app_state::apply_pending_words` once its backend is `ready()`; words the backend refuses stay pending for the next launch. Words whose file and backup both fail the checksum are counted and not carried, as Chromium drops them.
- `models/transformers/` and `ocr-languages/`: copied under the same paths, each file to a temp sibling, checked by size and sha256 against its source, synced, then renamed. A file the Tauri side already has is kept. Symlinks are not followed. `models/voice-transcription/` is not carried.
- Not carried: `sync-packs/`, the sandbox vault and the updater markers `update-install-attempt.json`, `update-install-health.json` and `pending-update-install.json`.

The counts land in `electron-import-report.json` (`report.rs`, `VerificationReport`, version 1). It holds config key names and counts, never a value, a path or note text, and keeps fields it does not know when a later build rewrites it. Progress goes to a `ProgressSink` as `{phase, current, total, label}`, with phases `app-state`, `secrets`, `vault` and `finish`.

## How the readers stay read-only

`scratch.rs` and the three `leveldb_*.rs` modules do this. LevelDB writes when it opens a database, so no reader opens a store in the profile. It copies the directory without `LOCK` into a `Scratch` directory under the app's own data dir (never the system temp dir, since a CRDT copy holds decrypted note history) and opens the copy. Stale copies older than an hour are swept when the scratch directory is opened, and a store over 4 GiB is refused.

rusty-leveldb drops a log record whose checksum fails, skips a table block that fails to read (`TableIterator::advance` on `Err`), and never reads `paranoid_checks`, so each of these opens as a store with rows missing and no error. The reader verifies the copy before opening it. `CURRENT` names the manifest; the manifest (its `VersionEdit` records) gives the live tables and the live log numbers. Every record of the manifest and of each live log is checked against its masked crc32c. Every live `.ldb`/`.sst` is checked from its footer (magic), through the metaindex and index blocks, to the crc32c of type and data of each block they name. A table the manifest has retired and a log older than its `log_number` are leftovers LevelDB ignores and are not verified. Any mismatch is `LevelDb`. A record cut short by the end of a file is not an error, because a crash leaves one, but it is not silent either: LevelDB drops it and, for a corrupt length field in the last block, every record after it. `ScratchDb::torn_tails` returns each such file with the offset and the number of bytes dropped, and `LocalStorageSnapshot::torn_tails` and `YStoreReader::torn_tails` pass them on so the migration can show them. When a pending rename leaves both the vault's own store directory and the previous one, the own one is read and `YStoreReader::unread_previous_store` names the other. Before the copy, a probe asks whether a running Electron holds the `LOCK` file (an `fcntl` lock query on Unix, an exclusive-open check on Windows) and refuses with `ProfileInUse` if so. The tests hash the profile tree (path, size, sha256) before and after every reader and require equality.

## Fixtures

`node scripts/electron-fixtures/capture.mjs --out <dir>` runs against the repo's own `pnpm install` (the desktop app's electron, y-leveldb and yjs, so the tool brings no second Electron lockfile). On a VM without a checkout, `CAPTURE_MODULES_FROM=<dir>/package.json` points it at a directory whose `node_modules` hold electron, y-leveldb and yjs (the Windows fixture came from the x64 build under emulation on the ARM64 VM, the Linux one from the arm64 build with `--password-store=gnome-libsecret`). It launches the real Electron with a fixture app name and writes a profile into `crates/memry-desktop/tests/fixtures/electron/<os>/`. It uses fixture names, never `memrynote` or `@memry/desktop`, so it cannot touch a real Safe Storage item. On macOS it passes `--use-mock-keychain`, which makes Chromium use a fixed password and leave the login keychain alone. The expected plaintexts and the throw-away key material sit in `<new|legacy>.json` beside each profile.

The first-launch migration tests use a second fixture, `crates/memry-desktop/tests/fixtures/electron-profile/`, a profile and a vault with synthetic data that `node scripts/electron-fixtures/capture-profile.mjs` writes on macOS through the Electron code that writes each part in production. The other scripts in `scripts/electron-fixtures/` capture Electron-written vault files (`capture-vault.mjs`, `capture-journal.mjs`, `capture-templates.mjs`) and edit results (`capture-header-tags.mjs`, `capture-frontmatter-edit.mjs`) for the note tests.
