// The pre-commit half of `pnpm ipc:check`: runs only the checks a staged change can make stale.
// The Tauri bindings check links all of memry-tauri (the exporter calls `registry::builder()`,
// which names every command), so it costs a full memry-desktop + memry-tauri build. CI runs the
// whole `ipc:check` (Electron's in every Electron typecheck, Tauri's in the IPC bindings job of
// desktop-tauri-ci.yml), so a change this filter lets through still fails there.

import { execFileSync, spawnSync } from 'node:child_process'

import { isMain } from './release/is-main.mjs'

// Inputs of Electron's RPC bindings and invoke map (`@memry/desktop ipc:check`).
const ELECTRON_INPUT =
  /^(packages\/(contracts|rpc)\/|apps\/desktop\/src\/preload\/|apps\/desktop\/src\/main\/ipc\/|apps\/desktop\/src\/main\/.+-handlers\.ts$|apps\/desktop\/scripts\/generate-(rpc-bindings|ipc-invoke-map)\.(ts|js)$)/

// Inputs and outputs of the Rust tables generated from contracts (`ipc:check:tables`).
const TABLES_INPUT =
  /^(packages\/contracts\/|apps\/desktop-tauri\/scripts\/generate-(menu-table|ocr-language-data)\.mjs$|crates\/memry-desktop-kernel\/src\/shell\/menu_table\.generated\.rs$|crates\/memry-desktop\/src\/services\/ocr_languages\/data\.generated\.rs$)/

// The command lists, the exporter, and the generated outputs change the bindings whatever they hold.
const BINDINGS_INPUT =
  /^apps\/desktop-tauri\/(src-tauri\/src\/registry(\.rs$|\/)|src-tauri\/export-bindings\/src\/main\.rs$|src-tauri\/permissions\/app-all\.json$|src\/generated\/bindings\.ts$)/

// Every type and command in the bindings names specta in the file that defines it
// (`specta::Type`, `#[specta::specta]`, `tauri_specta::Event`), so a Rust file that mentions
// specta in neither its committed nor its staged version cannot change them.
const RUST_ROOTS = [
  'crates/memry-desktop/src',
  'crates/memry-desktop-kernel/src',
  'crates/memry-web/src',
  'apps/desktop-tauri/src-tauri/src'
]

const ELECTRON = ['--filter', '@memry/desktop', 'ipc:check']
const TAURI = ['--filter', '@memry/desktop-tauri', 'ipc:check']
const TAURI_TABLES = ['--filter', '@memry/desktop-tauri', 'ipc:check:tables']

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

// Files under RUST_ROOTS that mention specta in HEAD, or in the index when `tree` is null.
function filesMentioningSpecta(cwd, tree) {
  const where = tree ? ['-e', 'specta', tree] : ['--cached', '-e', 'specta']
  const result = spawnSync('git', ['grep', '-l', '-F', ...where, '--', ...RUST_ROOTS], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  // git grep exits 1 when nothing matches.
  if (result.status === 1) return []
  if (result.status !== 0) {
    throw new Error(
      `git grep ${tree ?? '--cached'} failed (${result.status}): ${result.stderr.trim()}`
    )
  }
  const prefix = tree ? `${tree}:` : ''
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(prefix.length))
}

/**
 * The `pnpm` argument lists the staged change needs, each with the staged path that needs it.
 * `--no-renames` lists a rename as its deleted and its added path, so both versions count.
 */
export function plannedIpcChecks(cwd = process.cwd()) {
  const staged = git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z'])
    .split('\0')
    .filter(Boolean)
  const specta = new Set([
    ...filesMentioningSpecta(cwd, null),
    ...filesMentioningSpecta(cwd, 'HEAD')
  ])
  const touchesBindings = (path) => BINDINGS_INPUT.test(path) || specta.has(path)

  const checks = []
  const electron = staged.find((path) => ELECTRON_INPUT.test(path))
  if (electron) checks.push({ args: ELECTRON, reason: electron })
  const bindings = staged.find(touchesBindings)
  const tables = staged.find((path) => TABLES_INPUT.test(path))
  if (bindings) checks.push({ args: TAURI, reason: bindings })
  else if (tables) checks.push({ args: TAURI_TABLES, reason: tables })
  return checks
}

function runCli() {
  for (const { args, reason } of plannedIpcChecks()) {
    console.log(`pre-commit: pnpm ${args.join(' ')} (staged ${reason})`)
    const result = spawnSync('pnpm', args, {
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}

if (isMain(import.meta)) {
  runCli()
}
