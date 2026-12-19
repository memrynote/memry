#!/usr/bin/env node
// Step 41: run one service producer against a private seed and Miniflare.
// Electron reuses Node binaries or builds private copies, never switching the checkout ABI.
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { checkBenchVault } from '../launch-bench-prime.mjs'
import { readInputs } from './compare.mjs'
import { seedNotes } from './sync-seed.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CRATES = path.join(ROOT, 'crates')
const DESKTOP = path.join(ROOT, 'apps/desktop')
const USAGE =
  'usage: node scripts/perf/run-sync-pass.mjs --side tauri|electron [--vault <dir>] --out <file>'

function stageSeed(source, vault) {
  for (const dir of [source, path.join(source, '.memry')]) {
    if (!lstatSync(dir).isDirectory()) throw new Error('expected a seed1k directory')
  }
  const config = path.join(source, '.memry/config.json')
  if (existsSync(config) && !lstatSync(config).isFile()) throw new Error('unsafe seed1k config')
  checkBenchVault(source)
  for (const [relative, bytes] of seedNotes(source)) {
    const dest = path.join(vault, relative)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, bytes, { flag: 'wx' })
  }
}

// Darwin can return EPERM for a group waiting to be reaped. Require positive
// evidence for every member; a failed or empty probe is not permission to ignore it.
function zombieGroup(pid) {
  const states = spawnSync('/bin/ps', ['-g', String(pid), '-o', 'state='], {
    encoding: 'utf8',
    timeout: 5000
  })
  return (
    states.status === 0 &&
    states.stdout
      .trim()
      .split(/\s+/)
      .every((state) => state.startsWith('Z'))
  )
}

// A single deadline covers seeding and the producer, inside run-gate's hour.
// Kill the whole process group, including children that outlive their leader.
function run(command, args, cwd, env, deadline) {
  return new Promise((resolve, reject) => {
    const remaining = deadline - performance.now()
    if (remaining <= 0) throw new Error('sync pass deadline expired')
    const windows = process.platform === 'win32'
    const child = spawn(command, args, { cwd, env, stdio: 'inherit', detached: !windows })
    let stopped
    function killGroup() {
      if (!child.pid) return
      if (windows) {
        if (child.exitCode !== null || child.signalCode !== null) return
        const killed = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          timeout: 5000
        })
        if (killed.status !== 0) {
          child.kill('SIGKILL')
          throw new Error('could not confirm process tree termination')
        }
        return
      }
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if (error.code === 'ESRCH') return
        if (error.code === 'EPERM' && process.platform === 'darwin' && zombieGroup(child.pid))
          return
        throw error
      }
    }
    function dispose() {
      clearTimeout(timer)
      for (const name of signals) process.off(name, stop)
    }
    function terminate() {
      try {
        killGroup()
        return true
      } catch (error) {
        dispose()
        child.unref()
        reject(error instanceof Error ? error : new Error(String(error)))
        return false
      }
    }
    function stop(reason) {
      if (stopped) return
      stopped = reason
      terminate()
    }
    const timer = setTimeout(stop, remaining, 'deadline expired')
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
    for (const signal of signals) process.on(signal, stop)
    child.once('error', reject)
    child.once('close', (code, signal) => {
      dispose()
      if (!stopped && !terminate()) return
      if (stopped || code !== 0) reject(new Error(`${command}: ${stopped ?? signal ?? code}`))
      else resolve()
    })
  })
}

export async function runSyncPass(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { side: { type: 'string' }, vault: { type: 'string' }, out: { type: 'string' } }
  })
  if (!values.out || !['tauri', 'electron'].includes(values.side)) throw new Error(USAGE)
  const deadline = performance.now() + 59 * 60_000
  const out = path.resolve(values.out)
  const scratch = mkdtempSync(path.join(tmpdir(), 'memry-sync-pass-'))
  try {
    const vault = path.join(scratch, 'seed')
    const report = path.join(scratch, 'report.json')
    const env = {
      ...process.env,
      TMPDIR: scratch,
      TMP: scratch,
      TEMP: scratch,
      MEMRY_PERF_SYNC_DIR: scratch,
      MEMRY_APP_DATA_DIR: path.join(scratch, 'data'),
      MEMRY_ELECTRON_PROFILE_DIR: path.join(scratch, 'profile'),
      MEMRY_TEST_LOG_DIR: path.join(scratch, 'logs'),
      MEMRY_BENCH_VAULT: vault,
      MEMRY_SYNC_PASS_OUT: report
    }
    if (values.vault === undefined) {
      await run('cargo', ['xtask', 'seed', 'bench', '--vault', vault], CRATES, env, deadline)
    } else {
      stageSeed(path.resolve(values.vault), vault)
    }
    if (values.side === 'tauri') {
      await run(
        'cargo',
        [
          'test',
          '--release',
          '-p',
          'memry-desktop',
          '--test',
          'perf_sync',
          '--',
          '--ignored',
          '--exact',
          'perf_sync_first_sync',
          '--nocapture'
        ],
        CRATES,
        env,
        deadline
      )
    } else {
      const preload = new URL('./sync-native.mjs', import.meta.url)
      await run(process.execPath, [fileURLToPath(preload)], DESKTOP, env, deadline)
      await run(
        process.execPath,
        [
          'node_modules/vitest/vitest.mjs',
          'run',
          '--config',
          'config/vitest.config.ts',
          '--project',
          'main-integration',
          'first-sync-perf'
        ],
        DESKTOP,
        { ...env, MEMRY_PERF_SYNC: '1', NODE_OPTIONS: `--import=${preload}` },
        deadline
      )
    }
    const pass = readInputs({ 'sync-pass': report }, values.side)['sync-pass'].get('sync_pass_ms')
    if (!Number.isFinite(pass)) throw new Error(`${out}: ${pass}`)
    mkdirSync(path.dirname(out), { recursive: true })
    const publish = mkdtempSync(path.join(path.dirname(out), '.sync-pass-'))
    try {
      const file = path.join(publish, 'report.json')
      writeFileSync(file, readFileSync(report))
      renameSync(file, out)
    } finally {
      rmSync(publish, { recursive: true, force: true })
    }
    console.log(`sync pass: ${values.side} median ${pass} ms, report ${out}`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await runSyncPass(process.argv.slice(2))
  } catch (error) {
    console.error(`sync pass: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
