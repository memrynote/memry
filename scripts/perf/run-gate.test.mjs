import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { FAST_QUERIES, FAST_RUN, PROBE_RUN, fixtures } from './fixtures.test-helper.mjs'

const RUN_GATE = fileURLToPath(new URL('./run-gate.mjs', import.meta.url))
const root = mkdtempSync(path.join(tmpdir(), 'perf-run-gate-test-'))
after(() => rmSync(root, { recursive: true, force: true }))

const E2E_RUN = { ...FAST_RUN, renderer: { noteReadableMs: 1650 } }
const ELECTRON_RUN = { ...FAST_RUN, renderer: { noteReadableMs: 1600 } }

/** A run directory as the producers leave it; `skip` drops outputs, `over` replaces fields. */
function runDir(name, { skip = [], electronTyping = PROBE_RUN.typing } = {}) {
  const dir = path.join(root, name)
  const make = fixtures(dir)
  const outputs = {
    launch: () => make.launch('launch', [FAST_RUN, FAST_RUN, FAST_RUN]),
    'launch-e2e': () => make.launch('launch-e2e', [E2E_RUN, E2E_RUN, E2E_RUN]),
    'memory-home': () => make.memory('memory-home', undefined, 400, 210),
    'memory-home-e2e': () => make.memory('memory-home-e2e', 'home', 430, 230),
    'memory-note': () => make.memory('memory-note', 'note', 450),
    'ui-probe': () => make.probe('ui-probe', [PROBE_RUN, PROBE_RUN, PROBE_RUN]),
    queries: () => make.queries('queries', FAST_QUERIES),
    'sync-pass': () => make.sync('sync-pass', [4000, 4100, 4200]),
    'electron-launch-bench': () => make.launch('electron-launch-bench', [ELECTRON_RUN]),
    'electron-memory-home': () => make.memory('electron-memory-home', 'home', 900),
    'electron-memory-note': () => make.memory('electron-memory-note', 'note', 1000),
    'electron-ui-probe': () =>
      make.probe(
        'electron-ui-probe',
        [
          { ...PROBE_RUN, typing: electronTyping, noteSwitch: { p50Ms: 45, p95Ms: 70 }, echo: null }
        ],
        'electron'
      ),
    'electron-sync-pass': () => make.sync('electron-sync-pass', [5000, 5200, 5100], 'electron')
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
    const result = gate(dir)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.name, /^\d{4}-\d{2}-\d{2}-(macos|windows|linux)\.md$/)
    assert.match(result.report, /^- chip: \S.*$/m)
    assert.match(result.report, /^- machine: reference-mac$/m)
    assert.match(result.report, /All budgets pass\./)
    assert.match(
      result.report,
      /^\| launch-bench renderer_note_readable_ms \| 1500 ms \| 1650 ms \| 150 ms \|$/m
    )
    assert.match(result.report, /^\| memory-home total_mib \| 400 MiB \| 430 MiB \| 30 MiB \|$/m)
    assert.match(result.report, /^\| memory-home webview_mib \| 210 MiB \| 230 MiB \| 20 MiB \|$/m)
    const electron = JSON.parse(readFileSync(path.join(dir, 'electron-values.json'), 'utf8'))
    assert.equal(electron.values['launch-bench'].renderer_note_readable_ms, 1600)
    const measured = JSON.parse(readFileSync(path.join(dir, 'values.json'), 'utf8'))
    assert.equal(measured.values['memory-note'].total_mib, 450)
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
    const result = gate(runDir('slow', { electronTyping: { p50Ms: 7, p95Ms: 12 } }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /typing_p50_ms \(ui-probe\) is 8 ms, 1\.143x Electron's 7 ms/)
  })

  it('fails a ratio budget with no Electron numbers at all', () => {
    const electron = [
      'electron-launch-bench',
      'electron-memory-home',
      'electron-memory-note',
      'electron-ui-probe',
      'electron-sync-pass'
    ]
    const result = gate(runDir('no-electron', { skip: electron }))
    assert.equal(result.status, 1)
    assert.match(result.report, /^- electron: none$/m)
    assert.match(result.stderr, /cannot be compared with Electron: no --electron values/)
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
      path.join(root, 'ci-baselines')
    )
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /app_ready_ms \(launch-bench\) is 120 ms, 1\.2x the runner baseline 100 ms, over its budget of \+15% baseline/
    )
    assert.doesNotMatch(result.stderr, /total_mib \(memory-home\) is/)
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
