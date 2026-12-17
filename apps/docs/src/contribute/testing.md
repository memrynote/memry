# Testing

Two desktop apps build from this repo until the cutover (#3517). The Electron app in `apps/desktop` is the one users run today. The Tauri app in `apps/desktop-tauri` replaces it at the cutover and runs over the Rust crates in `crates/`. Each section below names the app it covers. A section marked "both apps" covers shared packages, the sync server, or a check that runs for both.

## Test map

| What                     | Tauri app                                                                                  | Electron app                                               | CI                                                                                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust format, lint, tests | `cargo fmt`, `cargo clippy`, `cargo test` from `crates/`                                   | none                                                       | `rust-ci.yml`: the macOS `all` leg of `Rust <part> (<os>)` runs `cargo nextest`; Linux builds and runs a package group per leg in `Rust tests <group> <k/n> (ubuntu-22.04)`; the Windows and macOS legs build in `Rust tests build (<os>)` and run in `Rust tests <partition> (<os>)` |
| Renderer unit tests      | `pnpm --filter @memry/desktop-tauri test` (Vitest)                                         | `pnpm --filter @memry/desktop test` (Vitest)               | `desktop-tauri-ci.yml` `Renderer tests` (3 shards); `desktop-ci.yml` `Unit & integration tests` (8 shards)                                                                                                                                                                            |
| Shared packages          | `pnpm --filter @memry/desktop test:shared`                                                 | same                                                       | `desktop-ci.yml` `Unit & integration tests`                                                                                                                                                                                                                                           |
| End-to-end               | WebdriverIO, `pnpm --filter @memry/desktop-tauri test:e2e`                                 | Playwright, `pnpm test:e2e`                                | `desktop-tauri-ci.yml` `E2E specs <n>/8` and `E2E multi <n>/2`; `e2e-pr.yml` and main-push `desktop-ci.yml` jobs                                                                                                                                                                      |
| Launch smoke             | `node apps/desktop-tauri/scripts/smoke-launch.mjs <binary>`                                | `node apps/desktop/scripts/check-packaged-runtime-deps.js` | `desktop-tauri-ci.yml` `Build debug` jobs except `linux-arm64`; `nightly-platform-smoke.yml` `Packaged runtime smoke`                                                                                                                                                                 |
| Script and harness tests | `pnpm --filter @memry/desktop-tauri test:scripts`, `test:e2e:harness`, `pnpm test:release` | `node --test scripts/*.test.mjs`                           | `desktop-tauri-ci.yml`: `test:scripts` in `Renderer tests`, `test:e2e:harness` in `Build e2e` and `E2E` jobs, the release and rehearsal script tests in `Static checks`; `desktop-ci.yml` `Static checks`                                                                             |
| Typecheck                | `pnpm --filter @memry/desktop-tauri typecheck`                                             | `pnpm --filter @memry/desktop typecheck`                   | `desktop-tauri-ci.yml` `Static checks` (`pnpm typecheck`); `desktop-ci.yml` `Static checks` (a filtered Turborepo typecheck)                                                                                                                                                          |
| IPC bindings             | `pnpm --filter @memry/desktop-tauri ipc:check`                                             | `pnpm --filter @memry/desktop ipc:check`                   | `desktop-tauri-ci.yml` `IPC bindings`; `desktop-ci.yml` `Static checks` step `Check IPC generated files`                                                                                                                                                                              |

The root `pnpm test` runs the Vitest suites of the Electron app, the shared packages, the CLI and the sync server through Turborepo. It does not run the Tauri renderer tests or any Rust test.

## Rust (Tauri app and core)

The Rust crates are the core of the Tauri app and of iOS. Run them from `crates/`; the root `rust-toolchain.toml` pins the toolchain CI uses:

```bash
cd crates
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test -p memry-desktop --test integration <filter>   # one integration binary
cargo test -p memry-desktop --lib <filter>                # unit tests in src/
cargo test -p memry-tauri --test integration <filter>
```

`memry-core`, `memry-desktop` and `memry-tauri` set `autotests = false` and build their integration tests as one binary each, `tests/integration.rs`. A file that needs its own process has a `[[test]]` target in the crate's `Cargo.toml`, so `cargo test -p memry-desktop` without `--test` links every target. `crates/AGENTS.md` (Validation) has the rules for adding a test file.

CI runs the suite with `cargo nextest run` over `memry-core`, `memry-desktop`, `memry-desktop-kernel`, `memry-media`, `memry-tauri`, `memry-test-kit`, `memry-web`, `xtask` and `memrynote-cli` (`rust-ci.yml`, step `Test`). The macOS `all` leg builds and runs it inside `Rust <part> (<os>)`. On Linux each `Rust tests <group> <k/n> (ubuntu-22.04)` job builds and runs one package group: core (`memry-core`, `memry-media`, `memry-test-kit`, `memry-web`), desktop (`memry-desktop` and `memry-desktop-kernel`, in eight slices) and app (`memry-tauri`, `memrynote-cli`, `xtask`), each with the features the unified build gives its crates. The Windows and macOS partition legs build a test archive in `Rust tests build (<os>)` and run it in the `Rust tests <partition> (<os>)` jobs. Nextest gives each test its own process, and plain `cargo test` runs the tests of a binary as threads of one process, so a test that leaks process-wide state can pass in one and fail in the other. Two checks run before the tests:

- `node scripts/check-test-timing.mjs` rejects a test that asserts an elapsed time is below a bound. Drive time through the code's own clock.
- `node scripts/check-quarantine.mjs` checks the quarantine list. In the scheduled Rust CI run of `feat/tauri-v2`, which retries each failed test, the quarantined tests are filtered out of the run. A pull request runs every test once, with no retry.

`rust-ci.yml` also runs the live keychain tests (`--features live-os-secrets`), release-mode budget tests such as `editor_perf`, and clippy with the `e2e`, `semantic` and `markdown` features. The Keychain seam section of [Desktop app](/contribute/desktop-tauri#keychain-seam) explains why the macOS live rows run only in CI.

## Tauri app

### Renderer unit tests

```bash
pnpm --filter @memry/desktop-tauri test                                    # Vitest, jsdom
pnpm --filter @memry/desktop-tauri test src/renderer/src/lib/foo.test.ts  # one file
pnpm --filter @memry/desktop-tauri test:scripts                            # node --test over scripts/ and e2e/scripts/
```

`apps/desktop-tauri/vitest.config.ts` is the port of the `renderer` project of the Electron config. The shared packages' tests stay in the Electron app's `shared` project. CI runs the renderer tests in 3 shards (`--shard=<n>/3`).

### End-to-end tests (WebdriverIO)

The Tauri app has its own end-to-end suite on WebdriverIO. A new e2e test for the Tauri app goes in `apps/desktop-tauri/e2e/specs`.

```bash
pnpm --filter @memry/desktop-tauri build:e2e        # the e2e build (cargo feature `e2e`)
pnpm --filter @memry/desktop-tauri test:e2e         # single-device specs, 2 apps in parallel
pnpm --filter @memry/desktop-tauri test:e2e:multi   # two-device specs, instances A and B
pnpm --filter @memry/desktop-tauri test:e2e:harness # unit tests of the harness
pnpm --filter @memry/desktop-tauri check:test-hooks # every Electron test hook is mapped
```

`MEMRY_E2E_BINARY` points the harness at another binary. The default is the debug binary in `crates/target/debug/` (`MemryNote` on macOS, `Memrynote.exe` on Windows, `memrynote` on Linux). `--spec e2e/specs/shell/startup.e2e.ts` runs one spec. `MEMRY_E2E_WORKERS` sets the number of apps that run at once (default 2), and `MEMRY_E2E_SHARD=<n>/<total>` runs one shard of the single-device specs (`test:e2e`) or of the two-device specs (`test:e2e:multi`). A JUnit file per worker lands in `apps/desktop-tauri/test-results/e2e`, and each app's own output in `test-results/e2e/app-output/`.

In CI, `desktop-tauri-ci.yml` builds the e2e binary once per platform and runs the single-device specs of every platform in 8 shards, balanced by test count in `e2e/harness/shard-specs.ts`. The two-device specs (`test:e2e:multi`) run in 4 `multi` jobs per platform (1 on `windows-arm64`), balanced by the seconds each file took, recorded in `TWO_DEVICE_SECONDS` in the same file. A new spec file is picked up without a config change; a new two-device file weighs 30 s per test until its time is recorded. The Linux jobs run under `xvfb-run -a -s '-screen 0 1920x1080x24 -noreset'` with `MEMRY_E2E_DISPLAY_PER_APP=1`. The `e2e-models` job runs the semantic search specs with real embedding models (`MEMRY_E2E_SEMANTIC=1`). Each job uploads `apps/desktop-tauri/test-results/e2e` as `e2e-results-<platform>[-<shard>|-multi-<n>]`. A pull request whose base is not `main` (into `feat/tauri-v2`, or stacked on another pull request) runs no `linux-x64` or `windows-x64` e2e job, because a full-matrix run of `feat/tauri-v2` runs them on the branch's latest commit, which covers the commits merged since the last run together. That run is the first push to `feat/tauri-v2` that finds no full-matrix run started in the last 6 hours, or the 6-hourly scheduled run when no push comes. A failed full-matrix run opens or comments on the `post-merge-ci` issue. The pull request still runs the `macos-arm64` e2e jobs when the diff can break macOS, so that code is tested on macOS before the merge. A pull request that changes only files under `apps/desktop-tauri/e2e/` or `apps/desktop/tests/e2e/` runs the `linux-x64` jobs, and the `windows-x64` and `macos-arm64` jobs when the diff can break them. A pull request that adds a spec together with app code runs its new spec first in the full-matrix run after the merge, so add the `full-ci` label to run it before the merge. The `full-ci` label and the full-matrix run turn every e2e job back on and add the other platforms. `.github/actions/ci-tier/tauri-builds.jq` decides which.

#### How a test reaches the app

The app embeds a W3C WebDriver server, but only in a build made with the `e2e` cargo feature, and only when it starts with `MEMRY_E2E=1`. A release build carries neither. CI proves it: the `Build debug` jobs of `macos-arm64`, `windows-x64` and `linux-x64` start a build without the feature under `MEMRY_E2E=1` (`smoke-launch.mjs --expect-no-driver`), then check that no port listens, that `main.log` names no driver and that the binary holds no `e2e_` command.

The harness starts one app per test, on a free port, with its own data directory, log directory, webview profile and device id (`e2e-<uuid>`). The app process gets only `MEMRY_E2E=1` and `TAURI_WEBDRIVER_PORT`. Everything else goes in a control file, `<temp dir>/memry-e2e/control-<port>.json`: `appDataDir`, `logDir`, `device`, `testVaultPath`, `syncServerUrl` and `extraEnv` (`memry_desktop::e2e::control`). The app reads the file named by its own `TAURI_WEBDRIVER_PORT` before it computes any path, and ignores `MEMRY_APP_DATA_DIR` and `MEMRY_TEST_LOG_DIR`. `fresh` throws `control file not applied` when the app reports other directories than the file named. `restart(app)` closes the app gracefully and starts it again on the same files. The pid changes and the data stays.

The Rust side of the app (`memry-tauri` and `memry_desktop`) has no eval. A spec calls a named command: `invokeTest(app, 'e2e_...', args)`. `e2e::dispatcher` (`src-tauri/src/e2e/mod.rs`) routes it. Every command starts with `e2e_`, answers `e2e_disabled` while the gate (`memry_desktop::e2e::gate::E2eGate`) is closed, and is listed in `apps/desktop-tauri/e2e/HOOKS.md` next to the Electron hook it replaces. A command that ends the page or the app never replies, so a spec calls it with `sendTest(app, 'e2e_...')`, which does not wait for the reply. A WebDriver call that such a death interrupts fails, and WebDriver sends it again to whatever page comes next.

Two instances at once need macOS 14 or later, because each instance needs its own webview data store.

E2E specs that look at the window size keep the harness from resizing the window with `test.use({ keepWindowRect: true })`.

#### Porting a Playwright spec

`import { test, expect } from '../../harness/test'` gives `test` with the fixtures `app`, `page`, `testVaultPath`, `deviceId`, `appB`, `pageB` and `vaultPathB`. `page`, `locator` and `expect` follow the Playwright API that the specs use (`getByRole`, `getByTestId`, `filter`, `nth`, `fill`, `press`, `toBeVisible`, `poll`, ...), so most specs port by changing the import and replacing each `electronApp.evaluate` with an `invokeTest` call. `HOOKS.md` holds the full mapping table.

Limits of the adapter: the macOS WebView driver sends synthetic mouse events, so `pw-compat` adds the pointer events, focus change, `dblclick` and `contextmenu` that a real click produces. Drag and drop and text selection by mouse need a driver with native input. Native dialogs, the color picker and native menus cannot be clicked, so a spec never opens one. `HOOKS.md` describes the dialog result queue (`e2e_dialog_queue_push`).

#### Running the harness on a Windows or Linux VM

Install Node 24 and `npm install` the `devDependencies` of `apps/desktop-tauri/package.json` that start with `@wdio` or `webdriverio`, plus `tsx`, next to a copy of `apps/desktop-tauri/e2e`. Set `MEMRY_E2E_BINARY` to the e2e build from CI, and run `wdio run e2e/wdio.conf.ts`. Checked on 2026-10-24:

- Windows 11 ARM64 (VMware Fusion, WebView2 154): start the run from a scheduled task with `/it` so it has the console session. Every spec passes. WebView2 helper processes keep the profile open for a moment after the app exits, so the harness retries removing a profile directory for 10 seconds.
- Ubuntu 24.04 ARM64 (tart, x64 build under Rosetta, XFCE): install `libwebkit2gtk-4.1-0`, `libsoup-3.0-0`, `libayatana-appindicator3-1` and `libxdo3` for `amd64`. No `WEBKIT_*` variable is needed. Startup, restart, window and two-device pass. The 300 ms `click` budget in `pw-compat` fails there (about 470 ms) because the VM runs the build under Rosetta without a GPU. Native CI runners decide that budget.
- A window larger than the display is maximized by the window manager and ignores `set_size`, so `e2e_set_window_rect` restores the window first and CI starts Xvfb with a 1920x1080 screen.

For a VM, CI builds the app on demand: `gh workflow run desktop-tauri-ci.yml --ref <ref>` uploads `memry-tauri-e2e-<os>-<arch>` (the Ubuntu VM is arm64, so `linux-arm64`), which the `vm-repro` skill installs. Every e2e artifact also holds `memry-ml-worker` and `resources/{pdfium,tessdata}`. The arm64 workers read PDF text and run OCR. The `linux-x64`, `windows-x64` and `macos-arm64` workers read PDFs only. `install-artifact <run-id> --with-file-text` copies them beside the app, and a debug build copied off its runner reads `resources/` beside the executable. Every e2e job sets `MEMRY_E2E_PDF_WORKER=1` and runs the PDF specs (`pdfWorkerSkipReason` in `e2e/harness/file-text.ts`). Only the `windows-arm64` job also sets `MEMRY_E2E_FILE_TEXT=1` and runs the OCR specs (`fileTextSkipReason`). The other jobs skip them, and so does a VM run unless it sets `MEMRY_E2E_FILE_TEXT=1`.

#### Keychain

Specs that sign in leave keychain items under `e2e-` device ids. The harness removes them when the run ends. `pnpm --filter @memry/desktop-tauri keychain:purge-e2e` (`e2e/scripts/purge-e2e-keychain.mjs`) lists leaked items and deletes nothing. `--apply` deletes only accounts that match `e2e-`. CI runs it after every e2e job.

#### When a spec passes locally and fails in CI

1. Run the CI shard locally: `MEMRY_E2E_SHARD=<n>/8 pnpm --filter @memry/desktop-tauri test:e2e`. A spec can depend on the state another spec in its shard left.
2. Download the job's `e2e-results-*` artifact. It holds the JUnit files and each app's output.
3. On Linux, start the run the way CI does: one Xvfb with `-noreset`, and `MEMRY_E2E_DISPLAY_PER_APP=1` so each app has its own display and keyboard focus. `apps/desktop-tauri/AGENTS.md` (E2E) explains both failures.
4. CI runs UTC. A date assertion can fail there and pass in your time zone.

### Agent sandbox

`apps/desktop-tauri/scripts/agent-app.mjs` starts the e2e build in a throwaway sandbox so an agent can drive it over WebDriver. It is for exploring, debugging and verifying a change. E2E specs stay the regression gate.

```bash
pnpm --filter @memry/desktop-tauri build:e2e                 # after code changes
node apps/desktop-tauri/scripts/agent-app.mjs start          # WebDriver on 127.0.0.1:9222
node apps/desktop-tauri/scripts/agent-app.mjs eval "document.title"
node apps/desktop-tauri/scripts/agent-app.mjs shot /tmp/agent.png
node apps/desktop-tauri/scripts/agent-app.mjs query "SELECT count(*) AS n FROM sync_items"
node apps/desktop-tauri/scripts/agent-app.mjs status
node apps/desktop-tauri/scripts/agent-app.mjs stop
```

`start` writes a control file for its port (a temp app data dir, the log directory, an `e2e-agent-<uuid>` device and a copy of the test vault), starts the binary with `MEMRY_E2E=1` and `TAURI_WEBDRIVER_PORT`, and waits until the app answers `e2e_app_info`. `stop` asks the app to quit, removes the temp dirs and the control file, and purges the keychain items of the device. Only one instance runs at a time. State lives in `$TMPDIR/memry-agent-app-tauri.json`, so the Electron and Tauri sandboxes can be inspected side by side. They cannot run together on one port.

`query` and `index-query` run one read-only statement against the open vault's `data.db` or `index.db` and print the rows as JSON. A write exits 1 with `read-only`.

Options:

- `MEMRY_AGENT_VAULT_TEMPLATE=<dir>` opens a copy of that vault. `MEMRY_AGENT_FIRST_RUN=1` opens no vault, so the first-run setup shows.
- `MEMRY_AGENT_SCALE=2` renders at 2x on Windows (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`) and Linux (`GDK_SCALE`). macOS renders at the display scale and ignores it.
- `MEMRY_AGENT_BINARY=<path>` replaces the debug binary in `crates/target/debug/` (`MemryNote` on macOS, `Memrynote.exe` on Windows, `memrynote` on Linux). `TAURI_WEBDRIVER_PORT=<port>` replaces 9222.

`eval` runs in the renderer. The Rust side has no eval, so `query` and `index-query` read its databases. The webview is driven by the `webdriver-memry` MCP server (`apps/desktop-tauri/scripts/webdriver-mcp.mjs`, `.pi/mcp.json`), which keeps the tool names of the Playwright MCP (`browser_snapshot`, `browser_click`, `browser_type`, `browser_take_screenshot`, ...). `pnpm staging:tauri` runs the app against staging, and `pnpm staging:tauri:debug` adds the e2e build with WebDriver on port 9333 and a persistent profile in `~/.memry/staging-tauri-profile`. Both read `apps/desktop-tauri/.env.staging`, which is gitignored.

### Launch smoke

Every `Build debug` job of `desktop-tauri-ci.yml` except `linux-arm64` launches the binary it built:

```bash
node apps/desktop-tauri/scripts/smoke-launch.mjs <binary>                    # debug build
node apps/desktop-tauri/scripts/smoke-launch.mjs <binary> --expect-no-driver # debug build under MEMRY_E2E=1
```

The installer and update path of a release build is checked by the manual `velopack-smoke.yml` workflow: install, launch and update on Windows and macOS, the AppImage on Linux, and the hand-off from an NSIS install. [Releasing](/contribute/releasing) describes the release payload checks.

### Benchmark vault

The demo seed stays small so it reads well in screenshots, which leaves nothing to measure indexing, search, the graph, or the notes list against. `pnpm seed1k` fills a separate vault with 1000 fully written notes: frontmatter, headings, bullet lists, a table, checkboxes, code blocks and wiki links, about 2 KB of markdown each, spread evenly across ten folders.

```bash
pnpm seed1k                                  # ~/MemryBenchVault, 1000 notes, seed 42
pnpm seed1k --count=5000                     # a larger corpus
pnpm seed1k --vault=/tmp/bench --seed=7      # a second vault to compare against
```

The command is `cargo xtask seed bench` in `crates/`. Content comes from a seeded PRNG, the port of `apps/desktop/scripts/seed-data/bulk-notes.ts`, so the same `--seed` and `--count` produce a byte-identical vault and two benchmark runs compare like for like. `crates/xtask/tests/bulk_notes_golden.rs` holds the hashes of the TypeScript generator's output. The command wipes its target first, but only a missing or empty folder or an earlier benchmark vault (`.memry/config.json` title `memrynote Benchmark Vault`). It refuses any other folder. It writes only vault files: the app assigns note ids when it first indexes the vault, and tags get default colors.

### Launch, memory and query benchmarks

See [Desktop performance](/contribute/performance) to run the comparison gate, read a budget miss, and check installer sizes.

`pnpm bench:launch` (`scripts/launch-bench.mjs`) measures launch time. The Logs section of [Desktop app](/contribute/desktop-tauri#logs) describes what it reads and the profile it runs on.

`pnpm bench:memory` (`cargo xtask measure-memory`) measures the idle memory of a Tauri build and its web view processes. Each run starts the app on a fresh profile in the temp folder (`MEMRY_APP_DATA_DIR`, `MEMRY_TEST_LOG_DIR`, and `MEMRY_DEVICE=memory-bench`, so the user's profile, log and keychain accounts stay untouched). It waits for the `launch mark vault_open_ready` line in `main.log`, idles, then sums the processes the app owns: its process tree, plus on macOS the WebKit XPC services the system holds it responsible for. The metric is the one each OS charges: `ri_phys_footprint` on macOS, `PrivateUsage` on Windows, `Pss` on Linux. Each run has its own temp profile with telemetry off (`telemetry.json`), removed when the run ends, Ctrl-C included. Only a benchmark vault from `pnpm seed1k` is accepted, and an Electron build is refused unless `--electron` names it. A run fails rather than undercount: when a process cannot be read or no web view process is found. On macOS 13 WKWebView has no per-instance store, so a run there shares web storage (localStorage) with an installed app of the same bundle id.

`--scenario note` idles on the first note of the vault, restored in the active tab, instead of the default `home`. The Tauri app gets the tab through `electron-localstorage.json` in its profile; a vault the app never indexed first gets one discarded launch, because a bench note has no id until the app gives it one. `--electron` measures an Electron release unpacked outside `/Applications`: its userData goes in the run's temp profile (`--user-data-dir`, suffixed with `MEMRY_DEVICE`), the ready line is `Vault open timing`, and the `note` tab is set over the Chrome DevTools Protocol (`--remote-debugging-port`) before a reload. Chromium's renderer and GPU helpers count as web view and GPU.

```bash
pnpm seed1k --vault=/tmp/bench
pnpm bench:memory -- --app <MemryNote.app | memry-tauri | .exe> --vault /tmp/bench --runs 3 --idle 60 --out /tmp/memory.json
pnpm bench:memory -- --app /tmp/electron/MemryNote.app --electron --scenario note --vault /tmp/bench-electron --out /tmp/memory-electron-note.json
```

`pnpm bench:queries` (`crates/memry-desktop/benches/vault_queries.rs`) writes 15,000 notes, 5,000 tasks and 2,000 inbox items through a session wired as the app wires it, then prints the p50 and p95 of the full-text search, the Tasks page's `all` view, the inbox list, Electron's two 100-row queries (`tasks: list 100`, `inbox: list 100`) and the whole-vault graph (`graph: data`), over every timed call (criterion's warm-up included).

## Electron app

The sections below cover `apps/desktop`. They stay until the cutover deletes the Electron app.

### Unit and integration tests (Vitest)

Run from the repo root or scope with `--filter`:

```bash
pnpm --filter @memry/desktop test
pnpm --filter @memry/desktop test path/to/file.test.ts
pnpm --filter @memry/desktop test:main        # the main project; test:main-integration, test:renderer and test:shared run the others
pnpm --filter @memry/desktop test:coverage
```

Test files live next to the code they cover (`foo.ts` and `foo.test.ts`). The config is `apps/desktop/config/vitest.config.ts`.

- Real SQLite (not mocked) for database tests, with an in-memory database per test.
- Real crypto (libsodium). It is fast enough that mocking is not worth the divergence risk.
- IPC handlers are tested by importing them directly. No Electron runtime is needed.
- Time-sensitive workflow tests use dates relative to the current run instead of fixed calendar dates, so snooze and reminder assertions do not expire as CI time moves forward.
- `@tanstack/react-virtual` renders no items inside jsdom (heights are zero, so virtualization sees no scrollable area). Cover virtualized calendar, week and list views in E2E.

### End-to-end tests (Playwright)

```bash
pnpm test:e2e
pnpm test:e2e --headed                  # see the window
pnpm test:e2e --ui                      # interactive runner
pnpm test:e2e -- tests/notes.spec.ts    # one file
```

E2E runs against the built bundle (`out/main/index.js`), not the source. After editing the source, rebuild:

```bash
pnpm --filter @memry/desktop exec electron-vite build
pnpm test:e2e
```

A skipped rebuild is the most common cause of a spec that passes locally and fails in CI.

On a pull request, `e2e-pr.yml` runs the Electron specs the diff changed. A push to `main` runs the full suite in `desktop-ci.yml` across 8 Playwright shards with 2 workers each. Those shards do not build the app themselves: one `Desktop build (Linux)` job builds `out/` and the Electron-ABI native modules once and ships them as an artifact that every Linux E2E job restores. Local E2E keeps the default 60 s test timeout and 20 s assertion timeout. CI raises those to 180 s and 60 s, with helper-specific headroom for sync replication and Agent/MCP startup on slower Linux runners.

Two workers means two Electron apps at once, so anything an E2E launch touches is per launch: each launch gets its own `mkdtemp` user-data dir and its own `e2e-<uuid>` device id (which namespaces every keychain account), and every server the harness starts binds an ephemeral port. That includes the simulated sync server, since miniflare's default 8787 would collide between workers.

#### Keychain cleanup (macOS)

Sync E2E launches set `MEMRY_DEVICE=e2e-<uuid>-A|B`, and every keychain account is suffixed with that device id. The OS keychain is machine-global and outlives the throwaway user-data dir, so each launch creates `com.memry.sync` items. Teardown deletes them: `tests/e2e/utils/keychain-cleanup.ts` purges the run's accounts, and fixtures call `destroyLaunchedElectron(launched)`. Prefer it over `destroyElectronApp`, since it derives the dirs and device id from the launch, so a new fixture cannot forget the purge. The purge fires only for device ids that match `/^e2e-[A-Za-z0-9-]+$/`, so local `A`, `B`, `C` and `dev` vaults and production's bare `master-key` are never touched. Teardown shells out to `security(1)`, because keytar is built for the Electron ABI here.

To delete items that older runs left:

```bash
pnpm --filter @memry/desktop keychain:purge-e2e            # dry run, prints counts
pnpm --filter @memry/desktop keychain:purge-e2e -- --apply # delete
```

#### Test hooks

Electron E2E helpers live behind `globalThis.__memryTestHooks` and register only when `NODE_ENV=test`. Keep hooks deterministic and limited to test controls such as seeded sync data, secondary windows, or Quick Capture shortcut probes. If a flow can be tested through the UI a user sees, use that path before adding a hook. Each hook has a Tauri `e2e_*` command, listed in `apps/desktop-tauri/e2e/HOOKS.md`.

Sync E2E bootstrap opens local vault state before attaching shared sync credentials. `bootstrapSyncDevice` rebinds the test vault key and starts the sync runtime before sync assertions run. Otherwise queued records can fail before they reach the test backend. Account-sync E2E waits until both bootstrapped devices see the complete device list before revoking a remote device. Removing another device must not emit the current-device revoked event back into the renderer that initiated the removal. Split-view E2E locators depend on the pane root exposing `data-testid="tab-pane"`, so keep that test id stable when changing pane or drop-zone markup.

Agent Chat approval cards render inline in the chat stream, not as modal dialogs. Scope approval selectors to the Agent chat region, and scope post-approval assertions to the destination view instead of broad text that can still appear in the chat transcript or tool arguments. Vault unit tests import the vault index with narrow Electron mocks. Keep Agent runtime startup behind the vault open and close service functions, so note and database tests do not need to load Agent IPC handlers.

#### When a spec passes locally and fails in CI

1. Stale `out/`: did the CI build succeed before the tests?
2. Error context: `gh run download` fetches `error-context.md`.
3. Time zone: CI runs UTC, and date assertions can fail there.
4. Native ABI: CI rebuilds the native modules. Check that the Electron version is pinned.
5. Xvfb timing: Electron windows need time to compose.

### Agent live-app sandbox

`apps/desktop/scripts/agent-app.mjs` lets a coding agent drive the built Electron app the way a person would, without writing a Playwright spec first.

```bash
pnpm --filter @memry/desktop exec electron-vite build   # after code changes
node apps/desktop/scripts/agent-app.mjs start             # CDP :9222, inspector :9229
node apps/desktop/scripts/agent-app.mjs eval "__memryDebug.query('SELECT title FROM tasks')"
node apps/desktop/scripts/agent-app.mjs stop
```

`start` uses the same isolation as E2E fixtures: a copy of the E2E test vault, a temp user-data dir, `NODE_ENV=test`, and an `e2e-agent-<uuid>` device, so real profiles, vaults and keychain accounts are never opened. `stop` removes the temp dirs and the run's keychain items. It refuses to start when native modules are built for Node instead of Electron.

Two optional variables change what `start` opens:

- `MEMRY_AGENT_VAULT_TEMPLATE=<dir>` opens a copy of that vault instead of the E2E test vault. The copy keeps the folder's name, which the sidebar shows. The template itself is never opened.
- `MEMRY_AGENT_SCALE=2` renders at a forced 2x device scale, so screenshots and screencasts stay sharp on a 1x display.

The renderer is driven by the Playwright MCP (`playwright-memry` in `.pi/mcp.json`, connected with `--cdp-endpoint`). The main process is read with `eval`, which runs an expression over the Node inspector. Under `NODE_ENV=test`, `globalThis.__memryDebug` exposes read-only SQL on `data.db` (`query`) and `index.db` (`indexQuery`), plus `syncEngine()`, `crdt()` and `store`. SQL is read-only because a raw write skips vector clocks, sync enqueueing and renderer broadcasts. Seed through the UI or `__memryTestHooks` instead. It runs a single instance only, so flows that need two synced devices belong in E2E.

### Native module rebuild

`better-sqlite3` and `keytar` are the most common source of native runtime failures in the Electron app. If you see `ERR_DLOPEN_FAILED`, a `NODE_MODULE_VERSION` mismatch, or a Mach-O architecture error:

| Target             | Fix                                                   |
| ------------------ | ----------------------------------------------------- |
| Node tests         | `pnpm --filter @memry/desktop rebuild:node`           |
| Electron app / E2E | `bash apps/desktop/scripts/ensure-native.sh electron` |

Using the Node fix for Electron (or the other way round) leaves the app broken without an error at build time. See [Common Gotchas](/contribute/gotchas).

### Packaged runtime smoke

The packaged smoke check builds the app into `apps/desktop/dist/mac-arm64/MemryNote.app` from an isolated dependency tree, then verifies that runtime dependencies resolve from the packaged Resources directory. It also checks native `.node` binaries for the expected macOS architecture, so an arm64 release cannot ship with x64 `better-sqlite3` or `keytar` binaries. `nightly-platform-smoke.yml` runs it every night.

```bash
node apps/desktop/scripts/build-packaged-app.js --dir
node apps/desktop/scripts/check-packaged-runtime-deps.js
```

The packaged runtime check runs its native-module probe through the built `MemryNote.app/Contents/MacOS/MemryNote` executable, so it verifies the Electron runtime that ships instead of the workspace `electron` package binary. The desktop unit coverage job sets `ELECTRON_OVERRIDE_DIST_PATH=/usr/bin` before Vitest, so main-process tests can import `electron` for IPC and `BrowserWindow` mocks even when the workspace Electron binary download is unavailable on the runner.

Main-push E2E jobs still need the workspace `electron` package binary. `ensure-native.sh electron` clears fallback install env and verifies `path.txt` before Playwright launches Electron. That path uses a blocking installer helper pinned to Electron's official release mirror, checks the downloaded archive against Electron's packaged checksum, then verifies the extracted binary before the native rebuild starts. CI reruns the helper at the start of each E2E step, after `electron-vite build`, and the E2E launcher passes the resolved package binary to Playwright as `executablePath`. If CI still reaches the launcher with a missing `path.txt` or executable, the launcher runs the same installer helper once and passes the platform-specific executable path directly.

Several processes can reach that helper at once on one machine: `ensure-native.sh` from `predev`, `prebuild` and `pretest:e2e`, plus each Playwright worker. So the install is serialized with a lock file next to the `electron` package, and only one process downloads. The others wait and reuse the finished install. Under the lock the helper checks the install again and leaves a working one alone, because a caller's check can go stale before it gets the lock. A broken install is replaced by extracting the archive into a staging directory beside `dist/` and swapping it in with a rename. `path.txt` is renamed into place last and never deleted, so a concurrent `require('electron')` that has seen the new install never loses it. Without that, an install in flight makes unrelated Vitest suites fail at import time with `Electron failed to install correctly`. A failed download leaves an existing `dist/` untouched. `node --test apps/desktop/scripts/install-electron-binary.test.cjs` covers this offline against a fixture archive.

Release builds create one staged dependency tree per macOS architecture. Build x64 on an Intel runner and arm64 on an Apple Silicon runner. Do not build `--x64 --arm64` from the same staged package, because native modules are rebuilt for one target architecture at a time. The macOS signing patch in `apps/desktop/scripts/patch-osx-sign-walk.js` walks the packaged app serially, because unbounded parallel file reads can exhaust CI file descriptors on large dependency trees.

### Typecheck

```bash
pnpm --filter @memry/desktop typecheck:node   # main process
pnpm --filter @memry/desktop typecheck:web    # renderer
pnpm --filter @memry/desktop typecheck:test   # the three test projects below
```

`typecheck:node` and `typecheck:web` compile app source only and exclude `**/*.test.ts(x)` and `**/*.spec.ts`. Test files are compiled by three more projects:

```bash
pnpm --filter @memry/desktop typecheck:test:node   # tests/** harness and main/preload tests
pnpm --filter @memry/desktop typecheck:test:web    # renderer tests
pnpm --filter @memry/desktop typecheck:test:e2e    # Playwright specs, utils and fixtures in tests/e2e
```

`tsconfig.test.e2e.json` adds the DOM lib so `page.evaluate` callbacks type against the renderer's globals. It has no backlog: a spec must compile, and code that is dynamic by nature gets a narrow local type, never `@ts-nocheck`. Playwright runs specs without type information, so a removed binding or a value import turned type-only passes lint and fails only at run time. This check catches it before the e2e job does.

`pnpm --filter @memry/desktop typecheck` runs all five. Each one runs `scripts/typecheck.mjs`, which hands exactly the files a tsconfig includes to `oxlint --type-check` (TypeScript 7).

`apps/desktop/tsconfig.test.node.json` and `apps/desktop/tsconfig.test.web.json` each carry an `exclude` array that lists test files which already failed to compile when the check was introduced. That list is a backlog to shrink: a new or newly touched test file must compile, so never add an entry. When you fix a listed file's errors, delete its line too. This is what makes type-level guards in test code real: a mock that drifted from the class it stands in for fails the build instead of answering `undefined` at run time.

## Both apps

### Seed vaults

The seed data lives in `apps/desktop/scripts/seed-data/`, in TypeScript, and the Electron main Vitest project covers it. The Tauri app seeds from a frozen export of these scripts. `pnpm seed`, `pnpm seed:rich`, `pnpm seed:1` and `pnpm seed:2` run `cargo xtask seed demo|rich|small [--variant 1|2] [--vault <dir>]`, which replays `crates/xtask/seed-data/<profile>/` through the sandbox replay (`memry_desktop::sandbox::replay`), with its dates moved to the run day. The replay writes only a missing or empty folder, or a vault an earlier seed wrote. After you change `seed-data/`, run `pnpm --filter @memry/desktop seed:export-templates` and commit `crates/xtask/seed-data/`. The Electron app seeds directly from the scripts with `pnpm --filter @memry/desktop seed:vault`.

The seed set reads like a real personal vault: linked notes, inbox captures, calendar items and tasks point at each other instead of standing alone.

No literal dates. `seedJournalDate` in `scripts/seed-data/date.ts` shifts a narrative date by the offset between `JOURNAL_ANCHOR` and the run day, so entries and date properties dated before the anchor land in the past and the ones after it land in the future. It covers journal filenames, the `startDate`, `endDate` and `deadline` note properties, dated rows inside note bodies, and any `[[YYYY-MM-DD]]` wiki link that points at a journal entry. A hard-coded date there points at nothing once the timeline moves.

The project hub is seeded too: `project_links` rows point each project at its notes and calendar events (`scripts/seed-data/project-links.ts`), and `projects.home_note_id` supplies the overview note. Those links carry no foreign key to their target, so they are inserted after the notes and events they reference. File links are absent on purpose: binary files get their id from the indexer at vault-open time, so a pre-seeded file id would never match.

For notes, those rows are only a head start. A markdown note's project membership lives in its `project:` frontmatter, and the note-project-links projector rebuilds `project_links` from it on every `note.upserted`. A seeded row with no matching frontmatter key is deleted the first time that note is indexed. `NOTE_PROJECTS` in `scripts/seed-data/notes.ts` is what makes the membership stick, and `project-links.test.ts` fails if a seeded note link has no frontmatter behind it.

Property definitions work the same way. `.memry/properties.md` is the source of truth: the service reloads it on vault open and rebuilds the `property_definitions` table from it, so definitions written only to the table are wiped before anyone sees them. The seed writes that file from `scripts/seed-data/properties.ts`, which also holds the `status` categories and the select and multiselect option lists. Only the five persistable kinds may appear in the file (`status`, `select`, `multiselect`, `date`, `project`), because one unparsable entry fails the schema and discards every definition in it. Text, number, URL and checkbox properties are typed by inference from their values instead.

The seed includes canvases, written as plain `.excalidraw` files under `canvases/` through the app's own writer (`main/canvas/scene-file.ts`), so the seed cannot drift from the real format. It uses no keychain, no key material and no device binding: a seeded vault opens in any dev profile and keeps working after it is copied elsewhere. The seed does not write the vault key-verifier setting. When it did, it rebound the vault to a key it had just created, and an already-open vault reported "Current master key does not match this vault".

When changing seed data, run the seed-data tests and seed a vault:

```bash
pnpm --filter @memry/desktop test:main -- scripts/seed-data
pnpm --filter @memry/desktop seed:vault
```

### Bootstrap benchmark

`pnpm bench:bootstrap` (`scripts/bootstrap-bench/bench.mjs`) times a fresh-device bootstrap of a staging vault and prints the same metrics for every shell. It accepts only `sync-staging.memrynote.com`, `127.0.0.1` and `localhost` as the server.

```bash
# Core (crates/memry-cli). Sign the bench profile in once; it lives in ~/.memry-bench.
pnpm bench:bootstrap core --login --email <address> --phrase-file <path>
pnpm bench:bootstrap core --vault sandboxmobile --runs 2 [--pass-interval <seconds>]

# Electron: a dev build with a temp profile and an e2e-bench-* keychain device.
pnpm bench:bootstrap electron --vault sandboxmobile

# Tauri: the e2e build of a feat/tauri-v2 worktree, with a temp profile and WebDriver on 9334
# (--cdp-port; 9333 is pnpm staging:tauri:debug's port).
pnpm bench:bootstrap tauri --vault sandboxmobile --tauri-dir <feat/tauri-v2 worktree>

# iOS: reinstalls a Debug simulator build, resets the simulator's keychain, launches it with
# --sync-environment=local, which is http://127.0.0.1:8787, so the proxy listens there.
pnpm bench:bootstrap ios --vault sandboxmobile --port 8787 --udid <simulator> --app <Memry.app>
```

The shell talks to the sync server through a recording proxy on `127.0.0.1:8791`, which counts every request per endpoint, including the R2 pack downloads it routes through itself. The proxy only reads: under `/sync/` it forwards `GET`, `HEAD` and the read and session `POST`s (`/sync/pull`, `/sync/records/pull`, `/sync/crdt/updates/batch`, `/sync/bootstrap` with `renew` and `close`, and `/sync/attachments/presign-batch`). It answers every other request there with 403 itself and counts each refusal. Auth and device registration live outside `/sync/` and pass through. A refused write takes no time, so Electron's `t_bodies` leaves out the push it runs after the pull.

Each run starts by measuring the line with one 25 MB GET from Cloudflare's speed test through the proxy. A core run then wipes the bench profile's copy of the vault and runs the shells' first sync, then the body passes, until no live note is owed a body. The passes run back to back by default, the engine's best case. iOS runs a pass on each sync trigger (foreground, screen loads, realtime notices), so `--pass-interval` spaces the passes to match a cadence. An Electron run starts the app and waits for you to sign in and download the vault from the account picker. Timing starts at that download. Tauri and iOS runs wait the same way. The iOS run uninstalls the app and resets the simulator's keychain first, so give it a simulator of its own. Afterwards, delete the downloaded vault folder and remove the device from another device.

Neither Rust-core shell logs every record applied or every body stored. Their marks: start is the shell's own log line (Tauri `bootstrap window opened` in `main.log`, iOS `a first sync started` in the unified log). Records is iOS's `the first sync is pulling bodies`. Tauri has no such line, so its records mark is the proxy's feed head: the end of the last `POST /sync/pull` after the first `GET /sync/changes` page with `hasMore: false`. An iOS run reports the same proxy point beside its log mark as a check. Bodies is read from the run's vault `data.db`: the one vault database (it has `meta` and `yjs_snapshots`) that was not under the Tauri profile, `~/Documents/Memry` or the iOS app container before the run. A second new one stops the run. It is opened read-only once a second, until the first sync completed and no `sync.body_owed:*` row is left. The report's `Writes refused` line also counts the whole session's refused push items by type and operation, so a shell that pushes after the window closed still shows.

| Metric         | Definition                                                                                                                                                                                                                                                                              |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t_records`    | Bootstrap start until every record is applied (core: the metadata pass ends; Electron: `Pull records applied`, logged before the pull's last body batch; Tauri and iOS: see above). Electron fetches inline bodies between record pages, so those fetches count toward its `t_records`. |
| `t_bodies`     | Bootstrap start until no live note is owed a body (core: the debt list is empty; Electron: `Bootstrap window closed`; Tauri and iOS: data.db has no debt left)                                                                                                                          |
| Requests       | Count, bytes, median latency and the most requests in flight at once, per endpoint, split between the Worker and R2                                                                                                                                                                     |
| Writes refused | Write requests the proxy answered with 403, per endpoint                                                                                                                                                                                                                                |
| Bytes          | Per channel: records, packs, snapshots, updates                                                                                                                                                                                                                                         |
| Attachments    | Out of scope, expected 0. Attachment downloads use presigned URLs that bypass the proxy, so a report with attachment traffic has incomplete counts                                                                                                                                      |
| Disruptions    | 429 answers, feed reads restarted from cursor 0, stale sync-lock releases, transport errors                                                                                                                                                                                             |
| Limiter        | When the network is idle half the run or more: client pacing or local apply (core marks its sleeps, so it tells the two apart; Electron cannot). Otherwise line speed when busy throughput reaches half the measured line, else request latency times count                             |

Each run writes its metrics to `.perf/bootstrap-bench/`. The proxy speaks HTTP/1.1 to the shell. Electron's `net.fetch` opens at most 6 sockets to one HTTP/1.1 host, so through the proxy Electron has at most 6 requests in flight, where staging's HTTP/2 would multiplex more. An endpoint whose max in flight sits at 6 was capped by the proxy, not by the app.

### IPC contract check

```bash
pnpm ipc:check       # both apps: fails when a generated file is stale
pnpm ipc:generate    # both apps: regenerate
```

For the Electron app, `ipc:generate` rewrites the RPC bindings and the typed invoke map from `packages/contracts`. For the Tauri app, it rewrites `apps/desktop-tauri/src/generated/bindings.ts` from the Rust commands, the menu table and the OCR language data. `pnpm --filter <app> ipc:check` checks one app.

The pre-commit hook runs only the parts a staged change can make stale (`scripts/check-staged-ipc.mjs`). The Tauri bindings check builds all of `memry-tauri`, so it runs only for a staged registry file, generated output, or Rust file under `crates/memry-desktop/src`, `crates/memry-desktop-kernel/src` or `apps/desktop-tauri/src-tauri/src` that mentions `specta`. A `packages/contracts` change runs the Electron check and the Tauri table check (`ipc:check:tables`) without cargo. CI runs the whole `ipc:check`: Tauri's in the `IPC bindings` job, Electron's in `desktop-ci.yml`.

Run it when you:

- touch a Zod schema in `packages/contracts`,
- add or rename an IPC channel or a Tauri command or event,
- open a PR that touches the boundary.

### Markdown converter vectors

The Rust markdown converter in `crates/memry-core` is checked against vectors produced by the Electron converter. Regenerate them after a change to that converter, to the packages it uses, or to the case list in `apps/desktop/scripts/markdown-oracle/`:

```bash
pnpm --filter @memry/desktop vectors:markdown-convert          # run the oracle, rewrite the class
pnpm --filter @memry/desktop vectors:markdown-convert:check    # regenerate to a temp dir, diff, write nothing (CI)
pnpm --filter @memry/contracts test                            # verifier: case counts, coverage list, file digests
cd crates && cargo test -p memry-core --features markdown      # the Rust side
```

The same oracle backs three ignored Rust runs that prove the converter beyond the committed vectors. `cargo test -p memry-core --features markdown --release --test markdown_differential -- --ignored --nocapture` mutates inputs and compares the two converters (20000 per run; `MEMRY_DIFF_INPUTS`, `MEMRY_DIFF_SEED` tune it). `markdown_corpus` compares whole vaults (the synthetic one comes from `MEMRY_CORPUS_SYNTHETIC`, the sandbox one from `pnpm --filter @memry/cli sandbox --vault=<new empty dir>`): run the oracle with `MEMRY_CORPUS_OUT=<file> MEMRY_CORPUS_DIRS=<dir:dir> [MEMRY_CORPUS_SYNTHETIC=<empty dir>]` under `--project markdown-oracle`, then the Rust test with `MEMRY_CORPUS_JSONL=<file> MEMRY_CORPUS_DIRS=<same dirs>`. `markdown_url_differential` sends seeded random `<img src>` values through jsdom and the Rust URL reflection (`MEMRY_URL_INPUTS`, `MEMRY_URL_SEED`). `markdown_perf_budget` prints timings for a release build (report only; #3600). The nightly `markdown-fuzz` workflow runs the differential, the URL differential, the synthetic and sandbox vaults, the three cargo-fuzz targets (`convert_roundtrip`, `replace_body`, `frontmatter_split`, seeded by `node scripts/markdown-fuzz-seeds.mjs`, toolchain pinned in `crates/memry-core/fuzz/rust-toolchain.toml`) and the perf job on three operating systems. Each fuzz run writes its run count to the job summary.

After regenerating, update the digests in `packages/contracts/src/__tests__/markdown-convert.test.ts` and the table in `packages/contracts/test-vectors/README.md`. The oracle runs in the `markdown-oracle` Vitest project with the time zone set to UTC. `desktop-ci.yml` checks the other Electron oracles the same way (`vectors:note-fold:check`, `vectors:embedding-input:check`, `vectors:html-text:check`, `vectors:inbox-suggest:check`, `vectors:agent-mcp:check`, `vectors:export:check`, `vectors:task-superseded:check`), and `crates/AGENTS.md` (Conformance) names the Rust side of each.

#### Recorded runs of the markdown converter proof

Stage 7 of #3522 (PR #3604), release builds on an Apple M-series Mac, `nightly-2026-10-25` for fuzz:

| Run                                                                     | Result                                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Differential, seeds 0x1848, 6216, 8228, 20000 inputs each               | 0 mismatches                                                         |
| URL differential against jsdom 27.4, seeds 6216, 8228 and 7, 50000 each | 0 mismatches over 150000 random URLs (after the fixes of this stage) |
| URL differential, seed 0xC0FFEE99, 80000, with `\` after `?` and `#`    | 0 mismatches (1136 before the `file:` query fix)                     |
| cargo-fuzz `convert_roundtrip`, 600 s                                   | 61447 runs, no crash                                                 |
| cargo-fuzz `replace_body`, 600 s                                        | 35667 runs, no crash                                                 |
| cargo-fuzz `frontmatter_split`, 600 s                                   | 2083487 runs, no crash                                               |
| Vault corpus, six local vaults (copies, counts only)                    | 909 files, 0 mismatches, 0 panics                                    |
| Vault corpus, synthetic vault                                           | 1278 files, 0 mismatches                                             |
| Vault corpus, sandbox vault                                             | 176 files, 0 mismatches                                              |

Perf (report only, #3600): `doc_to_markdown` 49 KB p95 78 to 100 ms against 60 ms; 5000 bold spans in one paragraph seed in 1.6 s; 4000 nested unclosed emphasis in 1.0 s; 4000 link references with definitions in 0.4 s.

### I18n checks

```bash
pnpm i18n:check
pnpm test:i18n-tools
```

`pnpm i18n:check` runs `apps/desktop/scripts/i18n/check.mjs --max-todo 0`. It scans desktop source for untranslated UI text, verifies that every referenced key exists in the English bundles, and keeps non-English locale files aligned with English resources. Run the tool tests when changing `apps/desktop/scripts/i18n/*`, so scanner allowlists, JSON output, TODO limits and locale-completeness behavior stay covered. The strings of the Tauri process have their own vectors, described in the Native strings section of [Desktop app](/contribute/desktop-tauri#native-strings).

Alongside it, the `i18n/no-toast-string-literal` oxlint rule guards toast copy in the renderer. It judges the static text of the first argument, so interpolation is no exemption: a hard-coded English template such as ``toast.error(`Could not open ${name}`)`` is reported exactly like `toast.error('Could not open file')`. Pass the values as placeholders instead:

```ts
toast.error(t('notes:page.toast.fileNotFound', { target }))
```

A template whose letters all come out of `t()`, such as ``toast.error(`${t('a')}: ${t('b')}`)``, stays valid, because only punctuation and spacing are hard-coded. `TODO(i18n): wrap … in t()` silences the rule for one call site, but `pnpm i18n:check` runs with `--max-todo 0`, so the TODO is a review aid, not a way to land untranslated copy.

### Lint and format

The repo lints with oxlint and formats with oxfmt. One config, `oxlint.config.mts`, covers every JS/TS file of both apps, tests included, with type-aware rules (TypeScript 7 through `oxlint-tsgolint`).

```bash
pnpm lint            # oxlint over the whole repo, through scripts/lint-ratchet.mjs
pnpm lint --update   # lower scripts/lint-baseline.json after fixing violations
pnpm format          # oxfmt, write
pnpm format:check    # oxfmt, check only (CI runs this)
```

Many rules still have old violations. Each rule with a backlog runs as a warning, and `scripts/lint-ratchet.mjs` holds it at the per-file counts in `scripts/lint-baseline.json`. For example, if `src/a.ts` has 3 `typescript/no-floating-promises` warnings in the baseline, a fourth fails `pnpm lint` and the output lists every occurrence in that file. Fixing one and running `pnpm lint --update` lowers the count to 2. When a rule's last violation is gone it drops out of the baseline and becomes an error, with no config change.

Pre-commit runs oxfmt and oxlint on staged files, errors only, without type information and without `--fix`. Some oxlint fixers change types or behavior (`promise-function-async` adds `async`), so fixes stay an explicit `pnpm lint:fix` followed by `pnpm typecheck`.

CI runs `pnpm lint` in `Static checks` of `desktop-ci.yml` and `desktop-tauri-ci.yml`, and in `repo-lint.yml` for a pull request that touches only `apps/sync-server`, `apps/marketing-emails`, `apps/docs`, `apps/landing` or `tests`, or a root lint input. `scripts/repo-lint-ci.test.mjs` fails when a linted tree has no job that runs it. `repo-lint.yml` is not a required check.

Rust has its own gates: `cargo fmt` and `cargo clippy` in the Rust section above, and `node scripts/check-line-ceilings.mjs` for the 600-line ceiling of a Rust file.

### Coverage targets

The Electron app and the sync server enforce coverage floors, and the floors only move up. Keep new coverage feature-scoped and avoid catch-all test files.

- Electron app: configured in `apps/desktop/config/vitest.config.ts`, with the floor in `apps/desktop/config/coverage-thresholds.json`. Vitest and the CI "Coverage thresholds" job (`apps/desktop/scripts/check-coverage-thresholds.mjs`) both read that file, so raise the numbers there.
- Sync server: configured in `apps/sync-server/vitest.config.ts`. The floor is 90% for statements, branches, functions and lines. Run it with `pnpm --filter @memry/sync-server exec vitest run --coverage --coverage.reporter=json-summary --coverage.reporter=text-summary`.
- Sync harness: `tests/sync-harness` uses the same Vitest major as the sync server, so encrypted sync E2E helpers behave as they do in Worker tests. `pnpm test:sync-harness` also builds the Rust core device (`crates/memry-cli`), so it needs the Rust toolchain pinned by the root `rust-toolchain.toml`. Without cargo, the core zero-loss scenario skips locally with a warning. In CI, a missing toolchain fails the run.
- The Tauri renderer tests and the Rust crates have no coverage floor.

Include the coverage command output in a PR that raises or defends a threshold.
