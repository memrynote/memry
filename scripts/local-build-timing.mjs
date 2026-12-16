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
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { constants, homedir, loadavg, tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(SCRIPTS, '..')
const WRAPPER = join(SCRIPTS, 'local-build-timing-rusage.py')
const STATE = join(homedir(), '.local', 'state', 'memry-build-timing')
// A cold clippy of the workspace on a loaded machine takes most of an hour; four is a hang.
const DEFAULT_TIMEOUT_MINUTES = 240
// After the timeout's SIGTERM, the process group gets this long before SIGKILL.
const KILL_GRACE_MS = 30_000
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

// `seeded` (a target restored by the seed step) is reported unavailable until unit 5 of #7762.
export const SCENARIOS = ['cold', 'seeded', 'noop', 'edit-desktop', 'edit-core']
const EDITS = {
  'edit-desktop': 'crates/memry-desktop/src/vault/mod.rs',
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
  ...'at load1 load5 load15 mem_free_pct swap_used_mb target_worktrees'.split(' '),
  ...CLASS_NAMES.flatMap((c) => [`${c}_cpu_pct`, `${c}_rss_mb`])
]

const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')
const fixed = (n, digits) => (n === null || n === undefined ? '' : n.toFixed(digits))
const cell = (value) => String(value ?? '').replace(/[\t\r\n]+/g, ' ')

/** Appends one row, writing the header to a new file. A file with another header is refused. */
export function appendRow(file, columns, row) {
  const header = columns.join('\t')
  const fresh = !existsSync(file) || statSync(file).size === 0
  if (fresh) mkdirSync(dirname(file), { recursive: true })
  else {
    const fd = openSync(file, 'r')
    const buffer = Buffer.alloc(header.length + 1)
    readSync(fd, buffer, 0, buffer.length, 0)
    closeSync(fd)
    if (buffer.toString('utf8') !== `${header}\n`) {
      throw new Error(`${file} has another header than this version writes; use a new --out`)
    }
  }
  const line = columns.map((c) => cell(row[c])).join('\t')
  appendFileSync(file, `${fresh ? `${header}\n` : ''}${line}\n`)
  return line
}

export function resolveCommands(name) {
  if (name === 'all') return Object.values(COMMANDS)
  if (COMMANDS[name]) return [COMMANDS[name]]
  if (/\s/.test(name)) return [name]
  throw new UsageError(
    `unknown command ${name}: an id from \`list\`, all, or a quoted command line`
  )
}

function readRecords(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        console.error(`local-build-timing: skipping an unreadable rusage line in ${file}: ${line}`)
        return []
      }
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

/** Appends a line of code (not a comment: rustc must see a change) and returns the revert. */
export function applyEdit(file) {
  const original = readFileSync(file)
  const { atimeMs, mtimeNs } = statSync(file, { bigint: true })
  // A millisecond early: utimes takes float seconds, which can round a later time back in.
  const mtime = Number(mtimeNs / 1_000_000n - 1n) / 1000
  const newline = original.at(-1) === 0x0a ? '' : '\n'
  writeFileSync(
    file,
    Buffer.concat([original, Buffer.from(`${newline}const _: u64 = ${Date.now()};\n`)])
  )
  // The old mtime (never later) comes back with the old bytes, so the next
  // scenario starts from a tree cargo considers built; the outputs differ from the source only by the unused anonymous const.
  return () => {
    writeFileSync(file, original)
    utimesSync(file, Number(atimeMs) / 1000, mtime)
  }
}

const git = (args, timeout = PROBE_TIMEOUT_MS) =>
  execFileSync('git', args, { encoding: 'utf8', timeout }).trim()

function headSha(worktree) {
  const sha = git(['-C', worktree, 'rev-parse', '--short=10', 'HEAD'])
  const dirty = git(['-C', worktree, 'status', '--porcelain', '--untracked-files=no'])
  return dirty ? `${sha}+dirty` : sha
}

let interrupted = null

/** Runs argv in its own process group, so a timeout or Ctrl-C stops cargo and every rustc. */
function runGroup(argv, { cwd, env, timeoutMs }) {
  return new Promise((done) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env,
      stdio: ['ignore', 2, 2],
      detached: true
    })
    let timedOut = false
    const kill = (signal) => {
      // No pid: spawn failed, and the 'error' handler reports it.
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, signal)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    const onSignal = (signal) => {
      interrupted = signal
      kill(signal)
    }
    const timer = setTimeout(() => {
      timedOut = true
      console.error(
        `local-build-timing: ${argv.join(' ')} passed ${timeoutMs / 60_000} min; stopping`
      )
      kill('SIGTERM')
      setTimeout(() => kill('SIGKILL'), KILL_GRACE_MS).unref()
    }, timeoutMs)
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
    const finish = (code) => {
      clearTimeout(timer)
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
      done({ code, timedOut })
    }
    child.on('error', (error) => {
      console.error(`local-build-timing: ${argv[0]}: ${error.message}`)
      finish(127)
    })
    child.on('exit', (code, signal) => finish(code ?? 128 + constants.signals[signal]))
  })
}

async function measure({ command, scenario, worktree, timeoutMs }) {
  const row = {
    started_at: iso(new Date()),
    command,
    scenario,
    sha: headSha(worktree),
    jobs: process.env.CARGO_BUILD_JOBS ?? 'default'
  }
  if (scenario === 'seeded') return { ...row, status: 'unavailable' }
  const logs = mkdtempSync(join(tmpdir(), 'local-build-timing-'))
  const rustcLog = join(logs, 'rustc.jsonl')
  const outerLog = join(logs, 'outer.jsonl')
  const revert = EDITS[scenario] ? applyEdit(join(worktree, EDITS[scenario])) : null
  try {
    const load1Start = loadavg()[0]
    const start = performance.now()
    const { code, timedOut } = await runGroup([WRAPPER, ...command.split(/\s+/)], {
      cwd: join(worktree, command.startsWith('cargo ') ? 'crates' : '.'),
      env: {
        ...process.env,
        RUSTC_WRAPPER: WRAPPER,
        LOCAL_BUILD_TIMING_LOG: rustcLog,
        LOCAL_BUILD_TIMING_OUTER_LOG: outerLog
      },
      timeoutMs
    })
    const wall = (performance.now() - start) / 1000
    const load1End = loadavg()[0]
    const rustc = summarizeRustc(readRecords(rustcLog), [worktree, realpathSync(worktree)])
    const outer = readRecords(outerLog)[0]
    const status = interrupted ? 'interrupted' : timedOut ? 'timeout' : code === 0 ? 'ok' : 'failed'
    return {
      ...row,
      status,
      exit_code: code,
      wall_s: fixed(wall, 1),
      total_cpu_s: fixed(outer && outer.user + outer.system, 1),
      rustc_cpu_s: fixed(rustc.cpu, 1),
      units_workspace: rustc.workspace,
      units_third_party: rustc.thirdParty,
      peak_rss_mb: fixed(rustc.peakRssMb, 0),
      peak_rss_unit: rustc.peakUnit,
      load1_start: fixed(load1Start, 2),
      load1_end: fixed(load1End, 2)
    }
  } finally {
    revert?.()
    rmSync(logs, { recursive: true, force: true })
  }
}

/** The scratch worktree and its target go; a checkout cut short is not registered, so it goes by rm. */
function removeScratch(worktree) {
  try {
    git(['-C', REPO, 'worktree', 'remove', '--force', worktree], WORKTREE_TIMEOUT_MS)
  } catch (error) {
    console.error(
      `local-build-timing: git worktree remove ${worktree}: ${error.message}; deleting it`
    )
    rmSync(worktree, { recursive: true, force: true })
    git(['-C', REPO, 'worktree', 'prune'])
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
  const worktree = resolve(
    opts.worktree ?? join(checkout, '.worktrees', `local-build-timing-${Date.now()}`)
  )
  const scratch = !existsSync(worktree)
  const out = opts.out ?? join(STATE, 'runs.tsv')
  let failed = false
  try {
    if (scratch) {
      console.error(`local-build-timing: creating scratch worktree ${worktree} at ${opts.rev}`)
      git(
        ['-C', REPO, 'worktree', 'add', '-q', '--detach', worktree, opts.rev],
        WORKTREE_TIMEOUT_MS
      )
    }
    if (scratch && commands.some((c) => c.startsWith('pnpm '))) {
      execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
        cwd: worktree,
        stdio: ['ignore', 2, 2],
        timeout: INSTALL_TIMEOUT_MS
      })
    }
    console.log(RUN_COLUMNS.join('\t'))
    for (const command of commands) {
      for (const scenario of opts.scenarios) {
        const target = join(worktree, 'crates', 'target')
        if (scenario === 'cold' && existsSync(target)) {
          if (!scratch)
            throw new Error(`cold needs no ${target}; this worktree is not a scratch one`)
          rmSync(target, { recursive: true, force: true })
        }
        if ((scenario === 'noop' || EDITS[scenario]) && !existsSync(target)) {
          throw new Error(`${scenario} needs a built ${target}: run cold first`)
        }
        const row = await measure({ command, scenario, worktree, timeoutMs: opts.timeoutMs })
        console.log(appendRow(out, RUN_COLUMNS, row))
        failed ||= !['ok', 'unavailable'].includes(row.status)
        if (interrupted) return 130
      }
    }
  } finally {
    if (scratch) removeScratch(worktree)
  }
  console.error(`local-build-timing: rows appended to ${out}`)
  return failed ? 1 : 0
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
export function parseSwapUsedMb(text) {
  const m = /used = ([\d.]+)([KMG])/.exec(text)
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
export function sampleRow({ at, load, processes, memFreePct, swapUsedMb, targetWorktrees }) {
  const row = {
    at: iso(at),
    load1: fixed(load[0], 2),
    load5: fixed(load[1], 2),
    load15: fixed(load[2], 2),
    mem_free_pct: memFreePct,
    swap_used_mb: fixed(swapUsedMb, 0),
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
      swapUsedMb: swap && parseSwapUsedMb(swap),
      targetWorktrees:
        worktrees &&
        worktreePaths(worktrees).filter((p) => existsSync(join(p, 'crates', 'target'))).length
    })
  )
}

async function sample(opts) {
  const out = opts.out ?? join(STATE, 'samples.tsv')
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
      --worktree <dir>    measure there; a dir that does not exist is created as a scratch
                          worktree at --rev and removed afterwards (default: a new scratch one)
      --rev <rev>         the scratch worktree's commit (default HEAD)
      --out <tsv>         rows go here (default ${join(STATE, 'runs.tsv')})
      --timeout <min>     per scenario (default ${DEFAULT_TIMEOUT_MINUTES})
  node scripts/local-build-timing.mjs sample --repo <checkout> [--out <tsv>] [--every <seconds>]
      one row of machine load (default ${join(STATE, 'samples.tsv')}); --every repeats it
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
