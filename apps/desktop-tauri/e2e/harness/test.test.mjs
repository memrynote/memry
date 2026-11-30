import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { tsImport } from 'tsx/esm/api'

// The mocha that wdio runs the specs with.
const Mocha = createRequire(import.meta.resolve('@wdio/mocha-framework'))('mocha')

test('a timed-out test whose body is still running leaves the next test its skip', async () => {
  // The base reporter prints nothing; the outcomes are asserted below.
  const mocha = new Mocha({ timeout: 10_000, reporter: 'base' })
  mocha.suite.emit('pre-require', globalThis, 'harness-self-test', mocha)
  // Keeps each test body's promise, so the next test can wait until that body has ended.
  const bodies = new Map()
  const mochaIt = globalThis.it
  globalThis.it = Object.assign(
    (name, fn) =>
      mochaIt(name, function () {
        const body = fn.call(this)
        bodies.set(name, body)
        return body
      }),
    mochaIt
  )
  const { test: harnessTest } = await tsImport('./test.ts', import.meta.url)

  let releaseSlow
  const slowHeld = new Promise((resolve) => {
    releaseSlow = resolve
  })
  let nextRanPastSkip = false
  harnessTest('slow', async () => {
    harnessTest.setTimeout(20)
    await slowHeld
  })
  harnessTest('next', async () => {
    releaseSlow()
    await bodies.get('slow')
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
