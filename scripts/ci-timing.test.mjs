import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import {
  classifyRun,
  collect,
  criticalPath,
  formatReport,
  parseArgs,
  parseJobLog,
  percentile,
  stripAnsi,
  summarizeRun
} from './ci-timing.mjs'

// Fixtures are real data from PR-event runs into feat/tauri-v2 on 15 Dec: the job lists are the
// fields the script reads, the logs are verbatim lines (ANSI escapes kept) cut from the job logs.
const fixture = (name) =>
  readFileSync(new URL(`./fixtures/ci-timing/${name}`, import.meta.url), 'utf8')
const json = (name) => JSON.parse(fixture(name))
const rustJobs = json('jobs-rust-ci.json')
const noopJobs = json('jobs-noop.json')
const runs = json('runs.json')
const runNamed = (id) => runs.find((r) => r.id === id)
const RUST_RUN = 49601789737
const CANCELLED_RUST_RUN = 49600904577
const NOOP_RUN = 49599379587
const UNLISTED_RUN = 49635313128

describe('parseJobLog', () => {
  it('reads a cache miss and counts Compiling lines through the ANSI escapes', () => {
    const raw = fixture('rust-cache-miss.txt')
    assert.ok(raw.includes('\u001b[92m   Compiling\u001b[0m'))
    assert.deepEqual(parseJobLog(raw), { cache: 'miss', crates: 5, sccacheRate: null })
  })

  it('reads a full-match restore as a hit', () => {
    assert.deepEqual(parseJobLog(fixture('rust-cache-hit.txt')), {
      cache: 'hit',
      crates: 3,
      sccacheRate: null
    })
  })

  it('reads a restore from a fallback key as partial', () => {
    // The real hit line with its flag flipped: no fixture of a fallback restore survived the window.
    const raw = fixture('rust-cache-hit.txt').replace('full match: true', 'full match: false')
    assert.equal(parseJobLog(raw).cache, 'partial')
  })

  it('reads the Rust rate of the closing sccache stats, not the "-" printed at server start', () => {
    assert.deepEqual(parseJobLog(fixture('sccache.txt')), {
      cache: 'none',
      crates: 3,
      sccacheRate: 99.61
    })
  })

  it('has no cache result, crates or rate for a log of a job that never builds', () => {
    assert.deepEqual(parseJobLog('2026-12-15T17:24:13.0000000Z Run actions/checkout@v4\n'), {
      cache: 'none',
      crates: 0,
      sccacheRate: null
    })
  })

  it('strips ANSI sequences', () => {
    assert.equal(stripAnsi('\u001b[1m\u001b[92mok\u001b[0m'), 'ok')
  })
})

describe('summarizeRun', () => {
  const summary = summarizeRun(runNamed(RUST_RUN), rustJobs)
  const job = (name) => summary.jobs.find((j) => j.name === name)

  it('times the run from its first job created to its last job completed', () => {
    // 17:23:55 CI tier created, 17:49:36 Rust CI gate completed.
    assert.equal(summary.wall, 25 * 60 + 41)
  })

  it('leaves skipped matrix legs out', () => {
    assert.ok(rustJobs.some((j) => j.conclusion === 'skipped'))
    assert.equal(summary.jobs.length, rustJobs.filter((j) => j.conclusion !== 'skipped').length)
  })

  it('gives each job its queue, run and finish minute', () => {
    const build = job('Rust tests build (ubuntu-22.04)')
    assert.equal(build.queue, 3) // created 17:24:13, started 17:24:16
    assert.equal(build.run, 15 * 60 + 45) // started 17:24:16, completed 17:40:01
    assert.equal(build.finish, 16 * 60 + 6) // 17:40:01 against the run start 17:23:55
  })

  it('follows the chain of jobs that waited for each other to the latest finisher', () => {
    assert.deepEqual(
      criticalPath(summary.jobs).map((j) => j.name),
      [
        'CI tier',
        'Rust tests build (ubuntu-22.04)',
        'Rust tests 6/6 (ubuntu-22.04)',
        'Rust CI gate'
      ]
    )
  })

  it('stops the chain when nothing finished as a job was created', () => {
    assert.deepEqual(criticalPath([]), [])
  })
})

describe('classifyRun', () => {
  it('keeps a path-filter no-op apart from runs that did real work', () => {
    const noop = summarizeRun(runNamed(NOOP_RUN), noopJobs)
    assert.ok(noop.wall < 120)
    assert.equal(classifyRun(noop), 'noop')
    assert.equal(classifyRun(summarizeRun(runNamed(RUST_RUN), rustJobs)), 'real')
  })

  it('keeps cancelled and unfinished runs out of the real ones', () => {
    assert.equal(classifyRun(summarizeRun(runNamed(CANCELLED_RUST_RUN), rustJobs)), 'cancelled')
    assert.equal(classifyRun({ status: 'in_progress', conclusion: null, wall: 0 }), 'unfinished')
  })
})

describe('percentile', () => {
  it('interpolates between ranks', () => {
    assert.equal(percentile([4, 1, 3, 2], 50), 2.5)
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9.1)
    assert.equal(percentile([7], 90), 7)
    assert.equal(percentile([], 50), null)
  })
})

describe('collect', () => {
  const logByName = {
    'Rust tests build (ubuntu-22.04)': fixture('rust-cache-miss.txt'),
    'Rust lint (ubuntu-22.04)': fixture('rust-cache-hit.txt')
  }
  const idsByName = new Map(rustJobs.map((j) => [j.id, j.name]))
  const fakeClient = ({ pullBases = ['feat/tauri-v2'], failJobsFor = null } = {}) => {
    const calls = { pulls: [], logs: [] }
    return {
      calls,
      runs: async () => ({ runs, total: runs.length }),
      pulls: async (sha) => {
        calls.pulls.push(sha)
        return pullBases
      },
      jobs: async (id) => {
        if (id === failJobsFor) throw new Error('502')
        return { [RUST_RUN]: rustJobs, [NOOP_RUN]: noopJobs }[id] ?? []
      },
      log: async (id) => {
        calls.logs.push(id)
        const log = logByName[idsByName.get(id)]
        if (log === undefined) throw new Error('logs expired')
        return log
      }
    }
  }
  const opts = {
    repo: 'o/r',
    branch: 'feat/tauri-v2',
    since: '2026-12-15T12:00:00Z',
    until: '2026-12-15T20:00:00Z',
    logJobs: '^(Rust (tests build|lint|budget|seams)|Build debug)\\b',
    withLogs: true
  }
  const workflow = (report, name) => report.workflows.find((w) => w.name === name)

  it('reports per workflow, per job and per cargo job from jobs and logs', async () => {
    const report = await collect(fakeClient(), opts)
    const rust = workflow(report, 'Rust CI')
    assert.deepEqual(
      { runs: rust.runs, real: rust.real, cancelled: rust.cancelled, wall: rust.wallMedian },
      { runs: 2, real: 1, cancelled: 1, wall: 25 * 60 + 41 }
    )
    assert.equal(rust.wallP90, 25 * 60 + 41)
    assert.equal(rust.criticalPath.chain.at(-1).name, 'Rust CI gate')
    assert.equal(rust.jobs[0].name, 'Rust CI gate') // latest finisher first
    const cargo = Object.fromEntries(rust.cargo.map((c) => [c.name, c]))
    assert.equal(cargo['Rust tests build (ubuntu-22.04)'].miss, 1)
    assert.equal(cargo['Rust tests build (ubuntu-22.04)'].crates, 5)
    assert.equal(cargo['Rust lint (ubuntu-22.04)'].hit, 1)
    assert.equal(workflow(report, 'Sync Server CI').noop, 1)
    assert.equal(workflow(report, 'Sync Server CI').real, 0)
  })

  it('reads logs only of cargo jobs in runs that did real work', async () => {
    const client = fakeClient()
    await collect(client, opts)
    const read = new Set(client.calls.logs.map((id) => idsByName.get(id)))
    assert.deepEqual(
      [...read].toSorted((a, b) => a.localeCompare(b)),
      [
        'Rust budget (ubuntu-22.04)',
        'Rust lint (ubuntu-22.04)',
        'Rust seams (ubuntu-22.04)',
        'Rust tests build (ubuntu-22.04)'
      ]
    )
    assert.equal((await collect(fakeClient(), { ...opts, withLogs: false })).workflows.length, 3)
  })

  it('says how many logs were unavailable instead of dropping them silently', async () => {
    const report = await collect(fakeClient(), opts)
    assert.ok(report.notes.some((n) => /2 job logs were unavailable/.test(n)))
    const budget = workflow(report, 'Rust CI').cargo.find((c) => c.name.startsWith('Rust budget'))
    assert.deepEqual(
      { logs: budget.logs, unavailable: budget.unavailable },
      { logs: 0, unavailable: 1 }
    )
  })

  it('takes the base branch of a run GitHub listed no PR for from the commit', async () => {
    const included = fakeClient()
    assert.ok(workflow(await collect(included, opts), 'Editor & crypto gates'))
    assert.deepEqual(included.calls.pulls, [runNamed(UNLISTED_RUN).head_sha])
    const excluded = await collect(fakeClient({ pullBases: ['main'] }), opts)
    assert.equal(workflow(excluded, 'Editor & crypto gates'), undefined)
  })

  it('leaves out a run whose jobs cannot be read and says so', async () => {
    const report = await collect(fakeClient({ failJobsFor: RUST_RUN }), opts)
    assert.equal(workflow(report, 'Rust CI').runs, 1)
    assert.ok(report.notes.some((n) => /1 runs left out/.test(n)))
  })

  it('warns when the API truncated the window', async () => {
    const client = { ...fakeClient(), runs: async () => ({ runs, total: 1500 }) }
    assert.ok((await collect(client, opts)).notes.some((n) => /1500 runs/.test(n)))
  })

  it('prints the numbers a unit compares before and after', async () => {
    const text = formatReport(await collect(fakeClient(), opts))
    assert.match(text, /== Rust CI: 2 runs, 1 real, 0 no-op, 1 cancelled/)
    assert.match(text, /wall clock: median 25\.7, p90 25\.7/)
    assert.match(text, /critical path \(run 49601789737, 25\.7 min\): CI tier .* -> Rust CI gate/)
    assert.match(text, /Rust tests build \(ubuntu-22\.04\) +1 +0 +0 +1 +5 +-/)
  })
})

describe('command line', () => {
  const now = Date.parse('2026-12-16T00:00:00Z')

  it('defaults to feat/tauri-v2 over the last 24 hours', () => {
    const opts = parseArgs([], now)
    assert.equal(opts.branch, 'feat/tauri-v2')
    assert.equal(opts.since, '2026-12-15T00:00:00Z')
    assert.equal(opts.until, '2026-12-16T00:00:00Z')
    assert.equal(opts.withLogs, true)
  })

  it('counts a relative --since back from --until', () => {
    const opts = parseArgs(['--until', '2026-12-15T20:00:00Z', '--since', '8h', '--no-logs'], now)
    assert.equal(opts.since, '2026-12-15T12:00:00Z')
    assert.equal(opts.withLogs, false)
  })

  it('rejects what it cannot read', () => {
    assert.throws(() => parseArgs(['--bogus'], now), /unknown option/)
    assert.throws(() => parseArgs(['--since'], now), /needs a value/)
    assert.throws(() => parseArgs(['--since', 'yesterday'], now), /not a time/)
    assert.throws(() => parseArgs(['--since', '2027-01-01T00:00:00Z'], now), /before --until/)
  })

  it('exits 2 with usage on a bad option and 0 on --help', () => {
    const script = new URL('./ci-timing.mjs', import.meta.url).pathname
    const bad = spawnSync(process.execPath, [script, '--bogus'], { encoding: 'utf8' })
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /usage: node scripts\/ci-timing\.mjs/)
    const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' })
    assert.equal(help.status, 0)
  })
})
