#!/usr/bin/env node
// Fresh-device bootstrap benchmark (#5223). One command per shell, the same
// metrics for each: see apps/docs/src/contribute/testing.md, Bootstrap Benchmark.
//
//   pnpm bench:bootstrap core --vault sandboxmobile [--runs 2] [--pass-interval <s>]
//   pnpm bench:bootstrap core --login --email <address> --phrase-file <path>
//   pnpm bench:bootstrap tauri --vault sandboxmobile --tauri-dir <feat/tauri-v2 worktree>
//   pnpm bench:bootstrap ios --vault sandboxmobile --port 8787 --udid <simulator> --app <Memry.app>

import { execFile, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

import { formatReport, summarize } from './metrics.mjs'
import { startProxy } from './proxy.mjs'
import {
  bodyDebt,
  existingDbs,
  findBootstrapDb,
  followLog,
  noBootstrapDbWarning,
  catchUpHeadMs,
  feedHeadMs,
  iosMarks,
  tauriStartMs
} from './rust-shell.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const OUT_DIR = path.join(ROOT, '.perf/bootstrap-bench')
const STAGING = 'https://sync-staging.memrynote.com'
const SIGN_IN_DEADLINE_MS = 20 * 60_000
// 25 MB from Cloudflare's speed test, the edge the Worker and R2 sit behind.
const LINE_PROBE = 'https://speed.cloudflare.com/__down?bytes=25000000'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    vault: { type: 'string' },
    runs: { type: 'string', default: '1' },
    server: { type: 'string', default: STAGING },
    port: { type: 'string', default: '8791' },
    'timeout-min': { type: 'string', default: '40' },
    'pass-interval': { type: 'string', default: '0' },
    'tauri-dir': { type: 'string' },
    udid: { type: 'string' },
    app: { type: 'string' },
    login: { type: 'boolean', default: false },
    email: { type: 'string' },
    'phrase-file': { type: 'string' }
  }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fail(message) {
  throw new Error(message)
}

// ---------------------------------------------------------------- core (memry)

const CLI_HOME = process.env.MEMRY_BENCH_HOME ?? path.join(os.homedir(), '.memry-bench')

function buildCli() {
  const built = spawnSync(
    'cargo',
    ['build', '--release', '-p', 'memry-cli', '--manifest-path', 'crates/Cargo.toml'],
    { cwd: ROOT, stdio: 'inherit' }
  )
  if (built.status !== 0) fail('cargo build of memry-cli failed')
  return path.join(ROOT, 'crates/target/release/memry')
}

// Never spawnSync: the proxy runs on this process's event loop.
function cli(binary, proxyUrl, args, stdio = ['inherit', 'pipe', 'pipe']) {
  const child = spawn(binary, ['--server', proxyUrl, ...args], {
    env: { ...process.env, HOME: CLI_HOME },
    stdio
  })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk) => (stdout += chunk))
  child.stderr?.on('data', (chunk) => (stderr += chunk))
  return new Promise((resolve) => child.on('exit', (status) => resolve({ status, stdout, stderr })))
}

async function resolveVaultId(binary, proxyUrl, wanted) {
  const listed = await cli(binary, proxyUrl, ['vaults'])
  if (listed.status !== 0) fail(`memry vaults failed: ${listed.stderr.trim()}`)
  for (const line of listed.stdout.split('\n')) {
    const [id, name] = line.split('\t')
    if (id && (id === wanted || name === wanted)) return id
  }
  throw new Error(`no vault named ${wanted} on this account`)
}

async function runCore(proxy) {
  const binary = buildCli()
  if (values.login) {
    if (!values.email || !values['phrase-file']) fail('--login needs --email and --phrase-file')
    for (const args of [
      ['login', '--email', values.email],
      ['unlock', '--recovery-phrase-file', values['phrase-file']]
    ]) {
      if ((await cli(binary, proxy.url, args, 'inherit')).status !== 0) fail(`${args[0]} failed`)
    }
    return null
  }
  const vaultId = await resolveVaultId(binary, proxy.url, values.vault)
  proxy.requests.length = 0

  const marks = {}
  const sleeps = []
  const phases = []
  const shell = { bodyPasses: 0 }
  const args = [
    'bench',
    'bootstrap',
    '--vault',
    vaultId,
    '--pass-interval',
    values['pass-interval']
  ]
  const child = spawn(binary, ['--server', proxy.url, ...args], {
    env: { ...process.env, HOME: CLI_HOME },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  let buffer = ''
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      let event
      try {
        event = JSON.parse(line)
      } catch {
        console.error(`bench:bootstrap: skipped a stdout line that is not a mark: ${line}`)
        continue
      }
      if (event.mark === 'start') marks.startMs = event.atMs
      if (event.mark === 'sleep') sleeps.push([event.atMs, event.ms])
      if (event.mark === 'phase') phases.push([event.atMs, event.phase])
      if (event.mark === 'records') marks.recordsMs = event.atMs
      if (event.mark === 'bodies') marks.bodiesMs = event.atMs
      if (event.mark === 'bodyPass') shell.bodyPasses += 1
      if (['firstSync', 'end', 'bodiesNotReached'].includes(event.mark)) shell[event.mark] = event
    }
  })
  const code = await new Promise((resolve) => child.on('exit', resolve))
  if (code !== 0) fail(`memry bench bootstrap exited ${code}`)
  // The body manifest read is not bootstrap traffic: keep it out of the window.
  const measured = proxy.requests.length
  const coverage = await cli(binary, proxy.url, ['bench', 'body-coverage', '--vault', vaultId])
  proxy.requests.length = measured
  if (coverage.status === 0) shell.coverage = JSON.parse(coverage.stdout)
  else console.error(`bench:bootstrap: memry bench body-coverage failed: ${coverage.stderr.trim()}`)
  return { marks, sleeps, phases, shell, staleLockReleases: 0 }
}

// ------------------------------------------------- tauri and ios (Rust core)

const DEBT_POLL_MS = 1_000
const CATCH_UP_DEADLINE_MS = 120_000

/**
 * Waits for the shell's start mark, then until the bootstrapping vault's
 * data.db says every body is local (`done(debt)`) or the run times out.
 * `startMs()` returns the start mark or null; `dbRoots` are the folders the
 * vault can land in.
 */
async function waitForBodies({ startMs, dbRoots, knownDbs, done }) {
  let interrupted = false
  const interrupt = () => (interrupted = true)
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  const signInDeadline = Date.now() + SIGN_IN_DEADLINE_MS
  let start = null
  let runDeadline = null
  let db = null
  let warnedNoDb = false
  let debt = null
  try {
    for (;;) {
      await sleep(DEBT_POLL_MS)
      // Ctrl+C ends the wait and still runs the shell's cleanup.
      if (interrupted) break
      start ??= startMs()
      if (start === null) {
        if (Date.now() > signInDeadline) fail('no vault download started')
        continue
      }
      if (runDeadline === null) {
        runDeadline = Date.now() + Number(values['timeout-min']) * 60_000
        console.log('Bootstrap started; measuring.')
      }
      db ??= findBootstrapDb(dbRoots, knownDbs)
      if (!db && !warnedNoDb) {
        const warning = noBootstrapDbWarning(start, Date.now())
        if (warning) {
          console.warn(warning)
          warnedNoDb = true
        }
      }
      if (db) {
        try {
          debt = bodyDebt(db)
        } catch (error) {
          console.error(`bench:bootstrap: data.db not readable this poll: ${error.message}`)
        }
      }
      if (debt && done(debt, start)) return { startMs: start, bodiesMs: Date.now(), db, debt }
      if (Date.now() > runDeadline) break
    }
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
  }
  if (start === null) fail('no vault download started')
  return { startMs: start, bodiesMs: null, db, debt }
}

async function runTauri(proxy) {
  if (!values['tauri-dir']) fail('--tauri-dir <a worktree of feat/tauri-v2> is required')
  const appDir = path.join(path.resolve(values['tauri-dir']), 'apps/desktop')
  const deviceId = `e2e-bench-${randomUUID()}`
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'memry-bench-tauri-'))
  const logDir = path.join(profile, 'logs')
  const vaultsDir = path.join(os.homedir(), 'Documents/Memry')
  // The e2e build reads its launch overrides from this file (memry-desktop
  // src/e2e/control.rs); `pnpm staging:tauri:debug` writes the same one.
  const controlPath = path.join(os.tmpdir(), 'memry-e2e', `control-${values['cdp-port']}.json`)
  // The run's own vault is the data.db that is not there yet.
  const knownDbs = existingDbs([profile, vaultsDir])
  let previousControl = null
  try {
    previousControl = fs.readFileSync(controlPath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  fs.mkdirSync(logDir, { recursive: true })
  const devLog = fs.openSync(path.join(profile, 'dev.log'), 'a')
  const env = {
    ...process.env,
    VITE_MEMRY_E2E: '1',
    MEMRY_E2E: '1',
    MEMRY_ENV: 'staging',
    MEMRY_DEVICE: deviceId,
    TAURI_WEBDRIVER_PORT: values['cdp-port'],
    SYNC_SERVER_URL: proxy.url,
    // beforeDevCommand builds the worker next to the app.
    MEMRY_BOOTSTRAP_BENCH: '1'
  }
  let child = null
  let waited
  try {
    fs.mkdirSync(path.dirname(controlPath), { recursive: true, mode: 0o700 })
    fs.writeFileSync(
      controlPath,
      JSON.stringify({
        appDataDir: path.join(profile, 'data'),
        logDir,
        device: deviceId,
        testVaultPath: null,
        syncServerUrl: proxy.url,
        extraEnv: {}
      }),
      { mode: 0o600 }
    )
    child = spawn(
      'pnpm',
      [
        'exec',
        'tauri',
        'dev',
        '--features',
        'e2e',
        '--config',
        'src-tauri/tauri.e2e.conf.json',
        '--',
        '--profile',
        'bootstrap'
      ],
      { cwd: appDir, env, detached: true, stdio: ['pipe', devLog, devLog] }
    )
    console.log(
      `Tauri started (device ${deviceId}, WebDriver ${values['cdp-port']}). Sign in to staging and ` +
        `download "${values.vault}" from the account vault picker. Timing starts at the download.`
    )
    const readLog = followLog(path.join(logDir, 'main.log'), fs, ['bootstrap window'])
    waited = await waitForBodies({
      startMs: () => tauriStartMs(readLog()),
      dbRoots: [profile, vaultsDir],
      knownDbs,
      done: (debt, start) => debt.owed === 0 && feedHeadMs(proxy.requests, start) !== null
    })
    // The marks are taken; the app stays up for the driver's pass after the
    // first sync, so the reopen starts where a user's install leaves it.
    if (waited.bodiesMs !== null) {
      const deadline = Date.now() + CATCH_UP_DEADLINE_MS
      while (catchUpHeadMs(proxy.requests, waited.bodiesMs) === null && Date.now() < deadline) {
        await sleep(DEBT_POLL_MS)
      }
      if (catchUpHeadMs(proxy.requests, waited.bodiesMs) === null) {
        console.warn('bench:tauri: no feed head after the first sync; the reopen reads the tail')
      }
    }
  } finally {
    try {
      if (child?.pid) process.kill(-child.pid, 'SIGTERM')
    } catch {
      // already gone
    }
    await sleep(3_000)
    fs.mkdirSync(OUT_DIR, { recursive: true })
    fs.copyFileSync(path.join(profile, 'dev.log'), path.join(OUT_DIR, `tauri-dev-${deviceId}.log`))
    if (fs.existsSync(path.join(logDir, 'main.log'))) {
      fs.copyFileSync(
        path.join(logDir, 'main.log'),
        path.join(OUT_DIR, `tauri-main-${deviceId}.log`)
      )
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    if (previousControl) fs.writeFileSync(controlPath, previousControl, { mode: 0o600 })
    else fs.rmSync(controlPath, { force: true })
    console.log(
      `Remove the downloaded vault folder (under ${vaultsDir}) and the staging device ` +
        `${deviceId} from another device's settings.`
    )
  }
  return {
    marks: {
      startMs: waited.startMs,
      recordsMs: feedHeadMs(proxy.requests, waited.startMs),
      bodiesMs: waited.bodiesMs
    },
    staleLockReleases: 0,
    shell: { recordsMark: 'proxy: feed head', db: waited.db, debt: waited.debt }
  }
}

const IOS_BUNDLE = 'com.memrynote.app'

const xcrun = (args) =>
  new Promise((resolve, reject) =>
    execFile('xcrun', ['simctl', ...args], (error, stdout, stderr) =>
      error
        ? reject(new Error(`simctl ${args[0]}: ${stderr.trim() || error.message}`))
        : resolve(stdout)
    )
  )

async function runIos(proxy) {
  if (!values.udid || !values.app) fail('--udid <simulator> and --app <Memry.app> are required')
  // The Debug app's `--sync-environment=local` server (SyncEnvironment.swift).
  if (new URL(proxy.url).port !== '8787') fail("ios needs --port 8787, the app's local server")
  const { udid } = values
  // A fresh device: no app data and no keychain session left from a run before.
  await xcrun(['terminate', udid, IOS_BUNDLE]).catch(() => {})
  await xcrun(['uninstall', udid, IOS_BUNDLE])
  await xcrun(['keychain', udid, 'reset'])
  await xcrun(['install', udid, path.resolve(values.app)])

  const lines = []
  const stream = spawn(
    'xcrun',
    [
      'simctl',
      'spawn',
      udid,
      'log',
      'stream',
      '--style',
      'ndjson',
      '--level',
      'info',
      '--predicate',
      `subsystem == "com.memry.ios"`
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  )
  let buffer = ''
  stream.stdout.on('data', (chunk) => {
    buffer += chunk
    const split = buffer.split('\n')
    buffer = split.pop() ?? ''
    lines.push(...split)
  })
  await xcrun(['launch', udid, IOS_BUNDLE, '--sync-environment=local'])
  const container = (await xcrun(['get_app_container', udid, IOS_BUNDLE, 'data'])).trim()
  console.log(
    `Memry launched on ${udid} against the proxy. Sign in to staging and pick "${values.vault}". ` +
      'Timing starts when the first sync starts.'
  )
  let waited
  try {
    waited = await waitForBodies({
      startMs: () => iosMarks(lines).startMs,
      dbRoots: [container],
      knownDbs: existingDbs([container]),
      done: (debt) => debt.completed && debt.owed === 0
    })
  } finally {
    stream.kill()
    await xcrun(['terminate', udid, IOS_BUNDLE]).catch(() => {})
  }
  const logged = iosMarks(lines)
  return {
    marks: { startMs: waited.startMs, recordsMs: logged.recordsMs, bodiesMs: waited.bodiesMs },
    staleLockReleases: 0,
    shell: {
      recordsMark: 'log: the first sync is pulling bodies',
      // The feed head read from the proxy, as a check of Tauri's records mark.
      proxyRecordsMs: (feedHeadMs(proxy.requests, waited.startMs) ?? NaN) - waited.startMs,
      firstSyncMs: logged.firstSyncMs === null ? null : logged.firstSyncMs - waited.startMs,
      debt: waited.debt
    }
  }
}

// ---------------------------------------------------------------------- main

/** Mbit/s of one large GET through the proxy, so the limiter judges the real line. */
async function measureLine(proxy) {
  const startedMs = Date.now()
  const response = await fetch(proxy.route(LINE_PROBE))
  const bytes = (await response.arrayBuffer()).byteLength
  const elapsedMs = Date.now() - startedMs
  proxy.requests.length = 0
  if (!response.ok || bytes === 0) fail(`line probe answered ${response.status}`)
  const mbps = (bytes * 8) / 1e6 / (elapsedMs / 1000)
  console.log(`Line: ${mbps.toFixed(1)} Mbit/s (${(bytes / 1e6).toFixed(1)} MB in ${elapsedMs} ms)`)
  return mbps
}

async function main() {
  const shellName = positionals[0]
  const shells = { core: runCore, tauri: runTauri, ios: runIos }
  if (!Object.hasOwn(shells, shellName)) fail('usage: bench.mjs <core|tauri|ios> --vault <name>')
  if (!values.login && !values.vault) fail('--vault <name or id> is required')

  const runs = values.login ? 1 : Number(values.runs)
  for (let run = 1; run <= runs; run++) {
    const proxy = await startProxy({ upstream: values.server, port: Number(values.port) })
    let result
    let lineMbps
    try {
      if (!values.login) lineMbps = await measureLine(proxy)
      result = await shells[shellName](proxy)
    } finally {
      await proxy.close()
    }
    if (!result) return
    const metrics = summarize({
      requests: proxy.requests,
      marks: result.marks,
      sleeps: result.sleeps ?? null,
      phases: result.phases ?? [],
      staleLockReleases: result.staleLockReleases,
      lineMbps
    })
    const label = `${shellName} · ${values.vault} · run ${run}/${runs}`
    const record = {
      shell: shellName,
      vault: values.vault,
      run,
      at: new Date().toISOString(),
      metrics,
      detail: result.shell
    }
    fs.mkdirSync(OUT_DIR, { recursive: true })
    const file = path.join(OUT_DIR, `${shellName}-${record.at.replace(/[:.]/g, '-')}.json`)
    fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
    console.log(formatReport(label, metrics))
    console.log(`shell detail: ${JSON.stringify(result.shell)}`)
    console.log(`saved ${path.relative(ROOT, file)}`)
  }
}

try {
  await main()
} catch (error) {
  console.error(`bench:bootstrap: ${error.message}`)
  process.exitCode = 2
}
