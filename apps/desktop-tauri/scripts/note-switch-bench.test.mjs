import assert from 'node:assert/strict'
import { test } from 'node:test'

import { startFakeWebDriver } from './lib/fake-webdriver.mjs'
import { createClient } from './lib/webdriver-client.mjs'
import {
  NOTES,
  appReport,
  measureSwitches,
  noteMarkdown,
  parseOptions,
  reduceSamples
} from './note-switch-bench.mjs'
import { webDriverPage } from './typing-bench.mjs'

const notes = [
  { id: 'n1', heading: 'Switch heading 01' },
  { id: 'n2', heading: 'Switch heading 02' },
  { id: 'n3', heading: 'Switch heading 03' }
]

/** A fake driver whose page answers each switch with its index across all calls, from 1. */
async function countingDriver() {
  let next = 0
  return startFakeWebDriver((method, path, body) => {
    if (method === 'POST' && path === '/session/s1/execute/async') {
      return { ok: true, value: body.args[0].targets.map(() => ++next) }
    }
    return { status: 404, value: { error: 'unknown command', message: path } }
  })
}

test('the defaults are #3558: both apps, 50 switches after a warm-up', () => {
  assert.deepEqual(parseOptions([]), {
    apps: ['tauri', 'electron'],
    switches: 50,
    warmup: 5,
    gap: 300,
    json: undefined
  })
  const one = parseOptions(['--app', 'tauri', '--switches', '8', '--warmup', '0', '--json', 'o'])
  assert.deepEqual(one, { apps: ['tauri'], switches: 8, warmup: 0, gap: 300, json: 'o' })
})

test('a value the bench cannot run with is refused before any app starts', () => {
  assert.throws(() => parseOptions(['--app', 'chrome']), /unknown --app chrome/)
  assert.throws(() => parseOptions(['--switches', '0']), /--switches must be an integer/)
  assert.throws(() => parseOptions(['--switches', '2.5']), /--switches must be an integer/)
  assert.throws(() => parseOptions(['--warmup=-1']), /--warmup must be an integer/)
  assert.throws(() => parseOptions(['--gap', 'fast']), /--gap must be an integer/)
})

test('the warm-up switches are dropped before the nearest-rank p50 and p95', () => {
  const warm = [900, 800, 700]
  const kept = Array.from({ length: 100 }, (_, i) => 100 - i)
  const reduced = reduceSamples([...warm, ...kept], warm.length)
  assert.deepEqual(
    { n: reduced.n, p50: reduced.p50, p95: reduced.p95, max: reduced.max },
    { n: 100, p50: 51, p95: 96, max: 100 }
  )
  assert.throws(() => reduceSamples([1, 2], 2), /no switch left/)
})

test('the report holds the metrics in the map shape a compare.mjs reader returns', () => {
  const report = JSON.parse(JSON.stringify(appReport(reduceSamples([50, 10, 20, 30], 1))))
  const metrics = new Map(Object.entries(report.metrics))
  assert.deepEqual([...metrics.keys()], ['note_switch_p50_ms', 'note_switch_p95_ms'])
  assert.equal(metrics.get('note_switch_p50_ms'), 20)
  assert.equal(metrics.get('note_switch_p95_ms'), 30)
  assert.deepEqual(report.samples, [10, 20, 30])
  assert.equal(report.warmup, 1)
})

test('switches cycle from the second note, in chunks, and drop the warm-up', async (t) => {
  const driver = await countingDriver()
  t.after(driver.close)
  const page = webDriverPage(createClient(driver.url), 's1')
  const reduced = await measureSwitches(page, notes, { switches: 30, warmup: 5, gap: 0 })
  const calls = driver.requests.map((request) => request.body.args[0])
  assert.deepEqual(
    calls.map((call) => call.targets.length),
    [25, 10]
  )
  const clicked = calls.flatMap((call) => call.targets.map((target) => target.id))
  assert.deepEqual(clicked.slice(0, 4), ['n2', 'n3', 'n1', 'n2'])
  assert.ok(clicked.every((id, i) => i === 0 || id !== clicked[i - 1]))
  assert.deepEqual(
    reduced.samples,
    Array.from({ length: 30 }, (_, i) => i + 6)
  )
})

test('a page error stops the bench with the page message', async (t) => {
  const driver = await startFakeWebDriver(() => ({ ok: false, error: 'no sidebar row for n2' }))
  t.after(driver.close)
  const page = webDriverPage(createClient(driver.url), 's1')
  await assert.rejects(
    measureSwitches(page, notes, { switches: 1, warmup: 0, gap: 0 }),
    /no sidebar row for n2/
  )
})

test('a page that answers fewer switches than asked fails the run', async (t) => {
  const driver = await startFakeWebDriver(() => ({ ok: true, value: [12] }))
  t.after(driver.close)
  const page = webDriverPage(createClient(driver.url), 's1')
  await assert.rejects(
    measureSwitches(page, notes, { switches: 2, warmup: 0, gap: 0 }),
    /asked for 2 switches, the page answered 1/
  )
})

test('every bench note opens with its own heading, the one the page waits for', () => {
  const headings = NOTES.map((note) => {
    const markdown = noteMarkdown(note)
    return markdown.slice(markdown.indexOf('---\n\n') + 5).split('\n')[0]
  })
  assert.deepEqual(
    headings,
    NOTES.map((note) => `## ${note.heading}`)
  )
  assert.equal(new Set(headings).size, NOTES.length)
})
