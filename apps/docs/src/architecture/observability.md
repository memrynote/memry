# Observability & Telemetry

Local logs for debugging plus a switchable, content-free telemetry stream for product metrics,
launch diagnostics, and sanitized errors.

## Logging

The desktop app has one log file, `main.log`, and both halves of the app write to it.

- **Rust code** logs with the `tracing` macros and names its area in a `scope` field:
  `tracing::warn!(scope = "Sync", "pull failed: {error}")`. `memry_desktop::logging::init`
  (`crates/memry-desktop-kernel/src/logging/mod.rs`) installs the one subscriber at startup, from
  `init_logging` in `apps/desktop/src-tauri/src/lib.rs`.
- **Renderer code** uses `createLogger(scope)` from `apps/desktop/src/renderer/src/lib/logger.ts`.
  Each record prints to the webview console and is also sent to the `log_write` command
  (`apps/desktop/src-tauri/src/commands/logging.rs`), which writes it into `main.log` as a
  `tracing` event with the same scope, `origin = "renderer"`, and structured `fields_json`
  (carrying `Error` metadata and object properties). The command caps the scope at 64 characters,
  the text and serialized fields at 4,000 characters, and maps `verbose` to `debug`. From there a
  renderer record takes the same path as a Rust one, including
  [log shipping](#error-diagnostic-logs-in-posthog).

How the file behaves:

- Every line reads `YYYY-MM-DD HH:MM:SS.mmm [level] [scope] text` in local time
  (`crates/memry-desktop-kernel/src/logging/format.rs`).
- The file rotates at 5 MiB into `main.1.log` (newest) through `main.4.log`, so five files are
  kept (`crates/memry-desktop-kernel/src/logging/rotate.rs`). The live file is closed before the
  rename, because Windows cannot rename an open file. If the rename still fails, the app keeps
  appending to the live file rather than dropping lines, and prints the error to stderr.
- A line identical to the one before it (same level, scope and text) is not written again. When a
  different line arrives, one `Previous line repeated N more times, the last at this time` line is
  written first, stamped with the last repeat's time (`crates/memry-desktop-kernel/src/logging/dedupe.rs`).
  One fault cannot fill the file and push the days before it out of the archives.
- Lines go through a background writer thread. The writer's guard is dropped at exit
  (`shutdown::flush_log`), so the lines still queued reach the disk.
- A panic is logged at `error` under the `Panic` scope with its backtrace, then the default panic
  hook runs. Release builds carry no symbol table (`strip = "symbols"`, `crates/Cargo.toml`), so
  their frames have no function names; the panic message still names the file and line.
- If `main.log` cannot be opened, logging goes to stderr and the first line says why.
- Debug builds write `debug` and up to the file and print `info` and up to stderr. Release builds
  write `info` (file) and print `warn` (stderr). `RUST_LOG` replaces the file level. The `rmcp`
  crate is always held at `info`, because its debug lines carry each Agent MCP call's tool
  arguments, which hold vault content.
- `MemryNote <version> starting (packaged)` (or `(dev)`) is the first line of each run. The launch
  bench scripts and the `vm-repro` skill find runs by it.
- Important launch, renderer and Rust errors are also sent as telemetry events when product
  telemetry is enabled.

### Choosing a Level

The redacted diagnostic log stream ships `warn` and `error` records continuously, plus `info`
breadcrumbs from an explicit allowlist of operational scopes (`BREADCRUMB_SCOPES` in
`crates/memry-desktop-kernel/src/telemetry/logship_breadcrumbs.rs`) only when an `error` occurs or
an incident report is built (see [Error & Diagnostic Logs in PostHog](#error-diagnostic-logs-in-posthog)).
Reserve `warn` and `error` for conditions someone can act on, and keep `info` logs outside the
operational allowlist local to `main.log`.

A `tracing` event's arguments are formatted only when a layer keeps the record, and the log ship
layer keeps every `warn` and `error` plus allowlisted operational `info` breadcrumbs. Keep those
lines to identifiers: log the row id and the changed field names, not whole records or vault
folder names.

### Log Locations

The app has one identity, the bundle identifier `com.memrynote.memry`
(`apps/desktop/src-tauri/tauri.conf.json`). Tauri derives both directories from it, and
`resolve_paths` in `apps/desktop/src-tauri/src/lib.rs` reads them with `app_log_dir()` and
`app_data_dir()`:

| Platform | Log file                                           |
| -------- | -------------------------------------------------- |
| macOS    | `~/Library/Logs/com.memrynote.memry/main.log`      |
| Windows  | `%LOCALAPPDATA%\com.memrynote.memry\logs\main.log` |
| Linux    | `$XDG_DATA_HOME/com.memrynote.memry/logs/main.log` |

On Linux, `$XDG_DATA_HOME` defaults to `~/.local/share`.

| Platform | App data directory                                  |
| -------- | --------------------------------------------------- |
| macOS    | `~/Library/Application Support/com.memrynote.memry` |
| Windows  | `%APPDATA%\com.memrynote.memry`                     |
| Linux    | `~/.local/share/com.memrynote.memry`                |

The app data directory holds the telemetry files named on this page (`telemetry.json`,
`session-marker.json`, the queue mirrors and `crash-dumps/`). Vault data stays in the vault:
`<vault>/.memry/core/data.db` and `<vault>/.memry/core/index.db`, both in WAL mode.

Two environment variables replace the defaults (`crates/memry-desktop-kernel/src/paths.rs`):
`MEMRY_APP_DATA_DIR` replaces the data directory and `MEMRY_TEST_LOG_DIR` replaces the log
directory. A dev profile (`MEMRY_DEVICE`) changes the identifier itself to
`com.memrynote.memry.<device>`, so its data and logs sit in their own directories.

<!-- legacy:start -->

Where installs of the earlier desktop app kept their logs and app identity, for reading older bug reports.

That app logged to `~/Library/Logs/memrynote/` on macOS,
`%USERPROFILE%/AppData/Roaming/memrynote/logs/` on Windows and `~/.config/memrynote/logs/` on
Linux, under the runtime app name `memrynote`. Its own older builds used the raw package name
`@memry/desktop` for those directories and for the profile
(`Application Support/@memry/desktop`), and moved them to `memrynote` on startup. A dev profile
(`MEMRY_DEVICE`) logged into a per-device `memrynote-<device>` directory. The current app does
not write to any of these paths.
<!-- legacy:end -->

### Launch Phase Timeline

`crates/memry-desktop-kernel/src/launch_timeline.rs` stamps each startup milestone's offset (ms) from
process start. When the main window is revealed, it logs them as **one** block, `launch timeline {`,
which `scripts/launch-bench.mjs` parses. Each phase is also sent as an
`app_launch_phase_completed` telemetry event. A phase stamped before the telemetry service starts
is sent as soon as it does (`apps/desktop/src-tauri/src/shell/services.rs`).

| Field                                   | Meaning                                                                     |
| --------------------------------------- | --------------------------------------------------------------------------- |
| `appReadyMs`                            | the `Guards` startup stage reached `app_ready`                              |
| `windowCreatedMs`                       | main window constructed                                                     |
| `vaultOpenStartMs` / `vaultOpenReadyMs` | vault restore started / finished (`shell/vault_boot.rs`)                    |
| `rendererLoadedMs`                      | the page finished loading                                                   |
| `readyToShowMs`                         | the renderer reported its first painted frame                               |
| `shownMs`                               | window actually revealed                                                    |
| `reason`                                | `shown` (first paint) or `fallback` (the 10 s timer)                        |
| `fallback`                              | `true` only for the reason `fallback-timeout`, which the reveal never sends |
| `vaultOpenPending`                      | vault open was still running at reveal, the prime suspect                   |

Tauri has no `ready-to-show` event. The renderer calls `shell_first_paint` from the first
animation frame after React mounted, and a 10 s timer reveals the window anyway so a page that
never paints cannot leave it invisible (`apps/desktop/src-tauri/src/windows/reveal.rs`).
A phase can repeat, for example when a macOS dock reopen re-creates the window; the first mark
wins.

**Known limitation:** the reveal passes `fallback` as its reason, while the timeline sets
`fallback: true` only for `fallback-timeout`. A fallback reveal therefore reads `fallback: false`.
Read `reason` instead. A fallback reveal still logs at `warn`, because it happens 10 s in.

The block is logged at `warn` when `shownMs` is 5 s or more (`SLOW_LAUNCH_MS`), because only
`warn` and `error` records reach the diagnostic log stream, and at `info` otherwise, so healthy
launches stay local.

### Main-Thread Stalls and Renderer Hangs

The timeline only reports at reveal, so a launch that blocks the main thread never writes it.
`apps/desktop/src-tauri/src/guards/stall.rs` asks the main thread to acknowledge a tick
every second. A separate watchdog thread, which a blocked main thread cannot stop, checks how old
the last acknowledgement is (`crates/memry-desktop-kernel/src/shell/stall.rs`). An acknowledgement 3 s
old or more means the main thread has been blocked about two seconds past its tick. The watchdog
then logs `main thread stalled durationMs=<n> phase=<phase> count=<n>` at `warn` under the
`MainThreadStall` scope. `phase` is the latest launch phase reached, or `startup` before the
first one. At most 20 stalls are reported per run. Ticks between a system suspend and resume
never report, so sleep is not a stall.

`phase` stays on the last launch phase for the rest of the run, so it cannot tell a stall during
editing from one at launch.

Tauri has no `unresponsive` event for a webview. The main window's page invokes a heartbeat every
2 s, and the shell counts misses (`crates/memry-desktop-kernel/src/shell/heartbeat.rs`). After three
missed beats it logs `main window renderer unresponsive` at `warn`, and when beats resume it logs
`main window renderer responsive again`. Together with the stall line, the two say whether a
frozen window was the main thread or the renderer.

### Post-Reveal Startup Queue

`apps/desktop/src-tauri/src/post_reveal.rs` holds startup work the first frame does not
depend on, so it cannot sit between window creation and the reveal and inflate `shownMs`. Register
with `once_window_shown(name, task)`. The reveal arms the drain, which runs one second later
(`POST_REVEAL_DELAY_MS`). The delay is deliberate: the first paint means the page can draw, not
that it has finished booting, and its own command round trips keep the app busy for a few hundred
milliseconds more.

`name` is the at-most-once key: a name that started never runs again, and registering a queued
name again replaces its task. Work registered after the drain runs at once. A task that panics is
logged under the `Startup` scope and never stops the others. If the app begins quitting inside the
delay, the queue is left undrained for good, so a deferred task cannot restart a service the
shutdown sequence has already stopped.

The updater does not use the queue. The reveal starts it directly (`crate::updater::on_window_shown`
in `windows/reveal.rs`).

## Telemetry

Telemetry is enabled by default in production builds and off by default in development builds.
Users can turn it off via [Settings → General → Privacy](/user-guide/settings#general).

The build channel is the environment the build was compiled for (`development`, `staging` or
`production`, `crates/memry-desktop-kernel/src/config.rs`). A non-production build can be switched with
`MEMRY_ENV` at launch; a production build ignores it. A telemetry choice the user has already
saved always wins over the channel default (`RuntimeConfig::telemetry_enabled`), and
`MEMRY_TELEMETRY_ENABLED=false` turns telemetry off for a run. Unreadable or malformed preferences fail closed. Repair preserves the damaged input and stores both product telemetry and automatic diagnostics as disabled. Initializing an installation ID or version is not consent.

The iOS app reports through the same `/telemetry/batch` endpoint with `platform: 'ios'`. The
sync-server labels those events `$lib = memry-ios` (desktop is `memry-desktop`), so PostHog can
split or filter by app while a signed-in user's desktop and iPhone resolve to one person. The
server must accept `ios` before an iOS build sends it: a server on older contracts rejects the
whole batch with a 400.

On iOS (`apps/ios/Memry/Core/Telemetry/`), the shell builds and queues the batch on disk and the
Rust core sends it (`AuthSession.sendTelemetry`), so the access token never leaves the core. Only
Release builds report by default; a Debug build opts in with the `--telemetry` launch argument,
and the unit-test host never reports. The user's switch is Settings → General → Share Anonymous
Usage Metrics. The batch's `appVersion` is the marketing version plus the build number
(`0.1.0+1017`), since every TestFlight build shares one marketing version, so a new build emits
`app_update_installed` with the previous value as `from_version`. Error- and fault-level `Log`
lines become `app_error_seen`, and MetricKit's crash
diagnostics become `app_crashed` on the next launch, coded by Mach exception and signal, then
the termination namespace and code when MetricKit gives one
(`EXC_CRASH:SIGKILL:FRONTBOARD:0x8badf00d`). A hang becomes `app_error_seen` with the code
`APP_HANG`. Both carry up to 24 frames of the crashed or hung thread as `binary+offset` in
`error.stack`, with no binary UUID, because the server's redaction replaces any UUID.

The same diagnostic also goes to the on-device diagnostic log, which in-app feedback attaches
when the user opts in: one `metrickit` summary line, then up to 64 `metrickit frame` lines of
binary name, binary UUID and offset (`apps/ios/Memry/Core/DiagnosticLog.swift`). Neither copy
holds MetricKit's own text, such as the termination reason or an exception message. Each
TestFlight run keeps the build's dSYMs as a workflow artifact, and `atos` turns a frame into a
symbol; `apps/ios/AGENTS.md` has the command.

### What Ships

Only enums and event metadata:

```ts
trackTelemetry('page_viewed', { surface: 'notes', action: 'viewed' })
```

Recognized surfaces (`TelemetrySurface` in `packages/contracts/telemetry-api`):

`app`, `home`, `onboarding`, `vault`, `notes`, `journal`, `tasks`, `inbox`, `calendar`, `search`,
`graph`, `settings`, `sync`, `ai`, `voice`, `updater`, `canvas`, `projects`, `tags`.

### What Never Ships

- Note content
- Note titles
- Identifiers (note IDs, task IDs, project IDs)
- Search queries
- Tag names
- User file paths and note filenames
- Raw (unredacted) exception messages — a desktop error message can embed a note title or content
- Scraped page metadata — the `<title>`, description or address of a URL the user clipped

Event names, surfaces and results are enums in the contract. Actions, sources and the other short
labels are strings held to the same safe-value shape as dimension values (below), so an address, a
path or an identifier can't sneak through. The one exception is error diagnostics, which
additionally ship a redacted **stack trace** of code locations and, optionally, a message — but
only after the client has run it through `redactText` (`packages/contracts/src/redact.ts`), never
the raw string — see [Error Reporting](#error-reporting).

#### The dimension allowlist

`dimensions` is the one free-form slot on an event, so its key namespace is **closed**.
`TELEMETRY_DIMENSION_KEYS` in `packages/contracts/src/telemetry-api.ts` lists every key allowed to
leave the device (including `migration_mode`, `migration_validation`, `launch_kind`, `crash_kind`,
`hang_kind`, `save_stage`, `recovery_state`, and `pairing_step`); `sanitizeTelemetryDimensions`
keeps up to four entries (`MAX_TELEMETRY_DIMENSIONS = 4`), drops any key not on the list, and drops
any value that fails the safe-value shape (no `@`, no `://`, no slash, ≤ 64 chars, not UUID-shaped).
The sync server also strips non-allowlisted dimension keys with a warning log before forwarding to
PostHog.

The shape check alone is not enough, which is why the allowlist exists: a scraped page title such
as `Divorce settlement calculator` passes every one of those rules. Only an enumerable key
namespace can tell a bounded enum from arbitrary user or page content.

Enforcement sits in `admit`, called by `Service::track`
(`crates/memry-desktop-kernel/src/telemetry/service.rs`), the single chokepoint every event crosses before
the durable queue and the network, whether it came from Rust code (`track_main_event`) or from the
renderer through the `telemetry_track` command. `admit` drops an event whose name is not in the
contract and runs `sanitize_dimensions` and `sanitize_failure`
(`crates/memry-desktop-kernel/src/telemetry/events.rs`, a port of the contract's sanitizers). A new call
site cannot opt out by skipping a helper. The renderer wrapper
(`apps/desktop/src/renderer/src/lib/telemetry.ts`) applies the contract's
`sanitizeTelemetryDimensions` too, so the UI drops rejected dimensions before the command call.

**Adding a key is the review gate.** If the value cannot be enumerated ahead of time, it does not
belong in a dimension — send a metric instead (a count, a duration, or a bucket label such as
`result_bucket`).

The allowlist is deliberately **not** part of `TelemetryDimensionsSchema`. Accept old clients' envelopes and strip unknown keys without logging the keys or values. Deploy the accepting server contract before clients emit new event names.

#### Failure detail on a failed request

An event that reports a failed HTTP request may also carry a `failure` object
(`TelemetryFailureDetailSchema`) with three bounded fields:

| Field        | Shape                                          | PostHog property |
| ------------ | ---------------------------------------------- | ---------------- |
| `httpStatus` | integer 100–599                                | `http_status`    |
| `serverCode` | the server's `SCREAMING_SNAKE` `error.code`    | `server_code`    |
| `retryable`  | boolean — was the failure classified retryable | `retryable`      |

This exists because `sync_error` used to ship one opaque `server_error` label covering 400, 403,
404, 409 and every 5xx alike (#1584): a permanent client-side contract bug and a transient edge 5xx
were the same row, so no chart separated them and no alert threshold could be set. The label is
unchanged — `error_code` still reads `server_error` — and these fields sit beside it, so
`error_code='server_error' AND http_status >= 500` now answers "is the backend down?" and
`retryable=false` answers "how many of these will never succeed?".

An absent `server_code` on a 5xx is itself the signal: the response never reached the Worker's
error handler, so it came from the edge and the backend has no record of it.

It is a field of its own rather than a dimension because every field here is bounded by
construction (a 3-digit range, an anchored enum-ish token, a boolean), so it can never become a
free-text channel, and it keeps `dimensions` free for workflow context such as `transport` or
`recovery_state`. `sanitizeTelemetryFailure` runs at the same chokepoint as the dimension allowlist
and drops any field that would fail validation — one bad field must never cost the whole batch.

The schema addition is optional and additive in both directions: an older desktop simply omits it,
and a sync-server on older contracts strips the unknown key rather than rejecting the batch, so
neither deploy order can 400 events from an already-shipped build.

On the desktop the fields are assembled in one place —
`sync_error_event` in `crates/memry-desktop-kernel/src/sync/telemetry.rs`, from the sync error's category,
response status and server code, so a new `sync_error` call site cannot forward the category and
forget the rest.

Because `warn`/`error` log records ship too (Path A, see [What Ships](#what-ships) and
[Error & Diagnostic Logs in PostHog](#error-diagnostic-logs-in-posthog)), the same rule applies to
log lines and error messages in content-handling code. For example, the web metadata extractor
(`crates/memry-web/src/web/extract/metadata/mod.rs`) logs a URL it cannot parse at `debug`,
below the ship floor.

## Tracking Pattern

All telemetry calls are fire-and-forget — never `await`:

```ts
void trackTelemetry('onboarding_completed', {
  surface: 'onboarding',
  action: 'completed',
  result: 'success'
})
```

The `void` makes the call non-blocking and unfailable from the UI's point of view.

### WebGL Availability

Every Sigma graph surface (`graph-page`, `graph-canvas`, `local-graph-panel`) probes
`hasWebGLSupport()` (`apps/desktop/src/renderer/src/lib/webgl-support.ts`) before mounting.
When the webview has no WebGL, the graph shows the "Graph isn't available on this device"
fallback, and the probe records one `app_log_recorded` `warn` per session
(`source: WebGLSupport`, `log_action: webgl_unavailable`) so affected installs can be counted in
PostHog. The fallback is an expected device condition, never an `app_error_seen` exception.

The GPU crash guard can cause this. After a launch saw the GPU process die, the next launch of the
same version renders in software (`crates/memry-desktop-kernel/src/shell/gpu_guard.rs`, marker
`gpu-crash-guard.json`). `apps/desktop/src-tauri/src/guards/gpu.rs` applies it before any
webview exists: WebView2 browser arguments on Windows, the WebKitGTK compositing and DMA-BUF
switches on Linux. macOS has no switch, so the guard never disables acceleration there. There is
no software WebGL fallback.

Graph renderers set Sigma's `allowInvalidContainer`, so a render Sigma schedules itself into a
detached 0px container during teardown does not throw `Sigma: Container has no width`;
`useRepaintSigmaWhenContainerRegainsWidth` repaints once when the container gets its width back.
The renderer also ignores the benign `ResizeObserver loop completed with undelivered
notifications` window error (exact message only,
`apps/desktop/src/renderer/src/lib/telemetry-diagnostics.ts`).

### Events Before the Runtime Exists

The telemetry service starts in the `Telemetry` startup stage (`start_telemetry` in
`apps/desktop/src-tauri/src/shell/services.rs`), after the `Logging`, `Guards`, `Migration`
and `Menu` stages (`apps/desktop/src-tauri/src/startup.rs`). Two kinds of early facts still reach it:

- Launch phases stamped before the service existed are kept by the process-wide timeline and sent
  as `app_launch_phase_completed` once the service starts.
- The Windows WebView2 runtime check runs in `main`, before the Tauri runtime and logging exist
  (`apps/desktop/src-tauri/src/updater/webview2.rs`). A launch that ends there, with no
  runtime and no window, cannot start the service. `Service::queue_for_next_launch`
  (`crates/memry-desktop-kernel/src/telemetry/service.rs`) appends its event to the queue mirror, and the
  next launch restores and sends it.

A `warn` or `error` line logged before the service starts is written to `main.log` but not shipped:
the log ship layer is installed with logging and keeps nothing until `logship::install` gives it a
destination (`crates/memry-desktop-kernel/src/telemetry/logship.rs`).

### Shutdown Drain

`flush-telemetry` is the last step of the quit sequence
(`apps/desktop/src-tauri/src/shutdown/steps.rs`). It sends one event batch (at most 50
events) and one log batch concurrently via `tokio::join!`, all under `TELEMETRY_FLUSH` (1 s,
clamped to what is left of the shared budget), with optional cached bearer token lookup capped at
200 ms so keychain reads never consume the shutdown budget. If the cap expires, it logs
`telemetry flush cut short; queued events ship next launch`. Both queues persist to disk, so events
past the first batch, or cut off by the cap, ship on the next launch.

Durable steps come first: `flush-activity-log` runs right after `flush-writebacks`, and
`stop-sync-runtime` bounds its final snapshot push (`FINAL_SNAPSHOT_PUSH`, 2 s) so `close-vault`
always keeps at least 2 s of the shared budget (`CLOSE_VAULT_RESERVE`). See
[Shutdown Budget](#shutdown-budget).

## Event Categories

| Category        | Events                                                                                                                                                                                                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surface views   | `page_viewed` — one per active-tab change; carries the tab type as `objectType`                                                                                                                                                                                                                                                               |
| App lifecycle   | `app_started`, `app_backgrounded`, `app_active_heartbeat`, `app_update_installed`, `deep_link_opened` (coarse target only — `open`, `billing_start`, `billing_complete`, `billing`, `oauth`, `pair`, `unknown`; never the URL)                                                                                                                |
| Onboarding      | `onboarding_started`, `onboarding_completed`                                                                                                                                                                                                                                                                                                  |
| Vault           | `vault_created`, `vault_opened`                                                                                                                                                                                                                                                                                                               |
| Notes           | `note_created`, `note_opened`, `note_updated`, `note_deleted`, `note_imported`, `note_exported`, `note_save_outcome`, `note_save_failed`, `note_save_recovered` (`save_stage`, `recovery_state`)                                                                                                                                              |
| Journal         | `journal_opened`, `journal_updated`                                                                                                                                                                                                                                                                                                           |
| Tasks           | `task_created`, `task_completed`, `task_reopened`, `task_updated`, `task_deleted`                                                                                                                                                                                                                                                             |
| Projects        | `project_created`, `project_opened`, `project_updated`, `project_archived`, `project_deleted`, `project_item_linked`                                                                                                                                                                                                                          |
| Tags            | `tag_created`, `tag_renamed`, `tag_deleted`, `tag_merged`, `tag_category_created`                                                                                                                                                                                                                                                             |
| Canvas          | `canvas_created`, `canvas_opened`, `canvas_deleted`, `canvas_card_added`, plus the rollout counters `canvas_sync_conflict_copy`, `canvas_too_large`, `canvas_asset_uploaded`, `canvas_asset_dedup_hit`, `canvas_asset_gc_reaped`                                                                                                              |
| Inbox           | `inbox_captured`, `inbox_filed`, `inbox_archived`, `inbox_snoozed`                                                                                                                                                                                                                                                                            |
| Calendar        | `calendar_event_created`, `calendar_event_updated`, `calendar_event_deleted`, `calendar_google_connected`, `calendar_google_disconnected`, `calendar_google_sync_completed`                                                                                                                                                                   |
| Reminders       | `reminder_created` (`source` = `preset` or `custom`; preset id in the `value` dimension), `reminder_deleted` — emitted by the reminder picker, so `surface` is the page it was opened from                                                                                                                                                    |
| Import          | `import_completed`; Readwise sends `readwise_connected`, `readwise_sync_completed`, `readwise_disconnected` (counts, durations, error codes; never a title, highlight, URL, or token)                                                                                                                                                         |
| Home            | `home_board_customized`                                                                                                                                                                                                                                                                                                                       |
| Search          | `command_palette_opened`, `search_opened` (first nonempty query), `search_performed`, `search_result_opened` (intent or confirmed note visit)                                                                                                                                                                                                 |
| Command palette | `command_palette_opened` with `surface` = `app` and `objectType` = `commands` when Cmd+P opens the commands palette; no event for which command ran                                                                                                                                                                                           |
| Graph           | `graph_opened` — on graph page mount                                                                                                                                                                                                                                                                                                          |
| Voice           | `voice_recording_completed` (duration + bytes), `transcription_completed` (success/failure + processing duration)                                                                                                                                                                                                                             |
| Lens (iOS)      | `lens_scan_completed` (`source` = capture source, `objectType` = destination kind, `format` dimension = output mode, page count + duration metrics), `lens_ocr_completed` (`source` = `lens_pages`, page-count bucket in `result_bucket`)                                                                                                     |
| Settings        | `setting_changed` — surface only, never the value, except sync pause and resume (see [Sync runs](#sync-runs))                                                                                                                                                                                                                                 |
| Agent chat      | `agent_chat_started`, `agent_chat_message_sent`, `ai_action_completed` (turn result + duration)                                                                                                                                                                                                                                               |
| Sync health     | `sync_enabled`, `sync_run_completed` (`sync_queue_age_ms`), `sync_error` (counts/status only, plus the [failure detail](#failure-detail-on-a-failed-request)), `device_pairing_started`, `device_pairing_completed`, `device_pairing_failed` (`pairing_step`)                                                                                 |
| Auth            | `signin_started`, `signin_succeeded`                                                                                                                                                                                                                                                                                                          |
| Migration       | `migration_started`, `migration_completed`, `migration_failed` — carries `migration_mode` (`first`, `retry`, `sign_in_retry`, `deferred_open`, `deferred_move`), `migration_validation` (`clean`, `partial`, `kept_vaults`, `dropped_rows`, `sign_in_again`), duration, vault/deferred counts, and failing check as `errorCode`; never a path |
| Diagnostics     | `app_log_recorded`, `app_error_seen`, `app_launch_phase_completed`, `app_crashed` (`crash_kind`), `app_hang_detected` (`hang_kind`), `app_memory_sampled` (`memory_rss_mb`) (see [Crash & Unclean-Shutdown Detection](#crash-unclean-shutdown-detection))                                                                                     |

### Onboarding

Two screens send `onboarding_started`, with different meanings:

- The first-run wizard (`components/onboarding-wizard/apply-onboarding.ts`) sends it with
  `action` = `wizard` only when a new user finishes with usage metrics on: once, after the metrics
  choice is stored, right before `onboarding_completed`. It counts new users who finished with
  metrics on, not wizard starts. A returning user who signs in sends no `onboarding_started` from
  the wizard.
- The vault picker (`components/vault-onboarding.tsx`) sends it with `action` = `started` when it
  mounts.

Filter on `action` to keep the two apart.

### Sync runs

Tauri reports `sync_run_completed` for sync passes. Count only `result=success` as recovery after an earlier error. Sample queue age only when present. A missing run is not a successful sync. Historical builds without the event cannot supply a latency baseline.

A sync pass that fails sends `sync_error` (`sync_error_event` in
`crates/memry-desktop-kernel/src/sync/telemetry.rs`, called from
`crates/memry-desktop-kernel/src/sync/run_loop_pass.rs`):

| Field       | Value                                                                        |
| ----------- | ---------------------------------------------------------------------------- |
| `action`    | `full_failed`                                                                |
| `source`    | `full`                                                                       |
| `result`    | `failed`                                                                     |
| `errorCode` | the error category                                                           |
| dimension   | `transport: record`                                                          |
| `failure`   | HTTP status, server code and retryable verdict, when a response carried them |
| `error`     | the message after the service's salted redaction, cut to 512 characters      |

A failure only the WebSocket saw sends `sync_error` with `source` = `ws` and the failure as both
`action` and `errorCode`: `device_revoked`, `certificate_pin_failed` or `ws_version_rejected`
(`ws_error_event`).

Pausing and resuming sync reuse `setting_changed`, because a new event name would fail the whole
batch on an older server. The event carries `action` `paused` or `resumed`,
`dimensions.setting` `sync_paused`, and a `source` naming what asked: `popover`, `settings` or
`command_palette` (`SyncControlSurface` in `crates/memry-desktop-kernel/src/sync/ops.rs`). It fires only
when the flag changes.

## Crash & Unclean-Shutdown Detection

A hard crash (a Rust abort, an OOM kill, a force quit) ends the process before any handler runs,
so the crash itself would never ship: the classic "it crashed and there are no logs" report. Two
mechanisms fix that: a marker file that notices the crash, and a durable queue that keeps the
resulting event alive long enough to send.

The marker (`crates/memry-desktop-kernel/src/telemetry/crash.rs`, wired in
`apps/desktop/src-tauri/src/shell/services.rs`):

- `session-marker.json` is written into the app data directory at startup with `sessionId`,
  `startedAt`, `lastAliveAt` and `appVersion`, then refreshed every 60 s while the app is alive.
- A clean quit removes it once the shutdown sequence completes.
- A marker still present at the **next** launch means the previous session died uncleanly, and
  that launch sends `app_crashed` on its behalf. Detection runs before the new session writes its
  own marker.
- Each shutdown step is stamped into the marker as `shutdownStep` before it runs
  (`mark_shutdown_step`). The alive tick rereads the marker and keeps that stamp when it rewrites
  `lastAliveAt`. A process killed mid-shutdown therefore reports the step it died in instead of
  `step=unknown`.

The marker's _presence_ is the signal; its contents only enrich the event. An unparseable marker
still reports the crash, just without the observed-uptime metric (`metrics.durationMs`, derived
from `lastAliveAt − startedAt`). The previous session's app version ships as a `prior_app_version`
dimension.

`errorCode` separates the failure modes:

| `errorCode`               | Meaning                                                              |
| ------------------------- | -------------------------------------------------------------------- |
| `UNCLEAN_SHUTDOWN`        | no shutdown was attempted — hard crash, OOM kill, force quit         |
| `SHUTDOWN_TIMEOUT_<STEP>` | shutdown ran but its budget expired while `<STEP>` was still running |
| `SHUTDOWN_TIMEOUT`        | same, but the marker carries no step (written by an older build)     |
| `SHUTDOWN_CLEANUP_FAILED` | the cleanup chain failed                                             |

The last three are stamped by `mark_shutdown_failure` immediately before the forced exit: the log
line for that failure may never reach the disk, but the marker survives to the next launch. Only
the process that wrote a marker removes it. A marker write failure is logged at `warn` and never
fails the launch; a read-only disk only loses detection.

The overrunning step stays in `errorCode` for compatibility. Use `crash_kind` to separate a confirmed dump from a marker-only unclean exit or shutdown failure. The step name is
upper-cased with `-` turned into `_` (`close-vault` becomes `SHUTDOWN_TIMEOUT_CLOSE_VAULT`). The
`SHUTDOWN_TIMEOUT` prefix is kept so a query written against the old code still matches.

`app_crashed` also carries an assembled **message**:
`Unclean shutdown [failure=…] [step=…] [prior_version=…] [uptime_ms=…] [marker=parsed|unreadable]`.
Without it the Error Tracking issue was titled `UNCLEAN_SHUTDOWN` and held nothing else. The
marker is a file on disk, so a string field is used only when it is a token of 1 to 40 letters,
digits, `.`, `_` or `-` that starts with a letter or digit; anything else becomes `unknown` or
`none`, because a character-substituted path still leaks its structure. The message is capped at
512 characters. That cap is not cosmetic: an over-length message fails
`TelemetryErrorDetailSchema` at the sync-server, which rejects the **whole batch** with a 400, and
the desktop client treats a 4xx as permanent, so one corrupt marker field would discard a whole
batch of unrelated events.

### Shutdown Budget

A quit runs as an ordered list of named steps under **one shared deadline**
(`crates/memry-desktop-kernel/src/shell/shutdown/mod.rs`). `RunEvent::ExitRequested`, Cmd+Q and the other
macOS quit paths (`apps/desktop/src-tauri/src/shutdown/mac_quit.rs`), and SIGINT/SIGTERM
(`shutdown/signals.rs`) all start the same sequence (`apps/desktop/src-tauri/src/shutdown/mod.rs`).

| Constant             | Value     | Role                                                         |
| -------------------- | --------- | ------------------------------------------------------------ |
| `BUDGET`             | 8,000 ms  | the whole graceful chain                                     |
| `SESSION_END_BUDGET` | 4,000 ms  | the chain during a Windows session end (log out, shut down)  |
| `LAST_CHANCE`        | 1,500 ms  | durability work granted after the budget is gone             |
| `HARD_BACKSTOP`      | 10,000 ms | timer outside the sequence; the process always exits by then |

The steps run in this order (`STEP_ORDER`): `flush-windows`, `flush-writebacks`,
`flush-activity-log`, `close-snapshots`, `stop-schedulers`, `stop-capture-server`,
`stop-chat-server`, `stop-utility-processes`, `stop-sync-runtime`, `close-vault`,
`flush-telemetry`. The names are a contract: each becomes the crash-marker token and the
`SHUTDOWN_TIMEOUT_<STEP>` code. Each owner registers its own step; a step gets a deadline whose
`cap()` clamps its own wait to what is left of the shared budget, so no set of waits can
collectively overrun it. Several steps have their own ceiling inside that: the write-back flush
takes at most half of what is left (2 s at most), the final snapshot push at most 2 s while leaving
2 s for `close-vault`, and `close-vault` keeps 1 s for the database close behind its projection
drain.

Two rules keep a slow quit from becoming a lossy one:

- **Order by durability.** The window flush and the write-back flush run first, so a wedged
  teardown step behind them makes a quit slow rather than losing edits.
- **Never force-exit with pending writes.** When the budget expires, the step that overran is
  stamped into the marker, then `flush-activity-log`, `flush-writebacks` and, when the sequence
  had not reached it yet, `close-vault` run inside the last-chance window before the forced exit
  (`LAST_CHANCE_STEPS`). `close-vault` matters because the vault databases
  (`<vault>/.memry/core/data.db` and `<vault>/.memry/core/index.db`) run `synchronous = NORMAL` in WAL mode
  (`crates/memry-core/src/storage/pragmas.rs`), which defers durability to the checkpoint that a
  close performs.

A quit where nothing is wedged still completes in milliseconds; these ceilings are only reached
when a teardown step is genuinely stuck.

### Durable Queues

The marker only detects the crash: `app_crashed` still has to survive long enough to be sent, and
both telemetry queues flush every 30 s. A second hard crash inside that window would otherwise
take the crash report with it, so both queues mirror to the app data directory
(`crates/memry-desktop-kernel/src/telemetry/journal.rs`, `ship_queue.rs`):

| Queue                                   | Mirror                       | Carries                                     |
| --------------------------------------- | ---------------------------- | ------------------------------------------- |
| Event queue (`telemetry/service.rs`)    | `telemetry-event-queue.json` | `app_crashed`, `app_error_seen`, all events |
| Log-ship queue (`telemetry/logship.rs`) | `telemetry-log-queue.json`   | Path A redacted `warn`/`error` log lines    |

Every enqueue reaches the mirror before it returns, and the mirror is rewritten after a flush, so
what is on disk is what the server has not yet accepted. The next launch restores it and drains
it; a drained batch is removed from the mirror, so nothing is sent twice.

Rules the mirror follows:

- **Format** is a journal: a `{"version":2}` header line followed by one JSON item per line. An
  enqueue appends its own line rather than re-serialising the queue. The file is rewritten
  (compacted) on drains and once the journal passes 1,000 lines, so it stays bounded.
- **Format changes cannot wedge startup.** The older `{"version":1,"items":[…]}` format is still
  read. A file whose version this build does not recognise is discarded rather than parsed.
- **Corruption is expected.** The mirror is most likely to be truncated by exactly the crash it was
  written to survive, so an unreadable file is logged under `TelemetryQueueStore`, deleted, and
  treated as empty.
- **Write failures are non-fatal.** A read-only or full disk costs durability, never logging or
  shutdown; the failure is logged.
- **The limit applies to the restored set too** (`QUEUE_LIMIT`, 500 items), so a mirror written by
  a build with a larger limit cannot resurrect an unbounded queue.
- **Opting out deletes the mirror.** Turning telemetry off clears the file, not just the in-memory
  queue, and a launch that starts with telemetry disabled deletes the mirror instead of restoring
  it.

New journal entries retain capture context, including session and version. A flush stops at the next context boundary. Legacy entries and events queued before the service exists have no such context and use the sending launch. A response lost after ingestion can cause a retry; deduplicate by event UUID, not timestamp.

### Native Crash Dumps

A native crash, such as a segfault in a native library, kills the process before Rust can log it.
`apps/desktop/src-tauri/src/guards/crash_dump.rs` attaches an in-process crash handler at
boot. The handler asks an out-of-process monitor, the same binary started with `--crash-monitor`,
to write the minidump, because the crashed process cannot be trusted to write its own memory to
disk. Dumps go to `crash-dumps/` in the app data directory
(`crates/memry-desktop-kernel/src/shell/crash_dumps.rs`). A dump is written as `<uuid>.dmp.part` and
renamed to `.dmp` once complete. Startup keeps the newest 20 dumps, deletes dumps older than 30
days, and deletes partial dumps older than an hour.

**Dumps never upload on their own.** A minidump is raw process memory: PostHog does not ingest
minidumps, and there is no way to redact one, so uploading would break the redaction model every
other telemetry path is built around. Only a diagnostic bundle the user submits on purpose reads
them.

## PostHog Event Capture

PostHog is the sole telemetry store (`POSTHOG_HOST`, `https://us.i.posthog.com` by default). The
sync server transforms each accepted desktop event into a PostHog event
(`services/posthog-transform.ts`) and posts it to the PostHog capture API's `/batch/` endpoint
(`services/posthog.ts`, `capturePostHogEvents`). Event names are preserved from the closed event
contract, with one rename: `page_viewed` → `$pageview`, which unlocks PostHog's native
path-analysis and web-analytics views. Each forwarded event carries top-level `uuid` (`event.id` on
product events; deterministic UUIDv5 derived from `event.id` on `$exception`) for PostHog
deduplication across retries. Batch metadata (`platform`, `arch`, `locale`, `app_version`,
`build_channel`, `auth_state`, `sync_state`, `timezone_offset_minutes`, and optional `runtime`:
`'electron'` or `'tauri'`) becomes person properties (`$set`); allowlisted `dimensions` are
flattened onto event properties first, then overwritten by server-derived keys (`surface`, `action`,
`environment`, `install_hash`, `runtime`, `client_queue_depth`, `ingest_delay_ms`, `session_id`,
`$session_id`, `$lib`, `$lib_version`) so a client can never spoof a trusted key by naming a
dimension after it. `install_hash` is always the HMAC of `installId` even when a signed-in batch
resolves `distinct_id` to `accountHash`, so release-health queries can count distinct installations
accurately without collapsing multi-device accounts. `$session_id` carries the same per-launch UUID
as `session_id`: PostHog's session-scoped metrics and Error Tracking's `sessions` count read only
`$session_id`, so without it every desktop event was session-less and all desktop traffic collapsed
into a single session. `$lib` is `memry-desktop` (`$lib_version` is the app version), which is what
Error Tracking's `library` filter matches on. Server-side business and error events
(`services/analytics.ts`) post to the same capture API, tagged `surface: 'server'`, so one PostHog
project holds every event from both desktop and server.

The desktop iPhone beta invite (`POST /ios-beta/join`, `routes/ios-beta.ts`) adds one more
server-side event, `ios_beta_joined`, with `source` (`launch_prompt`, `settings`, `help_menu`),
`app_version`, `platform`, and the person property `ios_beta_joined: true`. It lands on the same
distinct id as the install's other events (`resolveDistinctId`), and only when the desktop sent its
install id, which it does only while telemetry is on. The email never reaches PostHog. It goes to App
Store Connect (the TestFlight invite) and to the Resend iOS beta segment, where the contact carries
`signup_source: desktop` and `install_hash` (the same HMAC). An email can be traced to its PostHog
person through Resend, never the other way. Landing `/ios-beta` signups carry neither property, so
`signup_source` separates desktop signups from web ones.

Every new account joins the same segment. When `getOrCreateUserByEmail` reports `isNewUser` on any
of the three sign-in routes (`/auth/otp/verify`, `/auth/oauth/google/callback`,
`/auth/oauth/google/native`), `routes/auth.ts` schedules `addSignupToIosBetaSegment`
(`services/ios-beta.ts`) with `waitUntil`. It runs only when `ENVIRONMENT` is `production`, so staging
and local accounts stay off the list, and a Resend failure is logged without failing the sign-in.
These contacts carry no properties. Existing accounts signing in again are not added, and deleting
an account does not remove its contact.

Errors additionally become `$exception` events for PostHog Error Tracking (`exceptionEvent` in
`services/posthog-transform.ts`), fingerprinted on our own `errorCode` when one is present so
grouping follows the app's own error taxonomy rather than PostHog's pattern-hash default. They
carry `$session_id`, `$lib` and `$lib_version` too, so an issue reports a real session count and is
reachable through the `library` filter.

**Generic constructor names do not group.** `toErrorCode` falls back to the error's constructor
name, so every bare `new Error('...')` reports `errorCode: 'Error'`. Pinning the fingerprint to
that merged roughly thirty unrelated production failures — offline network errors, a Squirrel
read-only-volume update failure, a database `PRAGMA quick_check` failure, missing agent API keys —
into one issue titled after whichever stack the first sample happened to carry (#2134). The
transform therefore omits `$exception_fingerprint` for the built-in constructor names plus the
`UnknownError` / `StringError` fallbacks (`NON_DISCRIMINATING_ERROR_CODES`), handing those back to
PostHog's pattern hash so they split into real issues. A generic name still rides along as
`$exception_list[0].type`; only the grouping key changes. Give a failure a typed code if you want
it grouped as its own issue.

Three server-side guards keep this stream from flooding the PostHog quota:

- **Warn-level log lines never reach Error Tracking.** The desktop demotes expected failures to
  warn-level `app_log_recorded` lines precisely so they stay out of Error Tracking (#1587);
  `exceptionEvent` promotes an `app_log_recorded` event only when its `action` is `error`.
  Warn-level lines stay fully queryable as events and log records.
- **Legacy drop-tripwire noise is dropped at ingestion.** Desktop versions before 2026.821 ship
  the `local_mutation_dropped` tripwire once per polled row with no throttle or eligibility gate
  (#1579) — at peak 45% of the project's entire event volume, triple-billed as product event,
  `$exception` and log line. `isLegacyMutationDropNoise` drops those events before all three
  sinks; fixed clients still forward their throttled diagnostic trickle.
- **Per-install hourly exception budget.** `claimExceptionBudget`
  (`services/exception-budget.ts`) caps `$exception` forwards at 60 per install per hour, reusing
  the `rate_limits` table. Only the `$exception` stream is trimmed — the product events and log
  lines for the same failures still forward, so a capped install stays diagnosable. The claim
  fails open on D1 errors: a flaky database costs extra PostHog events, never a swallowed crash
  report.

#### Stack frames

Error Tracking renders code locations **only** from `$exception_list[].stacktrace` — it never
parses the exception's `value`. The desktop sends its stack as redacted text (that is the shape
the client-side frame filter and redaction produce), so `parseStackFrames` in
`services/posthog-transform.ts` turns each `at fn (file:line:col)` line back into a raw frame:

```json
"stacktrace": { "type": "raw", "frames": [
  { "platform": "custom", "lang": "javascript", "function": "push",
    "filename": "~/app/sync.ts", "lineno": 12, "colno": 5,
    "resolved": true, "in_app": true }
] }
```

Four rules that are load-bearing:

- **Reversed.** PostHog treats the **last** frame as the throw site; a JS stack string is
  innermost-first. The cap of 50 frames is applied _before_ reversing, so a deep stack loses its
  outermost callers rather than the frame that actually failed.
- **`platform: 'custom'`.** Claiming `web:javascript` enters PostHog's symbolification path, which
  needs uploaded source maps and a per-frame chunk id. We ship neither, so it would resolve to
  nothing; `custom` frames render verbatim.
- **`in_app: false`** for `node:*`, `internal/*`, `node_modules` and built-in runtime (`js2c`) frames. The
  UI hides non-in-app frames by default, falling back to showing all of them when an exception has
  none — so a fully-vendor stack is never blank.
- **Omitted, not empty.** An exception with no parsable frame carries no `stacktrace` key at all.
  `frames: []` would claim we resolved a stack and found nothing; utility-process crashes and
  log-derived errors genuinely have none.

`value` holds the redacted message alone — it is the issue title, and the stack belongs in frames.
A React component stack is promoted to frames when there is no JS stack, and always ships intact as
`$exception_component_stack`.

When there is no message the transform falls back to the error code, which makes the issue title
identical to the code and tells an engineer nothing new. That fallback sets
**`exception_message_missing: true`** on the event, so a message-less reporting site is countable
on a dashboard instead of looking healthy:

```sql
SELECT properties.$exception_fingerprint AS fp, count() c, uniq(distinct_id) u
FROM events
WHERE event = '$exception' AND properties.exception_message_missing
  AND timestamp > now() - INTERVAL 7 DAY
GROUP BY fp ORDER BY u DESC
```

Errors that carry no JS stack by construction — `child-process-gone` for a crashed utility worker,
where the process that died is not the one reporting — instead carry a synthesized message naming
the worker, reason and exit status, so their issue page is not blank.

This transform is entirely server-side: it applies to batches from already-installed desktop
versions as soon as the sync-server deploys.

No raw identifiers are stored: the install ID is HMAC-hashed server-side (`TELEMETRY_HMAC_KEY`,
`hashTelemetryId`) and used as the PostHog `distinct_id`; server-side `user_id`/`device_id`/
`vault_id` are hashed the same way before they ride along as event properties.

### Account identity

A client may attach its access token to `/telemetry/batch`, `/telemetry/logs`, and
`/diagnostics/report` as an **optional** bearer. The iOS core attaches it to its batches
(`crates/memry-core/src/api/telemetry.rs`), and the desktop app attaches it via
`AccountBearerProvider` (`apps/desktop/src-tauri/src/shell/services.rs`, wired onto
`Service`, `LogShip`, and `diagnostics_send_report`) with a bounded lookup timeout (2 s normally,
200 ms during shutdown) that degrades silently to anonymous delivery on timeout or sign-out. None
of the three routes run the auth middleware: `resolveTelemetryAccount` /
`resolveTelemetryAccountHash` verifies the JWT if one is present and returns `undefined` for a
missing, malformed or expired token, so telemetry is never rejected for auth reasons — that batch
simply reports anonymously against its install hash.

The resolved account id is **HMAC-hashed before it can become a `distinct_id`**, exactly like the
install ID. `TransformContext` names the field `accountHash`, and `resolveDistinctId` shape-checks
it against `hashTelemetryId`'s output (64 lowercase hex chars); anything else — most plausibly a
raw account id — degrades to the install hash rather than reaching PostHog. This is deliberately
strict: a PostHog `$identify` merge is permanent and cannot be undone or re-keyed, so a raw
account id that reached a person profile could not be removed afterwards.

When a batch resolves to an account, a `$identify` event aliases the anonymous install person onto
the account person. It fires **once per app session**, guarded by the `telemetry_identify_sessions`
D1 table (`claimIdentifySession`, migration `0003`, swept by the cron cleanup after 24h). Without
the guard, a client's ~30s flush cadence would emit one identified event per batch. The guard
fails open: a D1 error emits `$identify` anyway (idempotent in PostHog) rather than leaving the
install unlinked.

Diagnostic reports resolve identity through the same `resolveDistinctId` path as events and logs,
so a report lands on the same person profile as the events around it.

### Usage segmentation

Two dimensions exist so "how many people use MemryNote" can be split without identifying anyone.

`auth_state` (`anonymous` | `signed_in` | `signed_out`) comes straight from the batch and is
written as **both** an event property and a person property. The event property is the one to
break down on: a person property holds the latest value, which answers "is this install signed in
now" rather than "had yesterday's active users ever signed up".

`plan` and `plan_status` are person properties only, read from `sync_entitlements` by
`resolveTelemetryPlan` — never sent by the client, which must not be trusted with a dimension like
`free` vs `pro`. They resolve **once per app session**, behind the same `claimIdentifySession`
claim that gates `$identify`, so the lookup costs one D1 row per session rather than one per ~30s
batch. Every other batch omits both keys entirely rather than sending them as `null`, which would
wipe what the session's first batch wrote. The status travels with the plan so a canceled `pro`
cannot be counted as a paying user. `resolveTelemetryPlan` fails closed to `undefined`: a token
whose account row is gone costs one person property, never the whole batch.

`resolveTelemetryAccount` returns the raw `userId` alongside `accountHash` purely so this lookup
can read the account's own rows. It stays inside the worker — `accountHash` remains the only
identity that reaches PostHog.

Note that an install which merely runs in the background still produces telemetry, so counting
unique persons over "all events" measures _installs that were running_, not _people who used the
app_. `app_active_heartbeat` (emitted only while a window is focused) or a real product event is
the honest signal for the latter.

**Known limitation:** telemetry identity is verified but **not revocation-checked**. A revoked
device's still-unexpired access token (≤15 min) can attribute telemetry until it lapses. Telemetry
is not an authorization decision, so a per-batch device lookup is not worth the D1 read.

Environments are separated by an `environment` property on every event inside one PostHog
project, not by separate projects.

Additional events in the same pipeline:

| Event                             | Source                                                       |
| --------------------------------- | ------------------------------------------------------------ |
| `app_launch_phase_completed`      | Desktop startup milestones                                   |
| `app_log_recorded`                | Sanitized desktop diagnostic breadcrumbs                     |
| `app_error_seen`                  | Renderer, React boundary, and main errors                    |
| `server_error_seen`               | Sync-server request/background failures                      |
| `server_log_recorded`             | Structured sync-server diagnostic logs                       |
| `release_download_count_snapshot` | Daily GitHub Releases download-count pull (not a user event) |

### IP addresses and location

PostHog records the address each event arrives from as `$ip`, and its GeoIP transformation adds
`$geoip_*` location properties from that address. What they hold depends on who sends the event:

| Events                                                                    | Sender PostHog sees                                                                                   | `$ip`                                                 | GeoIP location                                                                        |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Desktop and iOS (`/telemetry/batch`), server business and error events    | The sync-server Worker (`capturePostHogEvents`)                                                       | A Cloudflare Workers egress address, never the user's | Always `US`, the egress address's country, so it says nothing about where the user is |
| Landing (`posthog-js`, [Landing Site Telemetry](#landing-site-telemetry)) | The visitor's browser, through the `e.memrynote.com` managed proxy, which forwards the client address | The visitor's IP address                              | The visitor's country and city                                                        |

The sync server reads the client address (`CF-Connecting-IP`) only to key rate limits.
`middleware/rate-limit.ts` falls back to it when a request has no user id, which includes
`/telemetry/batch`, and the Durable Object counter it names lasts one window (60 seconds for
telemetry). No route forwards the address to PostHog.

The PostHog project setting **Discard client IP data** (Settings > Project > IP data capture)
decides whether PostHog stores `$ip`. It is **on** (enabled 2026-11-18, #3472): PostHog derives
GeoIP country and city and runs bot detection, then discards `$ip` before storage. Landing events
therefore keep country and city without retaining the visitor's IP address, and desktop events keep
only the Cloudflare Workers egress country (`US`) regardless. `posthog-js` has no client option for
this: its `ip` config option does nothing.

### Batch Validation & Retry

Each `/telemetry/batch` payload (up to `512 KiB`) validates its envelope first, then validates each
event individually. When the envelope is valid and at least one event passes schema validation, the
server accepts and forwards the valid events and returns `202` with `{ accepted, rejected }`,
logging bounded categories and counts, never client-supplied field names or values. The client records partial acceptance as a failed flush with the accepted count and retires the entire acknowledged batch. A 202 confirms Worker acceptance, not downstream PostHog delivery. Only an invalid envelope or a batch with zero valid events returns `400 VALIDATION_ERROR`.
Server-side errors on `/telemetry/batch`, `/telemetry/logs`, and `/diagnostics/report` normalize to
those exact paths in `server_error_seen` so ingestion health can be monitored independently of
product charts.

The desktop client treats a permanent `4xx` (any `4xx` except `429`) as unrecoverable and drops
that batch, so one malformed event cannot wedge the queue head and replay the same rejected batch
on every flush. Transient failures — `5xx`, `429`, and network errors — leave the batch queued for
a later retry.

### Request Deadlines

Every telemetry request (event batches, log batches, incident reports) goes through the app's
pinned transport (`seams::transport`) with a 10 s request timeout (`REQUEST_TIMEOUT` in
`crates/memry-desktop-kernel/src/telemetry/service.rs` and `report.rs`). A request that never answers
fails after 10 s, and its batch stays queued for the next flush, so one wedged request cannot stall
the flush loop for the rest of the run.

When the user is signed in, the desktop resolves an optional access token through
`AccountBearerProvider` with a 2 s cap (200 ms on shutdown) and falls back to anonymous delivery
if the token is unavailable or slow. See [Account identity](#account-identity) for how verified
bearers correlate batches, logs, and reports onto one hashed person profile.

## Release Download Counts

Downloads happen on GitHub Releases, where PostHog cannot see them — the landing site's
download-click event measures intent, not a download. A daily cron on the sync server
(`services/release-downloads.ts`, run from the `scheduled` handler at 04:00 UTC) reads
`GET /repos/memrynote/memry/releases` and emits one `release_download_count_snapshot` event per asset.
It skips `ort-static-*` and `ort-pod-*` prereleases: they hold the ONNX Runtime archives that CI
downloads on every memry-ml and iOS build, and their filenames (`...-apple-darwin.tar.zst`,
`...-windows-msvc.tar.zst`, `pod-archive-onnxruntime-c-*.zip`) would otherwise count CI runs as
installer or update downloads.

**It is a metric snapshot, not a user event.** One emission per poll per asset, from a fixed
service `distinct_id` — nobody downloaded anything at the moment it fired. Person and user counts
on it collapse to the service identity and mean nothing, and it must never be used as a funnel or
conversion step next to genuine user events like `landing_download_click` or `app_started`. The
name says so: it was `release_asset_downloaded` until 2026-09-10, which read as a user action and
was mistaken for one. The old name is marked deprecated and hidden in PostHog data management;
events emitted before the rename still carry it, so any query spanning the cutover must ask for
both names.

**`assets[].download_count` is cumulative per asset.** Emitting it raw would produce a
monotonically increasing counter that is useless as an event stream — and it fails silently,
producing meaningless numbers rather than an error. The last total seen per asset is therefore
stored in D1 (`release_download_counts`, migration `0003`) and only the **delta** is emitted:

- The first run for an asset seeds its row and emits nothing; a cumulative counter carries no
  meaningful delta until it has a baseline.
- A total that went **down** — GitHub recounting, or a replaced asset — reseeds the baseline
  rather than emitting a negative delta.
- The store is written **before** the events are captured. A D1 failure then throws, the cron
  reports it, and the untouched baseline makes the next run emit the full delta. Emitting first
  would double-count that delta after a failed write.

The pull rides its own cron entry (`crons = ["0 */6 * * *", "0 4 * * *"]`) so it runs once a day
while the cleanup sweep keeps its 6-hourly cadence. The daily entry deliberately avoids the
6-hourly times — colliding entries collapse into one invocation.

Events are not person-scoped: an anonymous downloader has no identity to key on, so `distinct_id`
is a fixed `memry_releases_<environment>`. Staging and production both poll the same public repo,
so — as everywhere else — an insight that does not filter `environment` blends them.

| Property               | Meaning                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| `release_tag`          | Release the asset belongs to (`v2026-08-06`)                         |
| `asset_name`           | Published filename                                                   |
| `platform`             | `macos` / `windows` / `linux` / `unknown`, derived from the filename |
| `asset_kind`           | `installer`, `update_metadata`, or `update_package` (see below)      |
| `downloads`            | **The delta** — sum this, never `cumulative_downloads`               |
| `cumulative_downloads` | Total GitHub reported at pull time, for context only                 |

`asset_kind` is load-bearing. Some assets are only ever fetched by the auto-updater. The landing
site never links to them (`apps/landing/api/download.ts`), so every count on one is an installed
app updating itself, and counting it as a download swamps the number that matters:

| `asset_kind`      | Assets                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `update_metadata` | Polled on every update check: the earlier updater's `latest*.yml` and `.blockmap`, Velopack `releases.<channel>.json` and legacy `RELEASES` |
| `update_package`  | Downloaded when an update applies: Velopack `.nupkg`, and the macOS `.zip` Squirrel.Mac installs from                                       |
| `installer`       | Everything else: `.dmg`, `-setup.exe`, the Velopack `Setup.exe`, `.AppImage`, `.deb`, the portable `-win.zip`                               |

Filter to `asset_kind = 'installer'` for real downloads. Two caveats remain. `-setup.exe` and
`.AppImage` are also fetched by the earlier updater on NSIS and AppImage installs, and the filename
cannot tell the two apart, so `installer` still carries some update traffic. And until 2026-09-28
the Velopack feed, `.nupkg`, and the macOS `.zip` were all labelled `installer` (Velopack assets
also `platform: unknown` for `RELEASES` and `.nupkg`). `releases.win.json` alone put ~7,000
phantom Windows "downloads" into the week of 2026-09-21. Queries spanning that cutover must
classify by `asset_name`, not `asset_kind`.

**Downloads cannot be joined to activation.** An anonymous downloader and a desktop install share
no key. The funnel only works for people who sign up on the landing site _and_ sign in on the
desktop, where the identity merge puts both on one person. This is a limitation to state plainly,
not to engineer around.

## Landing Site Telemetry

The marketing site (`apps/landing`) runs analytics **browser-side** via `posthog-js`
(`apps/landing/src/lib/analytics.ts`), ingesting through PostHog's reverse-proxy subdomain
(`https://e.memrynote.com`) — session replay cannot be routed through the sync server, so landing
traffic does not go through `/telemetry/batch`. The old `POST /telemetry/web` endpoint and its
`LandingTelemetryBatchSchema` contract are gone.

- **Client**: `init()` lazily configures `posthog-js` once per page load, keyed on
  `VITE_POSTHOG_KEY` with `api_host` = `VITE_POSTHOG_HOST` (defaulting to
  `https://e.memrynote.com`), `person_profiles: 'identified_only'`, and masked session recording
  (`session_recording: { maskAllInputs: true }`). It no-ops with no `window` (SSR/prerender) or no
  key configured. `trackLandingPageView` fires PostHog's native `$pageview`; `trackLandingEvent`
  fires one of a fixed set of `landing_*` event names.
- **Payload**: pages and targets are path-only — query strings and hashes are stripped
  client-side (`stripQueryAndHash`) before either ever leaves the browser. UTM params
  (`utm_source`/`medium`/`campaign`/`content`/`term`) are read from the query string, trimmed, and
  capped at 120 characters.
- **Environment**: `environment` is registered once via `posthog.register` — Vercel's
  `VITE_VERCEL_ENV` when present, otherwise a production/development split on Vite's build
  `MODE` — so landing traffic is filterable apart from desktop/server events in the same PostHog
  project.
- **Scanner noise**: a `before_send` filter drops one `$exception` fingerprint —
  `Object Not Found Matching Id:N, MethodName:update, ParamCount:4`. That is Microsoft Office /
  Outlook **SafeLinks** pre-fetching a link out of an email, injecting its own scanner into the
  page, and then losing its own object handle; `MethodName` / `ParamCount` are a COM bridge's
  idioms and appear nowhere in this repo. It arrives in same-day bursts from a handful of readers a
  few times a quarter and has no type and no usable stack, so it is pure noise in the error list.
  The match is deliberately narrow — only that exact COM signature. A broad "drop every non-Error
  rejection" rule would hide real bugs.

### Session replay coverage

Landing replay is **not sampled**. In PostHog project `412311`, `session_recording_opt_in` is on
and `session_recording_sample_rate`, `session_recording_minimum_duration_milliseconds`,
`session_recording_linked_flag`, and the URL / event trigger configs are all unset — every session
is eligible. The client passes only masking options (see [#860](https://github.com/memrynote/memry/issues/860)
for the cookie-consent posture: no banner, no consent gate, so nothing client-side suppresses the
recorder either).

**`$sdk_debug_rrweb_start_attempted` is a per-event property, not a per-session one.** It reports
the recorder's state at the moment that single event was captured. `analytics.ts` captures the
first `$pageview` immediately after `posthog.init()`, and the recorder only starts once PostHog's
remote-config response comes back — so in almost every session the _first_ event carries
`start_attempted = false` (or no value at all) even when the recording starts a few hundred
milliseconds later. Grouping sessions by their first `$pageview` therefore undercounts coverage
badly; it is the wrong shape of query, not a coverage number.

Aggregate over the whole session instead — `max(properties.$sdk_debug_rrweb_start_attempted = true)`
grouped by `$session_id` — or just count `raw_session_replay_events`. Measured over the 7 days to
2026-09-10 (`$lib = 'web'`): **350 of 408 sessions (85.8%) started a recording**, and
`raw_session_replay_events` holds stored replays for **365 sessions**. The same window read
first-`$pageview`-only says 49%.

Of the 58 sessions that never started a recording, **46 captured exactly one event** — a bounce
that ended before the remote-config round trip completed. That residual is structural: the
`posthog-js` bundle is imported lazily (it is the largest dependency on the site; see the comment
on `load` in `analytics.ts`), so init, remote config, and recorder start all happen after first
paint. Eagerly importing it would shrink the gap at the cost of first paint, which is a trade the
lazy import deliberately makes in the other direction.

Practical consequence for anyone reasoning about the landing funnel: replay covers ~86% of
sessions with no sampling bias, but the uncovered slice is **skewed towards the shortest sessions**.
Do not read replay as evidence about immediate bounces.

## Error Reporting

Desktop error reporting follows the same product telemetry setting. Each captured error ships
stable metadata (process area, component/source, action, phase, and the error's code, `errorCode`)
plus a **redacted stack trace** where one exists and, for React boundaries, the component stack.
Errors come from two places.

**Renderer errors** are built in the webview by `buildErrorDetail`, `normalizeRejectionReason`
and `normalizeWindowError` from `@memry/contracts/telemetry-api`, wired in
`apps/desktop/src/renderer/src/lib/telemetry-diagnostics.ts`, and sent as `app_error_seen`.

`errorCode` prefers a **typed code the error carries** over its class name: a `telemetryCode`,
then a plain `.code`, walking the `cause`/`AggregateError.errors` chain to a bounded depth so a
`fetch failed` `TypeError` still surfaces the underlying code. A code is only trusted when it looks
like an enum token (`^[A-Za-z][A-Za-z0-9_.:-]{0,63}$`); anything else (a path, an email, a URL,
free-form prose) is **rejected outright** and the class name is used instead, because a
character-substituted path (`_Users_kaan_secret.md`) still leaks its structure. The class name
itself still passes through the safe-token rules (no `@`, `://`, `/`, `\`, ≤64 chars).

A `ZodError` reports `ZodError:<first issue code>:<path>[:<call site>]`, for example
`ZodError:too_big:title:tasks:create`, so Error Tracking splits contract failures by field and by
call site instead of merging them under one `ZodError` issue. Array indices in the path become
`N`, and a path key ships only when it is an identifier-shaped field name (anything else, such as a
`z.record` key that may be user content, becomes `K`). Issue messages never ship.

An **unhandled rejection** can carry any value as its reason: a string, a plain object, or a
cross-realm `Error` that fails `instanceof Error`. Those carry no stack. Reasons are normalized
before reporting: a real `Error` passes through, a cross-realm error's own frames are adopted, and
anything else gets a stack synthesized at the handler plus a code naming the reason's type
(`Rejection_string`, `Rejection_Object`, `Rejection_undefined`). The reason's message rides along
**redacted**, not dropped: it goes through the same `redactText` pass as any other error message
before it leaves the device. A reason that crossed a structured-clone boundary keeps its `.name`
but loses both its stack and its constructor; that name is preferred over the constructor name, so
it reports `Rejection_TypeError` rather than `Rejection_Error`. When the code is a `Rejection_*`
name the stack is the handler's own frames, not the fault's; the code is the actionable part.

A **window error** does not always carry an `error` object: cross-origin scripts and some webview
failure paths report only a message and a source location. The error class is recovered from the
message's leading token (`Uncaught TypeError: …` → `TypeError`, subject to the same enum-token
rule) and the `filename`/`lineno`/`colno` are rebuilt into a stack frame, so the code location
survives the same frame filter and redaction as a real stack. The message text ships too,
redacted on the device by the same pass.

Because a rejection reason or `event.error` can be **any** value, including a `Proxy` whose traps
throw or an object with throwing getters, every property read in this path (including
`instanceof`, which can trap `getPrototypeOf`) is individually guarded. A hostile value cannot
throw out of the diagnostics handler and destroy the report being built.

**Rust errors** go through `track_main_error` and `track_main_warning`
(`crates/memry-desktop-kernel/src/telemetry/main_warning.rs`), with the classification in
`crates/memry-desktop-kernel/src/telemetry/diagnostics.rs`. A `Failure` carries an optional typed code
and a message. `errorCode` is the typed code when it passes the same enum-token rule, otherwise the
literal `Error`. There is no cause-chain walk and no class name. A bare `Error` is left to
PostHog's pattern hash (see [PostHog Event Capture](#posthog-event-capture)), so give a failure a
typed code if you want it grouped as its own issue. Rust errors carry no stack, so a Rust `app_error_seen` usually has a message and no frames.

The free-form exception message can embed a note title, filename or content, so it ships only
after redaction. Both sides cap it at 512 characters (`TelemetryErrorDetailSchema.message`) and
run it through `redactText` (`packages/contracts/src/redact.ts` in the renderer,
`crates/memry-desktop-kernel/src/redact/` in Rust); the server re-runs redaction in mask mode as a
backstop. A Rust failure with no message ships
`<errorCode> reported with no message at <site>` instead, so the issue title names where it came
from. `redactText` strips known-sensitive shapes (secrets, tokens, emails, ids, home-directory
paths, content-file basenames) rather than proving the remaining prose is note-free. A stack is
reduced to `at <fn> (<file>:<line>:<col>)` frames; the leading `Name: message` header line is
dropped. Any home-directory prefix (`/Users/<name>`, `C:\Users\<name>`) is rewritten to `~`, and
emails, UUIDs, JWTs and bearer tokens are scrubbed from anything that ships.

A failure caused by the network environment (codes such as `ENOTFOUND`, `ECONNRESET` or
`ERR_INTERNET_DISCONNECTED`, or a matching message such as `no such host is known`) is an
expected warning: it ships as a warn-level `app_log_recorded` with its code, never as an
`app_error_seen` exception. A failure the caller marks as an expected condition (a normal state
of the world, such as a user cancel) is not reported at all.

### Command Error Throttling

The renderer calls Rust through Tauri commands. A command that fails returns a `CommandError` with
a fixed `kind` (`storage`, `crypto`, `auth`, `api`, `sync`, `crdt`, `recovery`, `propertyWrite`,
`secureStore`, `transport`, `locked`, `notFound`, `invalid`, `internal`), a code, and a message
(`apps/desktop/src-tauri/src/commands/error.rs`). The renderer branches on `kind`, never on
the message text.

A command adapter reports its failure with `log_failure(command, &error)` in its `map_err`. The
report goes through `FailureReporter` (`crates/memry-desktop-kernel/src/command_failure.rs`), which
forwards at most one failure per `<command>:<code>` key per 60 s window, in memory and reset on
restart. The key includes the command so a recurring failure in one command cannot mask a
different failure in another. The key set is bounded to 1,000 entries: past the cap, keys whose
window has elapsed are swept, and if nothing has expired the oldest-inserted keys are dropped.
Dropping a key only forfeits its throttle; the next failure for it is reported rather than lost.

The desktop `ShellFailureSink` (`apps/desktop/src-tauri/src/shell/telemetry_runtime.rs`) logs the command, kind, code and suppressed repeat count at `warn`, without the error text, and
sends a warn-level `app_log_recorded` event with `source: ipc`, the command name as the log
action, and the code as `errorCode`. The message never goes into the event, because it can carry
note-derived text. A command failure is therefore never an `app_error_seen` exception.

One code has a side effect: a `recovery` failure with the code `storage_corrupt` (SQLite reported
corruption with the vault open) offers the user the database repair, once.

### Vault File Errors

A file write in the vault can fail for a moment when another program holds the file, such as an
antivirus scanner or a cloud-sync client. The vault's file operations retry such a transient
failure up to three times, after 50, 150 and 450 ms (`with_transient_retry` and `RETRY_DELAYS_MS`
in `crates/memry-desktop-kernel/src/vault/fs_atomic.rs`). Each retry is logged at `warn` under the
`fs_atomic` scope with the I/O error kind and the attempt number, never the path, so a slow or
failed save is explainable from a user's log file even when telemetry is off.

A save that still fails returns a `CommandError` to the renderer and is reported as described in
[Command Error Throttling](#command-error-throttling). Its error code, not the vault file path,
identifies it: paths are user data and stay out of telemetry.

Sync-server error reporting is server-side. Because the sync server is end-to-end-blind (it only
ever holds ciphertext), its own error strings are operational: the redacted message and stack ship
to Cloudflare's own first-party Workers console logs (with the raw `userId`/`deviceId`/`vaultId`
attached, since that sink is trusted) and to PostHog Logs (with those same ids HMAC-hashed) —
never to the PostHog event itself, which only gets the coded `server_error_seen` event with no
message or stack; this is what makes sync failures debuggable without handing ciphertext-adjacent
detail to a third party. The `server_error_seen` event itself carries no user, device, or vault id
either — its `distinct_id` is a fixed `memry_server_<environment>` value, so the event alone cannot
be traced to an account. Only the PostHog **log** record carries the HMAC-hashed
`userId`/`deviceId`/`vaultId` (when the caller has them), which is what lets a failure be
correlated to an account inside Logs without exposing the raw id. Dynamic path segments and query
strings are normalized away. Expected handled `4xx`
responses (e.g. `SYNC_PAYMENT_REQUIRED`) are still counted as `server_error_seen` but are logged at
`warn` rather than `error` level, keeping real failures distinguishable from expected noise.

### Server Business Events

Server-side product events — `user_signed_up`, `user_logged_in`, `device_registered`,
`vault_registered`, `vault_deleted`, and the Paddle subscription events — go through
`captureBusinessEvent` in `apps/sync-server/src/services/analytics.ts`. Unlike `server_error_seen`,
these have a real actor, so their `distinct_id` is the **HMAC hash of the acting user's id**
(`hashTelemetryId`, same key and shape as the install hash). The raw id never reaches PostHog, and
the hash is also kept in the `user_id` property so queries written against that property keep
working. If a business event ever has no acting user, it falls back to the fixed
`memry_server_<environment>` id rather than an empty one.

Before this, every server business event shared that fixed id, so `uniq(person_id)` over any of
them evaluated to 1 and every unique-user funnel or retention metric touching a server event was
wrong. Events emitted before the fix keep the old `distinct_id` and **person history is not
backfilled**, so person-level metrics over server events are only correct from the fix forward.
Event counts were unaffected in either period.

## Error & Diagnostic Logs in PostHog

Error events also become searchable **log lines** in PostHog Logs. This replaced a self-hosted
Grafana + Loki instance the sync server used to push to; PostHog Logs now carries the diagnostic
detail (stacks, operational messages) that a PostHog _event_ deliberately omits.

- **Transport**: the sync server posts log lines to PostHog Logs' plain OTLP-JSON receiver
  (`{POSTHOG_HOST}/i/v1/logs`, `services/posthog-logs.ts`, `pushPostHogLogs`) — no OpenTelemetry SDK
  is used — authenticated with the PostHog project token (`POSTHOG_KEY`) as a bearer. Pushes are
  fire-and-forget in `waitUntil`: a missing key (local dev) is a silent no-op, and a failed push
  can never affect request handling. Records are grouped into one `resourceLogs` entry per `app`
  (`desktop` / `server`) so `service.name` and `deployment.environment` stay resource-level
  attributes rather than being duplicated onto every line.
- **Desktop errors**: `/telemetry/batch` events carrying an `errorCode` or `error` detail are
  forwarded as `app="desktop"` lines containing the event name, error code, surface/action/source,
  app version, platform, a **redacted message** (`TelemetryErrorDetailSchema.message` is optional
  and only accepted after the client has run it through `redactText`; the server re-runs
  redaction as a backstop) and **redacted stack frames**, `log_action` — the operational
  breadcrumb that keeps log-type error events (which carry no stack of their own) identifiable —
  and `exit_code`, the platform exit status for process-lifecycle events (empty string when
  absent, since exit code `0` is itself meaningful). A failed request additionally contributes
  `http_status`, `server_code` and `retryable` (see
  [Failure detail on a failed request](#failure-detail-on-a-failed-request)) — also empty string
  when absent, because `retryable: false` is a real answer and must not read as "not reported".
- **Redacted diagnostic logs (`kind=log`, Path A, always-on)**: a `tracing` layer, `ShipLayer`
  (`crates/memry-desktop-kernel/src/telemetry/logship.rs`), is installed with logging and captures
  allowlisted operational `info` breadcrumbs (`BREADCRUMB_SCOPES` in `logship_breadcrumbs.rs`:
  startup, shutdown, config, migration, reachability, power, sync, account, updater, crash dump,
  auto-diagnostics) alongside `warn` and `error` records from Rust code and from renderer records
  forwarded through `log_write` (`origin: "renderer"` with structured `fields_json`). Every other
  `info` scope (vault, note, folder, index, third-party crates) stays local to `main.log` so
  vault-relative paths, folder names, and property names never leave the device. Allowlisted `info`
  records stay unredacted in a small in-memory ring (30 lines / 2 min) and never touch disk or the
  network unless an `error` occurs (which promotes preceding unshipped breadcrumbs redacted right
  before the `error` line when shipping is enabled, without duplicating across consecutive errors)
  or an incident report reads `recent_lines()`. `warn` and `error` records are redacted with
  `redact_log_line` (`crates/memry-desktop-kernel/src/redact/`, with snake_case entity/account IDs
  normalized before redaction) before anything leaves the device, using a per-install salt
  (`diagnosticsSalt`, persisted in `telemetry.json`) and the active vault root.
  Records from the pipeline's own scopes (`LogShip`, `Telemetry`, `TelemetryQueueStore`) are
  skipped, so a shipping failure cannot loop. Redacted lines batch (queue 500 / batch 50,
  drop-4xx-except-429) to `POST /telemetry/logs` (with optional bearer attribution matching
  `/telemetry/batch`), gated on the telemetry toggle and disabled outright in development builds,
  which still fill the ring. `flush_loop::run_flush_loop`
  (`crates/memry-desktop-kernel/src/telemetry/flush_loop.rs`) flushes events and logs concurrently
  every 30 s and triggers an urgent debounced flush (2 s debounce, 5 s cooldown) whenever an error
  event or error log line is recorded, so crashes or quick quits still deliver diagnostics.
  `MEMRY_DIAG_LOG_LEVEL=error` limits shipping to `error` records (and omits promoted `info`
  breadcrumbs from Path A). Repeated identical `level|origin|scope|message` lines within a 3 s
  window collapse into one line with a `repeatCount` field. The same ring feeds Path B with up to
  200 chronological redacted lines (warn/error from the last 5 minutes merged with `info`
  breadcrumbs from the last 2 minutes). The server re-runs `redactLogLine` in mask mode (no salt)
  as defense-in-depth before writing to PostHog Logs (`desktopLogRecord` in
  `services/posthog-logs.ts`); the client-side redaction is primary and the server pass is a
  second net, not the source of truth.
- **Incident reports (`kind=report`, Path B)**: on a real error, the app supports both automatic
  and manual redacted incident reporting. Manual "Send diagnostic report" (Settings and error
  boundary fallbacks) uses explicit per-incident consent independent of the telemetry toggle.
  Automatic reporting routes through one owner, `autoSendDiagnosticReport`
  (`apps/desktop/src/renderer/src/lib/auto-diagnostics.ts`), wired into `TabErrorBoundary`,
  `EditorErrorBoundary`, `JournalErrorBoundary`, and global `window.onerror` /
  `unhandledrejection` handlers (`lib/telemetry-diagnostics.ts`). Automatic reports require **both**
  product telemetry and `autoSendDiagnostics` (`telemetry.enabled && autoSendDiagnostics !== false`;
  turning telemetry off disables and unchecks the auto-send switch in Settings) and are rate-capped
  (60 s per source+code key, 15 s global cooldown, 5 per session, in-flight deduplication). When
  automatic reporting is off or fails, error boundaries show the manual Send button and consent
  dialog instead. The `diagnostics_preview_report` and `diagnostics_send_report` commands
  (`apps/desktop/src-tauri/src/commands/diagnostics.rs`) build a `DiagnosticReport` with the
  same `build_incident_report` function (`crates/memry-desktop-kernel/src/telemetry/report.rs`): a
  generated `incidentId` (`MEMRY-XXXXXXXX`, random base32), the last ≤200 chronological redacted
  lines from the Path A ring (including `info` breadcrumbs), a redacted device/sync snapshot (app
  version, platform, locale, uptime, sync/auth state, real sync outbox `queueDepth`, no content),
  and the triggering error's redacted stack (header line dropped, frames only, using the active
  `vault_root`). The report is built once, previewed, and the same value is sent, so the consent
  dialog's preview is what ships. The send posts to `POST /diagnostics/report` with the signed-in
  account's optional bearer; the server writes one summary line plus one line per log entry, all
  tagged `incident_id`, under `kind=report`.

- **Redaction guarantees**: same non-negotiables as [What Never Ships](#what-never-ships) — no note
  content, titles, attachment filenames, absolute home/vault paths, emails, JWTs/tokens, vault/device
  keys, or IPs. `kind=log`/`kind=report` message text runs through the same `redactText` as the
  `/telemetry/batch` error message above; `redactLogLine` additionally redacts each structured
  `fields` entry: secrets are dropped first, paths collapse to `~/` / `<vault>/`, note/attachment
  basenames are salted-hashed to `[name:hash8].ext`, known id fields (`noteId`, `deviceId`, `installId`, …)
  are salted-hashed, and emails become `[email:hash8]`. IPs are masked to `<ip>`. UUID-shaped ids in
  free text are salted-hashed on the client (correlatable, like the id fields above); the server's
  re-redaction pass has no salt, so it masks them to a fixed `<id>` instead. A fixed field allowlist
  (`level, scope, action, errorCode, appVersion, buildChannel, platform, arch, origin, workerName,
  reason, phase, mode, status, kind, result`, plus numeric metric keys like
  `durationMs`/`itemCount`) ships verbatim; most other field values run through the same redaction as
  the message.
- **Updater backend**: Velopack is the only update source
  (`apps/desktop/src-tauri/src/updater/velopack_backend.rs`). It reads the GitHub releases
  feed itself (`releases.<channel>.json` plus the `.nupkg` assets) and hands a downloaded release
  to Velopack's updater, which waits for the app to exit. An install that is not a Velopack
  install, or a `MEMRY_DEVICE` dev profile, runs with updates off and logs why at `info`
  (`choose` in `apps/desktop/src-tauri/src/updater.rs`). The state machine, the severity
  classification, the install marker and the install-health streak live in
  `crates/memry-desktop/src/updater/`, with no Tauri or Velopack dependency. Updater lines use the
  scopes `Updater`, `UpdaterGuard`, `UpdateInstallMarker` and `NsisLeftover`.
- **Updater failures**: every failure logs a `describe_error` field bag
  (`crates/memry-desktop/src/updater/severity.rs`), so a silent auto-update failure is
  diagnosable from PostHog Logs alone: `phase` (`startup-check`, `scheduled-check`,
  `auto-check-enable`, `auto-download-enable`, `check`, `download`, `downloaded`, `install`, or
  `idle`), `errorName` (`NetworkError`, `HttpError`, `ReadOnlyVolumeError`, …), `errorCode`,
  `httpStatus`, `errorMessage`, and `errorCause` (the error's cause chain). Rust errors carry no stack, so there is no
  `errorStack`. The field names are chosen against the redaction allowlist above: `phase` and
  `errorCode` ship verbatim, the rest are text-redacted and capped.
- **Updater severity classification**: every updater failure is still logged locally and still
  flips the update UI to its error state. What is classified is the **telemetry** severity
  (`classify` in `severity.rs`). The Velopack client reports typed errors, which the app maps
  into `UpdateErrorKind`: a network failure (`HOST_NOT_FOUND`, `CONNECTION_FAILED`, `TIMEOUT`,
  `CONNECTION_RESET`, `UNREACHABLE`, or `NETWORK_OTHER`), an HTTP status (`HTTP_ERROR_<status>`),
  a read-only volume, or anything else. A network failure during a _check_ phase ships as an
  `app_log_recorded` `warn` instead of an `app_error_seen` exception, because being offline is a
  normal state for an offline-first app. `NETWORK_OTHER`, a transport failure nobody has reasoned
  about such as TLS, stays an error: it is a security signal, not a connectivity drop. An app
  running from a read-only volume (the mounted disk image, a translocated copy) is a warning in
  any phase, since nothing in the app can repair it. Everything else fails closed to `error`: any
  HTTP status, and **any** failure in the `download`, `downloaded` or `install` phases, where a
  network drop can leave a half-applied update. Demoted events are never dropped: same error
  code, same redacted message, and each one carries `retryCount`, the consecutive-failed-check
  streak. An install that has not completed a single check in 24 hours _and_ has failed at least 6
  checks in that time raises one exception, latched until the next successful check
  (`crates/memry-desktop/src/updater/check_health.rs`), so a stuck updater is still loud.
- **Repeated install failures**: a failed _install_ lands after the app has quit, so nothing in
  that session can report it. `crates/memry-desktop/src/updater/health.rs` persists the streak in
  `update-install-health.json` in the app data directory, and after three consecutive failed
  attempts (`STUCK_INSTALL_FAILURES`) the update UI offers the manual download. Every field is
  re-validated on read and a missing or corrupt file means no streak. The quit path also writes
  the pending-install marker `update-install-attempt.json` before the hand-off, recording which
  installer ran (`velopack`). The next launch reads it
  (`crates/memry-desktop/src/updater/service/outcome.rs`): still the same version reports
  `UPDATE_INSTALL_DID_NOT_APPLY`.
- **Leftover NSIS install on Windows**: some older Windows installs updated into this app by
  running Velopack's Setup, which installs beside the old NSIS install and leaves its directory,
  its two registry keys and its Settings > Apps entry behind. The app removes the directory and the
  keys itself and never runs the NSIS uninstaller (`crates/memry-desktop/src/updater/nsis_leftover.rs`),
  logging each step under the `NsisLeftover` scope.
- **Webview process death**: when a window's web content process dies, the app logs
  `webview process gone: <reason>` at `error` under the `Shell` scope and sends an error-level
  `app_log_recorded` with `log_action: render_process_gone` and the reason as `errorCode`, never
  anything about the page (`apps/desktop/src-tauri/src/guards/process_gone.rs`). A dead page
  is frozen (WebKit) or blank (WebView2), so the app reloads it. After three reloads within a
  minute it gives up and shows the startup-error window instead
  (`crates/memry-desktop-kernel/src/shell/web_crash.rs`). No reload happens while the app is quitting.
- **ML worker**: PDF text extraction and the embedding model run in the `memry-ml-worker`
  sidecar, out of process (`apps/desktop/src-tauri/src/ml_worker.rs`). Its failures are
  logged under the `MlWorker` and `Embeddings` scopes.
- **Command failures**: every failed Tauri command that its adapter reports becomes a warn-level
  `app_log_recorded`, throttled to one per command and code per minute; see
  [Command Error Throttling](#command-error-throttling).

- **Unclaimed persistence tokens**: a `((mention:…))` / `((date:…))` token the note-open
  normalize chain left as literal text, or a callout marker orphaned of its `> ` prefix, is a
  block that will render broken with no error anywhere — the failure mode behind the #1843
  round-trip epic, previously detectable only by a user emailing a screenshot. The renderer
  counts them after every normalize pass
  (`renderer/…/content-area/unclaimed-token-telemetry.ts`) and reports through `app_error_seen`
  as `action: editor_unclaimed_token` with `errorCode: unclaimed_mention` / `unclaimed_date` /
  `unclaimed_callout_marker` and the occurrence count in `metrics.itemCount`. First sighting
  emits immediately; after that, counts aggregate into at most one event per kind per minute,
  since the chain re-runs on every note open and remote update. Metric only — the user sees no
  toast or dialog, and no token content ever ships.
- **User-visible failures that would otherwise leave no trail**: a `memry-file:` serve failure (a
  broken image, PDF or video embed) logs `serve failed` at `warn` under the `MemryFile` scope and a
  `serve_failed` breadcrumb with the error code
  (`apps/desktop/src-tauri/src/protocols/mod.rs`); a window-close flush failure (the window
  refuses to close, edits possibly unsaved) reports through `track_main_error` as
  `window_close_flush_failed` (`apps/desktop/src-tauri/src/windows/close.rs`); and quick
  capture sends a `QuickCapture` / `global_shortcut_register_failed` warning when it is left with
  no global shortcut at all (`apps/desktop/src-tauri/src/shortcuts/mod.rs`).
- **Expected conditions**: some failures are normal states, not faults. A Rust failure the caller
  marks as an expected condition is not reported, and a network-environment failure is demoted to
  a warning; see [Error Reporting](#error-reporting).

- **Server errors**: `captureServerError` pushes its redacted detail (operational message, stack,
  normalized path, error/status codes) as `app="server"` lines — level `error` for 5xx/unhandled,
  `warn` for handled 4xx.
- **Beyond route handlers**: failures that never produce a failing HTTP response also reach
  PostHog Logs — scheduled cleanup-task failures (`source="cron"`), token-revoke failures during
  logout, Resend email send failures (`RESEND_SEND_FAILED`), and `UserSyncState` Durable Object
  alarm/websocket handler errors (`source="user_sync_state_do"`, pushed directly via
  `pushPostHogLogs` since no route error handler ever sees them).
- **Attributes**: `app` (`desktop`/`server`) and `env` are resource-level attributes shared by
  every line in a push; `kind` (`error | log | report`) and, when known, `posthogDistinctId` (the
  already-hashed identity, so PostHog can attribute the line to a person) are per-line attributes;
  `level` rides in `severityText`. Everything else — the JSON body under `line` in
  `services/posthog-logs.ts` — is the log body, not an attribute.
- **Retention**: 14 days, per PostHog Logs' own retention policy.
- **Viewing & 14-day triage workflow**: log lines are searchable in PostHog's Logs product,
  filterable on `service.name` (`desktop` / `server`), `deployment.environment`, `kind`
  (`error | log | report`), `posthogDistinctId`, and the body fields `install_hash`, `session_id`,
  `runtime`, `app_version`, `error_code`, and `incident_id`. OTLP `timeUnixNano` reflects the
  client's `occurredAt` / `ts` (clamped fallback to server receipt time). Because PostHog Logs
  retains records for 14 days, release checks (1h / 24h / 7d) and error triage pull stack/breadcrumb
  evidence within that window and attach sanitized summaries to the tracking GitHub issue before
  expiry.

## Desktop coverage audit

The release checks below use the same path: shell or renderer → `Service::track` → event journal → `/telemetry/batch` → `productEvent` → `scripts/analytics/queries/`. Count each `install_hash` once per cohort and each `$session_id` once per launch. Never join to customer records. Keep older `distinct_id` fallback series separate: an account can represent multiple devices. Only compare historical events with equivalent triggers.

| Priority          | Trigger and owner                             | Outcome, denominator and blind spots                                                                                                                                                                                                                                                                            |
| ----------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release blocker   | Startup restore (`vault_boot.rs`)             | Query 03 separates `auto` success and coded failure per attempted installation. Picker and manual opens are not automatic attempts. A ready timestamp is not a successful open.                                                                                                                                 |
| Release blocker   | Electron import (`orchestrator/telemetry.rs`) | Query 02 follows the first observed start through retries. Count only later milestones. A missing pre-consent start, a deferred import and a missing outcome are not evidence of success.                                                                                                                       |
| Release blocker   | Note IPC, journal and vault writeback         | Query 03 counts installations with at least one persisted or failed write. `note_updated` is an edit signal (ordinary edits throttled per note for five minutes); moves, renames and CRDT application do not confirm persistence. `note_save_outcome` separates success from a withheld write.                  |
| Release blocker   | Failed save and retry                         | Match a later `note_save_recovered` by installation, session, surface, source, stage and numeric episode (`value`). Local keys such as vault/day never ship. Keep pending, unresolved and recovered counts separate; one installation can have all three. A restart cannot establish recovery of the same edit. |
| Release blocker   | Crash marker, dump and hang watchdogs         | Query 04 counts outstanding hangs by session and kind before rolling up to active installations. An unclean exit is not a confirmed crash. No restart means no marker report.                                                                                                                                   |
| Pre-release check | Sync passes and IPC failures                  | Query 06 uses installations with observed sync runs or errors. Check queue age and later success. Error diagnosis groups command codes and operations; throttled counts are lower bounds. Missing recovery evidence is unknown.                                                                                 |
| Pre-release check | Renderer readiness and responsiveness         | Query 05 joins launch kind by installation and session. Use restored-note readiness, not window reveal. Performance reports count measured samples. Main-process RSS excludes WebView and sidecar memory.                                                                                                       |
| Pre-release check | Product journeys and retention                | Cohort by first observed start. Count confirmed note returns and search opens separately from reads and clicks. Compare activity with independent start and heartbeat signals. Silence alone cannot distinguish churn, opt-out and broken delivery.                                                             |

### What counts as a return

Saving A and reading B does not prove that someone found A again. Even reading A can be a
background refresh. The renderer checks the active note tab after two seconds, before the recent
items throttle. It requires a successful, idle note query with the same ID. A visit means that
the note loaded in the active tab, not that the editor painted or a person read it. Brief visits,
slow loads and selections that do not change the active note can go unobserved.

- After a successful `notes_update` with a body, the desktop service remembers the last 100 distinct
  vault/note pairs as salted digests and save times in a device-only journal. It matches a tab
  activated after the save and less than seven days later, including after restart. A later save
  replaces the marker. Opt-out clears the journal and pending selection. No key, digest, title,
  query or path travels with the match.
- Filter `note_opened` to `action = returned_to_saved`. The source distinguishes the same UTC day
  from a later one. The first-week report also requires a delivered successful note IPC save.
  Its save denominator includes metadata edits. Writeback alone does not establish a return.
- A palette result records a local selection through `search_add_reason`. The service compares the
  most recent selected note with the next loaded tab in the same vault. Navigation and recording
  run concurrently, so their timestamps must be within one second. Only this match emits
  `search_result_opened` with `action = confirmed`. The report requires a preceding successful
  search in that session. The older `opened` action is intent, including recent shortcuts.
  Other result types have no confirmation. Neither series proves a particular query was useful.

Activation is a successful IPC save, task completion, inbox filing or confirmed search open in
the first seven days. Workflow columns count installations, not ordered funnels or matched inbox
items. A failed filing does not activate. Onboarding starts in Tauri reflect a finished wizard
with telemetry enabled, not all wizard impressions. Start a new baseline for activation, confirmed
visits, automatic opens and edits. Do not splice these into Electron counts. Compare first observed
starts by runtime, launch kind, version and platform. These reports exclude missing installation
hashes because a signed-in distinct ID can represent more than one installation.

D1 and D7 use complete calendar days after the first observed start. Alive and product action
counts overlap. An eligible installation with neither signal is unknown, not churn. Check the
delivery report before interpreting a change. Missing pre-consent activity and exits without a
subsequent launch remain unknown. Never infer a successful migration from silence.

### Performance coverage

`note_read_ms` measures the successful IPC read, not a tab visit. Save timings measure each
successful stage separately, not the time from typing to disk. Search measures successful queries.
Use `note_readable` only for launches with a restored note. Inspect valid sample and installation
counts by launch kind before comparing percentiles. The default minimums are 10, 30 and 100 samples
for p50, p95 and p99. A missing percentile is not zero.

`main_process_rss_mib` is partial. It excludes web content, GPU processes and ML workers. Windows
uses working set, Linux resident pages and macOS resident size with physical footprint as a fallback.
Do not add process RSS values: shared pages can count twice. For isolated comparisons,
`crates/xtask/src/measure_memory` attributes related processes and uses physical footprint on macOS,
private bytes on Windows and proportional set size on Linux. OS-managed helpers can escape attribution.
Compare like scenarios on one platform, not these totals with the telemetry series.

With DuckDB installed, run `node scripts/analytics/check-journeys.mjs` for synthetic examples.
It translates SQL functions locally and does not verify hosted HogQL or delivery.

## Analytics Query Pack & Release Decision View

Versioned HogQL queries for release decisions and ongoing reporting live in
`scripts/analytics/queries/` (validated by `node --test scripts/analytics/release-decision.test.mjs`):

- `release-decision/` — adoption, migration outcomes, vault/save reliability, crashes/hangs/WebView2,
  time to usability (with sparse-sample suppression), and sync health; evaluated against pause
  thresholds by `scripts/analytics/release-decision.mjs` (see
  [Post-release decision view and checks](/contribute/releasing#post-release-decision-view-and-checks)).
- `product-journeys/` — meaningful-action activation, core workflows, and D1/D7 return cohorts.
- `error-diagnosis/` — unified failure grouping across `app_error_seen`, warn-level IPC
  `app_log_recorded`, `sync_error`, `note_save_failed`, `migration_failed`, `device_pairing_failed`,
  and `$exception` with first/last affected versions, affected installations (`install_hash`),
  affected sessions, repetition, and retry vs unresolved impact.
- `performance/` — startup, note open/save, search, sync queue age, hangs, and memory (`memory_rss_mb`)
  with sparse-sample percentile guards.
- `telemetry-health/` — independent heartbeat/volume canary, `ingest_delay_ms`, `client_queue_depth`,
  `suppressed_count`, `exception_message_missing`, and `server_error_seen` on telemetry routes.

The retired Grafana / Cloudflare Analytics Engine stack (#865) is no longer used; all product,
release-health, and rollout queries run in PostHog HogQL.

## Server Configuration

Set these sync-server variables to enable PostHog capture and log shipping (unset in local dev,
where both are a no-op):

```bash
POSTHOG_KEY=...                          # wrangler secret (PostHog project token)
POSTHOG_HOST=https://us.i.posthog.com    # wrangler var (staging and production)
```

`GITHUB_TOKEN` is only used by the daily [release download-count](#release-download-counts) cron,
and in practice it is **required in staging and production**. Without it the pull is
unauthenticated and shares the 60-requests-per-hour-per-IP budget with every other Worker on the
same Cloudflare egress address, which other tenants routinely exhaust before our one daily request
arrives — GitHub then answers 403 and no `release_download_count_snapshot` event is emitted that day. A
fine-grained PAT with public-repo read access is enough (this reads a public repo's Releases API and
needs no write scope), and authenticated calls get 5,000/hour:

```bash
wrangler secret put GITHUB_TOKEN --env staging
wrangler secret put GITHUB_TOKEN --env production
```

No workflow uploads it; it is set by hand, like every other Worker secret. It is deliberately not in
the `requiredSecrets` fail-fast list — a missing token must not take the whole Worker down for a
once-a-day measurement.

A failed pull throws and is reported as a `release_download_counts` cron failure rather than silently
skewing the numbers, and the two failure shapes are separable. GitHub's own 403/429 raises
`GitHubReleasesRefusedError`, which carries `code: 'GITHUB_RELEASES_REFUSED'` and the upstream status,
so it reports as a handled 4xx logged at `warn` — expected upstream backpressure, with the message
recording whether a token was in play. Anything else stays an unhandled 500. Nothing is corrupted
either way: the throw happens before the D1 read/write, so the stored baseline is untouched and the
next successful run emits the accumulated delta. The distortion is in the daily series (a zero, then
a spike), not the running total.

### Diagnostic Log Endpoints

Two additional endpoints feed the `kind=log` / `kind=report` streams. Both accept unauthenticated
requests (no sign-in required), are rate-limited per user/IP, Zod-validated, and PostHog-Logs-only
— neither writes a PostHog product event:

| Endpoint                   | Stream                 | Rate limit    | Payload                                                                                                 |
| -------------------------- | ---------------------- | ------------- | ------------------------------------------------------------------------------------------------------- |
| `POST /telemetry/logs`     | Path A (`kind=log`)    | 120 req / 60s | `DiagnosticLogBatchSchema` — 1–50 redacted log lines                                                    |
| `POST /diagnostics/report` | Path B (`kind=report`) | 10 req / hour | `DiagnosticReportSchema` — ≤200 redacted lines + a redacted device/sync snapshot + the triggering error |

A malformed payload is rejected with `400 VALIDATION_ERROR`. Log only bounded validation categories and counts. A valid payload returns `202`. In
`development`, an unset `POSTHOG_KEY` makes `pushPostHogLogs` a silent no-op so local dev builds
never error-spam; in non-development environments (`staging` and `production`), `POSTHOG_KEY` is
enforced in `requiredSecrets` so a missing key fails loudly instead of silently blacking out
telemetry.

Both `/telemetry/logs` and `/diagnostics/report` attribute to an account when the desktop attaches
its optional verified bearer via `AccountBearerProvider` (see [Account identity](#account-identity))
while keeping `install_hash` distinct in the log record body; missing, expired, or timed-out tokens
degrade silently to anonymous delivery keyed on `install_hash`. `DiagnosticReportSchema.accountId`
is accepted for backward compatibility with older desktop builds but is **deliberately ignored** — a
body field is client-asserted, and it would feed a `distinct_id` whose `$identify` merge is
permanent, so identity comes only from the verified bearer. Rate limits key on hashed `installId`
with IP fallback. `/telemetry/batch` is unchanged by either endpoint.

## Performance

Tracking an event never blocks the caller. `Service::track` validates the event and appends it to
the in-memory queue and its journal; a timer flushes the queue every 30 s
(`FLUSH_INTERVAL`, `apps/desktop/src-tauri/src/shell/services.rs`). The renderer's
`trackTelemetry` is fire-and-forget and catches every error. On the sync server, PostHog event
capture and PostHog Logs pushes both run in `waitUntil` so neither can block the
`/telemetry/batch` response.

## Launch: note-readable mark

`apps/desktop/src/renderer/src/lib/launch-restore.ts` stamps a `performance.mark('memry:note-readable')`
when the note a launch restored has actually rendered its block tree, hooked to
BlockNote's `onEditorReady` rather than to component mount, because mount only proves the
CRDT binding started. `apps/desktop/src/renderer/src/lib/launch-marks.ts` sends it with the paint and
navigation timings to the `launch_report_renderer_marks` command
(`apps/desktop/src-tauri/src/commands/launch.rs`), which logs one
`renderer launch marks {json}` line to `main.log`. `scripts/launch-bench.mjs` reads that line
and reports the mark as `renderer_note_readable_ms`.

The mark is deliberately narrow. It fires only for the note the launch restored, only
once, and never for a note opened later in the session, so the metric cannot be inflated
by ordinary navigation.

The restored tab is read from `localStorage` before React renders, from the tab-state key
of the vault the window was created for. Rust records that vault when it creates the main
window (`StartupVault` in `apps/desktop/src-tauri/src/shell/vault_boot.rs`) and puts it
into the startup state the window receives before any page script runs, as
`window.__MEMRY_STARTUP__.startupVault` (`apps/desktop/src-tauri/src/startup.rs`).
`vaultService.getStartupPath()` reads it there. Reading the path costs no command round trip, so
it never waits behind the vault open. With several vaults, another vault's newer tab state cannot
be picked by mistake.

The mark is absent, rather than zero, whenever the launch restored something that is not a
note, or when the window opened on the vault picker. A median over launches must still
state how many runs carried the mark.
