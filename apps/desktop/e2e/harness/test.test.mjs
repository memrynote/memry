import assert from 'node:assert/strict'
import { createRequire, findPackageJSON } from 'node:module'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { tsImport } from 'tsx/esm/api'

// The mocha that wdio runs the specs with, and the wdio utils that wrap its `it`.
const mochaFramework = import.meta.resolve('@wdio/mocha-framework')
const Mocha = createRequire(mochaFramework)('mocha')
const { wrapGlobalTestMethod } = await import(
  pathToFileURL(findPackageJSON('@wdio/utils', mochaFramework)).href.replace(
    /package\.json$/,
    'build/index.js'
  )
)

test('a timed-out test whose body is still running leaves the next test its skip', async () => {
  // The base reporter prints nothing; the outcomes are asserted below.
  const mocha = new Mocha({ timeout: 10_000, reporter: 'base' })
  mocha.suite.emit('pre-require', globalThis, 'harness-self-test', mocha)
  const { test: harnessTest } = await tsImport('./test.ts', import.meta.url)

  let releaseSlow
  const slowHeld = new Promise((resolve) => {
    releaseSlow = resolve
  })
  let slowEnded
  const slowBodyEnded = new Promise((resolve) => {
    slowEnded = resolve
  })
  let nextRanPastSkip = false
  harnessTest('slow', async () => {
    harnessTest.setTimeout(20)
    await slowHeld
    slowEnded()
  })
  harnessTest('next', async () => {
    releaseSlow()
    await slowBodyEnded
    // A macrotask, so the harness's own cleanup after the slow body has run as well.
    await new Promise((resolve) => setImmediate(resolve))
    harnessTest.skip(true)
    nextRanPastSkip = true
  })

  const outcomes = {}
  await new Promise((resolve) => {
    const runner = mocha.run(resolve)
    runner.on('pass', (t) => (outcomes[t.title] = 'passed'))
    runner.on('fail', (t, error) => (outcomes[t.title] = `failed: ${error.message}`))
    runner.on('pending', (t) => (outcomes[t.title] = 'pending'))
  })

  assert.match(outcomes.slow, /^failed: Timeout of 20ms exceeded/)
  assert.equal(outcomes.next, 'pending')
  assert.equal(nextRanPastSkip, false)
})

test('under wdio, test.slow() triples the base budget and a test without it fails at the base budget', async (t) => {
  const { TEST_TIMEOUT_MS } = await tsImport('./budgets.ts', import.meta.url)
  // As wdio.shared.ts configures mocha.
  const mocha = new Mocha({ timeout: TEST_TIMEOUT_MS, reporter: 'base' })
  mocha.suite.emit('pre-require', globalThis, 'harness-deadline-test', mocha)
  // As @wdio/mocha-framework's setupEnv wraps `it`: the body races the timeout read at its start.
  const hookArgs = (context) => [{ ...context.test }, context]
  wrapGlobalTestMethod(true, [], hookArgs, [], hookArgs, 'it', '0-0')
  const { test: harnessTest } = await tsImport('./test.ts', import.meta.url)

  // Each body announces its start and holds until the driver below releases it.
  let announce
  const nextStart = () => new Promise((resolve) => (announce = resolve))
  const hold = () => new Promise((release) => announce(release))
  harnessTest('slow', async () => {
    harnessTest.slow()
    await hold()
  })
  harnessTest('base', async () => {
    await hold()
  })

  // Mocha keeps the real timers it captured on load; the harness and wdio timers are mocked.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const outcomes = {}
  let started = nextStart()
  const finished = new Promise((resolve) => {
    const runner = mocha.run(resolve)
    runner.on('pass', (run) => (outcomes[run.title] = 'passed'))
    runner.on('fail', (run, error) => (outcomes[run.title] = `failed: ${error.message}`))
  })

  const releaseSlow = await started
  started = nextStart()
  t.mock.timers.tick(TEST_TIMEOUT_MS * 2)
  releaseSlow()
  const releaseBase = await started
  t.mock.timers.tick(TEST_TIMEOUT_MS)
  releaseBase()
  await finished

  assert.equal(outcomes.slow, 'passed')
  assert.match(outcomes.base, new RegExp(`^failed: Timeout of ${TEST_TIMEOUT_MS}ms exceeded`))
})
