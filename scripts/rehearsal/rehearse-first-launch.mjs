#!/usr/bin/env node
// First-launch migration rehearsal on copies of a real Electron profile and its vaults (#3554
// Work "Rehearsal on real copies" and the acceptance row "Rehearsal on real vault copies").
//
//   node scripts/rehearsal/rehearse-first-launch.mjs --app <MemryNote binary> --out <empty dir>
//     [--profile <dir>] [--vault <path>]... [--timeout <s>] [--telemetry-endpoint <loopback-url>]
//
// macOS only. `--app` is the executable inside the `.app`, of a non-production build (below).
//
// Copies. The script reads the profile (default `~/Library/Application Support/memrynote`) and
// the vaults its `memry-config.json` lists, and never writes to them. It copies the profile to
// `<out>/profile` and each chosen vault (default: every listed one outside the profile) to
// `<out>/vaults/<n>-<name>`. It points the copy's config and bulk-apply journal at the copies and
// drops the vaults it did not copy. It throws when any config string still names a real vault or
// the real profile. The Sandbox vault stays inside the profile copy, where the migration leaves it
// out. `--out` may not lie inside the profile or a listed vault, nor hold either.
//
// No network. A production build ignores `SYNC_SERVER_URL` (`crates/memry-desktop-kernel/src/config.rs`
// `RuntimeConfig::resolve`), and with the migrated tokens it would sign in and sync the copies
// against the real account. So before the copies exist, the script starts `--app` once over an
// empty profile and data dir with `SYNC_SERVER_URL` and `TELEMETRY_ENDPOINT` on a closed local
// port. It reads the app's own `runtime config: env <env>, sync server <url>` log line
// (`apps/desktop/src-tauri/src/shell/services.rs`) and refuses unless the env is not
// production and the URL is the closed port. The rehearsal run checks the same line again and
// stops the app at once when it differs or does not appear. Both launches also set
// `MEMRY_TELEMETRY_ENABLED=false`, which every build honours, so the probe of a production build
// sends no telemetry or log line before it is refused. Both turn off the updater's startup check
// (`updater.autoCheck`, in the probe's data dir and in the profile copy's config). The run stops
// the app as soon as the migration's marker exists. That leaves the opened vault's integrations
// (calendar, Readwise) next to no time to reach their providers. A first sync pass against
// production is out of this script's scope: it needs Kaan's approval and a run of its own.
//
// The keychain. The secrets phase decrypts with the login keychain's `memrynote Safe Storage`
// item (macOS asks once) and writes this app's items under `com.memrynote.memry` and
// `com.memrynote.memry.<rest>` (`electron_import/secrets_import.rs`). The script lists those
// services' items (names only: `security dump-keychain` without `-d`) before the probe. Whatever
// the probe or the run added is deleted on every exit: a normal end, an error, or SIGINT, SIGTERM
// or SIGHUP. Items present before are never touched. The script refuses to start while a
// `memrynote` process (Electron or this app) runs. If one runs at cleanup, an item it may have
// added cannot be told from the run's, so nothing is removed and the ledger stays. A ledger in
// the home folder records a run in progress. If it is still there, the last run did not clean up: the script refuses to start
// and prints the items to check.
//
// Checks, after the app exited: the report has no failure and every imported vault passed checks
// 1-8; the real profile and every real vault hash as before (the whole tree); the profile copy
// hashes as before (the migration writes nothing into a profile). `<out>/report.json` is the
// report with the copies' paths shortened to `<out>` and the home folder to `~`. It holds counts,
// ids and check names, no note content. Exit 0 only when every check holds.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  realpathSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

import { isMain } from '../release/is-main.mjs'

const CONFIG = 'memry-config.json'
const JOURNAL = 'sync-bulk-apply-journal.json'
const MARKER = 'electron-import.json'
const REPORT = 'electron-import-report.json'
const KEYCHAIN_SERVICE = 'com.memrynote.memry'
const APP_PROCESS = 'memrynote'
export const CLOSED_PORT = 'http://127.0.0.1:9'
const LEDGER = path.join(os.homedir(), '.memry-first-launch-rehearsal.json')

const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep)

/**
 * The copy's config and journal: `vaults` maps each copied vault's real path to its copy. Every
 * other vault entry is dropped, `currentVault` follows its vault or is cleared, and paths under
 * the real profile move under `profileCopy`. Throws when a string still names a real vault or the
 * real profile, so the app can never reach the originals.
 */
export function rewriteProfile(config, journal, { profile, profileCopy, vaults }) {
  const move = (p) => {
    if (typeof p !== 'string') return p
    if (vaults.has(p)) return vaults.get(p)
    return inside(p, profile) ? profileCopy + p.slice(profile.length) : p
  }
  const kept = (config.vaults ?? []).filter(
    (v) => vaults.has(v.path) || (typeof v.path === 'string' && inside(v.path, profile))
  )
  const out = { ...config, vaults: kept.map((v) => ({ ...v, path: move(v.path) })) }
  if ('currentVault' in config) {
    const current = move(config.currentVault)
    out.currentVault = out.vaults.some((v) => v.path === current) ? current : null
  }
  const outJournal = journal && {
    ...journal,
    entries: (journal.entries ?? []).map((entry) => {
      const vault = [...vaults.keys()].find((v) => inside(entry.absolutePath, v))
      return vault
        ? { ...entry, absolutePath: vaults.get(vault) + entry.absolutePath.slice(vault.length) }
        : entry
    })
  }
  const real = [profile, ...vaults.keys()]
  const walk = (value) => {
    if (typeof value === 'string') {
      if (real.some((r) => inside(value, r))) throw new Error(`a real path is left: ${value}`)
    } else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(out)
  for (const entry of outJournal?.entries ?? []) {
    // An entry outside every copied vault is never written: the replay counts it `otherVault`.
    if (inside(entry.absolutePath, profile)) throw new Error('a journal entry is in the profile')
  }
  return { config: out, journal: outJournal }
}

/**
 * The generic-password items of `security dump-keychain` (attributes only) whose service is this
 * app's, `com.memrynote.memry` or `com.memrynote.memry.<rest>`, as `service\0account` keys.
 */
export function appKeychainItems(dump) {
  const items = new Set()
  for (const block of dump.split(/^keychain: /m)) {
    if (!/^class: "genp"$/m.test(block)) continue
    const attr = (name) => {
      const line = block.match(new RegExp(`^\\s*"${name}"<blob>=(.*)$`, 'm'))?.[1] ?? '<NULL>'
      if (line === '<NULL>') return ''
      // A value with bytes outside printable ASCII prints as hex first: `0x<hex>  "<escaped>"`.
      const hex = line.match(/^0x([0-9A-Fa-f]*)/)
      if (hex) return Buffer.from(hex[1], 'hex').toString('utf8')
      const quoted = line.match(/^"(.*)"$/)
      if (!quoted) throw new Error(`a keychain ${name} the script cannot read: ${line}`)
      return quoted[1]
    }
    const service = attr('svce')
    if (service === KEYCHAIN_SERVICE || service.startsWith(`${KEYCHAIN_SERVICE}.`)) {
      items.add(`${service}\0${attr('acct')}`)
    }
  }
  return items
}

/** The env and sync URL of the app's `runtime config` log line, or null before it is written. */
export function runtimeConfig(logText) {
  const line = logText.match(/runtime config: env (\S+), sync server (\S+)/)
  return line && { env: line[1], syncServer: line[2] }
}

function treeHash(root) {
  const hash = createHash('sha256')
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir).toSorted()) {
      const full = path.join(dir, name)
      const relPath = `${rel}/${name}`
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) hash.update(`link\0${relPath}\0${readlinkSync(full)}\n`)
      else if (stat.isDirectory()) {
        hash.update(`dir\0${relPath}\n`)
        walk(full, relPath)
      } else {
        const content = createHash('sha256').update(readFileSync(full)).digest('hex')
        hash.update(`file\0${relPath}\0${stat.size}\0${content}\n`)
      }
    }
  }
  if (existsSync(root)) walk(root, '')
  return hash.digest('hex')
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
// `memry-tauri` is the dev binary's name.
const running = () => spawnSync('pgrep', ['-x', '-i', `${APP_PROCESS}|memry-tauri`]).status === 0

function keychainItems() {
  const dump = spawnSync('security', ['dump-keychain'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  if (dump.status !== 0) throw new Error(`security dump-keychain failed: ${dump.stderr}`)
  return appKeychainItems(dump.stdout)
}

function readLogs(dir) {
  if (!existsSync(dir)) return ''
  return readdirSync(dir, { recursive: true })
    .map((name) => path.join(dir, name))
    .filter((file) => lstatSync(file).isFile())
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
}

/** Starts `app`; `stop()` ends it (SIGTERM, then SIGKILL after 30 s) and resolves on its exit. */
function launch(app, env) {
  const child = spawn(app, [], { env, stdio: 'ignore' })
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve()
    child.once('exit', resolve)
    child.once('error', resolve)
  })
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const killed = setTimeout(() => child.kill('SIGKILL'), 30_000)
    await exited
    clearTimeout(killed)
  }
  return { child, exited: () => child.exitCode !== null || child.signalCode !== null, stop }
}

/**
 * Waits up to `seconds` for the app's runtime config line under `logDir`; throws (the caller
 * stops the app) unless the build honours the closed port.
 */
/** Whether a runtime config line shows a build that stays on the closed port. */
export const staysOffline = (config) =>
  config.env !== 'production' && config.syncServer === CLOSED_PORT

async function requireClosedPort(logDir, app, seconds) {
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    const config = runtimeConfig(readLogs(logDir))
    if (config) {
      if (!staysOffline(config)) {
        throw new Error(`the build syncs to ${config.syncServer} (${config.env}); use a dev build`)
      }
      return
    }
    if (app.exited() || Date.now() > deadline) {
      throw new Error('the app wrote no runtime config line; it cannot be shown to stay offline')
    }
    await sleep(200)
  }
}

/** The real path of `p`, through its nearest existing parent when `p` does not exist yet. */
function realOf(p) {
  if (existsSync(p)) return realpathSync(p)
  const parent = path.dirname(p)
  return parent === p ? p : path.join(realOf(parent), path.basename(p))
}

/**
 * The updater's startup check reads `updater.autoCheck` of the data dir's config: off, so no
 * feed request leaves either launch. The probe's data dir starts with it; the run's comes from
 * the profile copy's config, which the migration carries.
 */
const NO_UPDATE_CHECK = { autoCheck: false, autoDownload: false }

/**
 * Validates an opt-in `--telemetry-endpoint` URL. Only plain HTTP loopback endpoints are accepted
 * so a rehearsal can never point a migrated copy at a remote server.
 */
export function validateLoopbackTelemetryEndpoint(rawUrl) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`--telemetry-endpoint must be a valid loopback http:// URL: ${rawUrl}`)
  }
  const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])
  if (parsed.protocol !== 'http:' || !loopbackHosts.has(parsed.hostname.toLowerCase())) {
    throw new Error(`--telemetry-endpoint must target loopback http:// only: ${rawUrl}`)
  }
  return parsed.toString()
}

export function offlineEnv(dirs, { telemetryEndpoint } = {}) {
  const validatedEndpoint = telemetryEndpoint
    ? validateLoopbackTelemetryEndpoint(telemetryEndpoint)
    : null
  const env = {
    ...process.env,
    MEMRY_APP_DATA_DIR: dirs.appData,
    MEMRY_ELECTRON_PROFILE_DIR: dirs.profile,
    MEMRY_TEST_LOG_DIR: dirs.logs,
    SYNC_SERVER_URL: CLOSED_PORT,
    TELEMETRY_ENDPOINT: validatedEndpoint ?? CLOSED_PORT,
    // Honoured in every build, production included (`config.rs` `telemetry_enabled`): no event
    // or shipped log line leaves the probe before a production build is refused. When the caller
    // opts in with `--telemetry-endpoint`, telemetry is enabled for the rehearsal run only (while
    // any stored `enabled: false` in `telemetry.json` still wins).
    MEMRY_TELEMETRY_ENABLED: validatedEndpoint ? 'true' : 'false',
    // Honoured in every build (`session/startup.rs` `FORCE_VAULT_PICKER_VAR`): no vault opens, so
    // no calendar sync can push a copied, still-queued edit into Kaan's real calendars.
    MEMRY_FORCE_VAULT_PICKER: '1'
  }
  delete env.MEMRY_DEVICE
  delete env.MEMRY_ENV
  return env
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      app: { type: 'string' },
      out: { type: 'string' },
      profile: { type: 'string' },
      vault: { type: 'string', multiple: true },
      timeout: { type: 'string', default: '900' },
      'telemetry-endpoint': { type: 'string' }
    }
  })
  const telemetryEndpoint = values['telemetry-endpoint']
    ? validateLoopbackTelemetryEndpoint(values['telemetry-endpoint'])
    : null
  if (process.platform !== 'darwin') throw new Error('macOS only')
  if (!values.app || !values.out) throw new Error('--app and --out are required')
  if (existsSync(LEDGER)) {
    throw new Error(
      `${LEDGER} exists: an earlier rehearsal did not finish its keychain cleanup. Remove the ` +
        `${KEYCHAIN_SERVICE} items it lists under "before" as absent, then delete the file.`
    )
  }
  const profile = path.resolve(
    values.profile ?? path.join(os.homedir(), 'Library/Application Support/memrynote')
  )
  const config = readJson(path.join(profile, CONFIG))
  const listed = (config.vaults ?? [])
    .map((v) => v.path)
    .filter((p) => typeof p === 'string' && !inside(p, profile))
  const out = path.resolve(values.out)
  // Real paths, so a symlink or `/tmp` against `/private/tmp` cannot hide an overlap.
  const outReal = realOf(out)
  for (const real of [profile, ...listed]) {
    const resolved = realOf(real)
    if (inside(outReal, resolved) || inside(resolved, outReal)) {
      throw new Error(`--out overlaps ${real}`)
    }
  }
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty`)
  if (running()) throw new Error(`quit ${APP_PROCESS} first: it writes the profile and vaults`)
  const chosen = values.vault?.map((v) => path.resolve(v)) ?? listed
  for (const p of chosen) if (!listed.includes(p)) throw new Error(`not in vaults[]: ${p}`)
  const profileCopy = path.join(out, 'profile')
  const vaults = new Map(
    chosen.map((p, i) => [p, path.join(out, 'vaults', `${i + 1}-${path.basename(p)}`)])
  )
  const journalFile = path.join(profile, JOURNAL)
  const rewritten = rewriteProfile(config, existsSync(journalFile) ? readJson(journalFile) : null, {
    profile,
    profileCopy,
    vaults
  })
  const before = new Map([profile, ...listed].map((p) => [p, treeHash(p)]))

  const keychainBefore = keychainItems()
  writeFileSync(LEDGER, JSON.stringify({ out, before: [...keychainBefore] }, null, 2))
  let current = null
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    await current?.stop()
    // An item added while another MemryNote runs may be that app's: keep everything for a
    // look by hand, and the ledger, which blocks the next run until then.
    if (running()) {
      console.log(`${APP_PROCESS} is running: no keychain item removed; ${LEDGER} kept`)
      return
    }
    for (const item of keychainItems()) {
      if (keychainBefore.has(item)) continue
      const [service, account] = item.split('\0')
      const removed = spawnSync('security', [
        'delete-generic-password',
        '-s',
        service,
        '-a',
        account
      ])
      console.log(`${removed.status === 0 ? 'removed' : 'NOT REMOVED'}  ${service} / ${account}`)
    }
    const left = [...keychainItems()].filter((item) => !keychainBefore.has(item))
    if (left.length === 0) rmSync(LEDGER)
    else console.log(`keychain items left; ${LEDGER} kept`)
  }
  const onSignal = (signal) => {
    void cleanup().finally(() => process.exit(128 + os.constants.signals[signal]))
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, onSignal)

  try {
    mkdirSync(out, { recursive: true })
    const probe = {
      appData: path.join(out, 'probe', 'data'),
      profile: path.join(out, 'probe', 'profile'),
      logs: path.join(out, 'probe', 'logs')
    }
    mkdirSync(probe.profile, { recursive: true })
    mkdirSync(probe.appData, { recursive: true })
    writeFileSync(path.join(probe.appData, CONFIG), JSON.stringify({ updater: NO_UPDATE_CHECK }))
    current = launch(values.app, offlineEnv(probe))
    try {
      await requireClosedPort(probe.logs, current, 120)
    } finally {
      await current.stop()
    }

    cpSync(profile, profileCopy, { recursive: true, verbatimSymlinks: true })
    for (const [real, copy] of vaults) {
      cpSync(real, copy, { recursive: true, verbatimSymlinks: true })
    }
    const copyConfig = {
      ...rewritten.config,
      updater: { ...rewritten.config.updater, ...NO_UPDATE_CHECK }
    }
    writeFileSync(path.join(profileCopy, CONFIG), JSON.stringify(copyConfig, null, 2))
    if (rewritten.journal) {
      writeFileSync(path.join(profileCopy, JOURNAL), JSON.stringify(rewritten.journal, null, 2))
    }
    const copyBefore = treeHash(profileCopy)

    const run = {
      appData: path.join(out, 'app-data'),
      profile: profileCopy,
      logs: path.join(out, 'logs')
    }
    current = launch(values.app, offlineEnv(run, { telemetryEndpoint }))
    await requireClosedPort(run.logs, current, 60)
    const deadline = Date.now() + Number(values.timeout) * 1000
    const reportFile = path.join(run.appData, REPORT)
    const failed = () => existsSync(reportFile) && readJson(reportFile).failure
    while (!existsSync(path.join(run.appData, MARKER)) && !failed() && !current.exited()) {
      if (Date.now() > deadline) break
      await sleep(500)
    }
    // The marker is written last: stop at once, before the opened vault's integrations run.
    await current.stop()

    const rows = []
    const check = (name, ok) => rows.push(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
    const report = existsSync(reportFile) ? readJson(reportFile) : null
    check('report written', report !== null)
    check('marker written', existsSync(path.join(run.appData, MARKER)))
    check(`no failure (${report?.failure?.check ?? 'none'})`, report !== null && !report.failure)
    for (const v of report?.vaults ?? []) {
      const passed = (v.checksPassed ?? []).join(',')
      const ok = v.status !== 'imported' || passed === '1,2,3,4,5,6,7,8'
      check(`${path.basename(v.path)}: ${v.status}, checks ${passed || '-'}`, ok)
    }
    for (const [p, hash] of before) check(`untouched: ${p}`, treeHash(p) === hash)
    check('profile copy untouched', treeHash(profileCopy) === copyBefore)
    if (report) {
      const text = JSON.stringify(report, null, 2)
        .replaceAll(JSON.stringify(out).slice(1, -1), '<out>')
        .replaceAll(JSON.stringify(os.homedir()).slice(1, -1), '~')
      writeFileSync(path.join(out, 'report.json'), text)
    }
    console.log(rows.join('\n'))
    return rows.some((row) => row.startsWith('FAIL')) ? 1 : 0
  } finally {
    await cleanup()
  }
}

if (isMain(import.meta)) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
