import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// Schema of `perf/hot-paths.json` (#3558 Design, Files): one row per hot path with its Parity
// row, owner step, corpus, harness command, budgets, Electron baseline and Tauri result. A budget
// is an absolute limit, a ratio to the row's Electron baseline, or a pass or fail invariant with
// the test that proves it. The baseline and the result stay null until a gate run measures them.

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const { rows } = JSON.parse(readFileSync(`${ROOT}perf/hot-paths.json`, 'utf8'))

const ROW_KEYS = [
  'id',
  'hotPath',
  'parity',
  'ownerStep',
  'ownerIssue',
  'corpus',
  'harness',
  'harnessGap',
  'budgets',
  'electronBaseline',
  'tauriResult'
]
const BUDGET_KEYS = {
  absolute: ['kind', 'metric', 'statistic', 'limitMs', 'source'],
  'ratio-to-electron': ['kind', 'metric', 'statistic', 'ratio', 'source'],
  invariant: ['kind', 'invariant', 'test', 'source']
}
const STATISTICS = new Set(['p50', 'p95', 'p99', 'median', 'max'])
// Step NN of epic #3517 is issue #(3517 + NN): Step 01 is #3518, Step 41 is #3558.
const EPIC = 3517

// The hot paths #3558 Context carries; each needs at least one row.
const HOT_PATHS = [
  'per-keystroke CRDT update round trip and fan-out',
  'write-back serialization cost',
  'markdown seed parse',
  'notes tree with 10,000 rows',
  'folder view `list-with-properties` per keystroke',
  'search at 10,000 documents',
  'graph data build',
  '`tasks:list` per-row counts (N+1 risk)',
  '5,000-task list scroll',
  'calendar `get-range` on every navigation',
  'inbox `findDuplicateByContent`',
  'first-sync bulk apply (500-item pages, 16 concurrent bodies)',
  'Argon2id derivation off the UI thread',
  'attachment chunking without buffering',
  'zip import streaming',
  'first window reveal',
  'quick capture and sticky open latency',
  'sticky draft saves',
  'config writes (whole-file rewrite per set)',
  'renderer boot and font enumeration',
  'vault open index build',
  'embedding model load never on the flush barrier',
  'per-token agent event fan-out',
  '`memry-file` streaming'
]

// Kaan, 18 Nov (#3558 Context): the nine paths no issue budgets are not slower than the Electron
// baseline of the same row.
const DEFAULT_RATIO_PATHS = [
  'write-back serialization cost',
  'notes tree with 10,000 rows',
  'inbox `findDuplicateByContent`',
  'first window reveal',
  'quick capture and sticky open latency',
  'config writes (whole-file rewrite per set)',
  'renderer boot and font enumeration',
  'per-token agent event fan-out',
  '`memry-file` streaming'
]

/** @param {string[]} values */
const sorted = (values) => values.toSorted((a, b) => a.localeCompare(b))
const isText = (value) => typeof value === 'string' && value.trim() !== ''

function checkResult(row, field) {
  const result = row[field]
  if (result === null) return
  assert.deepEqual(
    sorted(Object.keys(result)),
    ['machine', 'source', 'values'],
    `${row.id}.${field}`
  )
  assert.ok(isText(result.machine) && isText(result.source), `${row.id}.${field}: machine, source`)
  assert.ok(Array.isArray(result.values) && result.values.length > 0, `${row.id}.${field}.values`)
  for (const value of result.values) {
    assert.deepEqual(
      sorted(Object.keys(value)),
      ['metric', 'ms', 'statistic'],
      `${row.id}.${field}`
    )
    assert.ok(Number.isFinite(value.ms) && value.ms >= 0, `${row.id}.${field}: ${value.metric} ms`)
    assert.ok(
      row.budgets.some((b) => b.metric === value.metric && b.statistic === value.statistic),
      `${row.id}.${field}: ${value.metric} ${value.statistic} is no budget of the row`
    )
  }
}

describe('perf/hot-paths.json', () => {
  it('has unique kebab-case ids and exactly the row fields', () => {
    const ids = rows.map((row) => row.id)
    assert.equal(new Set(ids).size, ids.length, 'duplicate id')
    for (const row of rows) {
      assert.match(row.id, /^[a-z0-9]+(-[a-z0-9]+)*$/)
      assert.deepEqual(sorted(Object.keys(row)), sorted(ROW_KEYS), row.id)
      assert.ok(isText(row.hotPath) && isText(row.corpus), `${row.id}: hotPath, corpus`)
    }
  })

  it('names a Parity row and an owner step whose issue is the step of epic #3517', () => {
    for (const row of rows) {
      assert.match(row.parity, /^inv\d{2}#\d+$/, row.id)
      assert.ok(Number.isInteger(row.ownerStep) && row.ownerStep > 0, `${row.id}: ownerStep`)
      assert.equal(row.ownerIssue, EPIC + row.ownerStep, `${row.id}: Step ${row.ownerStep}`)
    }
  })

  it('names a harness command, or says what is missing', () => {
    for (const row of rows) {
      for (const field of ['harness', 'harnessGap']) {
        assert.ok(row[field] === null || isText(row[field]), `${row.id}.${field}`)
      }
      assert.ok(row.harness !== null || row.harnessGap !== null, `${row.id}: no harness, no gap`)
    }
  })

  it('gives every row budgets of a known kind, each once and with its source', () => {
    for (const row of rows) {
      assert.ok(Array.isArray(row.budgets) && row.budgets.length > 0, `${row.id}: budgets`)
      const seen = new Set()
      for (const budget of row.budgets) {
        const keys = BUDGET_KEYS[budget.kind]
        assert.ok(keys, `${row.id}: kind ${budget.kind}`)
        assert.deepEqual(sorted(Object.keys(budget)), sorted(keys), `${row.id}: ${budget.kind}`)
        assert.ok(isText(budget.source), `${row.id}: source`)
        const key = JSON.stringify([
          budget.kind,
          budget.metric ?? budget.invariant,
          budget.statistic
        ])
        assert.ok(!seen.has(key), `${row.id}: duplicate budget ${key}`)
        seen.add(key)
        if (budget.kind === 'invariant') {
          assert.ok(isText(budget.invariant), `${row.id}: invariant`)
          continue
        }
        assert.ok(isText(budget.metric), `${row.id}: metric`)
        assert.ok(STATISTICS.has(budget.statistic), `${row.id}: ${budget.statistic}`)
        const limit = budget.kind === 'absolute' ? budget.limitMs : budget.ratio
        assert.ok(Number.isFinite(limit) && limit > 0, `${row.id}: ${budget.metric} limit`)
      }
    }
  })

  it('names an invariant test that exists, or says in harnessGap why there is none', () => {
    for (const row of rows) {
      for (const budget of row.budgets.filter((b) => b.kind === 'invariant')) {
        if (budget.test === null) {
          assert.ok(row.harnessGap !== null, `${row.id}: invariant without test or gap`)
          continue
        }
        const [file, name, ...rest] = budget.test.split('::')
        assert.ok(isText(file) && isText(name) && rest.length === 0, `${row.id}: ${budget.test}`)
        const path = `${ROOT}${file}`
        assert.ok(existsSync(path), `${row.id}: ${file} does not exist`)
        assert.ok(readFileSync(path, 'utf8').includes(name), `${row.id}: ${name} is not in ${file}`)
      }
    }
  })

  it('records results only for budgeted metrics, with the Electron side of every ratio', () => {
    for (const row of rows) {
      checkResult(row, 'electronBaseline')
      checkResult(row, 'tauriResult')
      if (row.tauriResult === null) continue
      for (const budget of row.budgets.filter((b) => b.kind === 'ratio-to-electron')) {
        const measured = (result) =>
          result?.values.some((v) => v.metric === budget.metric && v.statistic === budget.statistic)
        if (!measured(row.tauriResult)) continue
        assert.ok(
          measured(row.electronBaseline),
          `${row.id}: ${budget.metric} has no Electron side`
        )
      }
    }
  })

  it('has a row for every hot path #3558 carries, and no other path', () => {
    assert.deepEqual(
      sorted([...new Set(rows.map((row) => row.hotPath))]),
      sorted([
        ...HOT_PATHS,
        // Owner budgets #3558 Context lists for a path its list does not name.
        // The in-process list page is distinct from the renderer search (#3558).
        'inbox list page with tags and total',
        'inbox list search over 5,000 items',
        'markdown import of the 1,000-note bench folder',
        // #3538 Performance budgets for task commands other than `tasks:list`.
        'task commands over 5,000 tasks',
        // #3545 Performance budgets for the MCP server and the transcript load.
        'agent MCP request handling',
        'agent conversation open'
      ])
    )
  })

  it('holds the nine unbudgeted paths to the Electron baseline of the same row', () => {
    for (const hotPath of DEFAULT_RATIO_PATHS) {
      const budgets = rows.filter((row) => row.hotPath === hotPath).flatMap((row) => row.budgets)
      assert.ok(
        budgets.some((b) => b.kind === 'ratio-to-electron' && b.ratio === 1),
        `${hotPath}: no "not slower than Electron" budget`
      )
    }
  })
})
