---
description: How the Tauri desktop app runs. Its processes, the layers inside the app process, the IPC between the web view and Rust, where it stores data, and where sync runs.
---

# Desktop Runtime

This page describes the desktop app built on Tauri v2, `apps/desktop-tauri`. The Electron app, `apps/desktop`, has its own architecture, and the pages that describe it say so.

The desktop app and the iPhone app read and write the same vault format and speak the same sync protocol. The Electron app does this with TypeScript code of its own, so every rule exists twice and the two copies can drift. The Tauri app links the Rust core that the iPhone app also runs, `crates/memry-core`, and adds a desktop layer and a thin shell around it. The only JavaScript left is the renderer, which draws the UI in a system web view.

## Processes

| Process           | Code                                                                                                             | Role                                                                                                                | Lifetime                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App process       | `apps/desktop-tauri/src-tauri` (crate `memry-tauri`), linked with `crates/memry-desktop` and `crates/memry-core` | Windows, menus, tray, commands, events, storage, sync and every service                                             | The whole session                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Web view          | `apps/desktop-tauri/src/renderer` (React)                                                                        | Draws one window's UI and calls the app process over IPC                                                            | One per window. The engine is the OS's: WKWebView on macOS, WebView2 (`msedgewebview2.exe`) on Windows, WebKitGTK on Linux                                                                                                                                                                                                                                                                                                                   |
| Crash monitor     | The app executable started with `--crash-monitor` (`src-tauri/src/guards/crash_dump.rs`)                         | Writes a minidump when the app process crashes, because a crashed process cannot be trusted to write its own memory | Starts with the app. It exits when its stdin closes, which happens however the app ends                                                                                                                                                                                                                                                                                                                                                      |
| `memry-ml-worker` | `crates/memry-ml-worker`                                                                                         | PDF text (pdfium), OCR (Tesseract), local embeddings and voice transcription (whisper.cpp)                          | Up to three children: the PDF worker, the embedding model and the voice engine. The PDF worker and the embedding model start on their first call and stop on every vault close and at quit (`src-tauri/src/ml_worker.rs`). The voice engine starts on the first transcription, exits 30 s after its last call and stops at quit, not on vault close (`src-tauri/src/commands/voice.rs`, `crates/memry-desktop/src/services/voice/engine.rs`) |
| `memry-eventkit`  | `apps/desktop-tauri/eventkit/main.swift`                                                                         | Reads macOS Calendar through EventKit. It never writes a calendar item                                              | macOS only. Started by `crates/memry-desktop/src/calendar_providers/eventkit.rs`. It exits when its stdin closes                                                                                                                                                                                                                                                                                                                             |

The sidecars speak framed messages over stdin and stdout. The ML worker writes its log lines to stderr, and the app copies them into `main.log`. A child that dies does not take the app process with it.

A release bundle ships `memry-ml-worker` beside the app executable (`externalBin` in `src-tauri/tauri.release.conf.json`), and macOS adds `memry-eventkit` (`tauri.macos.conf.json`). The `memrynote` shell command has no binary of its own: the shim that Settings installs runs the app executable with `--cli` (`crates/memrynote-cli/src/shim.rs`), as the Electron app's shims did, and on Linux an AppImage runs the image itself because its mount path changes on every run. `src-tauri/src/main.rs` runs that command line and exits before it opens a window, takes the single-instance lock or starts a plugin. On Windows the release executable is a GUI program, so it attaches the terminal's console for its output (`crates/memrynote-cli/src/console.rs`). A separate CLI binary would ship the same code twice, about 14 MB of each Windows Setup (#7590).

## Layers inside the app process

The app process has three layers. Each one depends only on the layers below it.

1. **Shell**, `apps/desktop-tauri/src-tauri` (`memry_tauri`). It builds the Tauri app, its plugins, windows, menus, tray and URL schemes, and it holds every `#[tauri::command]` and every event type. A command parses its arguments, calls one service in `memry-desktop` and maps the error.
2. **Desktop services**, `crates/memry-desktop`. This crate holds the vault session, settings, the vault file watcher and write-back, the sync supervisor, the OS keychain, logging, telemetry, the updater and the import of Electron data. It never depends on Tauri (its `Cargo.toml` says so), so its tests run without a window.
3. **Core**, `crates/memry-core`. It holds the domain rules, the SQLite storage, the CRDT documents, the cryptography and the sync engine. The iPhone app calls the same crate through UniFFI. The desktop links it as a plain Rust crate.

`run()` in `src-tauri/src/lib.rs` starts the app in ordered stages (`Stage` in `src-tauri/src/startup.rs`): `Paths`, `Logging`, `Guards`, `Plugins`, `Protocols`, `I18n`, `Migration`, `Menu`, `Telemetry`, `Handlers`, `Shortcuts`, `Security`, `VaultOpen`, `Window` and `Schedulers`. Each area registers its own work in a stage. When a stage fails, the app shows the startup-error window in place of the main window. [Quit and Shutdown](/architecture/shutdown) describes the end of the session.

The session in `memry-desktop` is synchronous. A command runs its database and file work on Tauri's blocking pool through `commands::blocking` (`src-tauri/src/commands/mod.rs`), so a slow query never stalls the async runtime. Long-running work, such as the sync supervisor, runs as tasks on Tauri's Tokio runtime.

## IPC between the web view and Rust

The renderer has no Node.js and no preload script. It reaches the app process in four ways:

- **Commands.** `pnpm ipc:generate` writes `apps/desktop-tauri/src/generated/bindings.ts` from the Rust types with tauri-specta. The renderer calls `commands.<name>()`, and a failure rejects with a `CommandError`. A command is named `<domain>_<verb>`.
- **Events.** Each event is a Rust struct that derives `tauri_specta::Event`, named `<Domain><Noun><Verb>Event`, for example `SyncStatusChangedEvent`. `events::broadcast` sends one to every window, and `events::send_to` sends one to one window (`src-tauri/src/events/mod.rs`). An event carries ids and small hints, and the renderer fetches the data again.
- **Raw bytes.** Commands that move bytes take a `tauri::ipc::Request` or return a `tauri::ipc::Response`. They are listed in `src-tauri/src/binary.rs` and stay out of `bindings.ts`. The renderer side is `lib/ipc-binary.ts`.
- **Channels.** A command that streams to one caller takes a `tauri::ipc::Channel`. The editor host, the agent chat stream and the large-file scan use one.

Renderer code that still calls `window.api` reaches a proxy (`lib/not-ported.ts`). It rejects a call with `NotPortedError` unless `lib/ported-api.ts` maps that function to a command. [IPC Boundary](/architecture/ipc#tauri-app) has the details.

## Where the data lives

- **App data folder.** Tauri's `app_data_dir()` for the identifier `com.memrynote.memry`, or the folder that `MEMRY_APP_DATA_DIR` names. It holds the vault registry `memry-config.json`, telemetry state, crash dumps, downloaded models and OCR languages. On Windows and Linux it also holds the web view's storage.
- **Log folder.** Tauri's `app_log_dir()`, or the folder that `MEMRY_TEST_LOG_DIR` names. It holds `main.log` and its rotated copies.
- **Vault.** The notes are Markdown files. The app's own files are in `<vault>/.memry/`, and the core's databases are `<vault>/.memry/core/data.db` and `index.db`.
- **OS keychain.** The sync keys and tokens, the device signing key and the AI provider keys. Keychain on macOS, Credential Manager on Windows, Secret Service on Linux.

[Local Storage](/architecture/local-storage#the-tauri-app) lists the paths per OS and what each file holds.

## Where sync runs

Sync runs in the app process and only while a vault is open and the account is signed in.

- `memry_desktop::sync::supervisor::SyncSupervisor` decides when sync runs. The session builds one per open vault at `OpenStage::SyncStart` and stops it on close, so a vault switch builds a new one (`crates/memry-desktop-kernel/src/session/sync.rs`). `src-tauri/src/shell/account_sync.rs` attaches it after sign-in.
- The supervisor runs at most one pass at a time, backs off after errors and holds the vault's realtime socket (`crates/memry-desktop-kernel/src/sync/realtime.rs`), whose messages start passes.
- `memry_core::sync::driver::SyncDriver` runs each pass. `SyncEngine::run_pass` in `crates/memry-core/src/sync/engine.rs` is the only entry for a pass: pull, apply, then push. The iPhone app uses the same engine through `VaultSync`, one call per pass.
- The sync state is in the vault's `data.db`: `sync_items`, `outbox`, `sync_cursors`, and the note bodies' update log in `yjs_updates` and `yjs_snapshots`. The keys stay in the OS keychain.

The wire format is in [Sync Protocol](/architecture/sync-protocol) and in `docs/protocol/`. [CRDT & Notes Sync](/architecture/crdt#the-tauri-editor) describes how the Tauri app keeps note bodies in the core.
