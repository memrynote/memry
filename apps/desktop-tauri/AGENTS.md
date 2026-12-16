# Tauri desktop guide

This directory owns the Tauri v2 desktop app (`@memry/desktop-tauri`), the app that replaces the Electron app in `apps/desktop` at the cutover. [docs/adr/0001-desktop-on-tauri-v2.md](../../docs/adr/0001-desktop-on-tauri-v2.md) records the decision, and the epic is #3517. Read [crates/AGENTS.md](../../crates/AGENTS.md) before changing Rust.

## Ownership

- `src/renderer` started as a copy of the Electron renderer and has diverged from it (see [Dual renderer rule](#dual-renderer-rule)). It reaches Rust through the generated `src/generated/bindings.ts` (`commands.*`) and the helpers in `src/renderer/src/lib/ipc-binary.ts`. Until a domain step ports a call, `window.api` is the not-ported shim (below).
- `src-tauri` is the `memry-tauri` bin crate, the Tauri adapters only. A command parses its arguments, calls one service method and maps the error. Domain decisions live in `crates/memry-core` and `crates/memry-desktop`.
- `crates/memry-desktop` owns launch environment (`LaunchEnv`), app paths, logging, the HTTP client and the command failure throttle. It never depends on `tauri`. `memry-desktop-kernel/src/seams/` holds the desktop implementations of the core seams: `secure_store`, `transport`, `tls` and `reachability`. The renderer never requests a memry host: sync, telemetry and feedback go through Tauri commands to the pinned transport, and `node scripts/check-renderer-no-sync-host.mjs` enforces it. The `FileProtection` seam stays unimplemented on desktop: the core has no consumer, and the session passes `<vault>/.memry/core/` to `Vault::open`. `LaunchEnv` is the only reader of the process environment for launch switches; nothing else calls `std::env::var` for one.
- `src/preload/index.d.ts` is a type-only copy of the Electron preload declaration, so the copied renderer's relative type imports resolve. A domain step deletes the types it replaces, and the cutover step deletes the file.

## Dual renderer rule

`src/renderer` started as a copy of `apps/desktop/src/renderer` and has diverged: it calls `commands.*` where Electron calls `window.api`, so nearly all of `services/` and many hooks, components and pages differ. Compare one file with `git diff --no-index apps/desktop/src/renderer/<path> apps/desktop-tauri/src/renderer/<path>`.

- A renderer change for the desktop app (feature, port or fix) goes in `apps/desktop-tauri/src/renderer` only.
- Electron's copy changes too only for a critical bug fix to the shipped Electron app, the one change the frozen app takes ([apps/desktop/AGENTS.md](../desktop/AGENTS.md)). Until the cutover step deletes `apps/desktop`, that fix lands in both renderers in the same PR, and the PR body names both paths.
- Write each copy's fix against that copy's own code. A file copied across carries the other app's IPC calls.
- Some Electron paths have no Tauri file to mirror. The `memry-ml-worker` sidecar reads PDFs, so the Tauri copy has no `pdf-host.html` or `src/pdf-host/` (#3542). Voice capture records PCM through an AudioWorklet (`lib/pcm-capture*.ts`) into an `AudioBuffer` instead of using `MediaRecorder`, because the three webviews write different containers (#3541).
- A main -> feat/tauri-v2 sync PR carries the output of `node scripts/list-renderer-ports.mjs <sync merge sha | origin/feat/tauri-v2..HEAD>` in its body: each Electron renderer commit it brings, marked ported, missing or needs-review against the Tauri copy. Compare each needs-review row's files by hand and replace its status with ported, missing or n.a. (the change does not apply to the Tauri copy). Then link a port issue (lane) in the row of every user-visible commit that is missing.
- No CI check compares the two trees; review holds the rule. `scripts/check-staged-renderer-guards.mjs` reads the Electron copy only to skip a Tauri file that is still byte-identical to it.

## Commands

- Name a command `<domain>_<verb>` in snake_case. Its module lives in `src-tauri/src/commands/<domain>.rs`, and its path goes in its area's `src-tauri/src/registry/<area>.rs`, one fully qualified path per line. A new area adds its module to `registry.rs` and its name to the `areas!` chain there. `registry.rs` and `events/mod.rs` list no command or event (`tests/registration_layout.rs`).
- Command types derive `Serialize`, `Deserialize` and `specta::Type` with `#[serde(rename_all = "camelCase")]`.
- No 64-bit integer that needs more than 53 bits crosses IPC. Ids and hashes travel as strings. The builder casts `i64` to a JavaScript number because every `i64` that crosses is an epoch-millisecond timestamp, a count or a size.
- A command returns `Result<T, CommandError>`. A rejected call throws the serialized `CommandError { kind, code, message }`, which `extractErrorMessage` reads. Call `log_failure(command, &error)` in the `map_err`. Messages never carry secrets.
- Raw payloads (file bytes, Yjs updates) use the helpers in `src-tauri/src/binary.rs` and `lib/ipc-binary.ts`. Binary commands are plain `#[tauri::command]` functions listed in `binary::COMMANDS`, not specta commands.
- Blocking work runs in `tauri::async_runtime::spawn_blocking`.
- After a change, run `pnpm ipc:generate` and commit `src/generated/bindings.ts` and `src-tauri/permissions/app-all.json`. `pnpm ipc:check` fails with that command when either file is stale. Never edit them by hand.
- A window calls only the app commands its capability grants (`src-tauri/permissions/`, `src-tauri/tests/acl.rs`). `capabilities/main.json` grants `app-all`, every registered command. Another window's capability grants `boot` (the commands `index.html` calls at startup) and a hand-written permission listing that window's own commands; a window with no capability (preboot, startup-error, `pdf-print-*`) calls none. A new capability file is also listed in `tauri.conf.json`.

## Events

- An event is a struct deriving `tauri_specta::Event`, named `<Domain><Noun><Verb>Event` (`CalendarChangedEvent`, `SyncStatusChangedEvent`). The wire name is the one tauri-specta derives. Legacy channel strings are not used.
- Define it in `src-tauri/src/events/<area>.rs`, list it in `registry/<area>.rs`, and emit it after commit with `events::broadcast` or `events::send_to`. Both log a failed delivery and return, so they are safe inside a transaction. Do not call `emit` directly.

## Sync

`memry_desktop::sync::supervisor::SyncSupervisor` runs the open vault's sync: one task on the Tauri tokio runtime, one per open vault (`Session::attach_sync`, rebuilt on a vault switch, stopped by `stop-sync-runtime`). Desktop never uses `memry_core::api::runtime`, `BackgroundExec`, `LifecycleObserver` or `RuntimeHost`; those are the iOS runtime. `memry-desktop`'s `no_core_runtime_in_desktop` test fails on a use of them.

## Capture server

`memry_desktop::services::capture` serves the browser extension over HTTP on `127.0.0.1` only, on the first free port from 7849 to 7856. It is Electron's `apps/desktop/src/main/capture/server.ts`, and its routes, status codes, error codes, headers, port range and 25 MiB body cap are a shipped contract: the extension (`apps/extension/src/lib/capture-client.ts`) updates on its own schedule. `src-tauri/src/shell/capture.rs` starts it in the `Schedulers` stage, stops it in the `stop-capture-server` shutdown step, shows the pairing consent dialog, and routes the `pair` deep link to `Pairing::open_window` after Step 11's confirm dialog.

- The server is app-scoped: it survives vault switches and answers `503 vault-closed` while no vault is open. `/capture` hands the row to the inbox owner (`memry_core::api::inbox::Inbox`); the server stores only the screenshot and PDF files.
- `pairing.rs` owns the token (keychain service `com.memrynote.memry.capture`, account `pairing-token`, unsuffixed under `MEMRY_DEVICE` as in Electron) and the allowlist (`captureAllowedOrigins` in `memry-config.json`, written through `AppConfig::update`, which keeps every other key). Step 37 imports both from Electron unchanged.
- Stricter than Electron, on purpose: the `Host` header must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding); a window opened by consent or `already-paired` admits only that origin; a keychain read that fails mints no token and answers `500`. Do not relax them.
- The serve loop is its own (`capture/mod.rs` `accept`), with Node's timeouts (headers 60 s, whole request 300 s, then `408`), at most 32 connections, and every connection closed when the server is dropped. A refused body is discarded frame by frame, never collected.
- `crates/memry-desktop/tests/capture_server.rs`, `capture_pairing.rs` and `capture_requests.rs` drive the real socket with raw bytes, including the extension's own request shapes. A change to a route, header or code updates them and `apps/extension` in the same PR.

## Dev tools

- `tauri dev` builds the `memry-ml-worker` sidecar first (`pnpm dev:worker`, `scripts/dev-worker.mjs`) and fetches pdfium. The worker links ONNX Runtime, which needs `ORT_LIB_LOCATION` on every target but macOS arm64 (commands in `crates/.cargo/config.toml`). Without it the script builds the worker without its `embed` feature and says so: PDFs work, and the embedding model shows as failed. Set `ORT_LIB_LOCATION` to run embeddings in dev. The worker also builds Tesseract from pinned sources with cmake and a C++ compiler (crates/AGENTS.md, PDF worker); the first build downloads the sources (`scripts/fetch-tesseract-sources.mjs`). Without cmake on `PATH` the script builds the worker without its `ocr` feature and says so: images and scanned pages fail with the reason. Local transcription (whisper.cpp, the `transcribe` feature) needs ONNX Runtime and cmake as above, plus libclang, which bindgen loads to generate whisper.cpp's bindings: the Xcode Command Line Tools ship it on macOS; install `libclang-dev` on Linux or LLVM on Windows, or set `LIBCLANG_PATH` (crates/AGENTS.md, whisper.cpp). Without it the script builds the worker without `transcribe` and says so: voice memos fail with the reason.

- Release and rehearsal builds run `node apps/desktop-tauri/scripts/build-sidecars.mjs --target <triple>` (release-profile sidecars in `src-tauri/binaries/`, pdfium in `src-tauri/binaries/pdfium/`), then `tauri build --config src-tauri/tauri.release.conf.json`, then `node scripts/release/assert-payload.mjs <payload-dir> <windows|macos|linux>`. `bundle.resources` and `externalBin` live only in that overlay: tauri-build copies both on every build, clippy and tests included, and fails on a missing path. A new sidecar or resource goes in the overlay, in `build-sidecars.mjs` `SIDECARS` and in `scripts/release/payload-manifest.json`; `assert-payload.test.mjs` fails while they disagree.
- The web inspector exists in debug builds only: View > Toggle Developer Tools, F12, and Tauri's Cmd+Opt+I or Ctrl+Shift+I. Release builds compile none of it, so the `tauri` dependency carries no `devtools` feature (Rust CI fails when a crate turns it on) and inspector code sits behind `cfg(debug_assertions)`.
- Cmd/Ctrl+R and F5 reload the page in debug builds only (`windows/scripts/dev-keys.js`). In a release build View > Reload is the only reload.
- React DevTools, which the Electron app loaded as an extension, has no counterpart here. Read component state through the inspector.
- `pnpm seed1k` (`cargo xtask seed bench [--vault <dir>] [--count 1000] [--seed 42]`, from `crates/`) wipes `~/MemryBenchVault` and writes the benchmark vault in Rust (`crates/xtask`). The same count and seed give the TypeScript generator's bytes; `crates/xtask/tests/bulk_notes_golden.rs` holds the hashes it recorded. The demo, rich and small seeds still run on Electron until Step 40f.
- `pnpm bench:memory -- --app <build> --vault <dir>` (`cargo xtask measure-memory`) measures the app and its web view processes on a temp profile under `MEMRY_DEVICE=memory-bench`; `pnpm bench:queries` runs `crates/memry-desktop/benches/vault_queries.rs`. Both are described in `apps/docs/src/contribute/testing.md`.

## Startup

- `startup::register(stage, name, f)` adds work to a boot stage (`Paths`, `Logging`, `Guards`, ... `Schedulers`). `run()` executes stages in enum order. A failing stage exits with code 2. Do not edit `run()` to add boot work.
- A registration can pause the boot with `startup::suspend_boot()`: the stages after it wait while the event loop runs, until `startup::resume_boot(app)` runs them on the main thread. The first-launch migration (`src-tauri/src/migration/`, `Stage::Migration`) is the one user: no telemetry, account, vault or sync stage may sort before it (`tests/startup.rs`).
- `StartupState` is the one startup type. Rust publishes it as `window.__MEMRY_STARTUP__` through the main window's init script, and `src/renderer/src/lib/startup/` applies it before first paint.

## The not-ported shim

`lib/not-ported.ts` makes `window.api` and `window.electron` proxies whose calls return a promise rejected with `NotPortedError("window.api.<path> is not ported")` (a synchronous throw blanked the window at boot). An `onXxx` leaf returns a no-op unsubscribe function. Every script that starts or builds the app sets `VITE_MEMRY_DEV_API_PROXY=1`, and that includes the release build: `tauri build` runs `tauri.conf.json`'s `beforeBuildCommand`, `pnpm build:renderer`, which sets the flag. To check a shim-free boot, build the renderer without the flag (`node --max-old-space-size=6144 node_modules/vite/bin/vite.js build`). Step 43 (#3560) deletes the shim.

## E2E

WebdriverIO drives a built app. `pnpm build:e2e` builds it (cargo feature `e2e`, `VITE_MEMRY_E2E=1`, `src-tauri/tauri.e2e.conf.json`). `pnpm test:e2e` runs `e2e/specs/**` (one app per worker, 2 workers unless `MEMRY_E2E_WORKERS` says otherwise) and `pnpm test:e2e:multi` runs `e2e/specs/two-device/**` (instances A and B). `MEMRY_E2E_BINARY` overrides the binary path.

- The driver exists only in an `e2e` build and starts only with `MEMRY_E2E=1` (`E2eGate`). A release build links none of it, and `scripts/smoke-launch.mjs --expect-no-driver` proves that.
- Specs import `test` and `expect` from `e2e/harness/test.ts`, a Playwright-shaped layer (`page`, `locator`, `expect`, fixtures) over mocha and WebDriver. A fresh app per test; `restart(app)` relaunches it on the same data.
- Per-instance state travels in `<temp>/memry-e2e/control-<port>.json` (`harness/tauri-lifecycle.ts`, `memry_desktop::e2e::control`). The webview profile is isolated per instance, so two instances need macOS 14 or later.
- No main-process eval, for specs and for `agent-app.mjs eval` (which runs in the renderer only). A spec calls a named `e2e_*` command through `invokeTest(app, name, args)`. A domain step adds its commands under `src-tauri/src/e2e/<domain>.rs` and one line in `e2e/commands.rs` and `src-tauri/permissions/e2e/e2e.json` (read only by an `e2e` build), and updates `e2e/HOOKS.md`. `pnpm check:test-hooks` fails while an Electron hook has no mapped command.
- A native dialog is never opened by a spec. The dialog queue is in `e2e/HOOKS.md` (`e2e_dialog_queue_push`, `MEMRY_TEST_DIALOG_RESULT`). `fresh()` registers `testVaultPath` as the current vault of the app's `memry-config.json` (`harness/seed-registry.mjs`), and `invoke(page, 'vault_*')` in `harness/vault-commands.ts` calls the vault commands as the renderer does.
- On Linux, give the run one Xvfb started with `-noreset` (`xvfb-run -a -s '-screen 0 1920x1080x24 -noreset'`, as CI does). Without it, Xvfb resets each time its last app is killed, and an app connecting at that moment exits 101 with `Failed to initialize gtk backend!` (#3947).
- With `MEMRY_E2E_DISPLAY_PER_APP=1` (the Linux CI step), `spawnApp` starts an Xvfb for each app (`harness/x-display.ts`: its own `-noreset` server, pointer parked, and a small X client that gives each mapped window the input focus, as a window manager does). A bare Xvfb focuses no window, `document.hasFocus()` is false, and WebKitGTK collapses a `contenteditable` selection 0.25 to 1.5 s after it is set (#3967). Focus is per X server, so apps cannot share a display.
- Specs never leave keychain items: `e2e-` device ids are purged on completion, `pnpm keychain:purge-e2e` sweeps leaks.

## Live app verification

Verify a change in the running app when it touches what a user sees or does: UI, startup, windows, anything a spec cannot show. A passing test is not that proof. The sandbox never opens a real profile or vault.

1. `pnpm --filter @memry/desktop-tauri build:e2e` after each code change (a build without the `e2e` feature cannot be driven).
2. `node apps/desktop-tauri/scripts/agent-app.mjs start` prints the pid, the WebDriver URL, the vault path and the log path. It copies the test vault into a temp dir, adds the portal examples of `scripts/agent-vault-portals.mjs` through the app, and runs as device `e2e-agent-<uuid>`.
3. Drive the app with the `webdriver-memry` MCP server (`.pi/mcp.json`): `browser_snapshot`, `browser_click`, `browser_type`, `browser_take_screenshot`, `browser_evaluate`. `agent-app.mjs eval "<javascript>"` and `shot <file.png>` do the same from a shell. Read a screenshot before you call a visual change done.
4. `node apps/desktop-tauri/scripts/agent-app.mjs stop` removes the temp dirs, the control file and the device's keychain items.

Options for `start`: `MEMRY_AGENT_VAULT_TEMPLATE=<dir>` opens a copy of another vault without the portal examples, `MEMRY_AGENT_FIRST_RUN=1` opens no vault, `MEMRY_AGENT_SCALE=2` renders at 2x on Windows and Linux, `MEMRY_AGENT_BINARY=<path>` replaces the debug build, `TAURI_WEBDRIVER_PORT=<port>` replaces 9222. One instance at a time. `agent-app.mjs query "<sql>"` and `index-query "<sql>"` run one read-only statement against the open vault's `data.db` or `index.db` and print the rows as JSON; a write exits 1 with `read-only`. `start` registers the vault copy as the current vault.

Report what you exercised and what you observed, not that it works.

## Validation

```bash
pnpm lint && pnpm typecheck && pnpm format:check && git diff --check
pnpm --filter @memry/desktop-tauri test
cd crates && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings
cd crates && cargo test -p memry-desktop -p memry-desktop-kernel -p memry-tauri
node scripts/check-line-ceilings.mjs
pnpm --filter @memry/desktop-tauri test:scripts && pnpm --filter @memry/desktop-tauri test:e2e:harness
```

- 800 lines per TypeScript file and 600 per Rust file. Split a file at its ceiling before adding behavior.
- Logs go to `main.log` in the platform log directory of the profile identifier (`com.memrynote.memry`, plus `.<device>` for `MEMRY_DEVICE`). `MEMRY_APP_DATA_DIR` and `MEMRY_TEST_LOG_DIR` replace the data and log directories.
