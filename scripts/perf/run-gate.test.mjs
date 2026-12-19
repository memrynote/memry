import assert from 'node:assert/strict'
import childProcess, { spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  ELECTRON_VALUES,
  FAST_QUERIES,
  FAST_RUN,
  fixtures,
  probeApp,
  stats
} from './fixtures.test-helper.mjs'
import { runGate, runProducer } from './run-gate.mjs'

const RUN_GATE = fileURLToPath(new URL('./run-gate.mjs', import.meta.url))
const root = mkdtempSync(path.join(tmpdir(), 'perf-run-gate-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

// What launch-bench.mjs writes for an e2e build: `classifyBuild` tags every MEMRY_E2E=1 run `debug`.
const E2E_RUN = { ...FAST_RUN, tier: 'debug', renderer: { noteReadableMs: 1650 } }
const ELECTRON_RUN = { ...FAST_RUN, renderer: { noteReadableMs: 1600 } }
const fiveRuns = (sample) => Array.from({ length: 5 }, () => ({ ...sample }))

/** A run directory as the producers leave it; `skip` drops outputs, `over` replaces fields. */
function runDir(name, { skip = [], electronTyping = stats(300, 8, 12) } = {}) {
  const dir = path.join(root, name)
  const make = fixtures(dir)
  const outputs = {
    launch: () => make.launch('launch', fiveRuns(FAST_RUN)),
    'launch-e2e': () => make.launch('launch-e2e', fiveRuns(E2E_RUN)),
    'memory-home': () => make.memory('memory-home', 'home', 400, 210),
    'memory-home-e2e': () => make.memory('memory-home-e2e', 'home', 430, 230),
    'memory-note': () => make.memory('memory-note', 'note', 450),
    // One run-ui-probe.mjs run measures both apps (#7581): the Electron side is `apps.electron`.
    'ui-probe': () =>
      make.probe('ui-probe', {
        tauri: probeApp(),
        electron: probeApp({ typing: electronTyping, switches: stats(50, 45, 70), echo: null })
      }),
    queries: () => make.queries('queries', FAST_QUERIES),
    'sync-pass': () => make.sync('sync-pass', [4000, 4100, 4200]),
    'electron-launch-bench': () => make.launch('electron-launch-bench', fiveRuns(ELECTRON_RUN)),
    'electron-memory-home': () => make.memory('electron-memory-home', 'home', 900, 450, 'electron'),
    'electron-memory-note': () =>
      make.memory('electron-memory-note', 'note', 1000, 500, 'electron'),
    'electron-sync-pass': () => make.sync('electron-sync-pass', [5000, 5200, 5100], 'electron'),
    'electron-vault_queries': () =>
      make.queries('electron-vault_queries', { 'tasks: list 100': 0.8, 'inbox: list 100': 0.2 })
  }
  for (const [output, write] of Object.entries(outputs)) {
    if (!skip.includes(output)) write()
  }
  return dir
}

function gate(dir, ...args) {
  const reports = path.join(dir, 'reports')
  const result = spawnSync(
    process.execPath,
    [
      RUN_GATE,
      '--from',
      dir,
      '--reports',
      reports,
      '--baselines',
      path.join(root, 'none'),
      ...args
    ],
    { encoding: 'utf8' }
  )
  const [name] = existsSync(reports) ? readdirSync(reports) : []
  const report = name === undefined ? '' : readFileSync(path.join(reports, name), 'utf8')
  return { ...result, name, report }
}

describe('perf:gate', () => {
  it('gates a full reference-Mac run and reports the chip and the e2e difference', () => {
    const dir = runDir('pass')
    // The middle total and middle WebView subtotal need not come from the same run.
    const noteFile = path.join(dir, 'memory-note.json')
    const note = JSON.parse(readFileSync(noteFile, 'utf8'))
    Object.assign(note.runs[0].subtotals, { totalMiB: 438.2, webviewMiB: 225 })
    Object.assign(note.runs[1].subtotals, { totalMiB: 470, webviewMiB: 220.3 })
    Object.assign(note.runs[2].subtotals, { totalMiB: 450, webviewMiB: 240 })
    writeFileSync(noteFile, JSON.stringify(note))
    const result = gate(dir)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.name, /^\d{4}-\d{2}-\d{2}-(macos|windows|linux)\.md$/)
    assert.match(result.report, /^- chip: \S.*$/m)
    assert.match(result.report, /^- machine: reference-mac$/m)
    assert.match(result.report, /All budgets pass\./)
    assert.match(result.report, /query-tasks-list-100 .*0\.8 ms \(1x\) \| 1x electron \| pass \|/)
    assert.match(result.report, /query-inbox-list-100 .*0\.2 ms \(1x\) \| 1x electron \| pass \|/)
    assert.match(
      result.report,
      /^\| launch-bench renderer_note_readable_ms \| 1500 ms \| 1650 ms \| 150 ms \|$/m
    )
    assert.match(result.report, /^\| memory-home total_mib \| 400 MiB \| 430 MiB \| 30 MiB \|$/m)
    assert.match(result.report, /^\| memory-home webview_mib \| 210 MiB \| 230 MiB \| 20 MiB \|$/m)
    assert.match(result.report, /^\| memory-home webview_mib \| 210 MiB \| 450 MiB \|$/m)
    assert.match(result.report, /^\| memory-note webview_mib \| 225 MiB \| 500 MiB \|$/m)
    const electron = JSON.parse(readFileSync(path.join(dir, 'electron-values.json'), 'utf8'))
    assert.equal(electron.values['launch-bench'].renderer_note_readable_ms, 1600)
    assert.deepEqual(electron.values.vault_queries, {
      'tasks: list 100': 0.8,
      'inbox: list 100': 0.2
    })
    const measured = JSON.parse(readFileSync(path.join(dir, 'values.json'), 'utf8'))
    assert.equal(measured.values['memory-note'].total_mib, 450)
  })

  for (const [producer, field, corrupt] of [
    ['launch', 'runs.length', (report) => (report.runs.length = 3)],
    ['electron-launch-bench', 'runs.length', (report) => (report.runs.length = 1)],
    ['launch', 'runs[0].run', (report) => (report.runs[0].run = 0)],
    ['electron-launch-bench', 'runs[4].run', (report) => (report.runs[4].run = 4)],
    ['ui-probe', 'tauri.typing.n', ({ apps }) => (apps.tauri.typing.n = 299)],
    ['ui-probe', 'electron.typing.n', ({ apps }) => delete apps.electron.typing],
    ['ui-probe', 'tauri.switches.n', ({ apps }) => (apps.tauri.switches.n = 51)],
    ['ui-probe', 'electron.switches.n', ({ apps }) => (apps.electron.switches.n = '50')],
    ['ui-probe', 'tauri.echo.n', ({ apps }) => (apps.tauri.echo.n = 2999)],
    ['ui-probe', 'tauri.echo.p99', ({ apps }) => delete apps.tauri.echo.p99],
    [
      'ui-probe',
      'tauri.switches.p50',
      ({ apps }) => {
        apps.tauri.switches.p50 = null
        apps.tauri.metrics.note_switch_p50_ms = null
      }
    ],
    [
      'ui-probe',
      'electron.switches.p95',
      ({ apps }) => (apps.electron.metrics.note_switch_p95_ms = 71)
    ],
    [
      'ui-probe',
      'tauri.typing.p50',
      ({ apps }) => {
        apps.tauri.typing.p50 = -1
        apps.tauri.metrics.typing_p50_ms = -1
      }
    ],
    ['memory-home', 'meta.runs', (report) => (report.meta.runs = 4)],
    ['memory-note', 'runs.length', (report) => report.runs.pop()],
    ['electron-memory-note', 'meta.idleSeconds', (report) => (report.meta.idleSeconds = 30)],
    ['memory-home-e2e', 'meta.idleSeconds', (report) => delete report.meta.idleSeconds],
    ['memory-note', 'runs[2]', (report) => (report.runs[2] = null)],
    ['memory-home', 'subtotals.totalMiB', (report) => delete report.runs[0].subtotals.totalMiB],
    [
      'electron-memory-home',
      'subtotals.webviewMiB',
      (report) => {
        report.runs[1].subtotals.webviewMiB = '450'
      }
    ],
    [
      'memory-note',
      'median.totalMiB',
      (report) => {
        for (const run of report.runs) run.subtotals.totalMiB = 600
      }
    ],
    ['memory-note', 'median.webviewMiB', (report) => (report.median.webviewMiB = 224.9)]
  ]) {
    it(`rejects a replay with invalid ${producer} ${field} despite passing medians`, () => {
      const dir = runDir(`invalid-${producer}-${field}`)
      const file = path.join(dir, `${producer}.json`)
      const report = JSON.parse(readFileSync(file, 'utf8'))
      corrupt(report)
      writeFileSync(file, JSON.stringify(report))
      const result = gate(dir)
      assert.equal(result.status, 1)
      assert.ok(
        result.stderr.includes(`${producer}.json`) && result.stderr.includes(field),
        result.stderr
      )
    })
  }

  it('omits the launch difference for a short e2e run', () => {
    const dir = runDir('short-e2e')
    fixtures(dir).launch('launch-e2e', [E2E_RUN])
    const result = gate(dir)
    assert.match(result.stderr, /launch-e2e\.json: runs\.length/)
    assert.match(result.report, /launch-bench renderer_note_readable_ms \| 1500 ms \| - \| - \|/)
  })

  it('fails when a producer left no output', () => {
    const result = gate(runDir('no-probe', { skip: ['ui-probe'] }))
    assert.equal(result.status, 1)
    assert.match(result.report, /^## Misses$/m)
    assert.match(
      result.report,
      /^- typing_p50_ms \(ui-probe\) was not checked: no --ui-probe input was passed/m
    )
  })

  it('fails a ratio over the Electron run of the same machine', () => {
    const result = gate(runDir('slow', { electronTyping: stats(300, 7, 12) }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /typing_p50_ms \(ui-probe\) is 8 ms, 1\.143x Electron's 7 ms/)
  })

  it('fails both list pages 0.001 ms above Electron', () => {
    const dir = runDir('slow-list')
    fixtures(dir).queries('queries', {
      ...FAST_QUERIES,
      'tasks: list 100': 0.801,
      'inbox: list 100': 0.201
    })
    const result = gate(dir)
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /tasks: list 100 .*over its budget of 1x electron \(query-tasks-list-100\)/
    )
    assert.match(
      result.stderr,
      /inbox: list 100 .*over its budget of 1x electron \(query-inbox-list-100\)/
    )
  })

  it('fails a ratio budget with no Electron numbers at all', () => {
    const electron = [
      'electron-launch-bench',
      'electron-memory-home',
      'electron-memory-note',
      'electron-sync-pass',
      'electron-vault_queries'
    ]
    const result = gate(runDir('no-electron', { skip: electron }))
    assert.equal(result.status, 1)
    assert.match(result.report, /^- electron: none$/m)
    assert.match(result.stderr, /cannot be compared with Electron: no --electron values/)
  })

  const bootstrap = [
    '--ci',
    'ubuntu-22.04',
    '--ci-baselines',
    path.join(root, 'none'),
    '--report-unbaselined'
  ]

  it('publishes only budgeted numbers and safe tables, even when a measurement fails', () => {
    const dir = runDir('private-path')
    const probe = probeApp({ typing: stats(300, 7.123456789, 12) })
    probe.metrics['private-title'] = 987654321
    const electron = probeApp()
    electron.metrics['private-title'] = 987654321
    fixtures(dir).probe('ui-probe', { tauri: probe, electron })
    const args = [...bootstrap, '--ci-evidence', '--electron-app', 'private-app']
    const result = gate(dir, ...args)
    assert.equal(result.status, 0, result.stderr)
    const read = (file) => readFileSync(path.join(dir, 'reports', file), 'utf8')
    const json = read('ci-values.json')
    const summary = read('ci-summary.md')
    assert.doesNotMatch(json + summary, /private-|987654321|\.json|\.app|run directory|chip:/)
    const { tauri, electron: live } = JSON.parse(json)
    assert.doesNotMatch(summary, /UI probe failure:/)
    assert.equal(tauri.values['ui-probe'].typing_p50_ms, 7.123456789)
    assert.equal(tauri.values.vault_queries['search: two words'], 9.1)
    assert.equal(tauri.values['launch-bench'].app_ready_ms, 120)
    assert.equal(live.values['launch-bench'].renderer_note_readable_ms, 1600)
    assert.equal(live.values['ui-probe'].typing_p50_ms, 8)
    assert.match(summary, /memory-home webview_mib .*210 MiB .*230 MiB .*20 MiB/)
    assert.match(summary, /launch-bench renderer_note_readable_ms .*1500 ms .*1650 ms .*150 ms/)

    const baselines = path.join(root, 'published')
    fixtures(baselines).values('ubuntu-22.04', tauri.values)
    fixtures(baselines).values('electron-ubuntu-22.04', live.values)
    const replay = runDir('published-replay', {
      skip: ['electron-launch-bench', 'electron-memory-home', 'electron-memory-note']
    })
    fixtures(replay).probe('ui-probe', { tauri: probe })
    const enforced = gate(replay, '--ci', 'ubuntu-22.04', '--ci-baselines', baselines)
    assert.equal(enforced.status, 0, enforced.stderr)

    const runs = fiveRuns(FAST_RUN)
    runs[0].timeline = { ...FAST_RUN.timeline, appReadyMs: 'private-value' }
    fixtures(dir).launch('launch', runs)
    const failed = gate(dir, ...args)
    assert.equal(failed.status, 1)
    assert.match(read('ci-summary.md'), /app_ready_ms .*absent/)
    assert.doesNotMatch(read('ci-values.json') + read('ci-summary.md'), /private-|987654321|null/)

    const invalid = runDir('invalid-probe')
    probe.metrics.typing_p50_ms = 'private-value'
    fixtures(invalid).probe('ui-probe', { tauri: probe, electron })
    const rejected = gate(invalid, ...args)
    assert.equal(rejected.status, 1)
    assert.match(rejected.stderr, /apps\.tauri\.typing\.p50 .*match metrics\.typing_p50_ms/)
    assert.doesNotMatch(rejected.stderr, /private-value/)
    assert.equal(existsSync(path.join(invalid, 'reports', 'ci-values.json')), false)
    assert.equal(existsSync(path.join(invalid, 'reports', 'ci-summary.md')), false)
  })

  it('reports a complete over-limit bootstrap but rejects partial launch and query results', () => {
    const dir = runDir('bootstrap', { electronTyping: stats(300, 7, 12) })
    const complete = gate(dir, ...bootstrap)
    assert.equal(complete.status, 0, complete.stderr)
    assert.match(complete.report, /typing_p50_ms .*over its budget/)

    const make = fixtures(dir)
    const partial = fiveRuns(FAST_RUN)
    partial[0].renderer = {}
    make.launch('launch', partial)
    const missingMark = gate(dir, ...bootstrap)
    assert.equal(missingMark.status, 1)
    assert.match(missingMark.report, /renderer_note_readable_ms .*missing from 1 of 5 runs/)

    make.launch('launch', fiveRuns(FAST_RUN))
    make.queries('queries', { 'search: one word': 8 })
    const truncated = gate(dir, ...bootstrap)
    assert.equal(truncated.status, 1)
    assert.match(truncated.report, /query-search-two-words@ci-baseline .*absent/)
  })

  it('requires both comparison outputs even without a runner baseline', () => {
    for (const file of ['launch-e2e', 'memory-home-e2e']) {
      const result = gate(runDir('missing-' + file, { skip: [file] }), ...bootstrap)
      assert.equal(result.status, 1)
      assert.match(result.stderr, /incomplete e2e vs release/)
    }
  })

  it('allows missing Electron references only for a no-install bootstrap', () => {
    const dir = runDir('no-install', {
      skip: ['electron-launch-bench', 'electron-memory-home', 'electron-memory-note']
    })
    const skipped = gate(dir, ...bootstrap)
    assert.equal(skipped.status, 0, skipped.stderr)
    assert.match(skipped.report, /no electron/)
    const saved = path.join(root, 'saved-electron')
    fixtures(saved).values('electron-ubuntu-22.04', ELECTRON_VALUES)
    const legacy = gate(dir, '--ci', 'ubuntu-22.04', '--ci-baselines', saved, '--ci-evidence')
    assert.equal(legacy.status, 0, legacy.stderr)
    assert.match(legacy.report, /- electron: .*electron-ubuntu-22\.04\.json/)
    const evidence = JSON.parse(readFileSync(path.join(dir, 'reports', 'ci-values.json'), 'utf8'))
    assert.equal(evidence.electron, undefined)
    const live = gate(dir, ...bootstrap, '--ci-baselines', saved, '--electron-app', 'expected-live')
    assert.equal(live.status, 1)
    assert.match(live.stderr, /total_mib \(memory-home\) cannot be compared with Electron/)

    const partial = runDir('partial-live', { skip: ['electron-memory-note'] })
    const result = gate(partial, ...bootstrap, '--electron-app', 'expected-live')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /total_mib \(memory-note\) cannot be compared with Electron/)
  })

  it('keeps hosted preparation failures distinct without forwarding tool output or exit codes', () => {
    const fake = path.join(root, 'hostile-tools.mjs')
    writeFileSync(
      fake,
      `
      import childProcess from 'node:child_process'
      import { syncBuiltinESMExports } from 'node:module'
      childProcess.spawnSync = (command, args) => {
        const hostile = '::error::/private-path 987654321'
        if (command === 'rustc') {
          if (process.env.FAIL === 'rustc') return { status: 82, stderr: hostile }
          const host = process.env.FAIL === 'host' ? hostile : 'x86_64-unknown-linux-gnu'
          return { status: 0, stdout: 'host: ' + host, stderr: hostile }
        }
        if (command === 'cargo' && args.includes('--no-run')) {
          return { status: 80, stdout: hostile, stderr: hostile }
        }
        process.exit(99)
      }
      syncBuiltinESMExports()
    `
    )
    for (const [failure, code] of [
      ['runner', 80],
      ['rustc', 81],
      ['host', 81],
      ['build', 82]
    ]) {
      const dir = path.join(root, 'hostile-' + failure)
      const reports = path.join(dir, 'reports')
      const args = [
        '--import',
        pathToFileURL(fake).href,
        RUN_GATE,
        ...bootstrap,
        '--ci-evidence',
        '--app',
        'private-path',
        '--e2e-app',
        'probe',
        '--query-target',
        'x86_64-unknown-linux-gnu',
        '--out',
        dir,
        '--reports',
        reports
      ]
      const result = spawnSync(process.execPath, args, {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: '',
          RUNNER_ENVIRONMENT: 'github-hosted',
          RUNNER_OS: 'Linux',
          RUNNER_ARCH: failure === 'runner' ? 'ARM64' : 'X64',
          FAIL: failure
        }
      })
      assert.equal(result.status, code, failure)
      assert.doesNotMatch(result.stdout + result.stderr, /private-path|987654321|::error::/)
      assert.equal(existsSync(reports), false)
      assert.deepEqual(readdirSync(dir), [])
    }
  })

  it('builds only the native hosted query bench before sampling and executes it once', (t) => {
    t.mock.method(console, 'log', () => {})
    t.mock.method(console, 'error', () => {})
    const source = runDir('native-inputs')
    const env = process.env
    const calls = []
    let host
    let buildStatus = 0
    const spawn = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
      calls.push({ command, args: [...args], cwd: options.cwd })
      if (command === 'rustc') return { status: 0, stdout: `rustc 1.98.1\r\nhost: ${host}\r\n` }
      if (args.includes('--no-run')) return { status: buildStatus }
      if (args.includes('bench')) {
        return { status: 0, stdout: readFileSync(path.join(source, 'queries.txt'), 'utf8') }
      }
      if (args.includes('--json') || args.includes('--out')) {
        const out = args.at(-1)
        writeFileSync(out, readFileSync(path.join(source, path.basename(out))))
        return { status: 0 }
      }
      return {
        status: 0,
        stdout: path.join(source, args.includes('probe') ? 'launch-e2e.json' : 'launch.json')
      }
    })
    syncBuiltinESMExports()
    const bench = ['bench', '-p', 'memry-desktop', '--bench', 'vault_queries']
    const fresh = (runner, name) => [
      ...bootstrap,
      '--ci',
      runner,
      '--app',
      'release',
      '--e2e-app',
      'probe',
      '--out',
      path.join(root, name),
      '--reports',
      path.join(root, name, 'reports')
    ]
    try {
      for (const [runner, os, arch, triple] of [
        ['macos-15', 'macOS', 'ARM64', 'aarch64-apple-darwin'],
        ['windows-2022', 'Windows', 'X64', 'x86_64-pc-windows-msvc'],
        ['ubuntu-22.04', 'Linux', 'X64', 'x86_64-unknown-linux-gnu'],
        ['windows-11-arm', 'Windows', 'ARM64', 'aarch64-pc-windows-msvc']
      ]) {
        process.env = {
          ...env,
          RUNNER_ENVIRONMENT: 'github-hosted',
          RUNNER_OS: os,
          RUNNER_ARCH: arch
        }
        host = triple
        calls.length = 0
        for (const live of runner === 'windows-11-arm' ? [false] : [false, true]) {
          const name = live ? runner + '-live' : runner
          const args = [...fresh(runner, name), '--query-target', triple, '--ci-evidence']
          if (live) args.push('--electron-app', 'electron')
          assert.equal(runGate(args), 0)
          const evidence = JSON.parse(
            readFileSync(path.join(root, name, 'reports', 'ci-values.json'), 'utf8')
          )
          assert.equal(Boolean(evidence.electron), live)
          assert.equal(calls.filter((c) => c.args.includes('--electron')).length, live ? 2 : 0)
          const measured = [...bench, '--target', triple]
          assert.deepEqual(
            calls.filter((c) => c.command === 'cargo' && c.args[0] === 'bench').map((c) => c.args),
            [[...measured, '--no-run'], measured]
          )
          assert.deepEqual(calls[1].args, [...measured, '--no-run'])
          assert.ok(
            calls
              .filter((c) => c.args.includes('--target'))
              .every(
                (c) =>
                  c.command === 'cargo' &&
                  c.args[0] === 'bench' &&
                  path.basename(c.cwd) === 'crates'
              )
          )
          calls.length = 0
          assert.equal(runGate([...args, '--from', path.join(root, name)]), 0)
          assert.deepEqual(calls, [])
        }
      }
      calls.length = 0
      assert.equal(runGate(fresh('ubuntu-22.04', 'ordinary')), 0)
      assert.deepEqual(
        calls.filter((c) => c.args[0] === 'bench').map((c) => c.args),
        [bench]
      )
      calls.length = 0
      process.env.RUNNER_OS = 'Windows'
      process.env.RUNNER_ARCH = 'ARM64'
      const armArgs = [...fresh('windows-11-arm', 'arm'), '--query-target']
      const arm = [...armArgs, 'aarch64-pc-windows-msvc']
      host = 'x86_64-pc-windows-msvc'
      assert.throws(() => runGate([...armArgs, host]), /native/)
      assert.throws(() => runGate(arm), /native/)
      host = 'aarch64-pc-windows-msvc'
      process.env.RUNNER_ARCH = 'X64'
      assert.throws(() => runGate(arm), /native/)
      process.env.RUNNER_ARCH = 'ARM64'
      process.env.RUNNER_ENVIRONMENT = 'self-hosted'
      assert.throws(() => runGate(arm), /native/)
      assert.ok(calls.every((c) => c.command === 'rustc'))
      process.env.RUNNER_ENVIRONMENT = 'github-hosted'
      calls.length = 0
      buildStatus = 1
      assert.throws(() => runGate(arm), /precompile/)
      assert.deepEqual(
        calls.map((c) => c.command),
        ['rustc', 'cargo']
      )
    } finally {
      process.env = env
      spawn.mock.restore()
      syncBuiltinESMExports()
    }
  })

  it('publishes only the failed UI phase, never producer text or discarded samples', (t) => {
    t.mock.method(console, 'log', () => {})
    t.mock.method(console, 'error', () => {})
    const realSpawn = childProcess.spawnSync
    const hostile = '::error::/private-path/inbox_search 987654321'
    const partial = JSON.stringify({ apps: { tauri: probeApp() } })
    const fake = `import { writeFileSync } from 'node:fs'
      console.error(${JSON.stringify(hostile)})
      console.log(${JSON.stringify(hostile)})
      writeFileSync(process.argv[1], ${JSON.stringify(partial)})
      process.exit(Number(process.argv[2]))`
    let exit
    const spawn = t.mock.method(childProcess, 'spawnSync', (cmd, args, options) => {
      if (args[0] !== path.join(path.dirname(RUN_GATE), 'run-ui-probe.mjs')) return { status: 1 }
      if (exit === 'error') return { status: 78, error: new Error(hostile) }
      if (exit === null) return { status: null, signal: 'SIGTERM' }
      const childArgs =
        exit === 70 ? args : ['--input-type=module', '-e', fake, args.at(-1), String(exit)]
      return realSpawn(cmd, childArgs, { ...options, stdio: 'ignore' })
    })
    syncBuiltinESMExports()
    try {
      for (const [code, label] of [
        [70, 'setup'],
        [71, 'launch'],
        [72, 'typing'],
        [73, 'switch'],
        [74, 'echo'],
        [75, 'index'],
        [76, 'seed'],
        [77, 'hot-commands'],
        [78, 'inbox_search'],
        [79, 'search_query'],
        [84, 'tasks_list-validation'],
        [91, 'inbox_search-rejected'],
        [95, 'calendar_get_range-reduction'],
        [99, 'unknown'],
        ['error', 'unknown'],
        [null, 'unknown']
      ]) {
        exit = code
        const dir = path.join(root, 'phase-' + code)
        const reports = path.join(dir, 'reports')
        const status = runGate([
          ...bootstrap,
          '--ci-evidence',
          '--app',
          'private-path',
          '--e2e-app',
          'private-path',
          '--out',
          dir,
          '--reports',
          reports
        ])
        assert.equal(status, 1)
        const summary = readFileSync(path.join(reports, 'ci-summary.md'), 'utf8')
        const values = readFileSync(path.join(reports, 'ci-values.json'), 'utf8')
        assert.equal(
          summary.split('\n').find((line) => line.startsWith('UI probe failure:')),
          `UI probe failure: ${label}`
        )
        assert.doesNotMatch(summary + values, /private-path|987654321|::error::|SIGTERM/)
        assert.equal(JSON.parse(values).tauri.values['ui-probe'], undefined)
        assert.equal(existsSync(path.join(dir, 'ui-probe.json')), false)
        assert.equal(existsSync(path.join(dir, 'pending', 'ui-probe.json')), false)
      }
    } finally {
      spawn.mock.restore()
      syncBuiltinESMExports()
    }
  })

  it('replays a timed-out live A/B run without substituting saved Electron numbers', (t) => {
    const dir = path.join(root, 'timed-out')
    const source = runDir('producer-inputs')
    const saved = path.join(root, 'historical')
    const reference = fixtures(saved).values('electron-ubuntu-22.04', ELECTRON_VALUES)
    const args = ['--ci', 'ubuntu-22.04', '--ci-baselines', saved]
    const late = []
    const spawn = t.mock.method(childProcess, 'spawnSync', (_, argv) => {
      const out = argv.at(-1)
      if (
        argv.includes('--electron') ||
        (argv.includes('live-electron') && !argv.includes('--json'))
      ) {
        if (argv.includes('--out')) late.push(out)
        return { status: null, error: new Error('ETIMEDOUT') }
      }
      if (argv.includes('--json') || argv.includes('--out')) {
        writeFileSync(out, readFileSync(path.join(source, path.basename(out))))
        return { status: 0 }
      }
      if (argv.includes('bench'))
        return { status: 0, stdout: readFileSync(path.join(source, 'queries.txt'), 'utf8') }
      return {
        status: 0,
        stdout: path.join(source, argv.includes('probe') ? 'launch-e2e.json' : 'launch.json')
      }
    })
    syncBuiltinESMExports()
    try {
      assert.equal(
        runGate([
          ...args,
          '--app',
          'release',
          '--e2e-app',
          'probe',
          '--electron-app',
          'live-electron',
          '--out',
          dir,
          '--reports',
          path.join(dir, 'reports')
        ]),
        1
      )
    } finally {
      spawn.mock.restore()
      syncBuiltinESMExports()
    }
    const report = readFileSync(
      path.join(dir, 'reports', readdirSync(path.join(dir, 'reports'))[0]),
      'utf8'
    )
    assert.match(report, /electron-memory-home.json: ETIMEDOUT, output discarded/)
    fixtures(dir).values('electron-values', ELECTRON_VALUES)
    const replay = gate(dir, ...args)
    assert.equal(replay.status, 1, replay.stderr)
    assert.match(replay.stderr, /total_mib \(memory-home\) cannot be compared with Electron/)
    assert.ok(late.length > 0)
    for (const file of late) {
      writeFileSync(file, readFileSync(path.join(source, path.basename(file))))
    }
    const afterLateWrite = gate(dir, ...args, '--report-unbaselined')
    assert.equal(afterLateWrite.status, 1)
    assert.match(
      afterLateWrite.stderr,
      /total_mib \(memory-home\) cannot be compared with Electron/
    )
    const explicit = gate(dir, ...args, '--electron', reference)
    assert.equal(explicit.status, 0, explicit.stderr)
  })

  it('on a runner, gates against its baseline only once the baseline is committed', () => {
    const dir = runDir('runner')
    const baselines = fixtures(path.join(root, 'ci-baselines'))
    const unbaselined = gate(dir, '--ci', 'ubuntu-22.04', '--ci-baselines', path.join(root, 'none'))
    assert.equal(unbaselined.status, 0, unbaselined.stderr)
    assert.match(unbaselined.report, /^- machine: ci-ubuntu-22\.04$/m)
    assert.match(unbaselined.report, /no runner baseline \(--ci-baseline\): \d+ rows reported/)

    baselines.values('ubuntu-22.04', {
      'launch-bench': { app_ready_ms: 100 },
      'memory-home': { total_mib: 400 }
    })
    const result = gate(
      dir,
      '--ci',
      'ubuntu-22.04',
      '--ci-baselines',
      path.join(root, 'ci-baselines'),
      '--report-unbaselined'
    )
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /app_ready_ms \(launch-bench\) is 120 ms, 1\.2x the runner baseline 100 ms, over its budget of \+15% baseline/
    )
    assert.doesNotMatch(result.stderr, /total_mib \(memory-home\) is/)
  })

  it('fails missing and regressed list p50s against the runner baseline', () => {
    const dir = runDir('runner-lists', { skip: ['electron-vault_queries'] })
    const baselines = path.join(root, 'list-baselines')
    const args = ['--ci', 'ubuntu-22.04', '--ci-baselines', baselines]
    const first = gate(dir, ...args)
    assert.equal(first.status, 0, first.stderr)
    const { values } = JSON.parse(readFileSync(path.join(dir, 'values.json'), 'utf8'))
    fixtures(baselines).values('ubuntu-22.04', values)

    const { 'tasks: list 100': _missing, ...queries } = FAST_QUERIES
    fixtures(dir).queries('queries', { ...queries, 'inbox: list 100': 0.4 })
    const result = gate(dir, ...args)
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /tasks: list 100 .*absent from .*queries\.txt.*query-tasks-list-100@ci-baseline/
    )
    assert.match(
      result.stderr,
      /inbox: list 100 .*2x the runner baseline 0\.2 ms.*\+25% baseline.*query-inbox-list-100@ci-baseline/
    )
  })

  it('fails the budgets of a producer that wrote a passing report and then exited 1', () => {
    const dir = runDir('producer-failed', { skip: ['ui-probe', 'launch'] })
    const passing = JSON.stringify({ apps: { tauri: probeApp() } })
    const fake = (name, body) => {
      const file = path.join(root, `${name}.mjs`)
      writeFileSync(file, body)
      return file
    }
    // An `--out` producer: writes its file, then fails.
    const probe = fake(
      'fake-probe',
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv.at(-1), ${JSON.stringify(passing)})\nprocess.exit(1)\n`
    )
    // A `printed` producer, as launch-bench.mjs: writes a report, prints its path, exits 1.
    const report = path.join(root, 'fake-launch-report.json')
    const launch = fake(
      'fake-launch',
      `import { readFileSync, writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(report)}, readFileSync(${JSON.stringify(path.join(dir, 'launch-e2e.json'))}, 'utf8').replaceAll('debug', 'packaged'))\nconsole.log(${JSON.stringify(report)})\nprocess.exit(1)\n`
    )
    const node = { command: process.execPath, args: [] }
    const lines = [
      runProducer({ ...node, script: probe, file: 'ui-probe.json', output: 'out' }, dir),
      runProducer({ ...node, script: launch, file: 'launch.json', output: 'printed' }, dir)
    ]
    assert.deepEqual(
      lines.map(({ line }) => line),
      ['ui-probe.json: exit 1, output discarded', 'launch.json: exit 1, output discarded']
    )
    const result = gate(dir)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /typing_p50_ms \(ui-probe\) was not checked: no --ui-probe input/)
    assert.match(
      result.stderr,
      /renderer_note_readable_ms \(launch-bench\) was not checked: no --launch input/
    )
  })

  it('refuses to run producers into a directory that holds an earlier run', () => {
    const dir = runDir('stale')
    const args = ['--app', '/nonexistent/app', '--e2e-app', '/nonexistent/e2e', '--out', dir]
    // No PATH: were the guard missing, `cargo` could not start and nothing would build or launch.
    const env = { ...process.env, PATH: '' }
    const result = spawnSync(process.execPath, [RUN_GATE, ...args], { encoding: 'utf8', env })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /stale is not empty; pass a new --out, or --from/)
  })

  it('needs both builds unless it gates an earlier run', () => {
    const result = spawnSync(process.execPath, [RUN_GATE, '--app', '/nonexistent/app'], {
      encoding: 'utf8'
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /usage: pnpm perf:gate -- --app <release app> --e2e-app/)
  })
})
