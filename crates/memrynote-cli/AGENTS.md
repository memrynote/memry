# memrynote CLI guide

This crate builds `memrynote`, the command line for a user's vault, as a port of the TypeScript CLI in `apps/cli` (Step 35, #3552) on the desktop services of `memry-desktop`. It ships inside the app binary: the app runs this crate for everything after `--cli` (`apps/desktop/src-tauri/src/main.rs` calls `headless_args` and `run_headless`), and the `memrynote` shim runs the app binary that way, as Electron's shims did. Releases ship no separate CLI binary, because it would carry the same code twice (#7590). The `memrynote-cli` binary (`src/main.rs`) is for this crate's tests and `scripts/cli-bench.mjs` only; it has no `--version` or `--help`, which `run_headless` answers. A CLI change ships inside the next desktop release.

`apps/cli/src/run.ts` and `apps/cli/src/cli-support.ts` are the source of truth for commands, flags, output bytes and exit codes until Step 43 (#3560) freezes them. Read the TypeScript you port. The golden scenarios hold this crate to its output byte for byte.

## Layout

- `src/lib.rs` owns dispatch. `run` handles `version` and the four registry commands (`src/registry.rs`), then the migration guard, then opens the vault and runs the group. `group` has one match arm per command group of `route`: its `opener`, which reads the whole command line (subcommand and action, as `tags categories list` and `tags categories create` differ) and returns an `Opener`. Each `Opener` variant carries a runner typed on the handle its open gives: `Read` on `VaultContext`, `Writer` also on the `HeadlessWriter`, `Domain` also on the `HeadlessDomain`, so a runner cannot meet an open it did not ask for. A command `route` does not know fails with its usage.
- `src/context.rs` opens the vault. `check_app` refuses every command but the registry ones while the Electron import has not run. `open` serves read commands; `open_writer` serves note, folder and tag writes; `open_domain` serves the domain owners that take an `OpenVault` (tasks, inbox, calendar and the like). Both return their handle beside the `VaultContext`, read the device from `device-id.pub` in the app data folder and never make a key.
- `src/parse.rs` is `parseCli`, and `src/parse/stdin_json.rs` merges the `--stdin-json` input into it (#4862). `src/output.rs` is `print` and `formatHuman` with the rules of `JSON.stringify` and `Number.prototype.toString`.
- `src/shim.rs` is the terminal command shim (ported from `electron-final:src/main/cli/terminal-command.ts`) that the app installs through `memrynote_cli::shim`. `src/console.rs` attaches the parent console for a `--cli` launch of the GUI binary on Windows. `src/migrate_installer.rs` is `--cli migrate-installer`.
- `build.rs` reads the bundle identifier from `apps/desktop/src-tauri/tauri.conf.json`, so the command line and the app resolve one app data folder.

## Golden scenarios

`tests/golden/` holds the CLI to the TypeScript output. `tests/golden/generate.mjs` is the only code that runs the TypeScript CLI. It needs better-sqlite3 built for Node, so run `pnpm --filter @memry/desktop rebuild:node` first.

- `scenarios/<name>.json` holds a registry, seed files and steps of argv, with `{tmp}`, `{vault}` and `{home}` tokens. `node crates/memrynote-cli/tests/golden/generate.mjs` runs each scenario through the TypeScript CLI and writes `expected/<name>.json`. Regenerate `expected/`; never edit it by hand.
- A step's `outputs` lists the files it writes. `expected/` holds the SHA-256 of each file's text after the normalization below with every `YYYY-MM-DD` date as `<date>`, or `null` when the step left no file (`outputDigest` in `generate.mjs`, `output_digest` in `tests/golden.rs`).
- `manifest.json` lists every `case` label of the TypeScript command switches. Rerun it with `generate.mjs --manifest` when `apps/cli` gains a case. A switch with no entry in the script's `PREFIX` table fails the scan.
- Every command is ported. `tests/golden.rs` fails when a manifest entry has no scenario step, and when a source file brings back a not-ported answer.
- `deliberate-differences/<group>.json` records each place where the Rust output differs from the TypeScript output on purpose. Every entry fills `case`, `typescript`, `rust`, `approval` and `test`, and the named test pins the Rust behaviour. `approval` names where the difference was approved, such as a #3552 design or review comment or #4278; a difference with no approval stays a defect.
- `id-rules/<group>.txt` holds the id shapes the normalizer turns into `<idN>`, one regex per line (`#` starts a comment). `normalize.mjs` and `tests/golden.rs` both read the folder, and a rule names an id only as a whole run of `A-Za-z0-9_-`, so it needs no `\b` or anchors.
- `normalize.mjs` and the normalizer in `tests/golden.rs` must agree. `normalize-cases/<group>.json` holds them equal: each case's `input` is written by hand, and `generate.mjs` writes its `dirs` and `output`.

### How to add a command

Every shared list is split per group, so a change to one group touches only its own files and lines and merges cleanly beside the others.

1. `src/lib.rs`: declare a new module in its group's `// <group>` block; a new group gets its own block and a `group` arm, `<module>::opener`. Leave the other blocks, arms and the blank lines between them alone.
2. Test the group's opener (which command lines `Read`, `Writer` or `Domain`) in the group's own module with `crate::opener_of`, not in `lib.rs`.
3. `tests/golden/scenarios/<group>.json`: the scenario steps. Run `generate.mjs` to write `expected/<group>.json`.
4. `tests/golden/deliberate-differences/<group>.json`: the group's deliberate differences.
5. A new id shape: add `tests/golden/id-rules/<group>.txt` and a case in `tests/golden/normalize-cases/<group>.json` (`[{ "input": "..." }]`), then run `generate.mjs` to fill in the output.

Desktop CI (`.github/workflows/desktop-ci.yml`) fails on a stale `manifest.json` or `expected/` file (`generate.mjs --manifest --check` and `generate.mjs --check`), and Rust CI runs `tests/golden.rs`.

### Rust-only scenarios

`rust-only/scenarios/` and `rust-only/expected/` hold the scenarios of additions the TypeScript CLI never had: `version`, `--stdin-json` and `search --query` (#4862), and `null` clearing the dates of `tasks update` (#7709). `generate.mjs` does not read them, and `tests/golden.rs` runs them like the others. A step's `stdin` is the text `--stdin-json` reads. Their expected output has no oracle: write it from the Rust output after checking each line, and change it only with the behaviour. When Step 43 (#3560) retires the generator, they join `scenarios/` and `expected/`.

## Behavior

- The CLI writes to a real user vault. Every destructive operation requires `--yes`, as `notes delete`, `folders delete`, `vault remove` and `vault activity clear` do.
- `run_cli` returns 0 on success and 1 on any failure. Results go to stdout through `CliIo::out`, one line per call. A failure is one `CliError`, whose message is the whole stderr output, so piped output stays machine-readable.
- Print through `output::print`, so `--json` and human output keep the TypeScript bytes, key order and number format. `serde_json`'s own serializer does not match them.
- The crate reads stdin only for `--stdin-json`, through `CliIo::stdin`, to its end and at most `STDIN_JSON_MAX_BYTES`. A prompt, when one is needed, runs only when stdin is a terminal (`std::io::IsTerminal`), and a non-interactive run never waits for input.
- Read commands open the vault through `context::open` and never rewrite vault files. A command that writes returns `Opener::Writer` or `Opener::Domain` from its group's `opener` and runs through the app's own operation on that handle. Map core and note errors with `context::storage_error` and `context::notes_error`, which turn a vault the app holds past the busy timeout into `BUSY`.

## Compatibility

- Command names, flags, output shape and exit codes are a contract once shipped (root [Compatibility](../../AGENTS.md#compatibility)). Adding is fine. Renaming or removing one needs Kaan's request.
- The CLI opens a vault that the running app also opens, and that an older or newer app last wrote. It never runs the app's recovery and never creates core databases beside Electron data the import has not brought over (`src/context.rs`).
- The registry file `memry-config.json` belongs to the app. The registry commands edit only the fields they own (`tests/registry.rs`), and a bad file fails the command and stays as it is.

## Tests

Run the crate's tests from `crates/` with `cargo test -p memrynote-cli` (repo-root `.cargo/config.toml` sets `[env]` for all Cargo invocations). `tests/golden.rs` holds the scenarios and the coverage ratchet. `tests/context.rs`, `tests/notes_read.rs`, `tests/notes_write.rs`, `tests/registry.rs`, `tests/shim.rs` and `tests/legacy_shim.rs` cover what a scenario cannot, over real folders and the real binary. A deliberate difference gets its own test there.
