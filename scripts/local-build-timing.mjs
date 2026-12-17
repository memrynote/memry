#!/usr/bin/env node
// What a local build costs on the shared agent Mac, comparable between runs (epic #7762, #7763).
//
//   node scripts/local-build-timing.mjs run <command> [--scenarios cold,noop] [--worktree <dir>]
//        [--rev <rev>] [--out <tsv>] [--timeout <minutes>]
//   node scripts/local-build-timing.mjs sample --repo <checkout> [--out <tsv>] [--every <seconds>]
//   node scripts/local-build-timing.mjs list
//
// Walls swing 20-40% between runs of the same code on this machine (#7684), so `run` also records
// the CPU-seconds of every rustc (local-build-timing-rusage.py as RUSTC_WRAPPER) and of the whole
// command tree, the units compiled, the peak RSS of the largest rustc and the 1-min load before and
// after. It appends one TSV row per scenario. `sample` appends one row of machine load: load,
// memory, swap, the worktrees holding a crates/target, and CPU % and RSS per process class. It reads
// process names only (`ps -o comm`), never arguments or environment: other sessions carry secrets
// there. Neither mode changes a build setting; the edit scenarios revert their edit.

import { execFileSync, spawn } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { constants, homedir, loadavg, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(SCRIPTS, '..')
const WRAPPER = join(SCRIPTS, 'local-build-timing-rusage.py')
const STATE = join(homedir(), '.local', 'state', 'memry-build-timing')
const DEFAULT_COW_SCRIPT = join(homedir(), '.config', 'worktrunk', 'memry-cow.py')
const SEED_UNAVAILABLE_RE = /no seed (?:needed|available)|unavailable|use the local build instead/i
// A cold clippy of the workspace on a loaded machine takes most of an hour; four is a hang.
const DEFAULT_TIMEOUT_MINUTES = 240
// After the timeout's SIGTERM, the process group gets this long before SIGKILL.
const KILL_GRACE_MS = 3_000
// ps, sysctl, memory_pressure and git answer in well under a second; longer is a hang.
const PROBE_TIMEOUT_MS = 30_000
// Checking out or deleting a worktree of 21k files takes minutes under load; pnpm install longer.
const WORKTREE_TIMEOUT_MS = 15 * 60_000
const INSTALL_TIMEOUT_MS = 30 * 60_000

class UsageError extends Error {}

/** The standard command set (#7763). Units of epic #7762 quote these ids for before and after. */
export const COMMANDS = {
  tauri: 'cargo build -p memry-tauri',
  'ipc-check': 'pnpm --filter @memry/desktop-tauri ipc:check',
  'desktop-tests': 'cargo test -p memry-desktop --test integration --no-run',
  'tauri-tests': 'cargo test -p memry-tauri --test integration --no-run',
  clippy: 'cargo clippy --workspace --all-targets -- -D warnings',
  'build-e2e': 'pnpm --filter @memry/desktop-tauri build:e2e',
  'dev-worker': 'pnpm --filter @memry/desktop-tauri dev:worker',
  xcframework: 'crates/memry-core/build-xcframework.sh'
}

// `seeded` restores crates/target via memry-cow.py (or reports unavailable when no seed exists).
export const SCENARIOS = ['cold', 'seeded', 'noop', 'edit-desktop', 'edit-core']
const EDITS = {
  'edit-desktop': 'crates/memry-desktop-kernel/src/vault/mod.rs',
  'edit-core': 'crates/memry-core/src/lib.rs'
}

export const RUN_COLUMNS = (
  'started_at command scenario sha status exit_code jobs wall_s total_cpu_s rustc_cpu_s ' +
  'units_workspace units_third_party peak_rss_mb peak_rss_unit load1_start load1_end'
).split(' ')

/** Process classes of the sampler, matched on the executable's name; the rest is `other`. */
export const CLASSES = [
  ['rustc', /^(rustc|rustdoc|clippy-driver)$/],
  [
    'link_cc',
    /^(ld|ld64|ld-prime|lld|ld\.lld|ld64\.lld|cc|c\+\+|clang|clang\+\+|clang-\d+|gcc|g\+\+|cc1|cc1plus|as|ar|ranlib|libtool)$/
  ],
  // Build scripts are cargo's work: it runs them between rustc calls.
  ['cargo', /^(cargo|cargo-.+|build-script-.+|build_script_.+)$/],
  ['tsgolint', /^tsgolint$/],
  ['node', /^node$/],
  ['xcode_swift', /^(xcodebuild|xcrun|XCBBuildService|SWBBuildService|swift.*|ibtool|actool)$/],
  ['pi', /^pi$/]
]
const CLASS_NAMES = [...CLASSES.map(([name]) => name), 'other']

export const SAMPLE_COLUMNS = [
  ...'at load1 load5 load15 mem_free_pct swap_used_mb swap_total_mb target_worktrees'.split(' '),
  ...CLASS_NAMES.flatMap((c) => [`${c}_cpu_pct`, `${c}_rss_mb`])
]

const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')
const fixed = (n, digits) => (n === null || n === undefined ? '' : n.toFixed(digits))
const cell = (value) => String(value ?? '').replace(/[\t\r\n]+/g, ' ')

/** Appends one row, writing the header to a new file. A file with another header is refused. */
export function appendRow(file, columns, row) {
  const header = columns.join('\t')
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true })
    // A hard link publishes a complete header without replacing a competing writer's file.
    const temp = mkdtempSync(join(dirname(file), '.header-'))
    try {
      const source = join(temp, 'header')
      writeFileSync(source, header + '\n')
      try {
        linkSync(source, file)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
    } finally {
      rmSync(temp, { recursive: true })
    }
  }
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(header.length + 1)
    readSync(fd, buffer, 0, buffer.length, 0)
    if (buffer.toString('utf8') !== header + '\n') {
      throw new Error(`${file} has another header than this version writes; use a new --out`)
    }
  } finally {
    closeSync(fd)
  }
  const line = columns.map((c) => cell(row[c])).join('\t')
  appendFileSync(file, line + '\n')
  return line
}

export function seedProfiles(command) {
  const profile = /(?:^|\s)--release(?:\s|$)/.test(command) ? 'release' : 'debug'
  return command === COMMANDS.xcframework || command.includes('build-xcframework.sh')
    ? [`aarch64-apple-ios-sim/${profile}`, profile]
    : [profile]
}

export function resolveCommands(name) {
  if (name === 'all') return Object.values(COMMANDS)
  if (COMMANDS[name]) return [COMMANDS[name]]
  if (/\s/.test(name)) return [name]
  throw new UsageError(
    `unknown command ${name}: an id from \`list\`, all, or a quoted command line`
  )
}

function readRecords(file, expected) {
  const lines = readFileSync(file, 'utf8').split('\n')
  if (lines.pop() !== '' || lines.length !== expected) throw new Error(`incomplete rusage: ${file}`)
  return lines.map((line) => {
    const r = JSON.parse(line)
    if (
      ![r.user, r.system].every((n) => Number.isFinite(n) && n >= 0) ||
      !Number.isSafeInteger(r.maxRssBytes) ||
      r.maxRssBytes < 0 ||
      typeof r.cargoUnit !== 'boolean' ||
      typeof r.test !== 'boolean' ||
      typeof r.program !== 'string' ||
      ![r.package, r.crate, r.manifestDir].every(
        (value) => value === null || typeof value === 'string'
      ) ||
      !Number.isSafeInteger(r.exit) ||
      (r.cargoUnit && (!r.crate || !r.manifestDir))
    ) {
      throw new Error(`invalid rusage: ${file}`)
    }
    return r
  })
}

const unitName = (r) => `${r.package ?? r.program}:${r.crate ?? '-'}${r.test ? ' (test)' : ''}`

/**
 * CPU-seconds (every call, probes included), units and the largest rustc from the wrapper's records.
 * A unit is a compile cargo asked for. Workspace = the package lives in the worktree (path
 * dependencies such as crates/patches included); third-party = registry and git packages.
 */
export function summarizeRustc(records, roots) {
  const units = records.filter((r) => r.cargoUnit)
  const inside = (dir) => roots.some((root) => dir === root || dir?.startsWith(root + sep))
  const workspace = units.filter((r) => inside(r.manifestDir)).length
  const peak = records.reduce((a, b) => (!a || b.maxRssBytes > a.maxRssBytes ? b : a), null)
  return {
    cpu: records.reduce((sum, r) => sum + r.user + r.system, 0),
    workspace,
    thirdParty: units.length - workspace,
    peakRssMb: peak ? peak.maxRssBytes / 2 ** 20 : null,
    peakUnit: peak ? unitName(peak) : ''
  }
}

// Keep the original inode, including its timestamps. Link only into a vacant path.
function applyEdit(file) {
  if (!lstatSync(file).isFile() || realpathSync(file) !== file)
    throw new Error(`unsafe edit: ${file}`)
  const original = readFileSync(file)
  const newline = original.at(-1) === 0x0a ? '' : '\n'
  const edited = Buffer.concat([original, Buffer.from(`${newline}const _: u64 = ${Date.now()};\n`)])
  const temp = mkdtempSync(join(dirname(file), '.timing-'))
  const saved = join(temp, 'original')
  const staged = join(temp, 'edited')
  writeFileSync(staged, edited)
  renameSync(file, saved)
  try {
    if (!readFileSync(saved).equals(original)) throw new Error(`source changed: ${file}`)
    linkSync(staged, file)
  } catch (error) {
    linkSync(saved, file)
    throw error
  }
  return () => {
    const current = join(temp, 'current')
    renameSync(file, current)
    if (!lstatSync(current).isFile() || !readFileSync(current).equals(edited)) {
      linkSync(current, file)
      throw new Error(`source changed: ${file}; original preserved in ${saved}`)
    }
    linkSync(saved, file)
    rmSync(temp, { recursive: true })
  }
}

const git = (args, timeout = PROBE_TIMEOUT_MS) =>
  execFileSync('git', args, { encoding: 'utf8', timeout }).trim()

function headSha(worktree) {
  const sha = git(['-C', worktree, 'rev-parse', '--short=10', 'HEAD'])
  const dirty = git(['-C', worktree, 'status', '--porcelain', '--untracked-files=no'])
  return dirty ? `${sha}+dirty` : sha
}

let interrupted = false
let preserve = false
let activeGroup

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    preserve = true
    throw error
  }
}

function cancel() {
  interrupted = true
  activeGroup?.()
}

// Wait for the entire group, even if the leader exits before its children.
async function runGroup(argv, { cwd, env, timeoutMs, capture = false }) {
  if (interrupted) return { code: 130, output: '' }
  const child = spawn(argv[0], argv.slice(1), {
    cwd,
    env,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 2, 2],
    detached: true
  })
  let output = ''
  const streamsClosed = capture
    ? Promise.all(
        [child.stdout, child.stderr].map((stream) => {
          stream.on('data', (chunk) => {
            const text = chunk.toString('utf8')
            output += text
            process.stderr.write(text)
          })
          return new Promise((done) => stream.once('close', done))
        })
      )
    : undefined
  const pid = child.pid
  let timedOut = false
  let escalation
  let abandon
  let fail
  const stop = () => {
    if (!pid || escalation || !signalGroup(pid, 'SIGTERM')) return
    escalation = setTimeout(() => {
      signalGroup(pid, 'SIGKILL')
      abandon = setTimeout(() => {
        preserve = true
        child.unref()
        fail(new Error(`cannot confirm exit of group ${pid}; preserving artifacts`))
      }, KILL_GRACE_MS)
    }, KILL_GRACE_MS)
  }
  activeGroup = stop
  const timer = setTimeout(() => {
    timedOut = true
    console.error(`local-build-timing: timeout: ${argv[0]}`)
    stop()
  }, timeoutMs)
  try {
    let code = await new Promise((done, reject) => {
      fail = reject
      child.once('error', reject)
      child.once('exit', (status, signal) => done(status ?? 128 + constants.signals[signal]))
    })
    if (signalGroup(pid, 0)) {
      console.error(`local-build-timing: stopping remaining processes in group ${pid}`)
      stop()
      code ||= 1
      const deadline = performance.now() + KILL_GRACE_MS * 2
      while (signalGroup(pid, 0)) {
        if (performance.now() >= deadline) {
          preserve = true
          throw new Error(`cannot confirm group ${pid} stopped; preserving artifacts in ${cwd}`)
        }
        await delay(50)
      }
    }
    if (streamsClosed) await streamsClosed
    return { code, timedOut, output }
  } finally {
    clearTimeout(timer)
    clearTimeout(escalation)
    clearTimeout(abandon)
    activeGroup = undefined
  }
}

async function seedWorktree({ command, worktree, timeoutMs, identity }) {
  const cowScript = process.env.MEMRY_COW_SCRIPT || DEFAULT_COW_SCRIPT
  if (!existsSync(cowScript)) {
    console.error(`local-build-timing: seed helper not found at ${cowScript}`)
    return false
  }
  const target = join(worktree, 'crates', 'target')
  const cleanupPartial = () => {
    if (!identity || preserve) return
    verifyOwner(worktree, identity)
    if (
      existsSync(target) &&
      !lstatSync(target).isSymbolicLink() &&
      realpathSync(target) === target
    ) {
      rmSync(target, { recursive: true })
    }
  }
  for (const profile of seedProfiles(command)) {
    let result
    try {
      result = await runGroup(['python3', cowScript, 'rust', profile], {
        cwd: worktree,
        env: process.env,
        timeoutMs,
        capture: true
      })
    } catch (error) {
      if (preserve) throw error
      console.error(`local-build-timing: seed helper failed for ${profile}: ${error.message}`)
      cleanupPartial()
      return false
    }
    if (preserve) throw new Error(`preserving artifacts after seeding ${profile}`)
    if (interrupted) return false
    const profileDir = join(target, ...profile.split('/'))
    if (
      result.code !== 0 ||
      result.timedOut ||
      SEED_UNAVAILABLE_RE.test(result.output) ||
      !existsSync(target) ||
      !existsSync(profileDir)
    ) {
      console.error(`local-build-timing: seed unavailable for ${profile}`)
      cleanupPartial()
      return false
    }
  }
  return true
}

async function measure({ command, scenario, worktree, timeoutMs, identity }) {
  const row = {
    started_at: iso(new Date()),
    command,
    scenario,
    sha: headSha(worktree),
    jobs: process.env.CARGO_BUILD_JOBS ?? 'default'
  }
  if (scenario === 'seeded') {
    const seeded = await seedWorktree({ command, worktree, timeoutMs, identity })
    if (interrupted) return { ...row, status: 'interrupted', exit_code: 130 }
    if (!seeded) return { ...row, status: 'unavailable' }
  }
  const logs = mkdtempSync(join(tmpdir(), 'local-build-timing-'))
  const rustcLog = join(logs, 'rustc.jsonl')
  const outerLog = join(logs, 'outer.jsonl')
  const calls = join(logs, 'calls')
  writeFileSync(calls, '')
  writeFileSync(rustcLog, '')
  let revert
  try {
    if (EDITS[scenario]) {
      preserve = true
      revert = applyEdit(join(worktree, EDITS[scenario]))
      preserve = false
    }
    const load1Start = loadavg()[0]
    const start = performance.now()
    const { code, timedOut } = await runGroup([WRAPPER, ...command.split(/\s+/)], {
      cwd: join(worktree, command.startsWith('cargo ') ? 'crates' : '.'),
      env: {
        ...process.env,
        RUSTC_WRAPPER: WRAPPER,
        LOCAL_BUILD_TIMING_LOG: rustcLog,
        LOCAL_BUILD_TIMING_CALLS: calls,
        LOCAL_BUILD_TIMING_OUTER_LOG: outerLog
      },
      timeoutMs
    })
    const wall = (performance.now() - start) / 1000
    const load1End = loadavg()[0]
    const status = interrupted ? 'interrupted' : timedOut ? 'timeout' : code === 0 ? 'ok' : 'failed'
    let rustc, outer
    try {
      const records = readRecords(rustcLog, readFileSync(calls).length)
      rustc = summarizeRustc(records, [worktree, realpathSync(worktree)])
      outer = readRecords(outerLog, 1)[0]
      if (outer.exit !== code) throw new Error('rusage exit mismatch')
    } catch (error) {
      console.error(`local-build-timing: ${command} ${scenario}: ${error.message}`)
      return { ...row, status: status === 'ok' ? 'invalid' : status, exit_code: code }
    }
    return {
      ...row,
      status,
      exit_code: code,
      wall_s: fixed(wall, 1),
      total_cpu_s: fixed(outer.user + outer.system, 1),
      rustc_cpu_s: fixed(rustc.cpu, 1),
      units_workspace: rustc.workspace,
      units_third_party: rustc.thirdParty,
      peak_rss_mb: fixed(rustc.peakRssMb, 0),
      peak_rss_unit: rustc.peakUnit,
      load1_start: fixed(load1Start, 2),
      load1_end: fixed(load1End, 2)
    }
  } finally {
    if (!preserve) {
      if (revert) {
        preserve = true
        revert()
        preserve = false
      }
      rmSync(logs, { recursive: true })
    }
  }
}

function verifyOwner(path, identity) {
  const current = lstatSync(path, { bigint: true })
  if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino) {
    throw new Error(`scratch directory replaced: ${path}`)
  }
}

/** Every scenario of every command, in order, in one worktree. Returns the exit status. */
async function runPlan(opts) {
  // Either would change what is measured: another wrapper, or a target dir that is not crates/target.
  for (const name of ['RUSTC_WRAPPER', 'CARGO_TARGET_DIR']) {
    if (process.env[name]) throw new Error(`${name} is set; unset it to measure the default build`)
  }
  const commands = resolveCommands(opts.command)
  // Beside the other worktrees of the main checkout, where the epic's build gate counts targets.
  const checkout = dirname(
    git(['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  )
  const path = resolve(
    opts.worktree ?? join(checkout, '.worktrees', `local-build-timing-${Date.now()}`)
  )
  const out = opts.out ?? join(STATE, 'runs.tsv')
  const lock = path + '.timing-lock'
  mkdirSync(dirname(path), { recursive: true })
  mkdirSync(lock)
  let identity
  let registered = false
  let worktree = path
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  try {
    if (!existsSync(path)) {
      mkdirSync(path, { mode: 0o700 })
      identity = lstatSync(path, { bigint: true })
      worktree = realpathSync(path)
      const add = await runGroup(
        ['git', '-C', REPO, 'worktree', 'add', '-q', '--detach', worktree, opts.rev],
        { timeoutMs: WORKTREE_TIMEOUT_MS }
      )
      verifyOwner(worktree, identity)
      registered = add.code === 0 && !add.timedOut
      if (interrupted) return 130
      if (!registered) throw new Error(`checkout failed: ${worktree}`)
      if (commands.some((c) => c.startsWith('pnpm '))) {
        const install = await runGroup(
          ['pnpm', 'install', '--frozen-lockfile', '--prefer-offline'],
          { cwd: worktree, timeoutMs: INSTALL_TIMEOUT_MS }
        )
        if (interrupted) return 130
        if (install.code || install.timedOut) throw new Error(`install failed: ${worktree}`)
      }
    } else if (opts.scenarios.some((s) => EDITS[s])) {
      throw new Error('edit scenarios require an owned scratch worktree')
    }
    console.log(RUN_COLUMNS.join('\t'))
    for (const command of commands) {
      for (const scenario of opts.scenarios) {
        if (interrupted) return 130
        if (identity) verifyOwner(worktree, identity)
        const target = join(worktree, 'crates', 'target')
        const targetBackup = join(lock, 'target-backup')
        let savedTarget = false
        if ((scenario === 'cold' || scenario === 'seeded') && existsSync(target)) {
          if (!identity)
            throw new Error(`${scenario} needs no ${target}; this worktree is not a scratch one`)
          if (realpathSync(target) !== target) throw new Error(`unsafe target: ${target}`)
          if (scenario === 'seeded') {
            renameSync(target, targetBackup)
            savedTarget = true
          } else {
            rmSync(target, { recursive: true })
          }
        }
        if ((scenario === 'noop' || EDITS[scenario]) && !existsSync(target)) {
          throw new Error(`${scenario} needs a built ${target}: run cold first`)
        }
        let row
        try {
          row = await measure({
            command,
            scenario,
            worktree,
            timeoutMs: opts.timeoutMs,
            identity
          })
        } finally {
          if (savedTarget && existsSync(targetBackup) && !preserve) {
            verifyOwner(worktree, identity)
            if (row?.status === 'unavailable' && !existsSync(target)) {
              renameSync(targetBackup, target)
            } else {
              rmSync(targetBackup, { recursive: true })
            }
          }
        }
        console.log(appendRow(out, RUN_COLUMNS, row))
        if (interrupted) return 130
        if (!['ok', 'unavailable'].includes(row.status)) return 1
      }
    }
    console.error(`local-build-timing: rows appended to ${out}`)
    return 0
  } finally {
    try {
      if (identity && !preserve && existsSync(worktree)) {
        verifyOwner(worktree, identity)
        if (registered) {
          git(['-C', REPO, 'worktree', 'remove', worktree], WORKTREE_TIMEOUT_MS)
        } else {
          // A failed add is never authority to remove a nonempty directory.
          try {
            rmdirSync(worktree)
          } catch (error) {
            console.error(`local-build-timing: ${error.message}`)
            preserve = true
          }
        }
      }
      if (preserve)
        console.error(`local-build-timing: preserving ${worktree} and ${lock} for inspection`)
      else rmdirSync(lock)
    } finally {
      process.off('SIGINT', cancel)
      process.off('SIGTERM', cancel)
    }
  }
}

export function classify(comm) {
  // ps shows a process that is exiting in parentheses: `(clang)`.
  const name = basename(comm).replace(/^\((.+)\)$/, '$1')
  return CLASSES.find(([, re]) => re.test(name))?.[0] ?? 'other'
}

/** `ps -A -o pid=,pcpu=,rss=,comm=`: comm is last because a name may hold spaces. */
export function parsePs(text) {
  return [...text.matchAll(/^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/gm)].map((m) => ({
    pid: Number(m[1]),
    cpu: Number(m[2]),
    rssKb: Number(m[3]),
    name: m[4].trim()
  }))
}

/** `sysctl -n vm.swapusage`: "total = 6144.00M  used = 5646.94M  free = 497.06M  (encrypted)". */
export function parseSwapMb(text, field) {
  const m = (field === 'total' ? /total = ([\d.]+)([KMG])/ : /used = ([\d.]+)([KMG])/).exec(text)
  return m ? Number(m[1]) * { K: 1 / 1024, M: 1, G: 1024 }[m[2]] : null
}

/** `memory_pressure -Q`: "System-wide memory free percentage: 41%". */
export function parseMemFreePct(text) {
  const m = /free percentage: (\d+)%/.exec(text)
  return m ? Number(m[1]) : null
}

export const worktreePaths = (porcelain) =>
  [...porcelain.matchAll(/^worktree (.+)$/gm)].map((m) => m[1])

/** One sampler row. A probe that failed is null and leaves its columns empty. */
export function sampleRow({
  at,
  load,
  processes,
  memFreePct,
  swapUsedMb,
  swapTotalMb,
  targetWorktrees
}) {
  const row = {
    at: iso(at),
    load1: fixed(load[0], 2),
    load5: fixed(load[1], 2),
    load15: fixed(load[2], 2),
    mem_free_pct: memFreePct,
    swap_used_mb: fixed(swapUsedMb, 0),
    swap_total_mb: fixed(swapTotalMb, 0),
    target_worktrees: targetWorktrees
  }
  if (!processes) return row
  const sums = Object.fromEntries(CLASS_NAMES.map((c) => [c, { cpu: 0, rssKb: 0 }]))
  for (const p of processes) {
    const sum = sums[classify(p.name)]
    sum.cpu += p.cpu
    sum.rssKb += p.rssKb
  }
  for (const [c, sum] of Object.entries(sums)) {
    row[`${c}_cpu_pct`] = fixed(sum.cpu, 1)
    row[`${c}_rss_mb`] = fixed(sum.rssKb / 1024, 0)
  }
  return row
}

function probe(file, args) {
  try {
    return execFileSync(file, args, { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS })
  } catch (error) {
    console.error(`local-build-timing: ${file} failed, its columns stay empty: ${error.message}`)
    return null
  }
}

function sampleOnce({ repo, out }) {
  const ps = probe('/bin/ps', ['-A', '-o', 'pid=,pcpu=,rss=,comm='])
  const swap = probe('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])
  const memory = probe('/usr/bin/memory_pressure', ['-Q'])
  const worktrees = probe('git', ['-C', repo, 'worktree', 'list', '--porcelain'])
  return appendRow(
    out,
    SAMPLE_COLUMNS,
    sampleRow({
      at: new Date(),
      load: loadavg(),
      processes: ps && parsePs(ps),
      memFreePct: memory && parseMemFreePct(memory),
      swapUsedMb: swap && parseSwapMb(swap, 'used'),
      swapTotalMb: swap && parseSwapMb(swap, 'total'),
      targetWorktrees:
        worktrees &&
        worktreePaths(worktrees).filter((p) => existsSync(join(p, 'crates', 'target'))).length
    })
  )
}

async function sample(opts) {
  const out = opts.out ?? join(STATE, 'samples-v2.tsv')
  for (;;) {
    console.log(sampleOnce({ repo: opts.repo, out }))
    if (!opts.every) return
    await new Promise((wake) => setTimeout(wake, opts.every * 1000))
  }
}

const USAGE = `usage:
  node scripts/local-build-timing.mjs run <command> [options]
      <command>           an id from \`list\`, all, or a quoted command line
      --scenarios <list>  comma-separated, of ${SCENARIOS.join(', ')} (default cold,noop)
      --worktree <dir>    edit scenarios require a new path; created as a scratch
                          worktree at --rev and removed afterwards (default: a new scratch one)
      --rev <rev>         the scratch worktree's commit (default HEAD)
      --out <tsv>         rows go here (default ${join(STATE, 'runs.tsv')})
      --timeout <min>     per scenario (default ${DEFAULT_TIMEOUT_MINUTES})
  node scripts/local-build-timing.mjs sample --repo <checkout> [--out <tsv>] [--every <seconds>]
      one row of machine load (default ${join(STATE, 'samples-v2.tsv')}); --every repeats it
  node scripts/local-build-timing.mjs list`

export function parseArgs(argv) {
  const [mode, ...rest] = argv
  const opts = { mode, scenarios: ['cold', 'noop'], rev: 'HEAD' }
  opts.timeoutMs = DEFAULT_TIMEOUT_MINUTES * 60_000
  const positional = []
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]
    const value = () => {
      if (rest[i + 1] === undefined) throw new UsageError(`${flag} needs a value`)
      return rest[++i]
    }
    const number = () => {
      const n = Number(value())
      if (!(n > 0)) throw new UsageError(`${flag} needs a positive number`)
      return n
    }
    if (flag === '--scenarios') opts.scenarios = value().split(',')
    else if (flag === '--worktree') opts.worktree = value()
    else if (flag === '--rev') opts.rev = value()
    else if (flag === '--out') opts.out = resolve(value())
    else if (flag === '--timeout') opts.timeoutMs = number() * 60_000
    else if (flag === '--repo') opts.repo = value()
    else if (flag === '--every') opts.every = number()
    else if (flag === '--help') opts.help = true
    else if (flag.startsWith('--')) throw new UsageError(`unknown option ${flag}`)
    else positional.push(flag)
  }
  if (mode === '--help' || opts.help) return { help: true }
  const unknown = opts.scenarios.filter((s) => !SCENARIOS.includes(s))
  if (unknown.length) throw new UsageError(`unknown scenario ${unknown.join(', ')}`)
  if (mode === 'run' && positional.length === 1) return { ...opts, command: positional[0] }
  if (mode === 'sample' && positional.length === 0 && opts.repo) return opts
  if (mode === 'list' && positional.length === 0) return opts
  throw new UsageError(mode ? `bad arguments for ${mode}` : 'no mode')
}

async function main() {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.help) return console.log(USAGE)
    if (opts.mode === 'list') {
      return console.log(
        Object.entries(COMMANDS)
          .map(([id, c]) => `${id}\t${c}`)
          .join('\n')
      )
    }
    if (opts.mode === 'sample') return await sample(opts)
    process.exitCode = await runPlan(opts)
  } catch (error) {
    const usage = error instanceof UsageError
    console.error(`local-build-timing: ${error.message}${usage ? `\n${USAGE}` : ''}`)
    process.exit(usage ? 2 : 1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
