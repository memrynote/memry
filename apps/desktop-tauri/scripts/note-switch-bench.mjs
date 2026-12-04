#!/usr/bin/env node
// Note switch time of the Tauri app against the Electron app on the same vault (#3558 Design,
// "Typing latency and note switch": a click on a sidebar note until the frame in which the editor
// holds that note's first heading, 50 switches, p50 and p95 not above Electron's).
//
//   pnpm --filter @memry/desktop-tauri build:e2e             # or a release e2e build, below
//   pnpm --filter @memry/desktop exec electron-vite build
//   node apps/desktop-tauri/scripts/note-switch-bench.mjs [--app both|tauri|electron]
//     [--switches 50] [--warmup 5] [--gap 300] [--json <file>]
//
// Each app starts through its own `agent-app.mjs` sandbox on a copy of the bench vault, one after
// the other, as `typing-bench.mjs` does. The vault holds NOTE_COUNT notes at its root, each opening
// with its own heading. The page opens the Collections section, opens the first note, then clicks
// the sidebar row of the next note, `--gap` ms apart, cycling through the notes. A switch runs from
// the click to the end of the first frame (`requestAnimationFrame`, then a task) in which a visible
// editor holds the clicked note's heading. The first `--warmup` switches are dropped. The loop runs
// inside the page, so the driver's transport (WebDriver for Tauri, CDP for Electron) is not in the
// numbers. The bench prints numbers and asserts no limit: limits live in `scripts/perf/compare.mjs`.
//
// MEMRY_AGENT_BINARY=<path> picks the Tauri binary, as for agent-app.mjs; a release e2e build is
// `tauri build --no-bundle --features e2e --config src-tauri/tauri.e2e.conf.json`.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { APPS, agent, assertNoRunningSandbox, block, noteId, summarize } from './typing-bench.mjs'

// Below the sidebar's virtualization threshold (100 items), so every row stays in the DOM.
const NOTE_COUNT = 10
const NOTE_BLOCKS = 200
// Switches per page call: a call stays well inside the 120 s script timeout.
const CHUNK = 25

export const NOTES = Array.from({ length: NOTE_COUNT }, (_, i) => {
  const n = String(i + 1).padStart(2, '0')
  return {
    file: `note-switch-bench-${n}`,
    title: `Note switch ${n}`,
    heading: `Switch heading ${n}`
  }
})

export function noteMarkdown({ title, heading }) {
  const body = [`## ${heading}`]
  for (let n = 1; n < NOTE_BLOCKS; n++) body.push(block(n))
  return `---\ntitle: '${title}'\n---\n\n${body.join('\n\n')}\n`
}

/** The bench's options from `argv`; throws on a value the bench cannot run with. */
export function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      app: { type: 'string', default: 'both' },
      switches: { type: 'string', default: '50' },
      warmup: { type: 'string', default: '5' },
      gap: { type: 'string', default: '300' },
      json: { type: 'string' }
    }
  })
  const apps = values.app === 'both' ? ['tauri', 'electron'] : [values.app]
  if (!apps.every((app) => Object.hasOwn(APPS, app))) throw new Error(`unknown --app ${values.app}`)
  const count = (name, min) => {
    const value = Number(values[name])
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`--${name} must be an integer of at least ${min}, got ${values[name]}`)
    }
    return value
  }
  return {
    apps,
    switches: count('switches', 1),
    warmup: count('warmup', 0),
    gap: count('gap', 0),
    json: values.json
  }
}

/** The switches after the warm-up, reduced to the nearest-rank p50 and p95. */
export function reduceSamples(samples, warmup) {
  const kept = samples.slice(warmup)
  if (kept.length === 0) throw new Error(`no switch left after a warm-up of ${warmup}`)
  return { warmup, ...summarize(kept), samples: kept }
}

/**
 * One app's report. `metrics` maps a metric name to its value in ms, the shape a
 * `scripts/perf/compare.mjs` reader returns (`new Map(Object.entries(metrics))`).
 */
export function appReport({ warmup, n, p50, p95, max, samples }) {
  return {
    metrics: { note_switch_p50_ms: p50, note_switch_p95_ms: p95 },
    n,
    warmup,
    max,
    samples
  }
}

/**
 * Clicks `warmup + switches` sidebar rows on `page`, cycling through `notes` from the second (the
 * first is open), and reduces the switch times.
 */
export async function measureSwitches(page, notes, { switches, warmup, gap }) {
  const order = Array.from({ length: warmup + switches }, (_, i) => {
    const { id, heading } = notes[(i + 1) % notes.length]
    return { id, heading }
  })
  const samples = []
  for (let at = 0; at < order.length; at += CHUNK) {
    const targets = order.slice(at, at + CHUNK)
    const latencies = await page.evaluate(SWITCH_NOTES, { targets, gap })
    if (!Array.isArray(latencies) || latencies.length !== targets.length) {
      throw new Error(
        `asked for ${targets.length} switches, the page answered ${latencies?.length}`
      )
    }
    samples.push(...latencies)
  }
  return reduceSamples(samples, warmup)
}

function makeVault() {
  const vault = mkdtempSync(join(tmpdir(), 'memry-note-switch-bench-'))
  for (const note of NOTES) writeFileSync(join(vault, `${note.file}.md`), noteMarkdown(note))
  return vault
}

// Page functions: plain source, run in the app's renderer.

/** Opens the Collections section, waits for every note's row, and opens the first note. */
const PREPARE = String(async ({ ids, first }) => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const shows = (heading) =>
    [...document.querySelectorAll('.ProseMirror')].some(
      (editor) =>
        editor.offsetParent !== null &&
        [...editor.querySelectorAll('[data-content-type="heading"], h1, h2, h3, h4, h5, h6')].some(
          (node) => node.textContent.trim() === heading
        )
    )
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const row = (id) => document.querySelector(`[data-tree-node-id="${CSS.escape(id)}"]`)
  const deadline = performance.now() + 60_000
  for (;;) {
    const header = document.querySelector('#section-header-collections')
    if (header && header.getAttribute('aria-expanded') !== 'true') header.click()
    const missing = ids.filter((id) => !row(id))
    if (missing.length === 0) break
    if (performance.now() > deadline) throw new Error(`no sidebar row for ${missing.join(', ')}`)
    await sleep(500)
  }
  row(first.id).click()
  while (!shows(first.heading)) {
    if (performance.now() > deadline) throw new Error(`note ${first.id} did not open`)
    await sleep(100)
  }
  return true
})

/** Clicks each target's sidebar row `gap` ms apart; resolves each switch's time in ms. */
const SWITCH_NOTES = String(async ({ targets, gap }) => {
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const frame = () => new Promise((done) => requestAnimationFrame(() => done()))
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const task = () =>
    new Promise((done) => {
      const channel = new MessageChannel()
      channel.port1.addEventListener('message', () => done())
      channel.port1.start()
      channel.port2.postMessage(0)
    })
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the function body is serialized into the page, so every helper lives inside it
  const shows = (heading) =>
    [...document.querySelectorAll('.ProseMirror')].some(
      (editor) =>
        editor.offsetParent !== null &&
        [...editor.querySelectorAll('[data-content-type="heading"], h1, h2, h3, h4, h5, h6')].some(
          (node) => node.textContent.trim() === heading
        )
    )
  const latencies = []
  for (const { id, heading } of targets) {
    await sleep(gap)
    const row = document.querySelector(`[data-tree-node-id="${CSS.escape(id)}"]`)
    if (!row) throw new Error(`no sidebar row for note ${id}`)
    if (shows(heading)) throw new Error(`"${heading}" already shows before its click`)
    const start = performance.now()
    row.click()
    let shown
    // About 10 s of frames at 60 Hz.
    for (let f = 0; f < 600 && shown === undefined; f++) {
      await frame()
      await task()
      if (shows(heading)) shown = performance.now()
    }
    if (shown === undefined) throw new Error(`the editor never showed "${heading}" of note ${id}`)
    latencies.push(shown - start)
  }
  return latencies
})

async function benchApp(app, vault, options) {
  assertNoRunningSandbox(app, agent(app, ['status']))
  let page
  try {
    agent(app, ['start'], { MEMRY_AGENT_VAULT_TEMPLATE: vault })
    page = await APPS[app].connect()
    const notes = []
    for (const note of NOTES) notes.push({ ...note, id: await noteId(app, `${note.file}.md`) })
    await page.evaluate(PREPARE, { ids: notes.map((note) => note.id), first: notes[0] })
    // The first note keeps rendering and indexing after it shows; switching starts once it rests.
    await new Promise((done) => setTimeout(done, 2_000))
    return appReport(await measureSwitches(page, notes, options))
  } finally {
    page?.close()
    agent(app, ['stop'])
  }
}

const ms = (v) => v.toFixed(1)

function table(results) {
  const lines = ['| app | switches | p50 | p95 | max |', '| --- | --- | --- | --- | --- |']
  for (const [app, { metrics, n, max }] of Object.entries(results)) {
    lines.push(
      `| ${app} | ${n} | ${ms(metrics.note_switch_p50_ms)} | ${ms(metrics.note_switch_p95_ms)} | ${ms(max)} |`
    )
  }
  return lines.join('\n')
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  const vault = makeVault()
  const results = {}
  try {
    for (const app of options.apps) {
      results[app] = await benchApp(app, vault, options)
      console.error(`${app}: ${JSON.stringify(results[app].metrics)}`)
    }
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
  console.log(table(results))
  if (options.json) writeFileSync(options.json, JSON.stringify(results, null, 2))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((/** @type {unknown} */ error) => {
    console.error(error)
    process.exit(1)
  })
}
