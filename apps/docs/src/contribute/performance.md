# Desktop performance

Use `pnpm perf:gate` to compare Tauri with Electron on the same machine. A startup time below 1,500 ms can still fail if Electron opens the note sooner. Check both rows in the report.

The [first-sync producer (#7618)](https://github.com/memrynote/memry/pull/7618) is pending. Without `scripts/perf/run-sync-pass.mjs`, a fresh reference run reports `not run` for sync and exits 1. You can still inspect the other rows. The proposed producer uses local Miniflare and verifies all 1,000 notes. The staging bootstrap benchmark is not a substitute.

## Run the gate

Run from the repository root on an idle machine. The reference Mac is an Apple M5 Pro with 48 GB of RAM. Without `--ci`, the gate applies `reference-mac` limits on **any** host. Results from the Windows and Ubuntu ARM virtual machines are diagnostic only because emulation changes the comparison. Use native x64 runners for Windows and Linux comparisons.

::: warning Use a disposable test account on the computer
The apps write to the vault. Never use an installed app, a personal vault, a signed-in profile, or your usual keychain. On macOS, use macOS 14 or later for separate web view storage. Run one gate at a time. The launch tools reuse temporary profile paths.
:::

1. Set `RELEASE` to the absolute path of a packaged Tauri release without the `e2e` feature. Keep it outside the build output directory.
2. Build the same revision with `pnpm --filter @memry/desktop-tauri build:e2e:perf`. Set `E2E` to the absolute path of that executable. The ordinary `build:e2e` is a debug build. The UI probe needs the test build's driver and echo command.
3. Unpack the latest Electron release at baseline capture in a temporary directory outside `/Applications`. Set `ELECTRON` to the absolute path of its app bundle or executable. Record the release tag with the results.
4. Create a fresh [benchmark vault](/contribute/testing#benchmark-vault). The seed command clears its target. Use a new directory for each run.

```bash
(
  set -eu
  unset MEMRY_DEVICE MEMRY_TEST_LOG_DIR MEMRY_E2E
  work=$(mktemp -d)
  export MEMRY_APP_DATA_DIR="$work/app-data"
  export MEMRY_ELECTRON_PROFILE_DIR="$work/empty-electron-profile"
  pnpm seed1k --count=1000 --seed=42 --vault="$work/vault"
  pnpm perf:gate --app "${RELEASE:?}" --e2e-app "${E2E:?}" \
    --electron-app "${ELECTRON:?}" --vault "$work/vault" \
    --out "$work/run" --reports "$work/reports"
)
```

Pass `--vault` explicitly. The UI probe requires it. Use absolute paths because some commands run from `crates/`. A fresh run requires an empty or new `--out` directory.

To reuse Electron measurements, replace `--electron-app` with `--electron /absolute/path/to/electron-values.json`. Match the machine, release, corpus, and method. On a non-CI run without either option or local Electron outputs, the gate looks for a single `perf/baselines/electron-*.<platform>-<arch>.json`. A matching filename alone does not establish comparability.

## Read the report

Open the Markdown file printed after `perf gate: report`. The defaults are `perf/reports/<date>-<os>.md` and `.perf/gate-<time>/` for raw output. Use separate report directories to keep same-day runs. Check the chip, machine, app paths, and Electron source before comparing values.

1. **Producers** lists the commands' outcomes. A failed command loses its output. Check this section first for a missing measurement.
2. **Budgets** shows the Tauri value, reference, limit, and result. The ratio is Tauri divided by the reference. For example, `0.6x` passes a time limit of `1x` but fails the memory limit of `0.5x`.
3. **Misses** explains each failure. `fail` means a measured miss. `not run`, `absent`, `no reader`, and `no electron` mean the comparison lacks evidence. All five make the local gate exit 1. Fix the input or profile the failing operation before running again.
4. **e2e build vs release build** subtracts release from the test build for note startup, home memory, and its web view subtotal. A positive difference means extra time or memory. A dash means missing data. These differences do not replace release measurements.

To recheck saved outputs without launching either app, set `RUN` to a **copy** of the original run directory. Keep the raw files, not just `values.json`. Replay rewrites the values files and labels the new report with the current host and date.

```bash
pnpm perf:gate --from "${RUN:?}" --reports "$RUN/recheck"
```

Repeat any original `--electron` and `--ci` options. For a live comparison, keep the Electron outputs and the shared `ui-probe.json` in the copy.

## Check the limits

[perf/budgets.json](https://github.com/memrynote/memry/blob/feat/tauri-v2/perf/budgets.json) defines the runtime checks. The p50 is the median. The p95 and p99 describe the slower end of the samples.

| Measurement               | Reference Mac limit                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cold start                | Median `renderer_note_readable_ms` from navigation start over five launches after warm-up, at most 1,500 ms and no slower than Electron. Every run needs the restored note mark.                                |
| Launch phases             | App ready by 150 ms, window created by 300 ms, vault ready by 500 ms, renderer loaded by 700 ms.                                                                                                                |
| Idle memory               | Median total across three runs after 60 seconds idle, at most half of Electron in each scenario: home and one open note. Include the app, web views, GPU, and helpers. Both reports need the web view subtotal. |
| Typing and note switching | For 300 characters in a 5,000-word note and 50 switches, each p50 and p95 must be no slower than Electron. Check three consecutive runs for acceptance.                                                         |
| Command round trip        | After 500 warm-ups, 3,000 echo calls. Strictly below 1 ms at p50 and 5 ms at p99. CI uses 2 ms and 10 ms.                                                                                                       |
| First sync                | Median of three service runs over 1,000 notes, no slower than Electron.                                                                                                                                         |

For `vault_queries`, compare p50 for one-word and two-word search against 8.75 ms × 1.25 and graph data against 34.45 ms × 1.25. Vector search at k = 30 has a 10 ms limit. The 100-row task and inbox pages include totals and must match or beat the corresponding Electron queries (`pnpm --filter @memry/desktop bench:list-100`). Do not apply the 1.25 factor to renderer commands.

The gate does not certify every operation in [perf/hot-paths.json](https://github.com/memrynote/memry/blob/feat/tauri-v2/perf/hot-paths.json). Check the row's corpus, command, and budget separately. A null `tauriResult` is not a pass.

### Check runner coverage

Use `--ci macos-15`, `--ci windows-2022`, or `--ci ubuntu-22.04` for the corresponding runner. These compare startup, memory, typing, and switching against Electron. The runner's saved Electron file is `perf/ci-baselines/electron-<runner>.json`.

Rows ending in `@ci-baseline` instead compare against Tauri in `perf/ci-baselines/<runner>.json`. They allow 15% growth for startup and memory and 25% for queries, typing, and switching. Without that file, `report` means the gate did not enforce the comparison. Check these rows even if the summary says all budgets pass.

The [CI workflow (#7600)](https://github.com/memrynote/memry/pull/7600) is pending. It proposes `ELECTRON_AB=true` for live comparisons on supported runners and `false` for saved values. Its initial `--report-unbaselined` runs can report numeric misses without failing the job. Read the comparisons before treating a green job as evidence.

## Check installers separately

Set `VERSION` to the version in the asset names and `ASSETS` to the staged release directory. The first command lists expected names without checking files. The second checks sizes in bytes.

```bash
node scripts/perf/check-installer-size.mjs --list --version "${VERSION:?}" --set release
node scripts/perf/check-installer-size.mjs "${ASSETS:?}" --version "$VERSION" --set release
```

Each installer must fit its platform limit: macOS 100 MiB, Windows 110 MiB, Linux 180 MiB. The default `--set ci` omits Windows. Use `--set linux` for the AppImage and its update package. Required `-full.nupkg` files have no size limit. A missing required file or an oversized installer makes the check exit 1.
