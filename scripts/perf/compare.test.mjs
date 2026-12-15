import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { INSTALLER_LIMIT_BYTES, LINUX_INSTALLER_LIMIT_BYTES } from './check-installer-size.mjs'
import { check, limitOf, loadBudgets } from './compare.mjs'
import {
  ELECTRON_VALUES,
  FAST_QUERIES,
  FAST_RUN,
  fixtures,
  probeApp,
  stats
} from './fixtures.test-helper.mjs'

const COMPARE = fileURLToPath(new URL('./compare.mjs', import.meta.url))
const dir = mkdtempSync(path.join(tmpdir(), 'perf-compare-test-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const make = fixtures(dir)

function gate(...args) {
  return spawnSync(process.execPath, [COMPARE, ...args], { encoding: 'utf8' })
}

/** Every reference-Mac input, fast, with `over` replacing single inputs by flag. */
function referenceArgs(name, over = {}) {
  const inputs = {
    '--machine': 'reference-mac',
    '--launch': make.launch(`${name}-launch`, [FAST_RUN, FAST_RUN, FAST_RUN]),
    '--queries': make.queries(`${name}-queries`, FAST_QUERIES),
    '--memory-home': make.memory(`${name}-home`, 'home', 400),
    '--memory-note': make.memory(`${name}-note`, 'note', 450),
    '--ui-probe': make.probe(`${name}-probe`, {
      tauri: probeApp(),
      electron: probeApp({ echo: null })
    }),
    '--sync': make.sync(`${name}-sync`, [4000, 4200, 4100]),
    '--electron': make.values(`${name}-electron`, ELECTRON_VALUES),
    ...over
  }
  return Object.entries(inputs).flatMap(([flag, value]) => (value ? [flag, value] : []))
}

const REFERENCE_BUDGETS = loadBudgets().filter((b) => b.machines.includes('reference-mac'))

describe('perf budget gate', () => {
  it('passes every reference-Mac budget at or under its limit', () => {
    const result = gate(...referenceArgs('fast'))
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.match(/\| pass \|$/gm)?.length, REFERENCE_BUDGETS.length)
    assert.equal(REFERENCE_BUDGETS.length, 21)
  })

  it('fails naming the metric, its value and its budget', () => {
    const slow = { ...FAST_RUN, renderer: { noteReadableMs: 1600 } }
    const queries = make.queries('slow', {
      ...FAST_QUERIES,
      'search: two words': 11,
      'vector: k=30': 10.001
    })
    const launch = make.launch('slow', [slow, slow, FAST_RUN])
    const result = gate(...referenceArgs('slow', { '--launch': launch, '--queries': queries }))
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /renderer_note_readable_ms \(launch-bench\) is 1600 ms, over its budget of 1500 ms/
    )
    assert.match(
      result.stderr,
      /search: two words \(vault_queries\) is 11 ms, over its budget of 10\.9375 ms/
    )
    assert.match(
      result.stderr,
      /vector: k=30 \(vault_queries\) is 10\.001 ms, over its budget of 10 ms \(query-vector-k30\)/
    )
  })

  it('fails when a budgeted metric is absent from the output', () => {
    const noMark = { ...FAST_RUN, renderer: { noteReadableMs: null } }
    const { 'search: two words': _dropped, ...withoutTwoWords } = FAST_QUERIES
    const result = gate(
      ...referenceArgs('absent', {
        '--launch': make.launch('no-mark', [noMark, noMark]),
        '--queries': make.queries('no-two-words', withoutTwoWords)
      })
    )
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /renderer_note_readable_ms \(launch-bench\) is missing from 2 of 2 runs in .*no-mark\.json/
    )
    assert.match(
      result.stderr,
      /search: two words \(vault_queries\) is absent from .*no-two-words\.txt/
    )
  })

  it('fails a metric that one run lacks, whatever the other runs measured', () => {
    const noMark = { ...FAST_RUN, renderer: { noteReadableMs: null } }
    const result = gate(
      ...referenceArgs('one-run', {
        '--launch': make.launch('one-mark', [FAST_RUN, noMark, noMark, noMark, noMark])
      })
    )
    assert.equal(result.status, 1, result.stdout)
    assert.match(
      result.stderr,
      /renderer_note_readable_ms \(launch-bench\) is missing from 4 of 5 runs in .*one-mark\.json/
    )
  })

  it('reads the Tauri app of a ui-probe run, and fails its metrics when the run left it out', () => {
    // run-ui-probe.mjs --app electron: a report with only the Electron app.
    const electronOnly = make.probe('electron-only', { electron: probeApp({ echo: null }) })
    const result = gate(...referenceArgs('electron-only', { '--ui-probe': electronOnly }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /typing_p50_ms \(ui-probe\) is absent from .*electron-only\.json/)
    assert.match(result.stderr, /echo_p99_ms \(ui-probe\) is absent from .*electron-only\.json/)

    const noApps = make.values('not-a-probe', {})
    const refused = gate(...referenceArgs('not-a-probe', { '--ui-probe': noApps }))
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /not-a-probe\.json is not a run-ui-probe report \(no "apps"\)/)
  })

  it('refuses an Electron memory or sync report read as Tauri', () => {
    const electronHome = make.memory('electron-home', 'home', 900, 450, 'electron')
    const memory = gate(...referenceArgs('swapped-memory', { '--memory-home': electronHome }))
    assert.equal(memory.status, 1)
    assert.match(memory.stderr, /electron-home\.json measured the electron build, not tauri/)
    const electronSync = make.sync('electron-side', [5000], 'electron')
    const sync = gate(...referenceArgs('swapped-sync', { '--sync': electronSync }))
    assert.equal(sync.status, 1)
    assert.match(sync.stderr, /electron-side\.json measured the electron side, not tauri/)
  })

  it('counts a sync pass that ended short of the bench vault as missing', () => {
    const sync = make.sync('short', [4000, 3000, 4100], 'tauri', [1000, 998, 1000])
    const result = gate(...referenceArgs('short', { '--sync': sync }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /sync_pass_ms \(sync-pass\) is missing from 1 of 3 runs in/)
  })

  it('fails every budget whose input was not passed', () => {
    const result = gate(...referenceArgs('no-launch', { '--launch': undefined }))
    assert.equal(result.status, 1, result.stdout)
    assert.equal(result.stderr.match(/was not checked: no --launch input was passed/g)?.length, 6)
    assert.match(
      result.stderr,
      /renderer_note_readable_ms \(launch-bench\) was not checked: no --launch input was passed; its budget is 1500 ms \(cold-start-note-readable\)/
    )
  })

  it('fails a budget whose producer the gate has no reader for', () => {
    const renamed = loadBudgets().map((budget) =>
      budget.producer === 'vault_queries' ? { ...budget, producer: 'vault-queries' } : budget
    )
    const { failures } = check(renamed, 'reference-mac', {
      vault_queries: make.queries('renamed-producer', FAST_QUERIES)
    })
    const noReader = failures.filter((failure) => failure.includes('has no reader'))
    assert.equal(noReader.length, 6, failures.join('\n'))
    assert.match(
      noReader[0],
      /^search: one word \(vault-queries\) cannot be checked: compare\.mjs has no reader for producer "vault-queries"/
    )
  })

  it('refuses a launch report with a run that is not a packaged build', () => {
    const launch = make.launch('debug', [FAST_RUN, { ...FAST_RUN, tier: 'debug' }])
    const result = gate('--machine', 'reference-mac', '--launch', launch)
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /run 2 is debug; launch budgets apply to a packaged \(tier 3\) build/
    )
  })

  it('refuses a memory report of the other scenario', () => {
    const note = make.memory('note-as-home', 'note', 400)
    const result = gate(...referenceArgs('scenario', { '--memory-home': note }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /note-as-home\.json measured scenario "note", not "home"/)
  })

  it('refuses a memory report without the web view subtotal', () => {
    const home = path.join(dir, 'no-webview.json')
    writeFileSync(home, JSON.stringify({ median: { totalMiB: 400 }, runs: [{}] }))
    const result = gate(...referenceArgs('no-webview', { '--memory-home': home }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /no-webview\.json has no web view subtotal/)
  })

  it('refuses a sync-pass report over another vault than the 1,000-note bench vault', () => {
    const sync = path.join(dir, 'empty-sync.json')
    const run = { passMs: 1, notesPresent: 0 }
    writeFileSync(sync, JSON.stringify({ producer: 'sync-pass', expectedNotes: 0, runs: [run] }))
    const result = gate(...referenceArgs('empty-sync', { '--sync': sync }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /empty-sync\.json is not a sync-pass report over the 1000-note/)
  })

  it('fails for a machine that has no budget', () => {
    const result = gate('--machine', 'ubuntu-22.04', '--queries', make.queries('m', FAST_QUERIES))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /no budget for machine "ubuntu-22\.04"/)
  })

  it('fails a ratio over Electron', () => {
    const probe = make.probe('slow-typing', { tauri: probeApp({ typing: stats(300, 8, 16) }) })
    const note = make.memory('fat-note', 'note', 520)
    const result = gate(...referenceArgs('ratio', { '--ui-probe': probe, '--memory-note': note }))
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /typing_p95_ms \(ui-probe\) is 16 ms, 1\.143x Electron's 14 ms, over its budget of 1x electron \(typing-p95-vs-electron\)/
    )
    assert.match(
      result.stderr,
      /total_mib \(memory-note\) is 520 MiB, 0\.52x Electron's 1000 MiB, over its budget of 0\.5x electron/
    )
    assert.equal(result.stderr.trim().split('\n').length, 2, result.stderr)
  })

  it('rejects a list p50 with zero timed calls', () => {
    const queries = path.join(dir, 'zero-calls.txt')
    writeFileSync(queries, 'vault_queries:\nquery calls p50 ms p95 ms\ntasks: list 100 0 0.8 1.2\n')
    const result = gate('--queries', queries, '--values-out', path.join(dir, 'zero-calls.json'))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /tasks: list 100 has zero calls/)
  })

  it('does not round a list regression down to parity', () => {
    const electron = make.values('near-parity', {
      ...ELECTRON_VALUES,
      vault_queries: { 'tasks: list 100': 0.7999999, 'inbox: list 100': 0.19999999 }
    })
    const result = gate(...referenceArgs('near-parity', { '--electron': electron }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /query-tasks-list-100/)
    assert.match(result.stderr, /query-inbox-list-100/)
  })

  it('fails every ratio budget that has no Electron number', () => {
    const { 'sync-pass': _dropped, ...withoutSync } = ELECTRON_VALUES
    const partial = make.values('electron-no-sync', withoutSync)
    const result = gate(...referenceArgs('no-electron-sync', { '--electron': partial }))
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /sync_pass_ms \(sync-pass\) cannot be compared with Electron: it is absent from .*electron-no-sync\.json/
    )
    const none = gate(...referenceArgs('no-electron', { '--electron': undefined }))
    assert.equal(none.status, 1)
    assert.equal(none.stderr.match(/no --electron values were passed/g)?.length, 10)
  })

  it('holds the round trip strictly under its limit, 2 and 10 ms on a runner', () => {
    const atLimit = make.probe('echo-at-limit', { tauri: probeApp({ echo: stats(3000, 1, 2) }) })
    const result = gate(...referenceArgs('echo', { '--ui-probe': atLimit }))
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /echo_p50_ms \(ui-probe\) is 1 ms, not under its budget of < 1 ms \(echo-p50\)/
    )

    const runner = make.probe('echo-runner', {
      tauri: probeApp({ echo: stats(3000, 1.9, 5, 10) })
    })
    const ci = gate('--machine', 'ci-windows-11-arm', '--ui-probe', runner)
    assert.equal(ci.status, 1, ci.stdout)
    assert.match(ci.stderr, /echo_p99_ms \(ui-probe\) is 10 ms, not under its budget of < 10 ms/)
    assert.doesNotMatch(ci.stderr, /echo_p50_ms/)
  })

  it('checks a runner against its baseline with the CI tolerance once one is committed', () => {
    const launch = make.launch('runner', [FAST_RUN])
    const queries = make.queries('runner', FAST_QUERIES)
    const args = ['--machine', 'ci-ubuntu-22.04', '--launch', launch, '--queries', queries]

    const unbaselined = gate(...args)
    assert.match(unbaselined.stdout, /launch-bench app_ready_ms .*\| report \|$/m)
    assert.match(unbaselined.stdout, /no runner baseline \(--ci-baseline\): 11 rows reported/)
    assert.doesNotMatch(unbaselined.stderr, /launch-app-ready@ci-baseline|has no runner baseline/)

    const baseline = make.values('ci-ubuntu', {
      'launch-bench': { app_ready_ms: 104, renderer_note_readable_ms: 1500 },
      vault_queries: { 'search: one word': 6.5 }
    })
    const result = gate(...args, '--ci-baseline', baseline)
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /app_ready_ms \(launch-bench\) is 120 ms, 1\.154x the runner baseline 104 ms, over its budget of \+15% baseline \(launch-app-ready@ci-baseline\)/
    )
    assert.match(
      result.stderr,
      /search: one word \(vault_queries\) is 8\.2 ms, 1\.262x the runner baseline 6\.5 ms, over its budget of \+25% baseline/
    )
    assert.match(
      result.stderr,
      /window_created_ms \(launch-bench\) has no runner baseline: it is absent from .*ci-ubuntu\.json/
    )
    assert.doesNotMatch(result.stderr, /renderer_note_readable_ms \(launch-bench\) is/)
  })

  it('allows no growth from a zero CI baseline and reports no ratio', () => {
    const launch = make.launch('zero-ready', [
      { ...FAST_RUN, timeline: { ...FAST_RUN.timeline, appReadyMs: 0 } }
    ])
    const baseline = path.join(dir, 'zero-baseline.json')
    const args = referenceArgs('zero', { '--machine': 'ci-ubuntu-22.04', '--launch': launch })
    const written = gate(...args, '--values-out', baseline)
    assert.equal(written.status, 0, written.stderr)

    const unchanged = gate(...args, '--ci-baseline', baseline)
    assert.equal(unchanged.status, 0, unchanged.stderr)
    assert.match(
      unchanged.stdout,
      /launch-app-ready@ci-baseline .*\| 0 ms \| 0 ms \| \+15% baseline \| pass \|/
    )

    const growth = gate(
      ...referenceArgs('growth', { '--machine': 'ci-ubuntu-22.04', '--ci-baseline': baseline })
    )
    assert.equal(growth.status, 1)
    assert.match(
      growth.stdout,
      /launch-app-ready@ci-baseline .*\| 120 ms \| 0 ms \| \+15% baseline \| fail \|/
    )
    assert.match(
      growth.stderr,
      /app_ready_ms .*120 ms.*runner baseline 0 ms.*launch-app-ready@ci-baseline/
    )
    assert.doesNotMatch(growth.stderr, /NaN|Infinity|\dx/)
  })

  it('writes the measured numbers as a values file the gate reads back as Electron', () => {
    const electron = path.join(dir, 'electron-run.json')
    const written = gate(
      '--values-out',
      electron,
      '--side',
      'electron',
      '--launch',
      make.launch('electron-launch', [{ ...FAST_RUN, renderer: { noteReadableMs: 1700 } }]),
      '--memory-note',
      make.memory('electron-note', 'note', 1000, 500, 'electron'),
      '--ui-probe',
      make.probe('both-apps', {
        tauri: probeApp(),
        electron: probeApp({ typing: stats(300, 9, 13), echo: null })
      }),
      '--sync',
      make.sync('electron-sync', [5000, 5100, 4900], 'electron')
    )
    assert.equal(written.status, 0, written.stderr)
    const { values } = JSON.parse(readFileSync(electron, 'utf8'))
    assert.equal(values['launch-bench'].renderer_note_readable_ms, 1700)
    assert.equal(values['memory-note'].total_mib, 1000)
    assert.equal(values['ui-probe'].typing_p50_ms, 9)
    assert.equal(values['ui-probe'].echo_p50_ms, undefined)
    assert.equal(values['sync-pass'].sync_pass_ms, 5000)

    const result = gate(...referenceArgs('from-values', { '--electron': electron }))
    assert.equal(result.status, 1)
    assert.match(result.stdout, /\| cold-start-vs-electron .*1700 ms \(0\.882x\) .*\| pass \|$/m)
    assert.match(result.stderr, /total_mib \(memory-home\) cannot be compared with Electron/)
  })

  it('keeps the limits #3558 sets', () => {
    const limits = Object.fromEntries(
      loadBudgets().map((b) => [
        b.id,
        [b.comparison, limitOf(b), b.exclusive === true, b.machines.join(','), b.ciTolerance]
      ])
    )
    const ref = 'reference-mac'
    const ab = 'reference-mac,ci-macos-15,ci-windows-2022,ci-ubuntu-22.04'
    assert.deepEqual(limits, {
      'cold-start-note-readable': ['absolute', 1500, false, ref, 0.15],
      'launch-app-ready': ['absolute', 150, false, ref, 0.15],
      'launch-window-created': ['absolute', 300, false, ref, 0.15],
      'launch-vault-open-ready': ['absolute', 500, false, ref, 0.15],
      'launch-renderer-loaded': ['absolute', 700, false, ref, 0.15],
      'query-search-one-word': ['absolute', 10.9375, false, ref, 0.25],
      'query-search-two-words': ['absolute', 10.9375, false, ref, 0.25],
      'query-tasks-list-100': ['ratio-to-electron', 1, false, ref, 0.25],
      'query-inbox-list-100': ['ratio-to-electron', 1, false, ref, 0.25],
      'query-vector-k30': ['absolute', 10, false, ref, 0.25],
      'query-graph-data': ['absolute', 43.0625, false, ref, 0.25],
      'cold-start-vs-electron': ['ratio-to-electron', 1, false, ab, undefined],
      'memory-home-vs-electron': ['ratio-to-electron', 0.5, false, ab, 0.15],
      'memory-note-vs-electron': ['ratio-to-electron', 0.5, false, ab, 0.15],
      'typing-p50-vs-electron': ['ratio-to-electron', 1, false, ab, 0.25],
      'typing-p95-vs-electron': ['ratio-to-electron', 1, false, ab, 0.25],
      'note-switch-p50-vs-electron': ['ratio-to-electron', 1, false, ab, 0.25],
      'note-switch-p95-vs-electron': ['ratio-to-electron', 1, false, ab, 0.25],
      'echo-p50': ['absolute', 1, true, ref, undefined],
      'echo-p99': ['absolute', 5, true, ref, undefined],
      'echo-p50-ci': ['absolute', 2, true, 'ci', undefined],
      'echo-p99-ci': ['absolute', 10, true, 'ci', undefined],
      'sync-pass-vs-electron': ['ratio-to-electron', 1, false, ref, undefined]
    })
    // The sixth limit, installer size, lives in check-installer-size.mjs (Kaan 13 Dec, Q3).
    assert.equal(INSTALLER_LIMIT_BYTES, 100 * 1024 * 1024)
    assert.equal(LINUX_INSTALLER_LIMIT_BYTES, 180 * 1024 * 1024)
  })
})
