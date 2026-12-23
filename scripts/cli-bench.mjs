#!/usr/bin/env node
// CLI bench (Step 35, #3552): times `vault list`, `vault status` and `notes list --limit 1000`
// through the built `memrynote-cli` binary, prints p50/p95 per command, and checks the binary's
// p50 against the Step 35 budgets. Report-only unless `--enforce`. Never writes into `--vault`:
// the CLI runs on its own copy.
//
//   node scripts/cli-bench.mjs [--cli <memrynote-cli>] [--vault <seed1k vault>] [--runs 20]
//                              [--enforce]
//
// Needs `pnpm seed1k` (writes ~/MemryBenchVault) and a vault the app has opened once: the command
// line lists the notes the app indexed, it does not scan the files.

import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

import { seedVaultRegistry } from '../apps/desktop-tauri/e2e/harness/seed-registry.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const LIST_LIMIT = 1000
const RUN_TIMEOUT_MS = 60_000

/** The Step 35 budgets: p50 on an M1 with the seed1k vault. */
export const COMMANDS = [
  { label: 'vault list', argv: ['vault', 'list'], budgetMs: 30 },
  { label: 'vault status', argv: ['vault', 'status'], budgetMs: 120 },
  {
    label: `notes list --limit ${LIST_LIMIT}`,
    argv: ['notes', 'list', '--limit', String(LIST_LIMIT)],
    budgetMs: 200
  }
]

const USAGE = `usage: node scripts/cli-bench.mjs [--cli <path>] [--vault <dir>] [--runs <n>] [--enforce]`

export function defaultCliPath(platform = process.platform) {
  const name = platform === 'win32' ? 'memrynote-cli.exe' : 'memrynote-cli'
  return path.join(REPO, 'crates', 'target', 'release', name)
}

export function parseArgs(argv, home = homedir()) {
  const options = {
    cli: defaultCliPath(),
    vault: path.join(home, 'MemryBenchVault'),
    runs: 20,
    enforce: false,
    help: false
  }
  const value = (index, flag) => {
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`)
    return next
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    switch (arg) {
      case '--cli':
        options.cli = path.resolve(value(index, arg))
        index += 1
        break
      case '--vault':
        options.vault = path.resolve(value(index, arg))
        index += 1
        break
      case '--runs': {
        const raw = value(index, arg)
        const runs = Number(raw)
        if (!Number.isInteger(runs) || runs < 1) {
          throw new Error(`--runs must be a whole number >= 1, got: ${raw}`)
        }
        options.runs = runs
        index += 1
        break
      }
      case '--enforce':
        options.enforce = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        throw new Error(`unknown argument: ${arg}\n${USAGE}`)
    }
  }
  return options
}

/** Nearest-rank percentile: the smallest sample with at least `p`% of the samples at or below it. */
export function percentile(samples, p) {
  if (samples.length === 0) throw new Error('no samples')
  const sorted = samples.toSorted((a, b) => a - b)
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[rank - 1]
}

export function summarize(samples) {
  return { p50: percentile(samples, 50), p95: percentile(samples, 95), runs: samples.length }
}

/** How many notes `--json notes list` printed. */
export function countListed(stdout) {
  const value = JSON.parse(stdout)
  if (!Array.isArray(value)) throw new Error('notes list --json did not print an array')
  return value.length
}

/**
 * The failed checks, as lines: a binary p50 at or over its budget, or a binary that listed fewer
 * notes than the limit (the timing then lists too few rows to mean anything).
 */
export function verdicts(results, listed) {
  const failures = []
  for (const { command, rust } of results) {
    if (rust.p50 >= command.budgetMs) {
      failures.push(
        `${command.label}: p50 ${formatMs(rust.p50)} is not under its ${command.budgetMs} ms budget`
      )
    }
  }
  if (listed.rust < LIST_LIMIT) {
    failures.push(
      `notes list: the binary listed ${listed.rust} notes, not ${LIST_LIMIT}. Open the vault in the app once so it indexes the files, then rerun.`
    )
  }
  return failures
}

function formatMs(ms) {
  return `${ms.toFixed(1)} ms`
}

export function formatTable(results) {
  const header = ['command', 'p50', 'p95', 'budget']
  const rows = results.map(({ command, rust }) => [
    command.label,
    formatMs(rust.p50),
    formatMs(rust.p95),
    `< ${command.budgetMs} ms`
  ])
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => row[column].length))
  )
  return [header, ...rows]
    .map((row) =>
      row
        .map((cell, column) =>
          column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column])
        )
        .join('  ')
    )
    .join('\n')
}

// --- running ------------------------------------------------------------------------------------

function run(launch, argv) {
  const started = performance.now()
  const result = spawnSync(launch.file, [...launch.args, ...argv], {
    cwd: launch.cwd,
    env: launch.env,
    encoding: 'utf8',
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024
  })
  const elapsed = performance.now() - started
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `${launch.name} ${argv.join(' ')} exited ${result.status}:\n${result.stderr.slice(-2000)}`
    )
  }
  return { elapsed, stdout: result.stdout }
}

/** One untimed run per command (the first open creates and migrates the databases), then `runs`. */
function bench(launch, runs) {
  const timings = COMMANDS.map((command) => {
    run(launch, command.argv)
    const samples = []
    for (let index = 0; index < runs; index += 1) samples.push(run(launch, command.argv).elapsed)
    return summarize(samples)
  })
  const listed = countListed(
    run(launch, ['notes', 'list', '--limit', String(LIST_LIMIT), '--json']).stdout
  )
  return { timings, listed }
}

function rustLaunch(options, work) {
  if (!existsSync(options.cli)) {
    throw new Error(
      `no memrynote-cli at ${options.cli}: build it (cargo build --release -p memrynote-cli) or pass --cli`
    )
  }
  if (!existsSync(path.join(options.vault, '.memry'))) {
    throw new Error(
      `no vault at ${options.vault}: run pnpm seed1k, open it in the app once, or pass --vault`
    )
  }
  const vault = path.join(work, 'rust-vault')
  cpSync(options.vault, vault, { recursive: true })
  const appData = path.join(work, 'rust-appdata')
  seedVaultRegistry(appData, vault)
  // An empty Electron profile: the migration guard (`context::check_app`) then lets the commands run.
  const profile = path.join(work, 'electron-profile')
  mkdirSync(profile)
  return {
    name: 'memrynote-cli',
    file: options.cli,
    args: [],
    cwd: work,
    env: { ...process.env, MEMRY_APP_DATA_DIR: appData, MEMRY_ELECTRON_PROFILE_DIR: profile }
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'memry-cli-bench-')))
  try {
    console.log(
      `memrynote-cli: ${options.cli}\nvault: ${options.vault}\nruns: ${options.runs} per command`
    )
    const rust = bench(rustLaunch(options, work), options.runs)
    const results = COMMANDS.map((command, index) => ({
      command,
      rust: rust.timings[index]
    }))
    console.log(`\n${formatTable(results)}\n`)
    console.log(`notes listed: memrynote-cli ${rust.listed}`)
    const failures = verdicts(results, { rust: rust.listed })
    if (failures.length === 0) {
      console.log('all budgets met')
      return 0
    }
    console.log(failures.map((line) => `FAIL ${line}`).join('\n'))
    return options.enforce ? 1 : 0
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
