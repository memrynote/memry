#!/usr/bin/env node
// The sync-pass producer of `pnpm perf:gate` (Step 41, #3558): a fresh device's first sync of the
// 1,000-note bench vault against the miniflare Worker of `tests/sync-harness`, median of three
// runs, compared at service level (Kaan 13 Dec, #3558 Q1). It runs one side's bench and writes
// its report (SYNC_PASS_SHAPE in compare.mjs, which also defines the measured span) to `--out`:
//
//   node scripts/perf/run-sync-pass.mjs --side tauri|electron [--vault <seed1k vault>] --out <file>
//
//   tauri     `perf_sync_first_sync` in crates/memry-desktop/tests/perf_sync.rs, release build
//   electron  apps/desktop/src/main/sync/first-sync-perf.integration.test.ts, vitest
//             main-integration (rebuilds the desktop native modules for Node first)
//
// Without `--vault` it seeds one with `cargo xtask seed bench`. Exits 1 when the bench fails or
// its report does not read as the side's sync-pass report over the bench vault.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { readInputs } from './compare.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CRATES = path.join(ROOT, 'crates')
const DESKTOP = path.join(ROOT, 'apps/desktop')
const USAGE =
  'usage: node scripts/perf/run-sync-pass.mjs --side tauri|electron [--vault <dir>] --out <file>'

function run(command, args, options) {
  console.log(`sync pass: ${[command, ...args].join(' ')}`)
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`${command} ${args[0]}: ${result.error?.message ?? `exit ${result.status}`}`)
  }
}

/** The commands that measure `side` over `vault` and write its report to `out`. */
function benchCommands(side, vault, out) {
  const env = { ...process.env, MEMRY_BENCH_VAULT: vault, MEMRY_SYNC_PASS_OUT: out }
  if (side === 'tauri') {
    const test = ['--test', 'perf_sync', '--', '--ignored', '--exact', 'perf_sync_first_sync']
    return [
      [
        'cargo',
        ['test', '--release', '-p', 'memry-desktop', ...test, '--nocapture'],
        { cwd: CRATES, env }
      ]
    ]
  }
  const vitest = ['--config', 'config/vitest.config.ts', '--project', 'main-integration']
  return [
    ['bash', ['scripts/ensure-native.sh', 'node'], { cwd: DESKTOP }],
    [
      'pnpm',
      ['exec', 'vitest', 'run', ...vitest, 'first-sync-perf'],
      { cwd: DESKTOP, env: { ...env, MEMRY_PERF_SYNC: '1' } }
    ]
  ]
}

export function runSyncPass(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { side: { type: 'string' }, vault: { type: 'string' }, out: { type: 'string' } }
  })
  if (values.out === undefined || !['tauri', 'electron'].includes(values.side)) {
    throw new Error(USAGE)
  }
  const out = path.resolve(values.out)
  mkdirSync(path.dirname(out), { recursive: true })
  const scratch = mkdtempSync(path.join(path.dirname(out), '.sync-pass-'))
  try {
    const report = path.join(scratch, 'report.json')
    const vault = path.resolve(values.vault ?? path.join(scratch, 'vault'))
    if (values.vault === undefined) {
      run('cargo', ['xtask', 'seed', 'bench', '--vault', vault], { cwd: CRATES })
    }
    for (const [command, args, options] of benchCommands(values.side, vault, report)) {
      run(command, args, options)
    }
    const pass = readInputs({ 'sync-pass': report }, values.side)['sync-pass'].get('sync_pass_ms')
    if (!Number.isFinite(pass)) throw new Error(`${out}: ${pass}`)
    renameSync(report, out)
    console.log(`sync pass: ${values.side} median ${pass} ms, report ${out}`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runSyncPass(process.argv.slice(2))
  } catch (error) {
    console.error(`sync pass: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
