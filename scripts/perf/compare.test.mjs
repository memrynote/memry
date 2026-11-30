import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { summarize } from '../launch-bench.mjs'
import { limitOf } from './compare.mjs'

const COMPARE = fileURLToPath(new URL('./compare.mjs', import.meta.url))
const BUDGETS = fileURLToPath(new URL('../../perf/budgets.json', import.meta.url))
const dir = mkdtempSync(path.join(tmpdir(), 'perf-compare-test-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const FAST_RUN = {
  tier: 'packaged',
  timeline: { appReadyMs: 120, windowCreatedMs: 250, vaultOpenReadyMs: 480, rendererLoadedMs: 650 },
  renderer: { noteReadableMs: 1500 }
}

/** A report as `scripts/launch-bench.mjs` writes it, summarized by the bench itself. */
function launchReport(name, runs) {
  const records = runs.map((run, index) => ({ run: index + 1, ...run }))
  const file = path.join(dir, `${name}.json`)
  writeFileSync(file, JSON.stringify({ runs: records, summary: summarize(records) }))
  return file
}

/** The table `crates/memry-desktop/benches/vault_queries.rs` prints, after criterion's output. */
function queriesOutput(name, p50ByQuery) {
  const rows = Object.entries(p50ByQuery).map(
    ([query, p50]) =>
      `${query.padEnd(20)} ${'210'.padStart(8)} ${p50.toFixed(3).padStart(10)} ${(p50 * 1.1).toFixed(3).padStart(10)}`
  )
  const file = path.join(dir, `${name}.txt`)
  writeFileSync(
    file,
    [
      'search: one word        time:   [8.1 ms 8.2 ms 8.3 ms]',
      '',
      'vault_queries: 15000 notes, 5000 tasks, 2000 inbox items (p50 and p95 over every timed call)',
      `${'query'.padEnd(20)} ${'calls'.padStart(8)} ${'p50 ms'.padStart(10)} ${'p95 ms'.padStart(10)}`,
      ...rows,
      ''
    ].join('\n')
  )
  return file
}

const FAST_QUERIES = {
  'search: one word': 8.2,
  'search: two words': 9.1,
  'tasks: all view': 0.6,
  'inbox: list': 0.225
}

function gate(...args) {
  return spawnSync(process.execPath, [COMPARE, ...args], { encoding: 'utf8' })
}

describe('perf budget gate', () => {
  it('passes every reference-Mac budget at or under its limit', () => {
    const launch = launchReport('fast', [FAST_RUN, FAST_RUN, FAST_RUN])
    const queries = queriesOutput('fast', FAST_QUERIES)
    const result = gate('--machine', 'reference-mac', '--launch', launch, '--queries', queries)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.match(/\| pass \|$/gm)?.length, 9, result.stdout)
  })

  it('fails naming the metric, its value and its budget', () => {
    const slow = { ...FAST_RUN, renderer: { noteReadableMs: 1600 } }
    const launch = launchReport('slow', [slow, slow, FAST_RUN])
    const queries = queriesOutput('slow', { ...FAST_QUERIES, 'inbox: list': 0.3 })
    const result = gate('--machine', 'reference-mac', '--launch', launch, '--queries', queries)
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /renderer_note_readable_ms \(launch-bench\) is 1600 ms, over its budget of 1500 ms/
    )
    assert.match(
      result.stderr,
      /inbox: list \(vault_queries\) is 0\.3 ms, over its budget of 0\.225 ms/
    )
  })

  it('fails when a budgeted metric is absent from the output', () => {
    const noMark = { ...FAST_RUN, renderer: { noteReadableMs: null } }
    const launch = launchReport('no-mark', [noMark, noMark])
    const { 'tasks: all view': _dropped, ...withoutTasks } = FAST_QUERIES
    const queries = queriesOutput('no-tasks', withoutTasks)
    const result = gate('--machine', 'reference-mac', '--launch', launch, '--queries', queries)
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /renderer_note_readable_ms \(launch-bench\) is absent from .*no-mark\.json/
    )
    assert.match(result.stderr, /tasks: all view \(vault_queries\) is absent from .*no-tasks\.txt/)
  })

  it('refuses a launch report with a run that is not a packaged build', () => {
    const launch = launchReport('debug', [FAST_RUN, { ...FAST_RUN, tier: 'debug' }])
    const result = gate('--machine', 'reference-mac', '--launch', launch)
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /run 2 is debug; launch budgets apply to a packaged \(tier 3\) build/
    )
  })

  it('fails for a machine that has no budget', () => {
    const queries = queriesOutput('other-machine', FAST_QUERIES)
    const result = gate('--machine', 'ubuntu-22.04', '--queries', queries)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /no budget for machine "ubuntu-22\.04"/)
  })

  it('keeps the limits #3558 sets', () => {
    const { budgets } = JSON.parse(readFileSync(BUDGETS, 'utf8'))
    const limits = Object.fromEntries(budgets.map((budget) => [budget.id, limitOf(budget)]))
    assert.deepEqual(limits, {
      'cold-start-note-readable': 1500,
      'launch-app-ready': 150,
      'launch-window-created': 300,
      'launch-vault-open-ready': 500,
      'launch-renderer-loaded': 700,
      'query-search-one-word': 10.9375,
      'query-search-two-words': 10.9375,
      'query-tasks-all-view': 0.925,
      'query-inbox-list': 0.225
    })
  })
})
