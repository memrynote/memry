import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseQuarantine, validate } from './check-quarantine.mjs'
import {
  alarmBody,
  alarmMarker,
  collectFlaky,
  commentBody,
  exhaustedTests,
  flakyTests,
  passedTests,
  repeatOffenders,
  runMarker
} from './report-flaky-tests.mjs'

// Written by cargo-nextest 0.9.150 under the scheduled profile (retries = 2): one test passes,
// one fails once then passes, one fails all three attempts.
const fixture = new URL('./fixtures/nextest-junit-flaky.xml', import.meta.url)

test('a test that passed on retry is flaky; a pass and a failure on every attempt are not', () => {
  assert.deepEqual(flakyTests(readFileSync(fixture, 'utf8')), [
    { name: 'memry-tauri::ml_embedding_lane a_vault_close_stops_the_model', failedAttempts: 1 }
  ])
})

// A seams leg keeps one report per nextest step (rust-ci.yml): a flake in any of them is reported.
test('a seams artifact with one report per nextest step reports the flaky test of each', () => {
  const root = mkdtempSync(join(tmpdir(), 'flaky-'))
  const dir = join(root, 'nextest-junit-ubuntu-22.04-1')
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'memry-ml.xml'),
    '<testsuite><testcase name="a" classname="memry-ml"/></testsuite>'
  )
  cpSync(fixture, join(dir, 'sync-harness.xml'))
  assert.deepEqual(
    [...collectFlaky(root)],
    [
      [
        'memry-tauri::ml_embedding_lane a_vault_close_stops_the_model',
        [{ leg: 'ubuntu-22.04', failedAttempts: 1 }]
      ]
    ]
  )
})

// rust-ci.yml and flake-alarm.yml start this file as a program. An entry check that compares
// `process.argv[1]` with `import.meta.url` is false through a symlink, and the script then exits 0
// having reported nothing. With no `gh` on PATH the post fails, which the program reports as a warning.
test('the program started through a symlinked directory reports the flaky test', () => {
  const root = mkdtempSync(join(tmpdir(), 'flaky-'))
  const junit = join(root, 'junit', 'nextest-junit-ubuntu-22.04-1')
  mkdirSync(junit, { recursive: true })
  cpSync(fixture, join(junit, 'report.xml'))
  const scripts = join(root, 'scripts')
  symlinkSync(import.meta.dirname, scripts, 'dir')
  const emptyBin = join(root, 'bin')
  mkdirSync(emptyBin)

  const run = spawnSync(
    process.execPath,
    [join(scripts, 'report-flaky-tests.mjs'), join(root, 'junit')],
    { encoding: 'utf8', env: { PATH: emptyBin } }
  )

  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /memry-tauri::ml_embedding_lane a_vault_close_stops_the_model/)
  assert.match(run.stdout, /::warning::Could not report flaky tests to #3967/)
})

test('a run with no retries has no flaky tests', () => {
  const xml =
    '<testsuite><testcase name="a" classname="c"/><testcase name="b" classname="c"><failure>x</failure></testcase></testsuite>'
  assert.deepEqual(flakyTests(xml), [])
})

test('one test flaky on two legs is one entry naming both legs; artifacts without junit are skipped', () => {
  const root = mkdtempSync(join(tmpdir(), 'flaky-'))
  for (const dir of ['nextest-junit-ubuntu-22.04-1', 'nextest-junit-windows-2022-4']) {
    mkdirSync(join(root, dir))
    cpSync(fixture, join(root, dir, 'junit.xml'))
  }
  mkdirSync(join(root, 'nextest-junit-windows-11-arm-7'))
  const byTest = collectFlaky(root)
  assert.deepEqual(
    [...byTest],
    [
      [
        'memry-tauri::ml_embedding_lane a_vault_close_stops_the_model',
        [
          { leg: 'ubuntu-22.04', failedAttempts: 1 },
          { leg: 'windows-2022', failedAttempts: 1 }
        ]
      ]
    ]
  )

  const body = commentBody(byTest, {
    runId: '43814693425',
    runUrl: 'https://github.com/memrynote/memry/actions/runs/43814693425',
    sha: '0a25cafab7c9e0d1f2a3b4c5d6e7f8a9b0c1d2e3'
  })
  assert.ok(body.startsWith(runMarker('43814693425')))
  assert.match(
    body,
    /of 0a25cafab7c9e0d1f2a3b4c5d6e7f8a9b0c1d2e3, run https:\/\/github\.com\/memrynote\/memry\/actions\/runs\/43814693425/
  )
  assert.match(
    body,
    /- `memry-tauri::ml_embedding_lane a_vault_close_stops_the_model` \(ubuntu-22\.04, failed 1x before passing; windows-2022, failed 1x before passing\)/
  )
})

test('a test that failed every attempt is exhausted; a pass and a pass on retry are not', () => {
  assert.deepEqual(exhaustedTests(readFileSync(fixture, 'utf8')), [
    'memry-tauri::ml_embedding_lane a_test_that_always_fails'
  ])
})

test('the alarm fires for a test exhausted on two SHAs with a pass between, not for one SHA twice or a run without a SHA', () => {
  // A rerun of a failed scheduled run tests the same SHA: its second failure is not a second commit.
  const run = (id, sha, tests, passed = []) => ({
    id,
    url: `https://example.test/runs/${id}`,
    sha,
    tests,
    passed
  })
  const offenders = repeatOffenders([
    run(1, 'aaa111', ['c a', 'c b', 'c a']),
    run(2, 'aaa111', ['c b'], ['c a']),
    run(3, 'bbb222', ['c a']),
    run(4, '', ['c b'])
  ])
  assert.deepEqual(
    offenders.map(({ test: name, runs }) => [name, runs.map(({ id }) => id)]),
    [['c a', [1, 3]]]
  )
})

test('the alarm leaves a steady regression alone: failing, failing is no flake; failing, passing, failing is', () => {
  const run = (id, sha, tests, passed = []) => ({ id, url: `u/${id}`, sha, tests, passed })
  const regression = 'memry-core::integration windows_only_regression'
  const offenders = (runs) => repeatOffenders(runs).map(({ test: name }) => name)
  assert.deepEqual(offenders([run(1, 'a1', [regression]), run(2, 'b2', [regression])]), [])
  // A pass before the first failure or after the last is the test before the break, or its fix.
  assert.deepEqual(
    offenders([
      run(1, 'a0', [], [regression]),
      run(2, 'a1', [regression]),
      run(3, 'b2', [regression]),
      run(4, 'c3', [], [regression])
    ]),
    []
  )
  assert.deepEqual(
    offenders([
      run(1, 'a1', [regression]),
      run(2, 'b2', [], [regression]),
      run(3, 'c3', [regression])
    ]),
    [regression]
  )
})

test('a test that passed at once or on retry has passed; a failure on every attempt has not', () => {
  assert.deepEqual(passedTests(readFileSync(fixture, 'utf8')).toSorted(), [
    'memry-tauri::ml_embedding_lane a_vault_close_stops_the_model',
    'memry-tauri::ml_embedding_lane steady'
  ])
})

test('the alarm issue carries a quarantine entry the checker accepts once an owner is set', () => {
  const today = new Date('2026-11-20T12:00:00Z')
  const name = 'memry-core::integration move_journal::an_open_that_keeps_both_copies_says_so'
  const issue = 'https://github.com/memrynote/memry/issues/5900'
  const body = alarmBody(
    name,
    [{ id: 7, url: 'https://example.test/runs/7', sha: 'aaa111' }],
    issue,
    today
  )
  assert.ok(body.startsWith(alarmMarker(name)))
  const toml = body.match(/```toml\n([\s\S]*?)```/)[1]
  const { entries, errors } = parseQuarantine(toml.replace('<github login>', 'h4yfans'))
  assert.deepEqual(errors, [])
  assert.deepEqual(validate(entries, today), [])
  assert.equal(entries[0].test, name)
  assert.equal(entries[0].issue, issue)
})
