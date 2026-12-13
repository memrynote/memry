#!/usr/bin/env node
// Typing latency, note switch time, command round trip and hot command wall time of the Tauri
// app and the Electron release (#3558 Design, "Typing latency and note switch" and "Command round
// trip"). It prints numbers and asserts no limit: limits live in `scripts/perf/compare.mjs`.
//
//   node scripts/perf/run-ui-probe.mjs --vault <corpus vault> \
//     --tauri-binary <release-profile e2e build> --electron-app <Electron release> \
//     [--app both|tauri|electron] [--json <file>]
//
// The Tauri build is `tauri build --no-bundle --features e2e --config src-tauri/tauri.e2e.conf.json`
// (`pnpm build:e2e` is a debug build), driven over WebDriver through the `agent-app.mjs` sandbox.
// The Electron build is the release of the baseline tag (`MemryNote.app`, the installed
// `Memrynote.exe` or the AppImage), never `out/main/index.js`: it starts with
// `--remote-debugging-port`, a temp `--user-data-dir` and an `e2e-perf-<uuid>` device, and the
// probe attaches over CDP. Neither app ever sees the real profile or vaults: both get a temp app
// data dir, a temp Electron profile dir and copies of the vaults, and the device's keychain items
// are purged at the end.
//
// Each app runs twice. The UI run opens a small vault: a 5,000-word note to type into and the
// note switch notes of `note-switch-bench.mjs`, below the sidebar's virtualization threshold. The
// command run opens a copy of `--vault` (the 10,000-note bench vault), creates `--tasks` tasks
// and `--inbox` captures through the app's own create commands (no seed writes them), then times
// the hot commands. The page side of both runs is `apps/desktop-tauri/scripts/perf/ui-probe.js`.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { purgeKeychainForDevice } from '../../apps/desktop-tauri/e2e/harness/keychain-cleanup.mjs'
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

const PROBE = String(uiProbe)
// `typing-bench.mjs` connects to CDP on this port.
const CDP_PORT = 9222
const READY_TIMEOUT_MS = 120_000
const TYPING_WORDS = 5000
const TYPING_CHUNK = 50
const SEED_CHUNK = 250
const TYPING_GAP_MS = 50
const SWITCH_GAP_MS = 300
const ECHO_PAYLOAD = '0123456789abcdef'.repeat(4)

export const TYPING_NOTE = { file: 'ui-probe-typing', title: 'UI probe typing' }

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** The probe's options from `argv`; throws on a value it cannot run with. */
export function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      app: { type: 'string', default: 'both' },
      vault: { type: 'string' },
      'tauri-binary': { type: 'string' },
      'electron-app': { type: 'string' },
      keys: { type: 'string', default: '300' },
      switches: { type: 'string', default: '50' },
      'switch-warmup': { type: 'string', default: '5' },
      'echo-calls': { type: 'string', default: '3000' },
      'echo-warmup': { type: 'string', default: '500' },
      tasks: { type: 'string', default: '5000' },
      inbox: { type: 'string', default: '2000' },
      runs: { type: 'string', default: '20' },
      json: { type: 'string' }
    }
  })
  const apps = values.app === 'both' ? ['tauri', 'electron'] : [values.app]
  if (!apps.every((app) => app === 'tauri' || app === 'electron')) {
    throw new Error(`unknown --app ${values.app}`)
  }
  if (!values.vault) throw new Error('--vault <corpus vault> is required')
  if (apps.includes('tauri') && !values['tauri-binary']) {
    throw new Error('--tauri-binary <release-profile e2e build> is required for the Tauri app')
  }
  if (apps.includes('electron')) assertReleaseApp(values['electron-app'])
  const count = (name, min) => {
    const value = Number(values[name])
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`--${name} must be an integer of at least ${min}, got ${values[name]}`)
    }
    return value
  }
  return {
    apps,
    vault: resolve(values.vault),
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
    json: values.json
  }
}

/**
 * Throws unless `app` names an Electron release outside the installed app folders: the probe
 * launches a copy from the baseline tag, never the user's own install (L190).
 */
export function assertReleaseApp(app, home = homedir()) {
  if (!app) throw new Error('--electron-app <Electron release of the baseline tag> is required')
  const path = resolve(app)
  for (const installed of ['/Applications', join(home, 'Applications')]) {
    if (path === installed || path.startsWith(installed + sep)) {
      throw new Error(`${path} is an installed app; unpack the baseline release into a temp dir`)
    }
  }
  if (/[\\/]out[\\/]main[\\/]index\.js$/.test(path)) {
    throw new Error(`${path} is a local build; the baseline is the release binary`)
  }
}

/** The executable of an Electron release: the binary inside a macOS bundle, else the path. */
export function electronExecutable(app) {
  return app.endsWith('.app') ? join(app, 'Contents', 'MacOS', 'MemryNote') : app
}

/**
 * The sandbox of one Electron launch under `root`: its `--user-data-dir`, its device, and the
 * profile Electron resolves from both (`<user-data-dir>-<device>`, `apps/desktop/src/main/index.ts`),
 * with `memry-config.json` opening `vault` the way a returning user's launch does
 * (`autoOpenLastVault`: `currentVault`, initialized by its `.memry` folder).
 */
export function electronSandbox(root, vault) {
  const device = `e2e-perf-${randomUUID()}`
  const userDataDir = join(root, 'user-data')
  const profile = `${userDataDir}-${device}`
  mkdirSync(userDataDir, { recursive: true })
  mkdirSync(profile, { recursive: true })
  mkdirSync(join(vault, '.memry'), { recursive: true })
  writeFileSync(join(profile, 'memry-config.json'), JSON.stringify({ currentVault: vault }))
  const appDataDir = join(root, 'app-data')
  mkdirSync(appDataDir, { recursive: true })
  return { device, userDataDir, profile, appDataDir }
}

/** Nearest-rank p50, p95 and p99 of `samples` in ms. */
export function stats(samples) {
  if (samples.length === 0) throw new Error('no samples')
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
export function hotCommands(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), 1)
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  return [
    { name: 'notes_list', arg: { limit: 100 } },
    { name: 'tasks_list', arg: { limit: 100 } },
    { name: 'inbox_list', arg: { limit: 100 } },
    {
      name: 'calendar_get_range',
      arg: { startAt: start.toISOString(), endAt: end.toISOString() }
    },
    { name: 'search_query', arg: { text: 'paragraph', limit: 50 } }
  ]
}

function uiVault(root) {
  const vault = join(root, 'ui-probe-vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, `${TYPING_NOTE.file}.md`), typingNoteMarkdown())
  for (const note of SWITCH_NOTES)
    writeFileSync(join(vault, `${note.file}.md`), switchNoteMarkdown(note))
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

/** Starts the Tauri e2e build on a copy of `vault`; resolves the page and its stop. */
async function launchTauri(options, vault, root) {
  mkdirSync(root, { recursive: true })
  const env = {
    MEMRY_AGENT_BINARY: options.tauriBinary,
    MEMRY_AGENT_VAULT_TEMPLATE: vault,
    MEMRY_APP_DATA_DIR: join(root, 'tauri-app-data'),
    MEMRY_ELECTRON_PROFILE_DIR: join(root, 'tauri-electron-profile')
  }
  assertNoRunningSandbox('tauri', agent('tauri', ['status']))
  agent('tauri', ['start'], env)
  try {
    const page = await APPS.tauri.connect()
    return { page, stop: async () => agent('tauri', ['stop']) }
  } catch (error) {
    agent('tauri', ['stop'])
    throw error
  }
}

/** Starts the Electron release on a copy of `vault`; resolves the page and its stop. */
async function launchElectron(options, vault, root) {
  mkdirSync(root, { recursive: true })
  const vaultCopy = join(root, 'electron-vault')
  cpSync(vault, vaultCopy, { recursive: true })
  const sandbox = electronSandbox(join(root, 'electron'), vaultCopy)
  const env = {
    ...process.env,
    MEMRY_DEVICE: sandbox.device,
    MEMRY_APP_DATA_DIR: sandbox.appDataDir,
    MEMRY_ELECTRON_PROFILE_DIR: sandbox.profile
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_ENV
  const child = spawn(
    electronExecutable(options.electronApp),
    [`--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${sandbox.userDataDir}`],
    { env, detached: process.platform !== 'win32', stdio: 'ignore' }
  )
  const { pid } = child
  if (pid === undefined) throw new Error(`${options.electronApp} did not start`)
  const stop = async () => {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(pid)])
      else process.kill(-pid, 'SIGKILL')
    } catch {
      // already gone
    }
    await sleep(1_000)
    purgeKeychainForDevice(sandbox.device)
  }
  try {
    await poll('the Electron page on CDP', async () => {
      const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)
      const targets = await response.json()
      return targets.some((t) => t.type === 'page' && !t.url.startsWith('devtools://'))
    })
    return { page: await APPS.electron.connect(), stop }
  } catch (error) {
    await stop()
    throw error
  }
}

async function withApp(app, options, vault, root, run) {
  const launch = app === 'tauri' ? launchTauri : launchElectron
  const { page, stop } = await launch(options, vault, join(root, `${app}-${randomUUID()}`))
  try {
    return await run(page)
  } finally {
    page.close()
    await stop()
  }
}

async function uiRun(app, options, root) {
  const vault = uiVault(root)
  return withApp(app, options, vault, root, async (page) => {
    const titles = [TYPING_NOTE.title, ...SWITCH_NOTES.map((note) => note.title)]
    const ids = await poll('the UI vault index', () =>
      page.evaluate(PROBE, { step: 'note-ids', titles })
    )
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
    const echo = await page.evaluate(PROBE, {
      step: 'echo',
      warmup: options.echoWarmup,
      calls: options.echoCalls,
      payload: ECHO_PAYLOAD
    })
    return {
      typing: stats(latencies),
      switches: { ...stats(switches.samples), warmup: switches.warmup },
      echo: echo === null ? null : stats(echo)
    }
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
    await poll(`${expected} notes indexed`, async () => {
      const count = await page.evaluate(PROBE, { step: 'note-count' })
      return count >= expected
    })
    await seed(page, options)
    await sleep(5_000)
    const samples = await page.evaluate(PROBE, {
      step: 'commands',
      calls: hotCommands(),
      warmup: 3,
      runs: options.runs
    })
    return Object.fromEntries(Object.entries(samples).map(([name, s]) => [name, stats(s)]))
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

async function main() {
  const options = parseOptions(process.argv.slice(2))
  const root = mkdtempSync(join(tmpdir(), 'memry-ui-probe-'))
  const results = {}
  try {
    for (const app of options.apps) {
      const ui = await uiRun(app, options, root)
      const commands = await commandRun(app, options, root)
      results[app] = appReport({ ...ui, commands })
      console.error(`${app}: ${JSON.stringify(results[app].metrics)}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  console.log(table(results))
  if (options.json) {
    const report = {
      startedAt: new Date().toISOString(),
      os: process.platform,
      arch: process.arch,
      apps: results
    }
    writeFileSync(options.json, `${JSON.stringify(report, null, 2)}\n`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((/** @type {unknown} */ error) => {
    console.error(error)
    process.exit(1)
  })
}
