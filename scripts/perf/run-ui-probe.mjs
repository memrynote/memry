#!/usr/bin/env node
// Typing latency, note switch time, command round trip and hot command wall time of the Tauri
// app and the Electron release (#3558 Design, "Typing latency and note switch" and "Command round
// trip"). It prints numbers and asserts no limit: limits live in `scripts/perf/compare.mjs`.
//
//   node scripts/perf/run-ui-probe.mjs --vault <corpus vault> \
//     --tauri-binary <release-profile e2e build> --electron-app <Electron release> \
//     [--app both|tauri|electron] [--json <file>]
//
//   node scripts/perf/run-ui-probe.mjs --fonts-only --runs 6 --tauri-binary <e2e build> \
//     --electron-app <Electron release> [--json <file>]
//
// The Tauri build is `pnpm --filter @memry/desktop-tauri build:e2e:perf`, the release-profile `e2e`
// build (`build:e2e` is a debug build), driven over WebDriver through the `agent-app.mjs` sandbox.
// The Electron build is the release of the baseline tag (`MemryNote.app`, the installed
// `Memrynote.exe` or the AppImage), never `out/main/index.js`. It launches through
// `electron-launch-bench.mjs`'s `resolveElectronExecutable` and `electronLaunch` (installed app,
// installed profile and signed-in devices refused; its own `launch-bench-ui-probe` device) on a
// temp `--user-data-dir` and a free CDP port, and the probe attaches over CDP. `--vault` goes
// through `checkBenchVault` before any launch, so a vault an installed app lists, one under
// `~/Documents/Memry`, or one that is neither seeded nor temp (without `--allow-vault`) is
// refused. Both apps open copies of the vaults.
//
// Each app runs twice. The UI run opens a small vault: a 5,000-word note to type into and the
// note switch notes of `note-switch-bench.mjs`, below the sidebar's virtualization threshold. The
// command run opens a copy of `--vault` (the 10,000-note bench vault), creates `--tasks` tasks
// and `--inbox` captures through the app's own create commands (no seed writes them), then times
// the hot commands. The page side of both runs is `apps/desktop-tauri/scripts/perf/ui-probe.js`.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { seedVaultRegistry } from '../../apps/desktop-tauri/e2e/harness/seed-registry.mjs'
import {
  NOTES as SWITCH_NOTES,
  measureSwitches,
  noteMarkdown as switchNoteMarkdown
} from '../../apps/desktop-tauri/scripts/note-switch-bench.mjs'
import { uiProbe } from '../../apps/desktop-tauri/scripts/perf/ui-probe.js'
import {
  APPS,
  agent,
  assertNoRunningSandbox,
  block,
  percentile
} from '../../apps/desktop-tauri/scripts/typing-bench.mjs'
import { median } from '../launch-bench.mjs'
import { quit } from '../launch-bench-app.mjs'
import { checkBenchVault } from '../launch-bench-prime.mjs'
import { electronLaunch, freePort, resolveElectronExecutable } from './electron-launch-bench.mjs'
import { UI_EXIT } from './ui-probe-exits.mjs'

const PROBE = String(uiProbe)
let failureExit = UI_EXIT.setup
// The Electron device: `benchDevice` refuses any other name, so no signed-in profile is touched.
export const ELECTRON_DEVICE = 'launch-bench-uiprobe'
const READY_TIMEOUT_MS = 120_000
const TYPING_WORDS = 5000
const TYPING_CHUNK = 50
const SEED_CHUNK = 250
const TYPING_GAP_MS = 50
const SWITCH_GAP_MS = 300
const ECHO_PAYLOAD = '0123456789abcdef'.repeat(4)

export const TYPING_NOTE = { title: 'UI probe typing' }

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** The probe's options from `argv`; throws on a value it cannot run with. */
export function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      app: { type: 'string', default: 'both' },
      vault: { type: 'string' },
      'fonts-only': { type: 'boolean', default: false },
      'tauri-binary': { type: 'string' },
      'electron-app': { type: 'string' },
      keys: { type: 'string', default: '300' },
      switches: { type: 'string', default: '50' },
      'switch-warmup': { type: 'string', default: '5' },
      'echo-calls': { type: 'string', default: '3000' },
      'echo-warmup': { type: 'string', default: '500' },
      tasks: { type: 'string', default: '5000' },
      inbox: { type: 'string', default: '5000' },
      runs: { type: 'string', default: '20' },
      'allow-vault': { type: 'boolean', default: false },
      json: { type: 'string' }
    }
  })
  const apps = values.app === 'both' ? ['tauri', 'electron'] : [values.app]
  if (!apps.every((app) => app === 'tauri' || app === 'electron')) {
    throw new Error(`unknown --app ${values.app}`)
  }
  const fontsOnly = values['fonts-only']
  if (fontsOnly && (values.app !== 'both' || values.vault || values['allow-vault'])) {
    throw new Error('--fonts-only requires both apps and uses its own temporary vault')
  }
  if (!fontsOnly && !values.vault) throw new Error('--vault <corpus vault> is required')
  if (apps.includes('tauri') && !values['tauri-binary']) {
    throw new Error('--tauri-binary <release-profile e2e build> is required for the Tauri app')
  }
  if (apps.includes('electron') && !values['electron-app']) {
    throw new Error('--electron-app <Electron release of the baseline tag> is required')
  }
  const count = (name, min) => {
    const value = Number(values[name])
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`--${name} must be an integer of at least ${min}, got ${values[name]}`)
    }
    return value
  }
  return {
    apps,
    fontsOnly,
    vault: values.vault && resolve(values.vault),
    tauriBinary: values['tauri-binary'] && resolve(values['tauri-binary']),
    electronApp: values['electron-app'] && resolve(values['electron-app']),
    keys: count('keys', 1),
    switches: count('switches', 1),
    switchWarmup: count('switch-warmup', 0),
    echoCalls: count('echo-calls', 1),
    echoWarmup: count('echo-warmup', 0),
    tasks: count('tasks', 0),
    inbox: count('inbox', 0),
    runs: count('runs', 1),
    allowVault: values['allow-vault'],
    json: values.json
  }
}

/**
 * Refuses a `--vault` the bench rules refuse (`checkBenchVault`) and resolves the Electron
 * executable (`resolveElectronExecutable`), before any app starts.
 */
export function checkInputs(
  options,
  { env = process.env, platform = process.platform, home = homedir(), tmp = tmpdir() } = {}
) {
  if (!options.fontsOnly) {
    checkBenchVault(options.vault, { allow: options.allowVault, env, platform, home, tmp })
  }
  return {
    electronExecutable: options.apps.includes('electron')
      ? resolveElectronExecutable(options.electronApp, platform)
      : null
  }
}

/** Nearest-rank p50, p95 and p99 of `samples` in ms. */
export function stats(samples) {
  if (samples.length === 0) throw new Error('no samples')
  const lost = samples.filter((ms) => !Number.isFinite(ms)).length
  if (lost > 0) throw new Error(`${lost} of ${samples.length} samples never completed`)
  const sorted = samples.toSorted((a, b) => a - b)
  return {
    n: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.at(-1)
  }
}

/**
 * One app's report. `metrics` maps a metric name to its value in ms, the shape a
 * `scripts/perf/compare.mjs` reader returns (`new Map(Object.entries(metrics))`). Echo metrics
 * exist only for the Tauri app; Electron has no echo command.
 */
export function appReport({ typing, switches, echo, commands }) {
  const metrics = {
    typing_p50_ms: typing.p50,
    typing_p95_ms: typing.p95,
    note_switch_p50_ms: switches.p50,
    note_switch_p95_ms: switches.p95
  }
  if (echo) {
    metrics.echo_p50_ms = echo.p50
    metrics.echo_p99_ms = echo.p99
  }
  for (const [name, value] of Object.entries(commands)) {
    metrics[`${name}_p50_ms`] = value.p50
    metrics[`${name}_p95_ms`] = value.p95
  }
  return { metrics, typing, switches, echo, commands }
}

/** A note of at least `TYPING_WORDS` words whose first paragraph is the caret line. */
export function typingNoteMarkdown() {
  const blocks = []
  let words = 0
  for (let n = 0; words < TYPING_WORDS; n++) {
    blocks.push(block(n))
    words += block(n).split(/\s+/).length
  }
  return `---\ntitle: '${TYPING_NOTE.title}'\n---\n\n${blocks.join('\n\n')}\n`
}

/** The hot commands and their inputs, the rows of `perf/hot-paths.json` this probe measures. */
export function hotCommands(now, { tasks, inbox, notes, projectId }) {
  const start = new Date(now.getFullYear(), now.getMonth(), 1)
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  const inboxQuery = { text: 'capture', types: ['inbox'], limit: 50 }
  return [
    { name: 'notes_list', arg: { limit: 100 }, total: notes },
    { name: 'tasks_list', arg: { limit: 1000, projectId }, total: tasks },
    { name: 'inbox_list', arg: { limit: 100 }, total: inbox },
    {
      name: 'calendar_get_range',
      arg: { startAt: start.toISOString(), endAt: end.toISOString() }
    },
    // Both semanticNoteHits and grouped::semantic::wants skip quoted phrases.
    notes === 10_000
      ? { name: 'search_query', arg: { text: '"paragraph"', limit: 50 }, expectedNotes: notes }
      : { name: 'search_query', arg: { text: 'paragraph', limit: 50 } },
    // inbox_list has no text filter. Measure fts_inbox separately from the list page.
    ...(inbox
      ? [{ name: 'inbox_search', arg: inboxQuery, expectedHits: Math.min(inbox, inboxQuery.limit) }]
      : [])
  ]
}

/**
 * The UI run's vault under `root`. Both apps title a note by its file name, not its frontmatter
 * (`extractTitleFromPath` in Electron's `vault/frontmatter.ts`), so each file is named after the
 * title the `note-ids` step looks for.
 */
export function uiVault(root) {
  const vault = join(root, 'ui-probe-vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, `${TYPING_NOTE.title}.md`), typingNoteMarkdown())
  for (const note of SWITCH_NOTES)
    writeFileSync(join(vault, `${note.title}.md`), switchNoteMarkdown(note))
  return vault
}

function countNotes(dir) {
  let count = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    if (entry.isDirectory()) count += countNotes(join(dir, entry.name))
    else if (entry.name.endsWith('.md')) count += 1
  }
  return count
}

async function poll(what, read) {
  const deadline = Date.now() + READY_TIMEOUT_MS
  for (;;) {
    const value = await read().catch(() => undefined)
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(1_000)
  }
}

/**
 * Resolves once the app lists `expected` notes. Indexing a large vault takes as long as it takes
 * (the Electron release indexes the 10,000-note bench vault at about 17 notes a second), so only a
 * count that stops growing for `stallMs` fails.
 */
export async function waitForIndex(
  page,
  expected,
  { stallMs = READY_TIMEOUT_MS, now = Date.now, wait = sleep } = {}
) {
  let best = -1
  let deadline = now() + stallMs
  for (;;) {
    const count = await page.evaluate(PROBE, { step: 'note-count' }).catch(() => -1)
    if (count >= expected) return
    if (count > best) {
      best = count
      deadline = now() + stallMs
    }
    if (now() > deadline) {
      throw new Error(
        `the app indexed ${best} of ${expected} notes, then stopped for ${stallMs} ms`
      )
    }
    await wait(1_000)
  }
}

/** The stop of every app that runs now; a signal stops them before the temp root goes. */
const running = new Map()

/** A failed probe stop still owns its recovery tree. */
function tracked(stop, recoveryDir) {
  const finish = async () => {
    await stop()
    running.delete(finish)
  }
  running.set(finish, recoveryDir)
  return finish
}

/** Starts the Tauri e2e build on a copy of `vault`; resolves the page and its stop. */
async function launchTauri(options, vault, root) {
  mkdirSync(root, { recursive: true })
  const env = {
    MEMRY_AGENT_BINARY: options.tauriBinary,
    MEMRY_AGENT_VAULT_TEMPLATE: vault,
    MEMRY_APP_DATA_DIR: join(root, 'tauri-app-data'),
    MEMRY_ELECTRON_PROFILE_DIR: join(root, 'tauri-electron-profile'),
    MEMRY_AGENT_FIRST_RUN: '0',
    TAURI_WEBDRIVER_PORT: String(await freePort()),
    TMPDIR: root,
    TEMP: root,
    TMP: root
  }
  const id = randomUUID()
  const probe = (command) => agent('tauri', [command, '--perf-session', id], env)
  assertNoRunningSandbox('tauri', probe('status'))
  const dir = join(root, `memry-perf-${id}`)
  const stop = tracked(() => probe('stop'), dir)
  try {
    probe('start')
  } catch (error) {
    if (!existsSync(dir)) running.delete(stop)
    throw error
  }
  try {
    const state = JSON.parse(probe('status'))
    return { page: await APPS.tauri.connect(state), stop }
  } catch (error) {
    await stop()
    throw error
  }
}

/**
 * What one Electron launch runs with, on a copy of `vault` under `root`: `electronLaunch`'s env
 * and arguments for the probe's device, and the copy registered as the vault to open (as a
 * returning user's launch opens it, `autoOpenLastVault`).
 */
export function electronCommand(
  vault,
  root,
  { executable, processEnv = process.env, platform = process.platform, home = homedir() }
) {
  mkdirSync(root, { recursive: true })
  const vaultCopy = join(root, 'electron-vault')
  cpSync(vault, vaultCopy, { recursive: true })
  const { userData, env, args } = electronLaunch({
    processEnv: { ...processEnv, MEMRY_DEVICE: ELECTRON_DEVICE },
    profile: join(root, 'electron-profile'),
    executable,
    platform,
    home
  })
  seedVaultRegistry(userData, vaultCopy)
  // L190: every app launch names temp app data and Electron profile dirs; Electron reads neither.
  env.MEMRY_APP_DATA_DIR = join(root, 'electron-app-data')
  env.MEMRY_ELECTRON_PROFILE_DIR = userData
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_ENV
  return { userData, vaultCopy, env, args }
}

/** Starts the Electron release on a copy of `vault`; resolves the page and its stop. */
async function launchElectron(options, vault, root) {
  const executable = options.electronExecutable
  const { env, args } = electronCommand(vault, root, { executable })
  const port = await freePort()
  const child = spawn(executable, args(port), { env, stdio: 'ignore' })
  const exited = new Promise((done) => {
    child.once('exit', done)
    child.once('error', done)
  })
  const stop = tracked(async () => {
    const warning = await quit({ child, exited })
    if (warning) console.error(`electron: ${warning}`)
  })
  try {
    await poll('the Electron page on CDP', async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const targets = await response.json()
      return targets.some((t) => t.type === 'page' && !t.url.startsWith('devtools://'))
    })
    return { page: await APPS.electron.connect(port), stop }
  } catch (error) {
    await stop()
    throw error
  }
}

async function withApp(app, options, vault, root, run) {
  failureExit = UI_EXIT.launch
  const launch = app === 'tauri' ? launchTauri : launchElectron
  const { page, stop } = await launch(options, vault, join(root, `${app}-${randomUUID()}`))
  try {
    const result = await run(page)
    failureExit = UI_EXIT.setup
    return result
  } finally {
    page.close()
    await stop()
  }
}

// Serialized into the renderer. Only Appearance settings normally enumerates fonts; never
// open it or warm up this call. Stop the clock before checking Chromium's FontData accessors.
async function enumerateFonts(app) {
  const tauri = window.__TAURI__?.core
  const start = performance.now()
  const fonts = await (app === 'tauri'
    ? tauri.invoke('system_fonts_list')
    : window.queryLocalFonts())
  const elapsed = performance.now() - start
  const families = fonts.map((font) => (app === 'tauri' ? font : font.family))
  if (!families.length || !families.every((name) => typeof name === 'string' && name.trim())) {
    throw new Error(`${app}: empty or invalid system font list`)
  }
  return { ms: elapsed, families: new Set(families).size }
}

export async function fontRuns(options, root, launch = withApp, wait = sleep) {
  const vault = uiVault(root)
  const samples = { tauri: [], electron: [] }
  for (let round = 0; round < options.runs; round++) {
    // Counterbalance launch order. Each withApp owns one process, profile and vault copy.
    for (const app of round % 2 ? ['electron', 'tauri'] : ['tauri', 'electron']) {
      const sample = await launch(app, options, vault, root, async (page) => {
        await poll('the font probe vault index', () =>
          page.evaluate(PROBE, {
            step: 'note-ids',
            titles: [TYPING_NOTE.title, ...SWITCH_NOTES.map((n) => n.title)]
          })
        )
        await wait(5_000)
        return page.evaluate(String(enumerateFonts), app)
      })
      if (
        !Number.isFinite(sample?.ms) ||
        sample.ms < 0 ||
        !Number.isInteger(sample.families) ||
        sample.families < 1
      ) {
        throw new Error(`${app}: invalid font enumeration sample`)
      }
      samples[app].push(sample)
    }
  }
  return Object.fromEntries(
    Object.entries(samples).map(([app, runs]) => [
      app,
      { metrics: { font_enumeration_median_ms: median(runs.map((run) => run.ms)) }, runs }
    ])
  )
}

async function uiRun(app, options, root) {
  const vault = uiVault(root)
  return withApp(app, options, vault, root, async (page) => {
    const titles = [TYPING_NOTE.title, ...SWITCH_NOTES.map((note) => note.title)]
    failureExit = UI_EXIT.index
    const ids = await poll('the UI vault index', () =>
      page.evaluate(PROBE, { step: 'note-ids', titles })
    )
    failureExit = UI_EXIT.typing
    const first = block(0)
    await page.evaluate(PROBE, {
      step: 'open-note',
      id: ids[TYPING_NOTE.title],
      title: TYPING_NOTE.title,
      first
    })
    // The long note keeps rendering and indexing after it shows; typing starts once it rests.
    await sleep(5_000)
    const latencies = []
    for (let done = 0; done < options.keys; done += TYPING_CHUNK) {
      const count = Math.min(TYPING_CHUNK, options.keys - done)
      const typed = await page.evaluate(PROBE, { step: 'type', count, gap: TYPING_GAP_MS, first })
      if (typed.grew !== count)
        throw new Error(`${app}: typed ${count} keys, the line grew ${typed.grew}`)
      latencies.push(...typed.latencies)
    }
    failureExit = UI_EXIT.switch
    const notes = SWITCH_NOTES.map((note) => ({ ...note, id: ids[note.title] }))
    await page.evaluate(PROBE, {
      step: 'prepare-switch',
      ids: notes.map((n) => n.id),
      first: notes[0]
    })
    await sleep(2_000)
    const switches = await measureSwitches(page, notes, {
      switches: options.switches,
      warmup: options.switchWarmup,
      gap: SWITCH_GAP_MS
    })
    failureExit = UI_EXIT.echo
    const echo = await page.evaluate(PROBE, {
      step: 'echo',
      warmup: options.echoWarmup,
      calls: options.echoCalls,
      payload: ECHO_PAYLOAD
    })
    failureExit = UI_EXIT.typing
    const typing = stats(latencies)
    failureExit = UI_EXIT.switch
    const switchStats = { ...stats(switches.samples), warmup: switches.warmup }
    failureExit = UI_EXIT.echo
    return { typing, switches: switchStats, echo: echo === null ? null : stats(echo) }
  })
}

/** Creates the task and inbox corpus in chunks, each inside the driver's script timeout. */
export async function seed(page, { tasks, inbox }) {
  let projectId = null
  for (let at = 0; at < Math.max(tasks, inbox, 1); at += SEED_CHUNK) {
    const reply = await page.evaluate(PROBE, {
      step: 'seed',
      prefix: 'UI probe',
      projectId,
      taskFrom: at,
      taskCount: Math.max(0, Math.min(SEED_CHUNK, tasks - at)),
      inboxFrom: at,
      inboxCount: Math.max(0, Math.min(SEED_CHUNK, inbox - at))
    })
    projectId = reply.projectId
  }
  return projectId
}

async function commandRun(app, options, root) {
  const expected = countNotes(options.vault)
  return withApp(app, options, options.vault, root, async (page) => {
    // Times start once the app has indexed every note of the corpus.
    failureExit = UI_EXIT.index
    await waitForIndex(page, expected)
    failureExit = UI_EXIT.seed
    const projectId = await seed(page, options)
    await sleep(5_000)
    failureExit = UI_EXIT['hot-commands']
    const calls = hotCommands(new Date(), {
      projectId,
      tasks: options.tasks,
      inbox: options.inbox,
      notes: expected
    })
    const samples = await page.evaluate(PROBE, {
      step: 'commands',
      reportValidation: true,
      calls,
      warmup: 3,
      runs: options.runs
    })
    if ('failedValidation' in samples || 'failedCommand' in samples) {
      const invalid = 'failedValidation' in samples
      const failed = invalid ? samples.failedValidation : samples.failedCommand
      const name = calls.find((row) => row.name === failed)?.name
      if (!name) throw new Error('Unknown hot command failure')
      const label = invalid ? `${name}-validation` : `${name}-rejected`
      // The two search validations already have dedicated exits.
      failureExit = UI_EXIT[label] ?? UI_EXIT[name] ?? UI_EXIT['hot-commands']
      throw new Error(label)
    }
    const commands = {}
    for (const { name } of calls) {
      failureExit = UI_EXIT[`${name}-reduction`] ?? UI_EXIT['hot-commands']
      if (!Array.isArray(samples[name]) || samples[name].length !== options.runs) {
        throw new Error('Incomplete command samples')
      }
      commands[name] = stats(samples[name])
    }
    return commands
  })
}

const ms = (v) => v.toFixed(2)

function table(results) {
  const lines = ['| app | metric | ms |', '| --- | --- | --- |']
  for (const [app, { metrics }] of Object.entries(results)) {
    for (const [name, value] of Object.entries(metrics))
      lines.push(`| ${app} | ${name} | ${ms(value)} |`)
  }
  return lines.join('\n')
}

/** Runs the stop of every app that runs now; a stop that fails is logged and the rest still run. */
export async function stopAll() {
  for (const stop of running.keys()) {
    await stop().catch((/** @type {unknown} */ error) => console.error('stop failed:', error))
  }
}

async function main(argv, gate) {
  const options = parseOptions(argv)
  Object.assign(options, checkInputs(options))
  const startedAt = new Date().toISOString()
  const root = mkdtempSync(join(tmpdir(), 'memry-ui-probe-'))
  const removeRoot = () => {
    for (const dir of running.values()) {
      if (dir) {
        console.error(
          `Probe shutdown unconfirmed. Retained recovery files at ${dir}; verify the PID in probe.json before cleanup.`
        )
        return
      }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  // An interrupted run stops its apps and removes the temp root, as a finished run does.
  const onSignal = (signal) => {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    void stopAll()
      .then(removeRoot)
      .finally(() => process.exit(signal === 'SIGINT' ? 130 : 143))
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  const results = {}
  try {
    if (options.fontsOnly) {
      Object.assign(results, await fontRuns(options, root))
    } else {
      for (const app of options.apps) {
        const ui = await uiRun(app, options, root)
        const commands = await commandRun(app, options, root)
        results[app] = appReport({ ...ui, commands })
        if (!gate) console.error(`${app}: ${JSON.stringify(results[app].metrics)}`)
      }
    }
  } finally {
    removeRoot()
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
  console.log(table(results))
  if (options.json) {
    const report = {
      startedAt,
      os: process.platform,
      arch: process.arch,
      apps: results
    }
    writeFileSync(options.json, `${JSON.stringify(report, null, 2)}\n`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const gate = process.argv[2] === '--gate-exit-codes'
  main(process.argv.slice(gate ? 3 : 2), gate).catch((/** @type {unknown} */ error) => {
    if (!gate || failureExit < UI_EXIT['hot-commands']) console.error(error)
    process.exit(gate ? failureExit : 1)
  })
}
