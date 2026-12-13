#!/usr/bin/env node
// Launch bench for an Electron release (Step 41, #3558): the Electron side of the cold-start
// budget. The bench of `main` (`scripts/launch-bench.mjs` at d39490dd48), made portable: the app
// runs from `--app` on its own `MEMRY_DEVICE` profile (own userData, log and keychain accounts),
// on every OS, with `--remote-debugging-port`. Each run reads the `launch timeline {` block from
// the profile's `main.log` and the paint and `memry:note-readable` marks over CDP. A warm-up run,
// not measured, opens one note over CDP, so every measured launch restores it. The report has the
// shape of the Tauri bench's (`scripts/launch-bench.mjs`), which `scripts/perf/compare.mjs` reads.
// Step 43 (#3560) deletes this file with the Electron A/B steps.

import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import {
  CONFIG_FILE,
  seedVaultRegistry
} from '../../apps/desktop-tauri/e2e/harness/seed-registry.mjs'
import { forceKill, quit } from '../launch-bench-app.mjs'
import { TAB_STATE_PREFIX } from '../launch-bench-e2e.mjs'
import { checkBenchVault } from '../launch-bench-prime.mjs'
import {
  TIERS,
  detectTier,
  findWindowShownAt,
  formatMedianTable,
  noteReadableFailures,
  parseLaunchTimeline,
  summarize
} from '../launch-bench.mjs'

// Any other device may hold a signed-in account (`MEMRY_DEVICE=dev`, the A/B/C dev profiles).
const BENCH_DEVICE = 'launch-bench'
const BENCH_DEVICE_PATTERN = /^launch-bench(?:-[a-z0-9]+)?$/
// The Tauri bench's lock: two benches at once would measure each other.
const LOCK_DIR = path.join(tmpdir(), 'memry-launch-bench.lock')
const PERF_DIR = fileURLToPath(new URL('../../.perf/', import.meta.url))

const DEFAULT_RUNS = 5
const DEFAULT_PROFILE = path.join(tmpdir(), 'memry-electron-launch-bench', 'profile')
// The Electron log directory (`apps/desktop/src/main/lib/logger.ts` `LOG_DIR_NAME`).
const LOG_DIR_NAME = 'memrynote'
// The userData folders an install uses: today's and the pre-rename one (`app-identity.ts`).
const REAL_PROFILE_NAMES = ['memrynote', path.join('@memry', 'desktop')]

const SETTLE_MS = 2_000
const CDP_DEADLINE_MS = 30_000
const LOG_DEADLINE_MS = 45_000
const FCP_DEADLINE_MS = 30_000
// The note-readable mark lands well after FCP and never on a launch that restored no note. 8 s
// is 5x the 1.5 s target; timing out reports the metric absent, not zero.
const NOTE_READABLE_DEADLINE_MS = 8_000
const WARM_UP_DEADLINE_MS = 60_000
const POLL_MS = 250
// Any one CDP request or connect: a hung page never answers, and a waiter must not outlive its run.
const CDP_REQUEST_MS = 10_000

// `NOTE_READABLE_MARK` of `apps/desktop/src/renderer/src/lib/launch-restore.ts`.
const NOTE_READABLE_MARK = 'memry:note-readable'

/** `MEMRY_DEVICE` of every launch: unset means the bench device; another device is refused. */
export function benchDevice(env) {
  const device = (env.MEMRY_DEVICE ?? '').trim() || BENCH_DEVICE
  if (!BENCH_DEVICE_PATTERN.test(device)) {
    throw new Error(
      `MEMRY_DEVICE=${JSON.stringify(device)} may hold a signed-in account; unset it or use launch-bench-<a-z0-9>`
    )
  }
  return device
}

/** The userData Electron derives from `--user-data-dir` and the device (`main/index.ts`). */
export function electronUserData(profile, device) {
  return `${profile}-${device}`
}

function electronAppData(env, platform, home) {
  if (platform === 'darwin') {
    return path.posix.join(home, 'Library/Application Support')
  }
  if (platform === 'win32') {
    return env.APPDATA || path.win32.join(home, 'AppData', 'Roaming')
  }
  return env.XDG_CONFIG_HOME || path.posix.join(home, '.config')
}

/** `main.log` of the device's profile (`getLogDir` in `apps/desktop/src/main/lib/logger.ts`). */
export function electronLogPath(env, platform, home, device) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join
  if (env.MEMRY_TEST_LOG_DIR) {
    return join(env.MEMRY_TEST_LOG_DIR, 'main.log')
  }
  const dir = `${LOG_DIR_NAME}-${device}`
  if (platform === 'darwin') {
    return join(home, 'Library/Logs', dir, 'main.log')
  }
  return join(electronAppData(env, platform, home), dir, 'logs', 'main.log')
}

/** Refuses a userData inside an installed profile; macOS and Windows ignore case. */
export function checkUserData(userData, env, platform, home) {
  const lib = platform === 'win32' ? path.win32 : path.posix
  const fold = (dir) => (platform === 'linux' ? dir : dir.toLowerCase())
  const target = fold(lib.resolve(userData))
  for (const name of REAL_PROFILE_NAMES) {
    const real = fold(lib.resolve(electronAppData(env, platform, home), name))
    if (target === real || target.startsWith(`${real}${lib.sep}`)) {
      throw new Error(`${userData} is inside the installed profile ${real}; pass a bench --profile`)
    }
  }
}

/** The executable of an Electron build; an installed app under /Applications is refused. */
export function resolveElectronExecutable(appPath, platform) {
  if (platform === 'darwin' && /^\/Applications\//i.test(path.posix.resolve(appPath))) {
    throw new Error(`${appPath} is the installed app; copy the release to a temp dir and pass that`)
  }
  if (appPath.endsWith('.AppImage')) {
    return appPath
  }
  if (appPath.endsWith('.app')) {
    if (!existsSync(path.join(appPath, 'Contents/Frameworks/Electron Framework.framework'))) {
      throw new Error(`${appPath} is not an Electron build`)
    }
    const plist = readFileSync(path.join(appPath, 'Contents/Info.plist'), 'utf8')
    const name = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1]
    if (!name) {
      throw new Error(`no CFBundleExecutable in ${appPath}/Contents/Info.plist`)
    }
    return path.join(appPath, 'Contents/MacOS', name)
  }
  if (!existsSync(path.join(path.dirname(appPath), 'resources', 'app.asar'))) {
    throw new Error(`${appPath} is not an Electron build (no resources/app.asar beside it)`)
  }
  return appPath
}

function currentVault(configFile) {
  try {
    return JSON.parse(readFileSync(configFile, 'utf8')).currentVault
  } catch {
    return null
  }
}

/**
 * What every launch runs with: the bench device (own log dir, keychain accounts and, through
 * `--user-data-dir`, userData `<profile>-<device>`). Without the device the app takes the
 * installed identity (`applyMemrynoteIdentity`, `main/index.ts`) and its real log and Safe Storage.
 */
export function electronLaunch({ processEnv, profile, executable, platform, home }) {
  const device = benchDevice(processEnv)
  const userData = electronUserData(profile, device)
  checkUserData(userData, processEnv, platform, home)
  const env = {
    ...processEnv,
    MEMRY_DEVICE: device,
    ...(executable.endsWith('.AppImage') ? { APPIMAGE_EXTRACT_AND_RUN: '1' } : {})
  }
  const args = (port) => [
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profile}`
  ]
  return { device, userData, env, args }
}

/**
 * A port nothing listens on, asked of the OS per launch: a fixed one (9222 is also
 * `agent-app.mjs`'s and `typing-bench.mjs`'s) would attach the bench to another app's page.
 */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

const USAGE =
  'Usage: node scripts/perf/electron-launch-bench.mjs --app <MemryNote.app | executable | .AppImage> --vault <bench vault copy> [--runs 5] [--profile <dir>] [--allow-vault]'

export function parseArgs(argv) {
  const options = { runs: DEFAULT_RUNS, profile: DEFAULT_PROFILE, allowVault: false }
  const paths = { '--app': 'appPath', '--vault': 'vault', '--profile': 'profile' }
  for (let index = 0; index < argv.length; index += 2) {
    const [arg, value] = [argv[index], argv[index + 1]]
    if (arg === '--allow-vault') {
      options.allowVault = true
      index -= 1
      continue
    }
    if (!paths[arg] && arg !== '--runs') {
      throw new Error(`Unknown argument: ${arg}\n${USAGE}`)
    }
    if (!value) {
      throw new Error(`${arg} requires a value`)
    }
    if (paths[arg]) {
      options[paths[arg]] = path.resolve(value)
      continue
    }
    const number = Number(value)
    if (!Number.isInteger(number) || number < 1) {
      throw new Error(`${arg} requires a positive integer, got: ${value}`)
    }
    options[arg.slice(2)] = number
  }
  if (!options.appPath || !options.vault) {
    throw new Error(`--app and --vault are required\n${USAGE}`)
  }
  return options
}

let lockHeld = false
let running = null

function releaseLock() {
  if (lockHeld) {
    lockHeld = false
    rmSync(LOCK_DIR, { force: true, recursive: true })
  }
}

function acquireLock() {
  try {
    mkdirSync(LOCK_DIR, { recursive: false })
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error(
        `${LOCK_DIR} is held by another launch bench; if its pid is dead, remove it`,
        {
          cause: error
        }
      )
    }
    throw error
  }
  lockHeld = true
  writeFileSync(
    path.join(LOCK_DIR, 'owner'),
    `pid ${process.pid}\nstarted ${new Date().toISOString()}\n`
  )
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (running) {
        forceKill(running)
      }
      releaseLock()
      process.exit(signal === 'SIGINT' ? 130 : 143)
    })
  }
}

function startApp(executable, args, env) {
  const child = spawn(executable, args, { env, stdio: 'ignore' })
  const exited = new Promise((resolve) => {
    child.once('exit', resolve)
    child.once('error', resolve)
  })
  running = { child, exited }
  return running
}

async function stopApp(app) {
  const warning = await quit(app)
  running = null
  return warning
}

function logSizeOrZero(file) {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

// The byte offset taken just before launch makes the slice this launch's.
async function readLogSlice(file, anchorOffset) {
  let handle
  try {
    handle = await open(file, 'r')
  } catch {
    return ''
  }
  try {
    const { size } = await handle.stat()
    if (size <= anchorOffset) {
      return ''
    }
    const buffer = Buffer.alloc(size - anchorOffset)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, anchorOffset)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

async function waitForPageTarget(port) {
  const deadline = Date.now() + CDP_DEADLINE_MS
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(CDP_REQUEST_MS)
      })
      const target = response.ok
        ? (await response.json()).find((candidate) => candidate.type === 'page')
        : null
      if (target) {
        return target
      }
    } catch {
      // Not listening yet.
    }
    await delay(POLL_MS)
  }
  throw new Error(`no CDP page target on port ${port} within ${CDP_DEADLINE_MS} ms`)
}

function connectCdp(webSocketDebuggerUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl)
    const opening = setTimeout(() => {
      socket.close()
      reject(new Error(`CDP socket did not open within ${CDP_REQUEST_MS} ms`))
    }, CDP_REQUEST_MS)
    const pending = new Map()
    let nextId = 1
    const failPending = (error) => {
      for (const entry of pending.values()) {
        entry.reject(error)
      }
      pending.clear()
    }
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      const entry = pending.get(message.id)
      if (!entry) {
        return
      }
      pending.delete(message.id)
      if (message.error) {
        entry.reject(new Error(`CDP ${message.error.message}`))
      } else {
        entry.resolve(message.result)
      }
    })
    socket.addEventListener('error', () => {
      const error = new Error(`CDP socket failed: ${webSocketDebuggerUrl}`)
      clearTimeout(opening)
      failPending(error)
      reject(error)
    })
    socket.addEventListener('close', () => {
      failPending(new Error('CDP socket closed with requests in flight'))
    })
    socket.addEventListener('open', () => {
      clearTimeout(opening)
      resolve({
        // The page value of `expression`, awaited when it is a promise.
        async evaluate(expression) {
          const id = nextId
          nextId += 1
          const reply = await new Promise((resolveSend, rejectSend) => {
            const overdue = setTimeout(() => {
              pending.delete(id)
              rejectSend(new Error(`CDP request got no answer within ${CDP_REQUEST_MS} ms`))
            }, CDP_REQUEST_MS)
            const settle = (done) => (value) => {
              clearTimeout(overdue)
              done(value)
            }
            pending.set(id, { resolve: settle(resolveSend), reject: settle(rejectSend) })
            socket.send(
              JSON.stringify({
                id,
                method: 'Runtime.evaluate',
                params: { expression, returnByValue: true, awaitPromise: true }
              })
            )
          })
          if (reply.exceptionDetails) {
            throw new Error(reply.exceptionDetails.exception?.description ?? 'page exception')
          }
          return reply.result?.value
        },
        close() {
          socket.close()
        }
      })
    })
  })
}

async function pollPage(client, expression, deadlineMs) {
  const deadline = Date.now() + deadlineMs
  while (Date.now() < deadline) {
    if (await client.evaluate(expression).catch(() => false)) {
      return true
    }
    await delay(POLL_MS)
  }
  return false
}

const FCP_PRESENT = `performance.getEntriesByType('paint').some((entry) => entry.name === 'first-contentful-paint')`
const NOTE_READABLE_PRESENT = `performance.getEntriesByName(${JSON.stringify(NOTE_READABLE_MARK)}).length > 0`
const RENDERER_METRICS = `(() => {
  const round = (value) => (typeof value === 'number' ? Math.round(value * 1000) / 1000 : undefined)
  const navigation = performance.getEntriesByType('navigation')[0]
  const paints = performance.getEntriesByType('paint')
  const paintAt = (name) => paints.find((entry) => entry.name === name)?.startTime
  return {
    firstPaintMs: round(paintAt('first-paint')),
    fcpMs: round(paintAt('first-contentful-paint')),
    domInteractiveMs: round(navigation?.domInteractive),
    domContentLoadedMs: round(navigation?.domContentLoadedEventEnd),
    loadEventMs: round(navigation?.loadEventEnd),
    noteReadableMs: round(performance.getEntriesByName(${JSON.stringify(NOTE_READABLE_MARK)})[0]?.startTime)
  }
})()`

// The performance entries were recorded before the attach, so reading them late is safe. The
// app paints its first contentful frame after `load`, so the wait is on the entry itself.
async function readRendererMetrics(webSocketDebuggerUrl) {
  const client = await connectCdp(webSocketDebuggerUrl)
  try {
    await pollPage(client, FCP_PRESENT, FCP_DEADLINE_MS)
    await pollPage(client, NOTE_READABLE_PRESENT, NOTE_READABLE_DEADLINE_MS)
    return await client.evaluate(RENDERER_METRICS)
  } finally {
    client.close()
  }
}

// The first note of the open vault, opened through the renderer's `memry:test-open-note` event
// (`App.tsx`, not test-gated). Dispatched until the tab renders, never after: each dispatch
// restarts the 1 s save debounce of the tab state. True once the stored tab state names it.
const OPEN_FIRST_NOTE = `(async () => {
  if (!(await window.api.vault.getStatus()).isOpen) return false
  const { notes } = await window.api.notes.list({ limit: 50 })
  const note = notes.find((candidate) => !candidate.fileType || candidate.fileType === 'markdown')
  if (!note) return false
  const rendered = [...document.querySelectorAll('[role="tab"][data-group-id]')].some((tab) => tab.textContent.includes(note.title))
  if (!rendered) {
    window.dispatchEvent(new CustomEvent('memry:test-open-note', { detail: { id: note.id, title: note.title } }))
    return false
  }
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (key.startsWith(${JSON.stringify(TAB_STATE_PREFIX)}) && localStorage.getItem(key).includes(note.id)) return true
  }
  return false
})()`

async function warmUp({ executable, args, env }) {
  const port = await freePort()
  const app = startApp(executable, args(port), env)
  let opened = false
  let warning = null
  try {
    const target = await waitForPageTarget(port)
    const client = await connectCdp(target.webSocketDebuggerUrl)
    try {
      opened = await pollPage(client, OPEN_FIRST_NOTE, WARM_UP_DEADLINE_MS)
    } finally {
      client.close()
    }
  } finally {
    warning = await stopApp(app)
  }
  // A killed app may not have stored its tab state, so no run would restore the note.
  if (warning) {
    throw new Error(`warm-up: ${warning}; no run measured`)
  }
  if (!opened) {
    throw new Error(`warm-up: the vault opened no note within ${WARM_UP_DEADLINE_MS} ms`)
  }
}

export function collectWarnings(record) {
  const warnings = []
  if (record.tier !== 'packaged') {
    warnings.push(`tier is "${record.tier}", wall-clock metrics are not comparable`)
  }
  if (record.timeline.rendererLoadedMs === undefined) {
    warnings.push('launch timeline had no rendererLoadedMs field')
  }
  if (record.renderer.fcpMs === undefined) {
    warnings.push('renderer reported no first-contentful-paint entry')
  }
  if (record.renderer.noteReadableMs === undefined) {
    warnings.push(`no note-readable mark within ${NOTE_READABLE_DEADLINE_MS} ms`)
  }
  return warnings
}

/** One run of the report, in the record shape of the Tauri bench. */
export function buildRecord({ run, slice, t0, cdpAttachOffsetMs, renderer, appMtimeMs }) {
  const tier = detectTier(slice)
  const record = {
    run,
    tier,
    tierLabel: TIERS[tier].label,
    appMtimeMs,
    t0Iso: new Date(t0).toISOString(),
    clickToShownMs: findWindowShownAt(slice) - t0,
    cdpAttachOffsetMs,
    timeline: parseLaunchTimeline(slice),
    renderer,
    warnings: [],
    appVersion: /MemryNote (\S+) starting/.exec(slice)?.[1] ?? null
  }
  record.warnings = collectWarnings(record)
  return record
}

async function measureRun({ run, executable, args, env, log, appMtimeMs }) {
  const port = await freePort()
  const anchorOffset = logSizeOrZero(log)
  const t0 = Date.now()
  const app = startApp(executable, args(port), env)
  try {
    const target = await waitForPageTarget(port)
    const cdpAttachOffsetMs = Date.now() - t0
    const deadline = Date.now() + LOG_DEADLINE_MS
    let slice = ''
    while (findWindowShownAt(slice) === null || parseLaunchTimeline(slice) === null) {
      if (Date.now() > deadline) {
        throw new Error(
          `${log} had no "main window shown" line plus a closed launch timeline block within ${LOG_DEADLINE_MS} ms`
        )
      }
      await delay(POLL_MS)
      slice = await readLogSlice(log, anchorOffset)
    }
    const renderer = await readRendererMetrics(target.webSocketDebuggerUrl)
    const record = buildRecord({ run, slice, t0, cdpAttachOffsetMs, renderer, appMtimeMs })
    const quitWarning = await stopApp(app)
    if (quitWarning) {
      record.warnings.push(quitWarning)
    }
    return record
  } catch (error) {
    if (running) {
      await stopApp(app)
    }
    throw error
  }
}

async function runBench(options) {
  const executable = resolveElectronExecutable(options.appPath, process.platform)
  const { device, userData, env, args } = electronLaunch({
    processEnv: process.env,
    profile: options.profile,
    executable,
    platform: process.platform,
    home: homedir()
  })
  checkBenchVault(options.vault, { allow: options.allowVault })
  // Electron's `memry-config.json` has the Tauri shape (the Step 37 import reads it as is).
  // Rewritten only when it names another vault: the app keeps its own fields in this file.
  if (currentVault(path.join(userData, CONFIG_FILE)) !== options.vault) {
    seedVaultRegistry(userData, options.vault)
  }
  const log = electronLogPath(env, process.platform, homedir(), device)
  const appMtimeMs = statSync(executable).mtimeMs

  await warmUp({ executable, args, env })

  const startedAt = new Date().toISOString()
  const runs = []
  const failures = []
  for (let run = 1; run <= options.runs; run += 1) {
    await delay(SETTLE_MS)
    try {
      const record = await measureRun({
        run,
        executable,
        args,
        env,
        log,
        appMtimeMs
      })
      runs.push(record)
      console.log(JSON.stringify(record))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failures.push({ run, message })
      console.error(`run ${run} failed: ${message}`)
    }
  }
  failures.push(...noteReadableFailures(runs))
  failures.sort((a, b) => a.run - b.run)

  const summary = summarize(runs)
  const appVersion = runs.find((record) => record.appVersion)?.appVersion ?? 'unknown version'
  console.log('')
  console.log(`${options.appPath} (${appVersion})`)
  console.log(formatMedianTable(summary, runs))

  mkdirSync(PERF_DIR, { recursive: true })
  const reportPath = path.join(
    PERF_DIR,
    `electron-launch-bench-${startedAt.replaceAll(':', '-')}.json`
  )
  writeFileSync(
    reportPath,
    `${JSON.stringify({ app: options.appPath, appMtimeMs, startedAt, runs, summary }, null, 2)}\n`
  )
  console.log(reportPath)

  if (failures.length > 0) {
    console.error('')
    for (const failure of failures) {
      console.error(`failed run ${failure.run}: ${failure.message}`)
    }
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    acquireLock()
    try {
      await runBench(options)
    } finally {
      releaseLock()
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
}
