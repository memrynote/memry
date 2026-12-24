# Raycast extension guide

This directory owns the MemryNote Raycast extension (epic #4861), published to the Raycast Store. It is a thin UI over the `memrynote` command line that ships inside the Tauri app (`crates/memrynote-cli`, read its `AGENTS.md`), and it opens items in the app through `memry://` links.

## Package

- `apps/raycast` is a self-contained npm package with its own MIT `LICENSE` and a committed `package-lock.json`, because the Store builds it with npm inside this folder. It sits outside the pnpm workspace and imports only from its own folder and its npm dependencies.
- Prettier formats this folder (`.prettierrc`) because `ray lint` checks it; root `oxfmt` skips it. Root `pnpm lint` skips it, because its `@raycast/api` types resolve only after `npm ci` here; after `npm ci`, run the same oxlint from the repo root with `OXLINT_RAYCAST=1 pnpm exec oxlint --deny-warnings apps/raycast`, as Raycast CI does.
- `package.json` is the Raycast manifest. Steps of the epic edit its `commands[]` one at a time (serial group `raycast`).

## Layout

- `src/<command>.ts(x)`: one file per command, named after the command's `name`.
- `src/cli/run.ts` owns the process boundary: it is the only module that starts a process. It runs `execFile` with an argument array, no shell and a deadline, always passes `--json`, and sends every piece of user text as `--stdin-json` input. Callers use `runMemry(args, input)`.
- `src/cli/locate.ts` finds the CLI, first hit wins: the `CLI Path` preference, the app by bundle id `com.memrynote.memry` run as `<app>/Contents/MacOS/MemryNote --cli`, then a `memrynote` shim in `/usr/local/bin`, `/opt/homebrew/bin`, `~/.local/bin`. A shim whose target is gone counts as absent.
- `src/cli/readiness.ts` resolves `ready`, `not-installed`, `too-old`, `no-vault` or `ambiguous-vault` from `version` and `vault list` before a command's first call; `src/cli/readiness-ui.tsx` shows a non-ready state as a toast (no-view commands) or a screen (view commands). An Electron app is `too-old` and never runs, because its CLI opens the default vault before it rejects `version`.
- `src/links.ts` builds `memry://` links; `src/open-in-app.ts` opens one in the app the CLI came from.
- `src/dates.ts` owns local calendar days (`localDate`, `addDays`, `nextMonday`, `fromLocalDate`). Every date sent to the CLI comes from it, never from `toISOString`, because the CLI's default date is UTC. Zone tests use `inZone` (`src/zone-test-support.ts`) with a fake clock.
- `src/list-write.ts` runs a write from a list: the confirmation first, then the optimistic `mutate` and revalidation.

## Store rules

- Titles follow the Apple Style Guide: the extension title is a noun, a command title is `<Verb> <Noun>` in Title Case. A description is one sentence of 50 to 155 characters.
- English only, no analytics, no Keychain, no bundled or downloaded binaries, and preferences instead of a configure command.
- Every non-ready state names the fix and offers one action that performs it.
- Bodies are edited in the app: the extension creates and appends, and runs every CLI command that needs `--yes` behind a destructive `confirmAlert`.

## Sandbox vault

Tests and development runs use a sandbox: a vault that `vault init` created in a temp directory, passed as `--vault` or the `Vault` preference, with `MEMRY_APP_DATA_DIR` pointing at an empty temp folder so the vault registry is a sandbox too (`src/cli/test-support.ts` `sandbox`). The user's default vault and app data hold real data and stay untouched.

## Gates

- In this folder: `npm ci && npm run lint && npm run build && npm test`. `npm test` starts the real `memrynote-cli` binary: build it first with `cargo build -p memrynote-cli` in `crates/`, or set `MEMRYNOTE_CLI_BIN`.
- The process boundary is tested through that binary against a sandbox vault. A stub script or a mocked `@raycast/api` supplements that test.
- `.github/workflows/raycast-ci.yml` runs the gate on changes here and in `crates/memrynote-cli`. The repo gate in the root `AGENTS.md` stays green with this folder present.

## UI proof

Agents on a host without Raycast cannot open a command, so passing tests are not UI proof. Each PR body carries a "Manual UI checklist": the exact steps and the expected toast, HUD or screen for every state the change touches, run against a sandbox vault in Raycast or Tinycast with `npm run dev`.
