#!/usr/bin/env node
// The performance budget gate (Step 41, #3558): applies `perf/budgets.json` to the outputs of the
// Step 40 producers and exits 1 when a budgeted metric is over its limit or absent.
//
// Inputs (pass the ones you ran):
//   --launch <file>   the report `pnpm bench:launch` writes (`.perf/launch-bench-<time>.json`);
//                     the value is the metric's `summary` median, and every run must be tier 3.
//   --queries <file>  the stdout of `pnpm bench:queries` (`vault_queries`); the value is the p50.
// `--machine` names where the producers ran; only that machine's budgets apply.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const BUDGETS_PATH = fileURLToPath(new URL('../../perf/budgets.json', import.meta.url))
const USAGE =
  'Usage: node scripts/perf/compare.mjs --machine reference-mac [--launch <launch-bench json>] [--queries <vault_queries stdout>]'

// A wall clock from a dev or debug build is not comparable (`TIERS` in scripts/launch-bench.mjs).
const PACKAGED_TIER = 'packaged'
const QUERY_TABLE_TITLE = 'vault_queries:'
const QUERY_ROW_PATTERN = /^(.+?)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)$/

function readLaunch(file) {
  const report = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(report.runs) || report.runs.length === 0 || !Array.isArray(report.summary)) {
    throw new Error(`${file} is not a launch-bench report (no runs or summary)`)
  }
  const notPackaged = report.runs.filter((run) => run.tier !== PACKAGED_TIER)
  if (notPackaged.length > 0) {
    const runs = notPackaged.map((run) => `run ${run.run} is ${run.tier}`).join(', ')
    throw new Error(`${file}: ${runs}; launch budgets apply to a packaged (tier 3) build`)
  }
  return new Map(report.summary.map((row) => [row.key, row.median]))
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
    values.set(match[1], Number(match[3]))
  }
  return values
}

const READERS = { 'launch-bench': readLaunch, vault_queries: readQueries }

// Rounded so a float product (0.18 * 1.25 = 0.22499999999999998) does not fail an equal value.
export function limitOf(budget) {
  return budget.limit ?? Number((budget.baseline * budget.factor).toFixed(6))
}

function format(value) {
  return String(Number(value.toFixed(3)))
}

/** One row per budget of `machine`: `pass`, `fail`, `absent`, or `not run` (no input given). */
function evaluate(budgets, machine, outputs) {
  return budgets
    .filter((budget) => budget.machine === machine)
    .map((budget) => {
      const limit = limitOf(budget)
      const values = outputs[budget.producer]
      if (values === undefined) {
        return { budget, limit, value: null, result: 'not run' }
      }
      const value = values.get(budget.metric)
      if (!Number.isFinite(value)) {
        return { budget, limit, value: null, result: 'absent' }
      }
      return { budget, limit, value, result: value <= limit ? 'pass' : 'fail' }
    })
}

function table(rows) {
  const lines = [
    '| budget | metric | value | limit | result |',
    '| --- | --- | ---: | ---: | --- |'
  ]
  for (const { budget, limit, value, result } of rows) {
    const shown = value === null ? '-' : `${format(value)} ${budget.unit}`
    lines.push(
      `| ${budget.id} | ${budget.producer} ${budget.metric} | ${shown} | ${format(limit)} ${budget.unit} | ${result} |`
    )
  }
  return lines.join('\n')
}

function misses(rows, inputs) {
  return rows
    .filter((row) => row.result === 'fail' || row.result === 'absent')
    .map(({ budget, limit, value, result }) => {
      const budgetText = `${format(limit)} ${budget.unit} (${budget.id})`
      return result === 'absent'
        ? `${budget.metric} (${budget.producer}) is absent from ${inputs[budget.producer]}; its budget is ${budgetText}`
        : `${budget.metric} (${budget.producer}) is ${format(value)} ${budget.unit}, over its budget of ${budgetText}`
    })
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      machine: { type: 'string' },
      launch: { type: 'string' },
      queries: { type: 'string' }
    }
  })
  const inputs = { 'launch-bench': values.launch, vault_queries: values.queries }
  if (values.machine === undefined || Object.values(inputs).every((file) => file === undefined)) {
    throw new Error(USAGE)
  }
  const { budgets } = JSON.parse(readFileSync(BUDGETS_PATH, 'utf8'))
  if (!budgets.some((budget) => budget.machine === values.machine)) {
    throw new Error(`perf/budgets.json has no budget for machine "${values.machine}"`)
  }

  const outputs = {}
  for (const [producer, file] of Object.entries(inputs)) {
    if (file !== undefined) {
      outputs[producer] = READERS[producer](path.resolve(file))
    }
  }
  const rows = evaluate(budgets, values.machine, outputs)
  console.log(table(rows))
  const failures = misses(rows, inputs)
  for (const failure of failures) {
    console.error(`perf gate: ${failure}`)
  }
  return failures.length === 0 ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(`perf gate: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
