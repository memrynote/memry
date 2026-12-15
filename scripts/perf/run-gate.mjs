#!/usr/bin/env node
// `pnpm perf:gate` (Step 41, #3558): runs the producers of every budget that applies to the
// machine, applies `perf/budgets.json` through compare.mjs, and writes `perf/reports/<date>-<os>.md`
// with the chip, the budget table and the startup and memory difference between the release
// build and the release-profile `e2e` build. Exits 1 on any miss unless --report-unbaselined reports
// numeric misses on a CI runner without a baseline.
//
//   pnpm perf:gate -- --app <release app> --e2e-app <release-profile e2e app> [--vault <dir>]
//     [--electron <values.json> | --electron-app <Electron release>] [--ci <runner>]
//     [--out <dir>] [--from <dir>] [--reports <dir>] [--baselines <dir>] [--ci-baselines <dir>]
//
// Every producer writes one file into the run directory (`--out`, default `.perf/gate-<time>/`)
// under its name in `producerSpecs`; `--from <dir>` skips the producers and gates an earlier run
// directory. A producer whose script is not on the branch yet, or that fails, leaves no file, so
// its budgets fail as not run. The run directory also gets `values.json` (the measured numbers, the
// shape of `perf/ci-baselines/<runner>.json`) and, with `--electron-app`, `electron-values.json`.
//
// Producers: `run-ui-probe.mjs --app tauri|both --vault --tauri-binary <e2e app> [--electron-app]
// --json <file>` (one run measures both apps: `electron-ui-probe.json` is not a run of its own,
// the Electron side is `apps.electron` of `ui-probe.json`), `electron-launch-bench.mjs --app
// [--vault] --runs 5` printing its report path as the last stdout line like `launch-bench.mjs`,
// `measure-memory [--scenario note] [--electron]`, and `run-sync-pass.mjs --side tauri|electron
// [--vault] --out <file>` (not on feat yet; SYNC_PASS_SHAPE in compare.mjs).
// Electron's two vault_queries rows come from `pnpm --filter @memry/desktop bench:list-100`.
//
// Electron numbers, in order: `--electron`; the `electron-*` files of the run directory;
// `<ci-baselines>/electron-<runner>.json` with `--ci`; else the one
// `<baselines>/electron-*.<platform>-<arch>.json` of this machine (default `perf/baselines`).

import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import {
  LAUNCH_RUNS,
  MEMORY_IDLE_SECONDS,
  MEMORY_RUNS,
  PRODUCERS as READERS,
  appliesTo,
  check,
  loadBudgets,
  readInputs,
  readLaunch,
  writeValues
} from './compare.mjs'
import { UI_EXIT } from './ui-probe-exits.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CRATES = path.join(ROOT, 'crates')
const OS_NAMES = { darwin: 'macos', win32: 'windows', linux: 'linux' }
// Its own profile: the release build's profile holds the tab state that build restores.
const E2E_PROFILE = path.join(os.tmpdir(), 'memry-launch-bench', 'profile-e2e')
// The longest producer, `cargo bench` with its build, takes minutes; a hung app never ends.
const PRODUCER_DEADLINE_MS = 60 * 60_000
const USAGE =
  'usage: pnpm perf:gate -- --app <release app> --e2e-app <e2e app> [--vault <dir>] [--electron <values> | --electron-app <app>] [--ci <runner>] [--out <dir>] | --from <dir>'

const node = (script, args, rest) => ({ command: process.execPath, script, args, ...rest })

/**
 * The producers of one run: `side` tauri feeds the budgets, e2e the difference row, electron the
 * ratios. `output` says how the file appears: `out` (the producer writes the file named by its
 * `outFlag`, default `--out`), `printed` (a
 * bench prints its report path as the last stdout line) or `stdout` (the stdout is the output).
 */
function producerSpecs({ app, e2eApp, electronApp, vault }) {
  const at = vault === undefined ? [] : ['--vault', vault]
  const launch = (script, appPath, extra = []) =>
    node(script, ['--app', appPath, ...at, '--runs', String(LAUNCH_RUNS), ...extra], {
      output: 'printed'
    })
  const memory = (appPath, scenario, extra = []) => ({
    command: 'cargo',
    cwd: CRATES,
    args: [
      'xtask',
      'measure-memory',
      '--app',
      appPath,
      ...at,
      '--runs',
      String(MEMORY_RUNS),
      '--idle',
      String(MEMORY_IDLE_SECONDS)
    ].concat(scenario === 'note' ? ['--scenario', 'note'] : [], extra),
    output: 'out'
  })
  const probe = node(
    'scripts/perf/run-ui-probe.mjs',
    [
      '--gate-exit-codes',
      '--app',
      electronApp === undefined ? 'tauri' : 'both',
      ...at,
      '--tauri-binary',
      e2eApp
    ].concat(electronApp === undefined ? [] : ['--electron-app', electronApp]),
    { output: 'out', outFlag: '--json' }
  )
  const sync = (side) =>
    node('scripts/perf/run-sync-pass.mjs', ['--side', side, ...at], { output: 'out' })
  const tauri = [
    { file: 'launch.json', producer: 'launch-bench', ...launch('scripts/launch-bench.mjs', app) },
    { file: 'memory-home.json', producer: 'memory-home', ...memory(app, 'home') },
    { file: 'memory-note.json', producer: 'memory-note', ...memory(app, 'note') },
    { file: 'ui-probe.json', producer: 'ui-probe', ...probe },
    {
      file: 'queries.txt',
      producer: 'vault_queries',
      command: 'cargo',
      cwd: CRATES,
      args: ['bench', '-p', 'memry-desktop', '--bench', 'vault_queries'],
      output: 'stdout'
    },
    { file: 'sync-pass.json', producer: 'sync-pass', ...sync('tauri') }
  ].map((spec) => ({ ...spec, side: 'tauri' }))
  const e2e = [
    {
      file: 'launch-e2e.json',
      producer: 'launch-bench',
      env: { MEMRY_E2E: '1' },
      ...launch('scripts/launch-bench.mjs', e2eApp, ['--profile', E2E_PROFILE])
    },
    { file: 'memory-home-e2e.json', producer: 'memory-home', ...memory(e2eApp, 'home') }
  ].map((spec) => ({ ...spec, side: 'e2e' }))
  const electron = [
    { producer: 'launch-bench', ...launch('scripts/perf/electron-launch-bench.mjs', electronApp) },
    { producer: 'memory-home', ...memory(electronApp, 'home', ['--electron']) },
    { producer: 'memory-note', ...memory(electronApp, 'note', ['--electron']) },
    { producer: 'sync-pass', ...sync('electron') }
  ].map((spec) => ({ ...spec, side: 'electron', file: `electron-${spec.producer}.json` }))
  electron.push({
    side: 'electron',
    producer: 'vault_queries',
    file: 'electron-vault_queries.txt',
    command: 'pnpm',
    args: ['--filter', '@memry/desktop', 'bench:list-100'],
    output: 'stdout'
  })
  // The Tauri run of run-ui-probe.mjs measures Electron too; read for the electron side.
  electron.push({ producer: 'ui-probe', side: 'electron', file: 'ui-probe.json', shared: true })
  return [...tauri, ...e2e, ...electron]
}

function producerEnv(spec) {
  // No producer inherits MEMRY_E2E: on an e2e build it moves the profile to the control file.
  const { MEMRY_E2E: _e2e, ...env } = process.env
  return { ...env, ...spec.env }
}

/**
 * Returns a private report line and the failure exit code. A failed producer (non-zero exit,
 * signal, timeout, spawn error) leaves no output even when it wrote a report: launch-bench
 * writes one and exits 1 when runs failed, and the survivors' median must not pass a budget.
 */
export function runProducer(spec, dir) {
  const file = path.join(dir, spec.file)
  if (spec.script !== undefined && !existsSync(path.resolve(ROOT, spec.script))) {
    return { line: `${spec.file}: not run, ${spec.script} is not on this branch` }
  }
  // A timed-out child can finish writing after its parent exits. Publish only on success.
  const pending = path.join(dir, 'pending', spec.file)
  if (spec.output === 'out') mkdirSync(path.dirname(pending), { recursive: true })
  const args = [
    ...(spec.script === undefined ? [] : [path.resolve(ROOT, spec.script)]),
    ...spec.args,
    ...(spec.output === 'out' ? [spec.outFlag ?? '--out', pending] : [])
  ]
  console.log(`perf gate: ${spec.file}: ${[spec.command, ...args].join(' ')}`)
  const result = spawnSync(spec.command, args, {
    cwd: spec.cwd ?? ROOT,
    env: producerEnv(spec),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: PRODUCER_DEADLINE_MS,
    stdio: ['ignore', spec.output === 'out' ? 'inherit' : 'pipe', 'inherit']
  })
  if (result.stdout) process.stdout.write(result.stdout)
  const failed = result.error !== undefined || result.status !== 0
  const status = result.error?.message ?? `exit ${result.status ?? result.signal}`
  if (failed) {
    rmSync(pending, { force: true })
    rmSync(file, { force: true })
    return {
      line: `${spec.file}: ${status}, output discarded`,
      exit: result.error || result.signal ? null : result.status
    }
  }
  if (spec.output === 'out' && existsSync(pending)) renameSync(pending, file)
  if (spec.output === 'stdout') writeFileSync(file, result.stdout ?? '')
  if (spec.output === 'printed') {
    const printed = (result.stdout ?? '').trim().split(/\r?\n/).at(-1) ?? ''
    if (printed.endsWith('.json') && existsSync(printed)) copyFileSync(printed, file)
  }
  return { line: `${spec.file}: ${status}${existsSync(file) ? '' : ', no output'}` }
}

// The workflow maps only these gate failures to public labels before evidence exists.
class QueryPreparationError extends Error {
  constructor(exitCode, message) {
    super(message)
    this.exitCode = exitCode
  }
}

// Only the hosted gate opts in. Check the compiler too: an emulated toolchain can
// report a different host from the runner, even when the target is installed.
function prepareQueries(runner, target, query) {
  const native = {
    'macos-15': 'macOS/ARM64/aarch64-apple-darwin',
    'windows-2022': 'Windows/X64/x86_64-pc-windows-msvc',
    'ubuntu-22.04': 'Linux/X64/x86_64-unknown-linux-gnu',
    'windows-11-arm': 'Windows/ARM64/aarch64-pc-windows-msvc'
  }
  const { RUNNER_ENVIRONMENT, RUNNER_OS, RUNNER_ARCH } = process.env
  if (
    RUNNER_ENVIRONMENT !== 'github-hosted' ||
    native[runner] !== `${RUNNER_OS}/${RUNNER_ARCH}/${target}`
  ) {
    throw new QueryPreparationError(80, 'Query target must match the native hosted runner')
  }
  const compiler = spawnSync('rustc', ['-vV'], { cwd: query.cwd, encoding: 'utf8' })
  if (
    compiler.error ||
    compiler.status !== 0 ||
    !compiler.stdout?.split(/\r?\n/).includes(`host: ${target}`)
  ) {
    throw new QueryPreparationError(81, 'Query target must match the native Rust host')
  }

  // Compile under the job deadline before any measurements. Only runProducer executes it.
  query.args.push('--target', target)
  const build = spawnSync(query.command, [...query.args, '--no-run'], {
    cwd: query.cwd,
    env: producerEnv(query),
    stdio: 'ignore'
  })
  if (build.error || build.status !== 0)
    throw new QueryPreparationError(82, 'Failed to precompile vault_queries')
}

const filesOf = (dir, side, specs, producers = Object.keys(READERS)) =>
  Object.fromEntries(
    specs
      .filter((spec) => spec.side === side && producers.includes(spec.producer))
      .filter((spec) => existsSync(path.join(dir, spec.file)))
      .map((spec) => [spec.producer, path.join(dir, spec.file)])
  )

function electronValues(options, dir, specs, machine, live) {
  if (options['electron-app'] === undefined && options.electron !== undefined)
    return options.electron
  // The shared ui-probe.json exists on Tauri-only runs too; only an Electron producer's own file
  // says Electron ran here.
  const ran = filesOf(
    dir,
    'electron',
    specs.filter((spec) => !spec.shared)
  )
  if (live || Object.keys(ran).length > 0) {
    const outputs = filesOf(dir, 'electron', specs)
    const file = path.join(dir, 'electron-values.json')
    writeValues(readInputs(outputs, 'electron'), file, { side: 'electron', machine })
    return file
  }
  if (options.ci !== undefined) {
    const file = path.join(options['ci-baselines'], `electron-${options.ci}.json`)
    return existsSync(file) ? file : undefined
  }
  const baselines = options.baselines
  const suffix = `.${process.platform}-${process.arch}.json`
  const found = existsSync(baselines)
    ? readdirSync(baselines).filter((name) => name.startsWith('electron-') && name.endsWith(suffix))
    : []
  if (found.length > 1) {
    throw new Error(`${baselines} has ${found.join(', ')}; pass --electron <file>`)
  }
  return found.length === 1 ? path.join(baselines, found[0]) : undefined
}

function chip() {
  try {
    if (process.platform === 'darwin') {
      return execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim()
    }
  } catch (error) {
    console.error(`perf gate: sysctl: ${error.message}; the chip is the model Node reports`)
  }
  return os.cpus()[0]?.model ?? 'unknown'
}

/** The e2e build minus the release build, for startup and idle memory (#3558 Design). */
function differenceTable(dir, specs) {
  const failures = []
  const read = (side) =>
    Object.fromEntries(
      Object.entries(filesOf(dir, side, specs, ['launch-bench', 'memory-home'])).map(
        ([producer, file]) => {
          try {
            // The e2e build's launch runs are `debug` by design; the row only reports them.
            const values =
              producer === 'launch-bench'
                ? readLaunch(file, { anyTier: side === 'e2e' })
                : readInputs({ [producer]: file })[producer]
            return [producer, values]
          } catch (error) {
            if (producer === 'memory-home') throw error
            console.error(`perf gate: ${side} difference row: ${error.message}`)
            return [producer, new Map()]
          }
        }
      )
    )
  const release = read('tauri')
  const e2e = read('e2e')
  const rows = [
    ['launch-bench', 'renderer_note_readable_ms', 'ms'],
    ['memory-home', 'total_mib', 'MiB'],
    ['memory-home', 'webview_mib', 'MiB']
  ].map(([producer, metric, unit]) => {
    const [a, b] = [release, e2e].map((set) => set[producer]?.get(metric))
    const cell = (value) => (Number.isFinite(value) ? `${Number(value.toFixed(3))} ${unit}` : '-')
    const complete = Number.isFinite(a) && Number.isFinite(b)
    if (!complete) failures.push(`incomplete e2e vs release: ${producer} ${metric}`)
    const diff = complete ? cell(b - a) : '-'
    return `| ${producer} ${metric} | ${cell(a)} | ${cell(b)} | ${diff} |`
  })
  const table = [
    '| metric | release | e2e | e2e - release |',
    '| --- | ---: | ---: | ---: |',
    ...rows
  ].join('\n')
  return { table, failures }
}

// Publish only keys selected by the checked-in budgets, never producer metadata or failure text.
function writeEvidence(reports, result, differences, live, bootstrap, uiExit) {
  const tauri = { values: {} }
  const electron = { values: {} }
  for (const { budget, comparison, value, reference } of result.rows) {
    const { producer, metric } = budget
    if (Number.isFinite(value)) (tauri.values[producer] ??= {})[metric] = value
    if (live && comparison === 'ratio-to-electron' && Number.isFinite(reference)) {
      ;(electron.values[producer] ??= {})[metric] = reference
    }
  }
  const phase = Object.keys(UI_EXIT).find((name) => UI_EXIT[name] === uiExit)
  const summary = [
    bootstrap ? '## Bootstrap: numeric misses are report-only' : '## Enforced budgets',
    '',
    ...(result.values['ui-probe'] ? [] : [`UI probe failure: ${phase ?? 'unknown'}`, '']),
    result.table,
    '',
    '## E2e vs release',
    '',
    differences.table,
    ''
  ].join('\n')
  writeFileSync(path.join(reports, 'ci-summary.md'), summary)
  const evidence = live ? { tauri, electron } : { tauri }
  writeFileSync(path.join(reports, 'ci-values.json'), JSON.stringify(evidence) + '\n')
}

export function runGate(argv) {
  const { values: options } = parseArgs({
    args: argv,
    options: Object.fromEntries(
      ['app', 'e2e-app', 'vault', 'electron', 'electron-app', 'ci', 'out', 'from', 'reports']
        .map((name) => [name, { type: 'string' }])
        .concat([
          ['ci-evidence', { type: 'boolean' }],
          ['query-target', { type: 'string' }],
          ['report-unbaselined', { type: 'boolean' }],
          ['baselines', { type: 'string', default: path.join(ROOT, 'perf/baselines') }],
          ['ci-baselines', { type: 'string', default: path.join(ROOT, 'perf/ci-baselines') }]
        ])
    )
  })
  const fresh = options.from === undefined
  if (fresh && (options.app === undefined || options['e2e-app'] === undefined)) {
    throw new Error(USAGE)
  }
  const machine = options.ci === undefined ? 'reference-mac' : `ci-${options.ci}`
  const budgets = loadBudgets()
  const applies = budgets.filter((budget) => appliesTo(budget, machine))
  // A runner also checks every `ciTolerance` budget against its baseline (compare.mjs).
  const onRunner =
    options.ci === undefined ? [] : budgets.filter((b) => b.ciTolerance !== undefined)
  const needed = new Set([...applies, ...onRunner].map((b) => b.producer))
  const ratios = new Set(
    applies.filter((b) => b.comparison === 'ratio-to-electron').map((b) => b.producer)
  )
  const specs = producerSpecs({
    app: options.app,
    e2eApp: options['e2e-app'],
    electronApp: options['electron-app'],
    vault: options.vault
  }).filter((spec) =>
    spec.side === 'tauri'
      ? needed.has(spec.producer)
      : spec.side === 'e2e' || ratios.has(spec.producer)
  )
  const stamp = new Date().toISOString()
  const dir = path.resolve(
    options.from ?? options.out ?? path.join(ROOT, '.perf', `gate-${stamp.replaceAll(':', '-')}`)
  )
  // A stale output of an earlier run would stand in for a producer that fails this time.
  if (fresh && existsSync(dir) && readdirSync(dir).length > 0) {
    throw new Error(`${dir} is not empty; pass a new --out, or --from to gate it as it is`)
  }
  mkdirSync(dir, { recursive: true })
  // Record intent before launch: --from must not substitute history if every Electron producer fails.
  const marker = path.join(dir, 'live-electron')
  if (fresh && options['electron-app'] !== undefined) writeFileSync(marker, 'live A/B\n')
  const live = options['electron-app'] !== undefined || existsSync(marker)
  const toRun = specs.filter(
    (spec) => !spec.shared && (spec.side !== 'electron' || options['electron-app'])
  )
  if (fresh && options['query-target'] !== undefined) {
    const query = toRun.find((spec) => spec.side === 'tauri' && spec.producer === 'vault_queries')
    prepareQueries(options.ci, options['query-target'], query)
  }
  const ran = fresh
    ? toRun.map((spec) => ({ producer: spec.producer, ...runProducer(spec, dir) }))
    : [{ line: `gated ${dir} (--from)` }]

  const electron = electronValues(options, dir, specs, machine, live)
  const baseline =
    options.ci === undefined ? undefined : path.join(options['ci-baselines'], `${options.ci}.json`)
  const ciBaseline = baseline && existsSync(baseline) ? baseline : undefined
  const result = check(budgets, machine, filesOf(dir, 'tauri', specs), { electron, ciBaseline })
  const bootstrap = options['report-unbaselined'] && options.ci !== undefined && !ciBaseline
  if (bootstrap) result.notes.push('Bootstrap: numeric misses are reported, not gated.')
  const differences = differenceTable(dir, specs)
  if (options.ci !== undefined) result.failures.push(...differences.failures)
  writeValues(result.values, path.join(dir, 'values.json'), { machine, measuredAt: stamp })

  const osName = OS_NAMES[process.platform] ?? process.platform
  const report = [
    `# Perf gate ${stamp.slice(0, 10)} ${osName}-${process.arch}`,
    '',
    `- machine: ${machine}`,
    `- chip: ${chip()}`,
    `- app: ${options.app ?? '-'}; e2e app: ${options['e2e-app'] ?? '-'}`,
    `- electron: ${electron ?? 'none'}`,
    `- run directory: ${dir}`,
    '',
    '## Budgets',
    '',
    result.table,
    '',
    ...result.notes.map((note) => `Note: ${note}`),
    ...(result.failures.length === 0
      ? ['All budgets pass.']
      : ['## Misses', '', ...result.failures.map((failure) => `- ${failure}`)]),
    '',
    '## e2e build vs release build',
    '',
    differences.table,
    '',
    '## Producers',
    '',
    ...ran.map(({ line }) => `- ${line}`),
    ''
  ].join('\n')
  const reports = path.resolve(options.reports ?? path.join(ROOT, 'perf/reports'))
  mkdirSync(reports, { recursive: true })
  const reportFile = path.join(reports, `${stamp.slice(0, 10)}-${osName}.md`)
  writeFileSync(reportFile, report)
  if (options['ci-evidence']) {
    const uiExit = ran.find((run) => run.producer === 'ui-probe')?.exit
    writeEvidence(
      reports,
      result,
      differences,
      live && options.electron === undefined,
      bootstrap,
      uiExit
    )
  }

  console.log(result.table)
  for (const note of result.notes) console.log(`perf gate: ${note}`)
  for (const failure of result.failures) console.error(`perf gate: ${failure}`)
  console.log(`perf gate: report ${reportFile}`)
  if (result.failures.length === 0) return 0
  if (!bootstrap || differences.failures.length > 0) return 1
  const complete = result.rows.every((row) => {
    if (row.result === 'no electron') return electron === undefined && !live
    if (row.result === 'fail') return row.comparison === 'absolute' || Number.isFinite(row.ratio)
    return row.result === 'pass' || row.result === 'report'
  })
  return complete ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runGate(process.argv.slice(2))
  } catch (error) {
    console.error(`perf gate: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = error instanceof QueryPreparationError ? error.exitCode : 1
  }
}
