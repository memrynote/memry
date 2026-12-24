# Electron test hooks and their e2e commands

The Electron e2e suite reaches the main process through `electronApp.evaluate` and the
`globalThis.__memryTestHooks` object (`electron-final:src/main/test-hooks.ts`, plus
`sync/sync-test-hooks.ts`). The Tauri app has no main-process eval. Every hook becomes a plain
`#[tauri::command]` named `e2e_<verb>_<noun>`, registered in `src-tauri/src/e2e/<domain>.rs` and
in `src-tauri/src/e2e/commands.rs`, and called from a spec with
`invokeTest(app, 'e2e_...', args)` (`harness/invoke-test.ts`). Each command answers
`e2e_disabled` unless the app runs with `MEMRY_E2E=1`, and a release build has none of them.
A command that ends the page or the app (`e2e_kill_page`, `e2e_request_quit`,
`e2e_trigger_crash`) can end before its reply reaches the driver, so a spec calls it with
`sendTest(app, 'e2e_...')`, which does not wait for the reply, and `invokeTest` rejects it.

`node e2e/scripts/check-test-hooks-mapped.mjs` fails when a hook of the Electron files is missing
from the first column of the table below. It runs in CI until Step 43 (#3560) deletes the
Electron suite.

## Hooks

| Hook                                        | Command                                     | Added by        |
| ------------------------------------------- | ------------------------------------------- | --------------- |
| `bootstrapSyncDevice`                       | `e2e_bootstrap_sync_device`                 | Step 17 (#3534) |
| `setNetworkOnlineForTests`                  | `e2e_set_network_online`                    | Step 17 (#3534) |
| `resetVaultDirectoryThrottle`               | none: spec polls past the throttle          | Step 17 (#3534) |
| `getCrdtPendingCount`                       | `e2e_crdt_pending_count`                    | Step 17 (#3534) |
| `seedCalendarProjection`                    | `e2e_seed_calendar_projection`              | Step 29 (#3546) |
| `getCrdtDocMarkdown`                        | `e2e_get_crdt_doc_body`                     | Step 17 (#3534) |
| `hasNoteOnDevice`                           | none: `notes_get` + `e2e_get_crdt_doc_body` | Step 14 (#3531) |
| `getWritebackDebugState`                    | `e2e_writeback_debug_state`                 | Step 14 (#3531) |
| `getCrdtMarkdownSourceState`                | `e2e_get_crdt_markdown_source`              | Step 17 (#3534) |
| `simulateCrdtTeardownForTests`              | `sync_logout` (the real teardown)           | Step 19 (#3536) |
| `seedGoogleCalendarTokens`                  | none: fake Google issues the tokens         | #3517 (e2e)     |
| `getGooglePushChannelProbe`                 | none: `FakeGoogle.channels` + server rows   | Step 29 (#3546) |
| `connectGoogleCalendarForE2E`               | `calendar_connect_provider`                 | #3517 (e2e)     |
| `syncGoogleCalendarSourceForE2E`            | `calendar_retry_source_sync`                | #3517 (e2e)     |
| `listCalendarExternalEventsForE2E`          | `calendar_get_range`                        | #3517 (e2e)     |
| `createGoogleCalendarEventForE2E`           | none: `FakeGoogle.addEvent`                 | #3517 (e2e)     |
| `deleteGoogleCalendarEventForE2E`           | none: fake Google per spec file             | #3517 (e2e)     |
| `createMemryEventForWriteBackE2E`           | `calendar_create_event`                     | #3517 (e2e)     |
| `pushMemryEventToGoogleForE2E`              | `calendar_refresh_provider` push drain      | #3517 (e2e)     |
| `fetchGoogleEventForE2E`                    | none: `FakeGoogle.events`                   | #3517 (e2e)     |
| `translateInMain`                           | `e2e_translate_in_main`                     | Step 09 (#3526) |
| `createSecondaryWindowForE2E`               | `e2e_create_secondary_window`               | Step 10 (#3527) |
| `seedInboxItemForE2E`                       | none: `inbox_capture_text`                  | Step 27 (#3544) |
| `setInboxReviewSettingsForE2E`              | none: `settings_set_group` `inbox`          | Step 27 (#3544) |
| `forceInboxReviewTickForE2E`                | `e2e_force_inbox_review_tick`               | Step 27 (#3544) |
| `deleteAllTaskProjectsForE2E`               | `e2e_delete_fixture_project`                | Step 43 (#3560) |
| `triggerQuickCaptureShortcutForE2E`         | `e2e_fire_global_capture`                   | Step 11 (#3528) |
| `getQuickCaptureShortcutRegistrationForE2E` | `e2e_global_shortcut_state`                 | Step 11 (#3528) |
| `disconnectSyncSocketForTests`              | `e2e_disconnect_sync_socket`                | Step 17 (#3534) |
| `getSyncStateValueForTests`                 | `e2e_debug_query` over `meta`               | Step 17 (#3534) |
| `pauseSyncForTests`                         | `sync_pause` (the real pause)               | Step 17 (#3534) |
| `pushQueuedSyncRowsForTests`                | none: `sync_resume`; see Wake probe         | Step 17 (#3534) |
| `startSyncWakeProbeForTests`                | none: the spec marks; see Wake probe        | Step 17 (#3534) |
| `getSyncSocketStateForTests`                | none: `SyncProxy.openSockets`               | Step 17 (#3534) |
| `disableCrdtBodyPullsForTests`              | none: a proxy fault; see Body debts         | Step 17 (#3534) |
| `rateLimitCrdtBodyPullsForTests`            | none: a proxy fault; see Body debts         | Step 17 (#3534) |
| `getCrdtBodyDebtsForTests`                  | `e2e_crdt_body_debts`                       | Step 17 (#3534) |
| `pullSyncForTests`                          | `e2e_pull_sync`                             | Step 17 (#3534) |
| `getSyncWakeProbeForTests`                  | `e2e_sync_completed_pulls` (Wake probe)     | Step 17 (#3534) |
| `listCrdtStoreDirsForTests`                 | none: the store is `data.db`; see below     | Step 17 (#3534) |
| `restartSyncRuntimeForTests`                | `e2e_restart_sync_runtime`                  | Step 17 (#3534) |

## Wake probe

`specs/two-device/sync-wake-coalesce.e2e.ts` reads Electron's wake probe without a hook in the
sync engine. Both apps reach the server through `harness/sync-proxy.ts` with `forwardWebSocket`:

- Wakes: `SyncProxy.socketFrames` records the JSON `type` of every server-to-client text frame of
  a forwarded `/sync/ws` tunnel, with the device of its upgrade request; the spec counts A's
  `changes_available` frames.
- Pulls: `e2e_sync_completed_pulls` (`src-tauri/src/e2e/sync.rs`) answers how many passes of the
  open vault's supervisor have pulled (`SyncSupervisor::completed_pulls`). The spec takes a mark
  where Electron called `startSyncWakeProbeForTests` and reads the difference.
- Socket state: `SyncProxy.openSockets(deviceId)` counts the device's tunnels the server answered
  with 101 that are still open.
- B's queued rows: B pauses with `sync_pause` while it creates them. The bulk goes up on
  `sync_resume` at the core's `PUSH_BATCH_SIZE`, 100. For the one-row burst the spec answers B's
  next six `POST /sync/push` with 500 (`FaultRule.deviceId`), which walks B's batch ceiling down
  the halving ladder to 1 inside one wave, and checks that the burst went up in one request per
  row.

## Body debts

The `body-crdt-debt-restart` and `body-crdt-feed-delivery` ports need B's body pulls refused,
and the debt port reads B's owed pulls, without a hook in the sync engine:

- Refusal: the spec routes both apps through `harness/sync-proxy.ts` and installs
  `crdtBodyPullRateLimit(deviceIdB)`. Every CRDT body read of B answers 429 through the client's
  real 429 path, so the body step ends and the owed notes keep their debts with no failure
  counted. Electron's hook lasted until the runtime restarted. The debt spec keeps the fault on
  across `e2e_restart_sync_runtime`, checks that the debt is still there after the restart, then
  calls `clearFaults()` and checks that the next pass pays it. The feed spec keeps the fault on
  in place of Electron's `disableCrdtBodyPullsForTests`: every other body path of B reads one of
  those routes, so the change feed's `noteBodies` is the only carrier left.
- Debts: `e2e_crdt_body_debts` (`src-tauri/src/e2e/sync.rs`) answers the open vault's debts in
  note id order as `{ noteId, failures, waitPasses }`, read without writing. Core keeps no
  `reason`, `generation` or `lastFailedAt`, so a spec asserts on the note ids and `failures`.

## Open document reads

`e2e_get_crdt_doc_body` and `e2e_get_crdt_markdown_source` (`src-tauri/src/e2e/editor.rs`) read
the document of a note a window holds open: its markdown, and the author's bytes kept beside it
with the house style it serializes to now. Both answer null once no window holds the note, as
Electron's provider did after the editor unmounted, so a spec polls them for null after closing a
tab. `harness/note-sync-helpers.ts` wraps them (`getCrdtDocBodyById`, `getCrdtMarkdownSourceById`).

## Debug handles

| Electron                                                 | Command                                       | Added by                 |
| -------------------------------------------------------- | --------------------------------------------- | ------------------------ |
| `__memryDebug.query`                                     | `e2e_debug_query`, read-only connection       | Step 08 (#3525), shipped |
| `__memryDebug.indexQuery`                                | `e2e_debug_index_query`, read-only connection | Step 08 (#3525), shipped |
| `__memryDebug.store`                                     | `e2e_debug_store`, read-only                  | Step 08 (#3525)          |
| `__memryDebug.syncEngine`                                | `e2e_sync_engine_state`                       | Step 17 (#3534)          |
| `__memryDebug.crdt`                                      | `e2e_crdt_state`                              | Step 14 (#3531)          |
| `__memryNextContextMenuSelection` (`index.ts:1586-1596`) | `e2e_set_next_context_menu_selection`         | Step 10 (#3527)          |

## Environment switches

| Switch                                                                     | In the Tauri app                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `MEMRY_TEST_FORCE_STARTUP_THROW`                                           | Read through `LaunchEnv` only while `E2eGate` is open, and honored by the startup-error path of Step 10 (#3527).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `MEMRY_TEST_CRDT_PREFLIGHT_CRASH`                                          | Retired. The Tauri app has no preflight child; `specs/vault/recovery-*.e2e.ts` cover the damaged-database case. `specs/editor/core-readonly-window.e2e.ts` covers the degraded store: it write-protects `data.db` between launches, which SQLite opens read-only, so it needs no switch.                                                                                                                                                                                                                                                                                                                                                               |
| `MEMRY_TEST_DIALOG_RESULT`                                                 | Initial dialog queue; see Dialogs. Passed through the control file `extraEnv`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `MEMRY_DEVICE`, `TEST_VAULT_PATH`, `SYNC_SERVER_URL`, `MEMRY_TEST_LOG_DIR` | Written by `fresh()` into the control file; see below. The app opens `currentVault` of `<appDataDir>/memry-config.json`, which `fresh()` seeds with `testVaultPath` (`harness/seed-registry.mjs`).                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MEMRY_FORCE_VAULT_PICKER`                                                 | `1` starts on the picker whatever `currentVault` says; `test.use({ extraEnv: { MEMRY_FORCE_VAULT_PICKER: '1' } })`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `MEMRY_TEST_UPDATER`                                                       | `scripted` replaces the update backend with the scripted one (`memry_desktop::updater::scripted`), read through `LaunchEnv` while `E2eGate` is open. `e2e_updater_script` queues what the next checks find, and `e2e_updater_hook_calls` lists every install hand-off, which also lands in `<appDataDir>/e2e-updater-applies.jsonl`. Replaces the Electron specs' `updater:state-changed` sends.                                                                                                                                                                                                                                                       |
| `MEMRY_TEST_UPDATER_VERSION`                                               | With `MEMRY_TEST_UPDATER=scripted`, the raw version (`YYYY.MDD.N`) the updater reports instead of the bundle's `0.0.0`, so a spec can relaunch as the build an install put in place.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `MEMRY_TEST_OS_APP_DATA_DIR`                                               | Under an open `E2eGate`, the folder `onboarding_detect_sources` reads Obsidian's `obsidian/obsidian.json` from instead of the OS app data folder (Electron's `app.getPath('appData')`), so a run never lists the host's vaults. `agent-app.mjs start` points it at an empty folder of its profile.                                                                                                                                                                                                                                                                                                                                                     |
| `MEMRY_TEST_OS_APPS_DIR`                                                   | Under an open `E2eGate`, the one folder `onboarding_detect_sources` looks for installed app bundles in, instead of `/Applications` and `~/Applications`, so a run never lists the host's apps. `agent-app.mjs start` points it at an empty folder of its profile.                                                                                                                                                                                                                                                                                                                                                                                      |
| `MEMRY_TEST_READWISE_ORIGIN`                                               | Under an open `E2eGate` in an e2e build, the origin the Readwise client talks to instead of `https://readwise.io` (`shell::readwise::test_origin`), so a spec runs against a fake server. Replaces Electron's `fetch` stub in the main process (`specs/two-device/readwise-takeover.e2e.ts`). A build without the `e2e` feature never reads it.                                                                                                                                                                                                                                                                                                        |
| `MEMRY_TEST_GOOGLE_ORIGIN`                                                 | Under an open `E2eGate` in an e2e build, the one origin Google Calendar talks to instead of Google's hosts (`commands::calendar_google`, `GoogleAuth::at_origin`): OAuth consent, token exchange, identity and Calendar API calls keep Google's paths, and the OAuth client is a fixed e2e client, never the build's. `harness/google-calendar.ts` is the fake server, which replaces Electron's live-account hooks. A build without the `e2e` feature never reads it.                                                                                                                                                                                 |
| `MEMRY_TEST_GOOGLE_CHANNEL_TTL_SECONDS`                                    | Under an open `E2eGate` in an e2e build, the lifetime of a Google push channel instead of Google's week (`shell::calendar_push::test_channel_ttl`). At or below the one-hour rotation margin every channel check renews the channel, so `specs/calendar/calendar-push-channels.e2e.ts` sees a renewal on its next pass. `harness/google-calendar.ts` answers `events.watch` and `channels.stop`, and `FakeGoogle.notify` delivers Google's webhook to the spec's sync server; with `MEMRY_CALENDAR_WEBHOOK_URL` (any `https` URL outside production) the app turns push on against the local server. A build without the `e2e` feature never reads it. |
| `MEMRY_TEST_ELECTRON_SAFE_STORAGE`                                         | Under an open `E2eGate` of an e2e build, the first-launch Electron migration (`src-tauri/src/migration/electron/keys.rs`) never builds the host's key stores: it decrypts `secure-secrets.json` with this Chromium Safe Storage password under both app names, reads no legacy keytar items, and reads the profile as a macOS one, so the fixture's `v10` secrets decrypt on every OS. Unset, the gate-open run has no key and no keytar. `specs/vault/electron-migration.e2e.ts` passes the fixture's `macosPassword` with `MEMRY_ELECTRON_PROFILE_DIR`.                                                                                              |

## Dialogs

Native dialogs, the color picker and native menus cannot be clicked through WebDriver, so a spec
never opens one. The Rust dialog wrapper (`src-tauri/src/shell/dialogs.rs`, over
`tauri-plugin-dialog`) asks a result queue first when the gate is open
(`memry_desktop::e2e::dialog_queue`):

- The queue holds one answer per dialog kind (`OpenFile`, `OpenFolder`, `SaveFile`, `Confirm`,
  `Choose`), consumed in push order.
- An empty answer means the user cancelled. A `Confirm` answer is the string `confirm` or
  `cancel`. A `Choose` answer (a message with three buttons, such as the Obsidian vault prompt
  of `vault_select`) is the index of the button, `0`, `1` or `2`; the last is the cancel. A
  dialog asked with nothing queued answers as a cancel and logs a warning, so a forgotten push
  fails the spec and never waits on a real dialog.
- `invokeTest(app, 'e2e_dialog_queue_push', { kind, paths })` queues an answer and
  `e2e_dialog_queue_clear` drops them all.
- `MEMRY_TEST_DIALOG_RESULT` (through the control file `extraEnv`) gives the queue at start:
  the plain word `confirm` or `cancel` answers every `Confirm` of the run, and a JSON list of
  `{ "kind": "OpenFolder", "paths": ["/tmp/x"] }` objects is queued in order.
- With an open gate `vault_reveal` and `vault_activity_reveal` record the path instead of
  opening a file manager; `e2e_revealed_paths` reads it back.

## Sync sign-in

`e2e_bootstrap_sync_device { input }` (`src-tauri/src/e2e/sync.rs`, over
`AccountService::bootstrap_e2e_device`) signs the instance into the account
`startSharedSyncBootstrap()` (`harness/sync-backend.ts`) made on the local test server, with no
email code or phrase, and answers `{ deviceId }`. `input` is one of its devices. It registers the
device with the setup token the harness signed, binds the open vault to the account's vault for
this account whatever the vault holds, publishes the key material unless `skipSetup`, keeps the
master key with a confirmed phrase and attaches sync. The device keeps the signing key it minted at launch; `signingSecretKeyBase64` is
not read. The server is the control file's `syncServerUrl`: a fixture that sets
`syncServerUrl` makes `fresh()` check that the app runs against it (`e2e_app_info`).
`fixtures/sync-auth-fixtures.ts` wraps it (`bootstrapSyncDevice`, `bootstrappedSyncPair`), and
`specs/sync/sync-bootstrap.e2e.ts` waits for the first sync pass after it. The sign-in exists
only in the e2e build (`memry-core` and `memry-desktop` feature `e2e`).

`e2e_restart_sync_runtime` (`src-tauri/src/e2e/sync.rs`) is Electron's
`restartSyncRuntimeForTests`, done the way an app restart does it: it closes the open vault,
which stops its supervisor without the shutdown's final rounds, and opens the launch vault again
through `Session::open_startup`. The reopen reads `vault.id` and `sync.server_vault_id` from
disk, stamps the registry entry, and starts a new supervisor. The hook answers once that
supervisor runs, and fails while the account is signed out. Its bind and first pass run after,
so a spec waits for `sync_get_status` to report `idle` with a `lastSyncAt` (plain `idle` also
means no supervisor runs) before it reads the state.

Electron's sync state keys live in the vault's `data.db` `meta` table, which a spec reads with
`e2e_debug_query`. `specs/two-device/sync-adoption-store-restart.e2e.ts` reads three:

| Electron                                  | `meta` key                   |
| ----------------------------------------- | ---------------------------- |
| `noteBodyLegacySweep`                     | `sync.note_body_legacy_pull` |
| `crdtStoreEpoch`                          | `vault.id`                   |
| `listCrdtStoreDirsForTests` (the one dir) | `sync.server_vault_id`       |

Electron names the CRDT store directory after the vault uuid and renames it on adoption. The
Tauri store is the vault's `data.db`, so there is no directory to list: the adopted id is the
binding `sync.server_vault_id`, and `vault.id` is the database's own identity, minted once. A
reopen that lost either one fails the spec: `vault.id` would be minted again and the binding
would be gone.

## Spelling

`specs/shell/spellcheck.e2e.ts` uses two commands (`src-tauri/src/e2e/shell_integrations.rs`):

- `e2e_spell_ready` answers `true` once the spell checker has loaded its dictionary, `false`
  while it loads, and `null` when the machine has none; it builds the checker if startup has not
  yet. The Windows checker loads in the background after startup, and a call made during the
  load can give up after five seconds, so a spec polls this before its first spelling call.
- `e2e_forget_spelled_word` takes an added word back out of the macOS dictionary; elsewhere it
  does nothing, and the spec adds a fresh word per attempt.

## Typing hold

`e2e_editor_hold_typing { noteId, ms }` (`src-tauri/src/e2e/editor.rs`) asks the windows that
have the note open to hold their typing, as an outside edit does before it applies
(`EditorHost::hold_typing`), and keeps the hold `ms` long. It answers once the windows hold,
`false` when none has the note open. `specs/notes/note-outside-edit.e2e.ts` types during it and
then writes the file, so the edit's frame applies over the typing the editor refused; one test
closes the note first, so that typing goes in with no editor.

## Inline AI keys

`specs/editor/ai-keys.e2e.ts` uses two commands (`src-tauri/src/e2e/ai.rs`, over
`memry_desktop::e2e::ai_inline`). Neither returns a key:

- `e2e_ai_inline_seed_row { patch }` writes the open vault's `ai-inline` row as stored, around
  `InlineAiStore`, so a row can carry a plaintext `apiKey` as Electron left it.
- `e2e_ai_inline_key_state { expected }` answers `{ keychainMatches, rowKeyEmpty }`: whether the
  keychain holds `expected` for the provider and origin the row selects, read from the keychain
  and not the store's cache, and whether the row's `apiKey` is empty.

## Vault write-back

The app makes every markdown file outside the journal folder a note (Step 13d, #3530). Until
Step 14 (#3531) edits notes, these commands drive the write-back
(`src-tauri/src/e2e/vault_writeback.rs`, over `memry_desktop::e2e::vault`).
`specs/vault/writeback.e2e.ts`, `identity.e2e.ts`, `vault-files.e2e.ts`,
`vault-markdown-fidelity.e2e.ts` and the soak (`e2e/soak/writeback-soak.ts`, on the VM through
`writeback-soak-vm.ts`) use them:

- `e2e_vault_note_files` lists the rows: `{ noteId, path, contentHash }`. A row with a hash
  has its file's text in the note.
- `e2e_note_edit` retypes a note's first block, then schedules its write-back. It edits
  through `NotesWriter::edit_block`, the iOS path; Step 14 moves it to the desktop editor's
  `Editor::apply_update`. `e2e_note_schedule` schedules notes without editing them, as the sync
  driver does after a pulled page (Step 17). `e2e_note_body` reads a body, one line per block.
- `e2e_vault_write_outside` writes a file as another program does, unseen by the own-write
  record; `replace: true` saves through a side file and a rename. `e2e_vault_read_file`
  returns `{ text, contentHash, mtimeMs, size }` or null. Both take a path inside the vault, so a driver on
  another machine needs no file access.
- `e2e_app_terminate` sends `[NSApp terminate:]`, what Cmd-Q and the Dock's Quit send (macOS
  only). `e2e_request_quit` and `e2e_send_session_end` cover the other ways to quit.
  `e2e_quit_on_page_start` quits the moment the main window's next document commits, before its
  scripts run, so a spec can quit while the page loads.
  `e2e_flush_after_browser_exit` (Windows) ends the WebView2 browser process, asks its page to
  flush with the main thread held, so WebView2 cannot report the death first, then quits.

## Editor write-back

`e2e_writeback_debug_state` (`src-tauri/src/e2e/editor.rs`, over
`VaultTier::writeback_debug`) answers what the open vault's write-back did for a note this
session, `null` before its first schedule: `pending` (scheduled or passing now),
`scheduledCount`, `performedCount` (passes that wrote the body or found the file already
holding it) and `lastError` (a failed pass, a frontmatter that does not parse, or a body that
would lose content; cleared by the next schedule or a pass that does not fail). A pass that keeps
the file for another reason (`Keep`) counts neither. `lastMarkdown` and `sourceRestore` are
always `null`: read the file with `e2e_vault_read_file` or `fs`. The bookkeeping exists only in
the e2e build (`memry-desktop/e2e`). `specs/editor/toggle-writeback-byte-stability.e2e.ts` waits
on it before it asserts a file's bytes.

Electron's `getNoteFileBodyById` is the `content` of `notes_get`, which reads the note's file,
so it needs no command; `harness/editor.ts` `noteBody` reads it.

## Editor windows

`e2e_create_secondary_window` (`src-tauri/src/e2e/window.rs`) opens a second app window on the
app's page and answers its label, `e2e-<n>`, which is also its WebDriver window handle. The e2e
config (`tauri.e2e.conf.json`) gives `e2e-*` windows the main window's permissions and the
driver's. `specs/editor/two-window-typing.e2e.ts` types in one window and reads the other.

## Sticky

`e2e_open_sticky` (`src-tauri/src/e2e/sticky.rs`) opens the sticky window as its shortcut does
(`unfold: false`) or as the edge tab unfolds a draft (`unfold: true`, `draftId` or null for blank).
`e2e_tuck_and_open_sticky` tucks it and presses the shortcut in one step, the race between a tuck
that starts the quit (Windows, Linux) and the next shortcut.
`e2e_sticky_window_state` answers `{ requestedMs, shownMs }`: when the last open was asked for
(`windows::sticky::open`) and when the sticky then first stood visible and focused, in ms on the
app's monotonic clock, `null` until stamped. `specs/shell/sticky-open-perf.e2e.ts` reports the
difference as the open latency of perf/hot-paths.json `sticky-open-latency`.

## Perf echo

`e2e_perf_echo { payload }` (`src-tauri/src/e2e/perf.rs`) answers its argument and does nothing
else, so a call's time in the page is the command round trip alone. `scripts/perf/ui-probe.js`
sends a 64-byte string 500 times to warm up, then times 3,000 sequential calls with
`performance.now()` and reports p50 and p99 (#3558 Design, "Command round trip");
`scripts/perf/run-ui-probe.mjs` drives it. Electron had no such hook, so the echo has no
Electron number: its limits are absolute and live in `scripts/perf/compare.mjs`.

## Clipboard

`e2e_clipboard_read` and `e2e_clipboard_write` read and write the OS clipboard's text
(`src-tauri/src/e2e/clipboard.rs`). `e2e_webview_paste` pastes into the main window's focused
element through the webview's own paste command (`paste:` on WKWebView, the `Paste` editing
command on WebKitGTK, CDP `Input.dispatchKeyEvent` with `commands: ["paste"]` on WebView2),
because a WebDriver key is synthetic and pastes nothing. `e2e_webkitgtk_version` answers the
linked WebKitGTK version on Linux and `null` elsewhere. `specs/editor/clipboard-blocks.e2e.ts`
copies blocks from the block menu and pastes them back. `e2e_clipboard_read_image` answers the
`[width, height]` of the clipboard's image, `null` when it holds none;
`specs/editor/clipboard-image.e2e.ts` checks the mind map's Copy as image with it, through the
webview and through `clipboard_write_image`.

## Terminal command

The `memrynote` shim goes into the user's PATH directories (`ShimOptions::current`: `/usr/local/bin`,
`~/.local/bin`, `%LOCALAPPDATA%\Microsoft\WindowsApps`), and the harness keeps the real `HOME`. With
an open gate the four `settings_*_terminal_command*` commands fail until a spec calls
`e2e_terminal_command_dirs` with `{ binDirs }`, the candidate directories in preference order, and
then use only those (`src-tauri/src/e2e/terminal_command.rs`). An e2e run never refreshes the shims
at launch (`shell/terminal_shim.rs`), so `e2e_terminal_command_refresh` runs that refresh
(`memrynote_cli::shim::refresh`) once over the same directories and answers the paths it could not
refresh. The shim runs the e2e app binary itself with `--cli`, and
`specs/settings/terminal-command.e2e.ts` runs the installed shim.

## Deep links

A spec never opens a `memry://` URL through the OS, which would start whichever app holds the
scheme. `e2e_trigger_deep_link` with `{ url }` hands the URL to `DeepLinkRouter::handle` as the OS
hands a link to the running app. For a link that starts the app, the control file's `extraEnv`
carries `MEMRY_TEST_DEEP_LINK_URL`: under an open gate the `Handlers` stage hands it to the same
router before the main window exists, where the OS hand-off (`RunEvent::Opened` on macOS, the
launch argument on Windows and Linux) puts a cold-start link. `specs/shell/deep-link.e2e.ts` drives
both.

## Control file

Each app instance reads `<temp dir>/memry-e2e/control-<port>.json`, keyed by its own
`TAURI_WEBDRIVER_PORT`, before it computes its profile identifier, data dir and log dir:

```json
{
  "appDataDir": "...",
  "logDir": "...",
  "device": "e2e-<uuid>-A",
  "testVaultPath": null,
  "syncServerUrl": null,
  "extraEnv": {}
}
```

Without a file the instance runs in `<temp dir>/memry-e2e/default-<port>` as device
`e2e-default-<port>`, so an e2e build never touches the real app data or keychain accounts.

## Porting a spec

| Playwright                                       | Tauri harness                                         |
| ------------------------------------------------ | ----------------------------------------------------- |
| `import { test, expect } from '../fixtures'`     | `import { test, expect } from '../../harness/test'`   |
| `electronApp`                                    | `app` (`TauriApp`)                                    |
| `electronAppA`, `electronAppB`                   | `app`, `appB` (multiremote config)                    |
| `pageA`, `pageB`                                 | `page`, `pageB`                                       |
| `vaultPathA`, `vaultPathB`                       | `testVaultPath`, `vaultPathB`                         |
| `electronApp.evaluate(...)`                      | `invokeTest(app, 'e2e_...')`                          |
| `launchElectronWithWindow`, `destroyElectronApp` | `fresh`, `dispose`                                    |
| relaunch                                         | `restart(app)`                                        |
| `waitForMainLog`                                 | `waitForMainLog` (`harness/wait.ts`)                  |
| `webContents.send`                               | `e2e_emit(event, payload)`                            |
| `page.addInitScript`                             | runs the function now and on `pagehide`, then reloads |

Mouse input is the W3C Actions endpoint. The macOS WKWebView driver dispatches synthetic
`mousemove`, `mousedown`, `mouseup` and `click` events only, so `pw-compat` adds the pointer
events, focus change, `mouseover`, `dblclick` and `contextmenu` that a real click produces when
the driver did not. `pointerdown` and `pointerup` go just ahead of the driver's `mousedown` and
`mouseup`, on the same target, so a click that reshapes the page (a popover that shrinks) never
sends its press to what ends up under the point. Drag and drop and text selection by mouse need a driver with native input.
