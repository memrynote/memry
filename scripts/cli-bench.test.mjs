import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  COMMANDS,
  countListed,
  defaultCliPath,
  formatTable,
  parseArgs,
  percentile,
  summarize,
  verdicts
} from './cli-bench.mjs'

describe('parseArgs', () => {
  it('defaults to the release binary, the seed1k vault, 20 runs and tag v2026-10-15, report-only', () => {
    const options = parseArgs([], '/home/kaan')
    assert.equal(options.cli, defaultCliPath())
    assert.equal(options.vault, path.join('/home/kaan', 'MemryBenchVault'))
    assert.equal(options.runs, 20)
    assert.equal(options.tag, 'v2026-10-15')
    assert.equal(options.skipTs, false)
    assert.equal(options.enforce, false)
  })

  it('reads every flag', () => {
    const options = parseArgs(
      ['--cli', 'bin/cli', '--vault', 'v', '--runs', '5', '--tag', 'v1', '--skip-ts', '--enforce'],
      '/home/kaan'
    )
    assert.equal(options.cli, path.resolve('bin/cli'))
    assert.equal(options.vault, path.resolve('v'))
    assert.equal(options.runs, 5)
    assert.equal(options.tag, 'v1')
    assert.equal(options.skipTs, true)
    assert.equal(options.enforce, true)
  })

  it('rejects a missing value, a bad run count and an unknown flag', () => {
    assert.throws(() => parseArgs(['--cli']), /--cli needs a value/)
    assert.throws(() => parseArgs(['--vault', '--enforce']), /--vault needs a value/)
    assert.throws(() => parseArgs(['--runs', '0']), /--runs must be a whole number >= 1/)
    assert.throws(() => parseArgs(['--runs', '2.5']), /--runs must be a whole number >= 1/)
    assert.throws(() => parseArgs(['--fast']), /unknown argument: --fast/)
  })

  it('names the Windows binary with .exe', () => {
    assert.match(defaultCliPath('win32'), /memrynote-cli\.exe$/)
    assert.match(defaultCliPath('darwin'), /memrynote-cli$/)
  })
})

describe('stats', () => {
  it('takes the nearest-rank percentile of unsorted samples', () => {
    const samples = [20, 1, 19, 2, 18, 3, 17, 4, 16, 5, 15, 6, 14, 7, 13, 8, 12, 9, 11, 10]
    assert.equal(percentile(samples, 50), 10)
    assert.equal(percentile(samples, 95), 19)
    assert.equal(percentile(samples, 100), 20)
    assert.equal(percentile([7], 50), 7)
    assert.equal(percentile([7], 95), 7)
    assert.deepEqual(samples.slice(0, 3), [20, 1, 19], 'the samples stay in run order')
  })

  it('refuses an empty sample', () => {
    assert.throws(() => percentile([], 50), /no samples/)
  })

  it('summarizes p50, p95 and the run count', () => {
    assert.deepEqual(summarize([3, 1, 2, 4]), { p50: 2, p95: 4, runs: 4 })
  })
})

describe('countListed', () => {
  it('counts the notes the --json list printed', () => {
    assert.equal(countListed('[{"id":"a"},{"id":"b"}]\n'), 2)
    assert.equal(countListed('[]'), 0)
    assert.throws(() => countListed('{"notes":[]}'), /did not print an array/)
  })
})

const timing = (p50, p95 = p50) => ({ p50, p95, runs: 20 })
const [vaultList, vaultStatus, notesList] = COMMANDS

describe('verdicts', () => {
  it('keeps the Step 35 budgets', () => {
    assert.deepEqual(
      COMMANDS.map(({ label, budgetMs }) => [label, budgetMs]),
      [
        ['vault list', 30],
        ['vault status', 120],
        ['notes list --limit 1000', 200]
      ]
    )
  })

  it('passes p50s under budget and faster than the TypeScript CLI', () => {
    const results = [
      { command: vaultList, rust: timing(29.9), ts: timing(300) },
      { command: vaultStatus, rust: timing(80), ts: timing(400) },
      { command: notesList, rust: timing(150), ts: null }
    ]
    assert.deepEqual(verdicts(results, { rust: 1000 }), [])
  })

  it('fails a p50 at its budget, one slower than TypeScript, and a short note list', () => {
    const results = [
      { command: vaultList, rust: timing(30), ts: timing(300) },
      { command: vaultStatus, rust: timing(100), ts: timing(90) },
      { command: notesList, rust: timing(10), ts: timing(400) }
    ]
    assert.deepEqual(verdicts(results, { rust: 0 }), [
      'vault list: p50 30.0 ms is not under its 30 ms budget',
      'vault status: p50 100.0 ms is slower than the TypeScript CLI (90.0 ms)',
      'notes list: the binary listed 0 notes, not 1000. Open the vault in the app once so it indexes the files, then rerun.'
    ])
  })
})

describe('formatTable', () => {
  it('prints p50, p95, budget and the TypeScript ratio per command', () => {
    const table = formatTable([
      { command: vaultList, rust: timing(4, 5), ts: timing(300, 320) },
      { command: notesList, rust: timing(50, 60), ts: null }
    ])
    assert.deepEqual(table.split('\n'), [
      'command                      p50      p95    budget    ts p50    ts p95  ts/rust',
      'vault list                4.0 ms   5.0 ms   < 30 ms  300.0 ms  320.0 ms    75.0x',
      'notes list --limit 1000  50.0 ms  60.0 ms  < 200 ms         -         -        -'
    ])
  })
})
