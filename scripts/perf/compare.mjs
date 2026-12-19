#!/usr/bin/env node
// The performance budget gate (Step 41, #3558): applies `perf/budgets.json` to the outputs of the
// producers and exits 1 when a budget of the machine cannot be checked or is missed: a metric over
// its limit, absent, missing from a run, a producer with no reader or no input, or a ratio budget
// with no Electron number. It is the only place a wall-clock limit is asserted.
//
// Producer inputs (each one a budget of the machine names must be passed):
//   --launch <file>       `pnpm bench:launch` report (`.perf/launch-bench-<time>.json`), or the
//                         Electron bench's report of the same shape; median over `runs`, every run
//                         tier 3 and carrying the metric.
//   --queries <file>      the stdout of `pnpm bench:queries` (`vault_queries`); the p50.
//   --memory-home <file>  `cargo xtask measure-memory --out` JSON, `meta.scenario` home:
//   --memory-note <file>  `median.totalMiB` and `median.webviewMiB`; scenario note.
//   --ui-probe <file>     `run-ui-probe.mjs --json` report: `apps.<side>.metrics` (ms), one run.
//   --sync <file>         sync-pass JSON (SYNC_PASS_SHAPE below); median of `passMs` over `runs`.
// Reference values, each a values file (`writeValues`):
//   --electron <file>     Electron's numbers on the same machine, for `ratio-to-electron` budgets.
//   --ci-baseline <file>  the runner's committed Tauri numbers (`perf/ci-baselines/<runner>.json`):
//                         on a `ci-<runner>` machine every budget with `ciTolerance` also checks
//                         value <= baseline * (1 + ciTolerance). Without the file those rows are
//                         reported, not gated: the baselines are committed after two green runs.
// --machine is `reference-mac` or `ci-<runner>`; only budgets whose `machines` name it (or `ci`
// for any runner) apply. --values-out <file> writes the measured numbers as a values file; with no
// --machine it only does that (how an Electron run becomes `--electron` input). --side
// tauri|electron (default tauri) names the app the inputs are read for: the measure-memory
// `meta.build` and sync-pass `side` must match it, and ui-probe reads `apps.<side>`.
//
// SYNC_PASS_SHAPE: { producer: "sync-pass", side: "tauri"|"electron", level: "service",
//   expectedNotes: 1000, runs: [{ passMs, notesPresent }] }; a run short of notes has no value.
//   The span `passMs` measures, on both sides: a device A pushed the bench vault to the miniflare
//   Worker of `tests/sync-harness`; a fresh device B with the same account and vault starts sync
//   (Tauri: B's `SyncDriver` is built, Electron: `startSyncRuntime()`), and the span ends when
//   B is idle and caught up with 1,000 notes and no outstanding pushes. After stopping the
//   clock, verify every identity and decoded body against A before reporting notesPresent.
//   Exactly three fresh service runs per side. Producers: `run-sync-pass.mjs`.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { METRICS, median } from '../launch-bench.mjs'

const BUDGETS_PATH = fileURLToPath(new URL('../../perf/budgets.json', import.meta.url))
const USAGE =
  'Usage: node scripts/perf/compare.mjs --machine reference-mac|ci-<runner> [--launch <file>] [--queries <file>] [--memory-home <file>] [--memory-note <file>] [--ui-probe <file>] [--sync <file>] [--electron <values>] [--ci-baseline <values>] [--values-out <file>] [--side tauri|electron]'
const MACHINE_PATTERN = /^(?:reference-mac|ci-[a-z0-9][a-z0-9.-]*)$/

// A wall clock from a dev or debug build is not comparable (`TIERS` in scripts/launch-bench.mjs).
const PACKAGED_TIER = 'packaged'
// `pnpm seed1k`: the vault the sync pass is measured over (#3558 Context).
const BENCH_VAULT_NOTES = 1000
const QUERY_TABLE_TITLE = 'vault_queries:'
const QUERY_ROW_PATTERN = /^(.+?)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/

function readJson(file, producer) {
  const report = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(report.runs) || report.runs.length === 0) {
    throw new Error(`${file} is not a ${producer} report (no runs)`)
  }
  return report
}

// A reader maps each metric to its value, or to a string saying why the value is absent. Not a
// report's own summary: its median skips a run without the metric (`median` drops nulls).
function medianOverRuns(runs, metrics) {
  return new Map(
    metrics.map(({ key, read }) => {
      const samples = runs.map(read)
      const missing = samples.filter((value) => !Number.isFinite(value)).length
      return [
        key,
        missing === 0 ? median(samples) : `missing from ${missing} of ${samples.length} runs in`
      ]
    })
  )
}

export const LAUNCH_RUNS = 5

// `anyTier` reads an e2e build's report (launch-bench.mjs `classifyBuild` tags it `debug`): only
// for the report's e2e-vs-release row, never for a budget.
export function readLaunch(file, { anyTier = false, acceptance = true } = {}) {
  const { runs } = readJson(file, 'launch-bench')
  if (acceptance) {
    if (runs.length !== LAUNCH_RUNS) {
      throw new Error(`${file}: runs.length must be ${LAUNCH_RUNS}, got ${runs.length}`)
    }
    // Both benches discard warm-up and emit measured launches in order, starting at 1.
    for (const [index, record] of runs.entries()) {
      if (record?.run !== index + 1) {
        throw new Error(`${file}: runs[${index}].run must be ${index + 1}`)
      }
    }
  }
  if (anyTier) return medianOverRuns(runs, METRICS)
  const notPackaged = runs.filter((run) => run.tier !== PACKAGED_TIER)
  if (notPackaged.length > 0) {
    const listed = notPackaged.map((run) => `run ${run.run} is ${run.tier}`).join(', ')
    throw new Error(`${file}: ${listed}; launch budgets apply to a packaged (tier 3) build`)
  }
  return medianOverRuns(runs, METRICS)
}

function readQueries(file) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  const title = lines.findIndex((line) => line.startsWith(QUERY_TABLE_TITLE))
  if (title === -1) {
    throw new Error(`${file} has no "${QUERY_TABLE_TITLE}" table`)
  }
  const values = new Map()
  // The title, then the header, then one row per query until the first line that is not a row.
  for (const line of lines.slice(title + 2)) {
    const match = QUERY_ROW_PATTERN.exec(line.trim())
    if (match === null) {
      break
    }
    if (Number(match[2]) === 0) throw new Error(`${file}: ${match[1]} has zero calls`)
    values.set(match[1], Number(match[3]))
  }
  return values
}

export const MEMORY_RUNS = 3
export const MEMORY_IDLE_SECONDS = 60

function readMemory(file, scenario, side, acceptance) {
  const report = readJson(file, 'measure-memory')
  // A report from before `--scenario` and `--electron` names neither: Tauri, scenario home.
  const named = report.meta?.scenario ?? 'home'
  if (named !== scenario) {
    throw new Error(`${file} measured scenario "${named}", not "${scenario}"`)
  }
  const build = report.meta?.build ?? 'tauri'
  if (build !== side) {
    throw new Error(`${file} measured the ${build} build, not ${side}`)
  }
  if (acceptance) {
    if (report.meta?.runs !== MEMORY_RUNS || report.runs.length !== MEMORY_RUNS) {
      throw new Error(`${file}: meta.runs and runs.length must both be ${MEMORY_RUNS}`)
    }
    if (report.meta?.idleSeconds !== MEMORY_IDLE_SECONDS) {
      throw new Error(`${file}: meta.idleSeconds must be ${MEMORY_IDLE_SECONDS}`)
    }
    // With three runs, xtask's middle byte count rounds to the middle reported MiB value.
    for (const metric of ['totalMiB', 'webviewMiB']) {
      const samples = report.runs.map((run, index) => {
        const value = run?.subtotals?.[metric]
        if (!Number.isFinite(value)) {
          throw new Error(`${file}: runs[${index}].subtotals.${metric} must be finite`)
        }
        return value
      })
      const expected = median(samples)
      if (report.median?.[metric] !== expected) {
        throw new Error(`${file}: median.${metric} must match the sample median of ${expected} MiB`)
      }
    }
  }
  // #3558 Acceptance: the report shows the web view subtotal.
  if (!Number.isFinite(report.median?.webviewMiB)) {
    throw new Error(`${file} has no web view subtotal (median.webviewMiB)`)
  }
  return new Map([
    ['total_mib', report.median?.totalMiB],
    ['webview_mib', report.median?.webviewMiB]
  ])
}

// `scripts/perf/run-ui-probe.mjs` `--json`: `{ startedAt, os, arch, apps: { tauri|electron:
// { metrics, typing, switches, echo, commands } } }`, one run per app.
function readUiProbe(file, side, acceptance) {
  const report = JSON.parse(readFileSync(file, 'utf8'))
  if (report.apps === null || typeof report.apps !== 'object') {
    throw new Error(`${file} is not a run-ui-probe report (no "apps")`)
  }
  const app = report.apps[side]
  if (acceptance) {
    const probes = [
      ['typing', 'typing', 300, 'p95'],
      ['switches', 'note_switch', 50, 'p95']
    ]
    if (side === 'tauri') probes.push(['echo', 'echo', 3000, 'p99'])
    for (const [field, prefix, count, tail] of probes) {
      const stats = app?.[field]
      if (stats?.n !== count) {
        throw new Error(`${file}: apps.${side}.${field}.n must be ${count}`)
      }
      for (const rank of ['p50', tail]) {
        const metric = `${prefix}_${rank}_ms`
        const value = stats[rank]
        if (!Number.isFinite(value) || value < 0 || value !== app.metrics?.[metric]) {
          throw new Error(
            `${file}: apps.${side}.${field}.${rank} must be finite, nonnegative and match metrics.${metric}`
          )
        }
      }
    }
  }
  return new Map(Object.entries(app?.metrics ?? {}))
}

function readSyncPass(file, side) {
  const report = readJson(file, 'sync-pass')
  if (report.producer !== 'sync-pass' || report.expectedNotes !== BENCH_VAULT_NOTES) {
    throw new Error(
      `${file} is not a sync-pass report over the ${BENCH_VAULT_NOTES}-note bench vault (producer, expectedNotes)`
    )
  }
  if (report.side !== side) {
    throw new Error(`${file} measured the ${report.side} side, not ${side}`)
  }
  if (report.level !== 'service' || report.runs.length !== 3) {
    throw new Error(`${file}: sync-pass requires exactly three service runs`)
  }
  const pass = (run) =>
    run?.notesPresent === report.expectedNotes && run.passMs > 0 ? run.passMs : null
  return medianOverRuns(report.runs, [{ key: 'sync_pass_ms', read: pass }])
}

export const PRODUCERS = {
  'launch-bench': {
    option: 'launch',
    read: (file, _side, acceptance) => readLaunch(file, { acceptance })
  },
  vault_queries: { option: 'queries', read: readQueries },
  'memory-home': {
    option: 'memory-home',
    read: (file, side, acceptance) => readMemory(file, 'home', side, acceptance)
  },
  'memory-note': {
    option: 'memory-note',
    read: (file, side, acceptance) => readMemory(file, 'note', side, acceptance)
  },
  'ui-probe': { option: 'ui-probe', read: readUiProbe },
  'sync-pass': { option: 'sync', read: readSyncPass }
}

/** Producer outputs keyed by producer, each a Map of metric to value or to an absence reason. */
export function readInputs(inputs, side = 'tauri', { acceptance = true } = {}) {
  const values = {}
  for (const [producer, file] of Object.entries(inputs)) {
    if (file !== undefined) {
      values[producer] = PRODUCERS[producer].read(path.resolve(file), side, acceptance)
    }
  }
  return values
}

/** A values file: `{ meta, values: { <producer>: { <metric>: number } } }`, finite numbers only. */
export function writeValues(values, file, meta = {}) {
  const out = Object.fromEntries(
    Object.entries(values).map(([producer, metrics]) => [
      producer,
      Object.fromEntries([...metrics].filter(([, value]) => Number.isFinite(value)))
    ])
  )
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ meta, values: out }, null, 2)}\n`)
}

function readValues(file) {
  const { values } = JSON.parse(readFileSync(file, 'utf8'))
  if (values === null || typeof values !== 'object') {
    throw new Error(`${file} is not a values file (no "values" object)`)
  }
  return Object.fromEntries(
    Object.entries(values).map(([producer, metrics]) => [
      producer,
      new Map(Object.entries(metrics))
    ])
  )
}

// Rounded so a float product (0.18 * 1.25 = 0.22499999999999998) does not fail an equal value.
const round = (value) => Number(value.toFixed(6))

export function limitOf(budget) {
  return budget.limit ?? round(budget.baseline * budget.factor)
}

const format = (value) => String(Number(value.toFixed(3)))
export const appliesTo = (budget, machine) =>
  budget.machines.some((m) => m === machine || (m === 'ci' && machine.startsWith('ci-')))

function lookup(set, budget) {
  const value = set?.[budget.producer]?.get(budget.metric)
  return Number.isFinite(value) ? value : null
}

/**
 * One row per budget of `machine`, plus on a runner one `@ci-baseline` row per `ciTolerance`.
 * Results: `pass`, `report` (no baseline yet, not a failure), or a failure: `fail`, `absent`,
 * `no reader`, `not run`, `no electron`.
 */
function evaluate(budgets, machine, sets, files) {
  const rows = []
  const isRunner = machine.startsWith('ci-')
  for (const budget of budgets) {
    if (appliesTo(budget, machine)) rows.push(judge(budget, budget.comparison, sets, files))
    if (isRunner && budget.ciTolerance !== undefined) {
      rows.push(judge(budget, 'ci-baseline', sets, files))
    }
  }
  return rows
}

function judge(budget, comparison, sets, files) {
  const id = comparison === 'ci-baseline' ? `${budget.id}@ci-baseline` : budget.id
  const limit = comparison === 'ci-baseline' ? round(1 + budget.ciTolerance) : limitOf(budget)
  const row = { budget, id, comparison, limit, value: null, reference: null }
  if (!Object.hasOwn(PRODUCERS, budget.producer)) return { ...row, result: 'no reader' }
  const own = sets.tauri[budget.producer]
  if (own === undefined) return { ...row, result: 'not run' }
  const value = own.get(budget.metric)
  if (!Number.isFinite(value)) return { ...row, result: 'absent', reason: value }
  if (comparison === 'absolute') {
    const ok = budget.exclusive ? value < limit : value <= limit
    return { ...row, value, result: ok ? 'pass' : 'fail' }
  }
  const set = comparison === 'ci-baseline' ? sets.ciBaseline : sets.electron
  const file = comparison === 'ci-baseline' ? files.ciBaseline : files.electron
  if (set === null) {
    return comparison === 'ci-baseline'
      ? { ...row, value, result: 'report' }
      : { ...row, value, result: 'no electron', reason: 'no --electron values were passed' }
  }
  const reference = lookup(set, budget)
  if (reference === null) {
    const reason = `it is absent from ${file}`
    return {
      ...row,
      value,
      result: comparison === 'ci-baseline' ? 'absent' : 'no electron',
      reason
    }
  }
  if (comparison === 'ci-baseline' && reference === 0) {
    return { ...row, value, reference, result: value <= 0 ? 'pass' : 'fail' }
  }
  const ratio =
    comparison === 'ratio-to-electron' && budget.producer === 'vault_queries'
      ? value / reference
      : round(value / reference)
  return { ...row, value, reference, ratio, result: ratio <= limit ? 'pass' : 'fail' }
}

function limitText({ budget, comparison, limit }) {
  if (comparison === 'absolute') return `${budget.exclusive ? '< ' : ''}${limit} ${budget.unit}`
  if (comparison === 'ci-baseline') return `+${round(budget.ciTolerance * 100)}% baseline`
  return `${limit}x electron`
}

function table(rows, sets) {
  const lines = [
    '| budget | metric | value | reference | limit | result |',
    '| --- | --- | ---: | ---: | ---: | --- |'
  ]
  for (const row of rows) {
    const { budget, value, reference, ratio } = row
    const shown = value === null ? '-' : `${format(value)} ${budget.unit}`
    const multiple = ratio === undefined ? '' : ` (${format(ratio)}x)`
    const ref = reference === null ? '-' : `${format(reference)} ${budget.unit}${multiple}`
    lines.push(
      `| ${row.id} | ${budget.producer} ${budget.metric} | ${shown} | ${ref} | ${limitText(row)} | ${row.result} |`
    )
  }
  if (sets) {
    const subtotal = (side, producer) => {
      const value = side?.[producer]?.get('webview_mib')
      return Number.isFinite(value) ? `${format(value)} MiB` : '-'
    }
    lines.push('', '| Release WebView subtotal | Tauri | Electron |', '| --- | ---: | ---: |')
    for (const producer of ['memory-home', 'memory-note']) {
      lines.push(
        `| ${producer} webview_mib | ${subtotal(sets.tauri, producer)} | ${subtotal(sets.electron, producer)} |`
      )
    }
  }
  return lines.join('\n')
}

function miss(row, inputs) {
  const { budget, id, comparison, value, reference, ratio, result, reason } = row
  const name = `${budget.metric} (${budget.producer})`
  const budgetText = `${limitText(row)} (${id})`
  const shown = value === null ? '' : `${format(value)} ${budget.unit}`
  if (result === 'fail' && comparison === 'absolute') {
    return `${name} is ${shown}, ${budget.exclusive ? 'not under' : 'over'} its budget of ${budgetText}`
  }
  if (result === 'fail') {
    const against = comparison === 'ci-baseline' ? 'the runner baseline' : "Electron's"
    const multiple = ratio === undefined ? 'above' : `${format(ratio)}x`
    return `${name} is ${shown}, ${multiple} ${against} ${format(reference)} ${budget.unit}, over its budget of ${budgetText}`
  }
  if (result === 'no electron') {
    return `${name} cannot be compared with Electron: ${reason}; its budget is ${budgetText}`
  }
  if (result === 'absent' && comparison === 'ci-baseline' && value !== null) {
    return `${name} has no runner baseline: ${reason}; its budget is ${budgetText}`
  }
  if (result === 'absent') {
    return `${name} is ${reason ?? 'absent from'} ${inputs[budget.producer]}; its budget is ${budgetText}`
  }
  if (result === 'no reader') {
    return `${name} cannot be checked: compare.mjs has no reader for producer "${budget.producer}"; its budget is ${budgetText}`
  }
  return `${name} was not checked: no --${PRODUCERS[budget.producer].option} input was passed; its budget is ${budgetText}`
}

/**
 * The gate over `budgets` for `machine`, given producer input files keyed by producer and the
 * optional values files `electron` and `ciBaseline`.
 */
export function check(budgets, machine, inputs, { electron, ciBaseline, acceptance = true } = {}) {
  if (!MACHINE_PATTERN.test(machine) || !budgets.some((budget) => appliesTo(budget, machine))) {
    throw new Error(`perf/budgets.json has no budget for machine "${machine}"`)
  }
  const sets = {
    tauri: readInputs(inputs, 'tauri', { acceptance }),
    electron: electron === undefined ? null : readValues(electron),
    ciBaseline: ciBaseline === undefined ? null : readValues(ciBaseline)
  }
  const rows = evaluate(budgets, machine, sets, { electron, ciBaseline })
  const failures = rows
    .filter((row) => row.result !== 'pass' && row.result !== 'report')
    .map((row) => miss(row, inputs))
  const reported = rows.filter((row) => row.result === 'report').length
  const notes =
    reported === 0
      ? []
      : [`no runner baseline (--ci-baseline): ${reported} rows reported, not gated`]
  return { rows, table: table(rows, acceptance ? sets : null), failures, notes, values: sets.tauri }
}

export function loadBudgets() {
  return JSON.parse(readFileSync(BUDGETS_PATH, 'utf8')).budgets
}

function main(argv) {
  const producerOptions = Object.values(PRODUCERS).map(({ option }) => option)
  const { values } = parseArgs({
    args: argv,
    options: Object.fromEntries(
      [...producerOptions, 'machine', 'electron', 'ci-baseline', 'values-out', 'side'].map(
        (name) => [name, { type: 'string' }]
      )
    )
  })
  const inputs = Object.fromEntries(
    Object.entries(PRODUCERS).map(([producer, { option }]) => [producer, values[option]])
  )
  const noInput = Object.values(inputs).every((file) => file === undefined)
  if (noInput || (values.machine === undefined && values['values-out'] === undefined)) {
    throw new Error(USAGE)
  }
  const side = values.side ?? 'tauri'
  // The gate checks Tauri; Electron's numbers only become a values file.
  const sides = values.machine === undefined ? ['tauri', 'electron'] : ['tauri']
  if (!sides.includes(side)) throw new Error(USAGE)
  // Standalone comparisons and exports also read historical, non-acceptance runs.
  if (values.machine === undefined) {
    writeValues(readInputs(inputs, side, { acceptance: false }), values['values-out'], { side })
    return 0
  }
  const result = check(loadBudgets(), values.machine, inputs, {
    acceptance: false,
    electron: values.electron,
    ciBaseline: values['ci-baseline']
  })
  if (values['values-out'] !== undefined) {
    writeValues(result.values, values['values-out'], { machine: values.machine })
  }
  console.log(result.table)
  for (const note of result.notes) console.log(`perf gate: ${note}`)
  for (const failure of result.failures) console.error(`perf gate: ${failure}`)
  return result.failures.length === 0 ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(`perf gate: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
