#!/usr/bin/env node
// First-launch migration rehearsal on copies of a real Electron profile and its vaults (#3554
// Work "Rehearsal on real copies" and the acceptance row "Rehearsal on real vault copies").
//
//   node scripts/rehearsal/rehearse-first-launch.mjs --app <MemryNote binary> --out <empty dir>
//     [--profile <dir>] [--vault <path>]... [--sync <url>] [--timeout <s>]
//
// macOS only. Reads the profile (default `~/Library/Application Support/memrynote`) and the
// vaults its `memry-config.json` lists, and never writes to them: it copies the profile to
// `<out>/profile` and each chosen vault (default: every listed one outside the profile) to
// `<out>/vaults/<n>-<name>`, points the copy's config and bulk-apply journal at the copies, and
// drops the vaults it did not copy from the copy's config. The Sandbox vault stays inside the
// profile copy, where the migration leaves it out. Then it starts the Tauri build with
// `MEMRY_APP_DATA_DIR=<out>/app-data` and `MEMRY_ELECTRON_PROFILE_DIR=<out>/profile`, waits for the
// migration's marker or a failed report, stops the app and checks:
//   - the report has no failure and every imported vault passed checks 1-8;
//   - the real profile and the real vaults' `.memry` trees hash as before;
//   - the profile copy hashes as before (the migration writes nothing into a profile).
// It writes `<out>/report.json` with the copies' paths shortened to `<out>` and the home folder to
// `~`; the report holds counts, ids and check names, no note content. Exit 0 only when every
// check holds.
//
// The keychain. The secrets phase decrypts with the login keychain's `memrynote Safe Storage`
// item (macOS asks once) and writes this app's sync items under `com.memrynote.memry`, as a real
// first launch does. The script refuses to start while that service holds one of the five sync
// accounts, and prints the `security delete-generic-password` lines that remove what the run left,
// so the real migration later finds the slots empty.
// Sync. `SYNC_SERVER_URL` defaults to a closed local port, so the copy never pushes to the real
// account. `--sync <url>` (production, for the "first sync pass" row) needs Kaan's approval.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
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
const SYNC_ACCOUNTS = [
  'master-key',
  'device-signing-key',
  'access-token',
  'refresh-token',
  'setup-token'
]
const APP_PROCESS = 'memrynote'
const CLOSED_PORT = 'http://127.0.0.1:9'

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
const running = () => spawnSync('pgrep', ['-x', '-i', APP_PROCESS]).status === 0
/** The sync accounts this app's keychain service holds: names only, never a secret. */
const heldAccounts = () =>
  SYNC_ACCOUNTS.filter(
    (account) =>
      spawnSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account], {
        stdio: 'ignore'
      }).status === 0
  )

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      app: { type: 'string' },
      out: { type: 'string' },
      profile: { type: 'string' },
      vault: { type: 'string', multiple: true },
      sync: { type: 'string' },
      timeout: { type: 'string', default: '900' }
    }
  })
  if (process.platform !== 'darwin') throw new Error('macOS only')
  if (!values.app || !values.out) throw new Error('--app and --out are required')
  const profile = path.resolve(
    values.profile ?? path.join(os.homedir(), 'Library/Application Support/memrynote')
  )
  const out = path.resolve(values.out)
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty`)
  if (inside(out, profile)) throw new Error('--out is inside the profile')
  if (running()) throw new Error(`quit ${APP_PROCESS} first: it writes the profile and vaults`)
  const held = heldAccounts()
  if (held.length > 0) throw new Error(`${KEYCHAIN_SERVICE} already holds ${held.join(', ')}`)

  const config = readJson(path.join(profile, CONFIG))
  const listed = (config.vaults ?? []).map((v) => v.path).filter((p) => typeof p === 'string')
  const chosen = (values.vault?.map((v) => path.resolve(v)) ?? listed).filter(
    (p) => !inside(p, profile)
  )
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
  const before = new Map(
    [profile, ...chosen.map((p) => path.join(p, '.memry'))].map((p) => [p, treeHash(p)])
  )

  mkdirSync(out, { recursive: true })
  cpSync(profile, profileCopy, { recursive: true, verbatimSymlinks: true })
  for (const [real, copy] of vaults) cpSync(real, copy, { recursive: true, verbatimSymlinks: true })
  writeFileSync(path.join(profileCopy, CONFIG), JSON.stringify(rewritten.config, null, 2))
  if (rewritten.journal) {
    writeFileSync(path.join(profileCopy, JOURNAL), JSON.stringify(rewritten.journal, null, 2))
  }
  const copyBefore = treeHash(profileCopy)

  const appData = path.join(out, 'app-data')
  const env = {
    ...process.env,
    MEMRY_APP_DATA_DIR: appData,
    MEMRY_ELECTRON_PROFILE_DIR: profileCopy,
    MEMRY_TEST_LOG_DIR: path.join(out, 'logs'),
    SYNC_SERVER_URL: values.sync ?? CLOSED_PORT
  }
  delete env.MEMRY_DEVICE
  const app = spawn(values.app, [], { env, stdio: 'ignore' })
  const deadline = Date.now() + Number(values.timeout) * 1000
  const reportFile = path.join(appData, REPORT)
  const failed = () => existsSync(reportFile) && readJson(reportFile).failure
  while (!existsSync(path.join(appData, MARKER)) && !failed() && app.exitCode === null) {
    if (Date.now() > deadline) break
    await sleep(2000)
  }
  // The marker is written last; give the first open a moment before the stop.
  await sleep(5000)
  app.kill('SIGTERM')

  const rows = []
  const check = (name, ok) => rows.push(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  const report = existsSync(reportFile) ? readJson(reportFile) : null
  check('report written', report !== null)
  check('marker written', existsSync(path.join(appData, MARKER)))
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
  for (const account of heldAccounts()) {
    console.log(`security delete-generic-password -s ${KEYCHAIN_SERVICE} -a ${account}`)
  }
  return rows.some((row) => row.startsWith('FAIL')) ? 1 : 0
}

if (isMain(import.meta)) {
  process.exitCode = await main(process.argv.slice(2))
}
