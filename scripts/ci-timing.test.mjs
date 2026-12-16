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
const rerunJobs = json('jobs-rerun.json')
const chainJobs = json('jobs-latest-finisher-chain.json')
const runs = json('runs.json')
const runNamed = (id) => runs.find((r) => r.id === id)
const RUST_RUN = 49601789737
const CANCELLED_RUST_RUN = 49600904577
const NOOP_RUN = 49599379587
const UNLISTED_RUN = 49635313128
// Attempt 2 of a Rust CI run: `filter=latest` copied six of its jobs from attempt 1.
const RERUN_RUN = 49062517093
// A Rust CI run whose matrix legs finish within two seconds of each other's children.
const CHAIN_RUN = 49564032472
const DEFAULT_RUNS = [RUST_RUN, CANCELLED_RUST_RUN, NOOP_RUN, UNLISTED_RUN]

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

  it('reads a restore from a fallback key as partial, on a Windows log with CRLF line ends', () => {
    // Job 152611370171, Rust tests build (windows-2022). The fixture keeps LF because
    // `git diff --check` rejects CR; Windows runners end every line with CRLF.
    const raw = fixture('rust-cache-partial.txt').replaceAll('\n', '\r\n')
    assert.ok(raw.includes('full match: false.\r\n'))
    assert.deepEqual(parseJobLog(raw), { cache: 'partial', crates: 3, sccacheRate: null })
  })

  it('reads a job with a miss and then a hit as mixed, not as the first result', () => {
    // Two real excerpts joined: a job with two rust-cache steps prints both lines in one log.
    const raw = fixture('rust-cache-miss.txt') + fixture('rust-cache-hit.txt')
    assert.equal(parseJobLog(raw).cache, 'mixed')
    const twice = fixture('rust-cache-hit.txt') + fixture('rust-cache-hit.txt')
    assert.equal(parseJobLog(twice).cache, 'hit')
  })

  it('reads the Rust rate of the closing sccache stats, not the "-" printed at server start', () => {
    assert.deepEqual(parseJobLog(fixture('sccache.txt')), {
      cache: 'none',
      crates: 3,
      sccacheRate: 99.61
    })
  })

  it('takes the last numeric Rust rate when stats are printed twice', () => {
    // The closing stats of two real jobs (99.61 then Static checks 91.91) joined: a job that
    // printed numeric stats mid-way and again at the end is read at the end.
    const raw = fixture('sccache.txt') + fixture('sccache-static-checks.txt')
    assert.equal(parseJobLog(raw).sccacheRate, 91.91)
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

  it('links a job only to one that had finished when it was created', () => {
    const chain = criticalPath(summarizeRun(runNamed(CHAIN_RUN), chainJobs).jobs)
    assert.equal(chain.at(-1).name, 'Rust CI gate')
    assert.ok(chain.length > 2)
    for (const [i, parent] of chain.slice(0, -1).entries()) {
      const child = chain[i + 1]
      assert.ok(
        parent.finish <= child.createdAt,
        `${parent.name} finished after ${child.name} was created`
      )
    }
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

describe('a re-run attempt', () => {
  const summary = summarizeRun(runNamed(RERUN_RUN), rerunJobs)

  it('drops jobs copied from the earlier attempt, which started before they were created', () => {
    assert.ok(rerunJobs.some((j) => Date.parse(j.started_at) < Date.parse(j.created_at)))
    assert.ok(summary.jobs.length > 0)
    for (const j of summary.jobs) {
      assert.ok(j.queue >= 0 && j.finish >= 0, `${j.name} has queue ${j.queue}, finish ${j.finish}`)
    }
  })

  it('is classed apart from real runs, however long the rerun leg took', () => {
    assert.ok(summary.wall >= 120)
    assert.equal(classifyRun(summary), 'rerun')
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
  const fakeClient = ({
    pullBases = ['feat/tauri-v2'],
    failJobsFor = null,
    runIds = DEFAULT_RUNS
  } = {}) => {
    const calls = { pulls: [], jobs: [], logs: [] }
    const listed = runs.filter((r) => runIds.includes(r.id))
    return {
      calls,
      runs: async () => ({ runs: listed, total: listed.length }),
      pulls: async (sha) => {
        calls.pulls.push(sha)
        return pullBases
      },
      jobs: async (id) => {
        calls.jobs.push(id)
        if (id === failJobsFor) throw new Error('502')
        const byRun = {
          [RUST_RUN]: rustJobs,
          [NOOP_RUN]: noopJobs,
          [RERUN_RUN]: rerunJobs,
          [CHAIN_RUN]: chainJobs
        }
        return byRun[id] ?? []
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
    logJobs: parseArgs([]).logJobs,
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

  it('times successful build steps once per matching job without logs', async () => {
    const tauri = 'Desktop Tauri CI'
    const swift = 'Generated Swift bindings are current'
    const mac = 'Build e2e (macos-arm64)'
    const win = 'Build debug (windows-x64)'
    const time = (seconds) => new Date(seconds * 1000).toISOString()
    const step = (name, seconds, conclusion = 'success') => ({
      name,
      conclusion,
      started_at: time(20),
      completed_at: time(20 + seconds)
    })
    const job = (name, steps) => ({
      name,
      steps,
      conclusion: 'success',
      created_at: time(0),
      started_at: time(10),
      completed_at: time(1010)
    })
    const jobs = [
      [
        job(mac, [step('Build (debug)', 0, 'skipped'), step('Build (e2e)', 600)]),
        job(win, [step('Build (debug)', 480)]),
        job('Build e2e (linux-x64)'),
        job('E2E model specs (linux-x64)', [step('Build (e2e)', 90)])
      ],
      [job(mac, [step('Build (e2e)', 660)]), job(win, [step('Build (debug)', 10, 'failure')])],
      [job(mac), job(win, [{ ...step('Build (debug)', 10), completed_at: null }])],
      [job(swift, [step('Regenerate bindings', 360), step('Build XCFramework', 420)])],
      [job(swift, [step('Regenerate bindings', 0, 'skipped')])]
    ]
    const listed = [tauri, tauri, tauri, 'Rust CI', 'Rust CI'].map((name, id) => ({
      ...runNamed(RUST_RUN),
      id,
      name
    }))
    const client = {
      runs: async () => ({ runs: listed, total: listed.length }),
      jobs: async (id) => jobs[id]
    }
    const report = await collect(client, { ...opts, withLogs: false })
    assert.deepEqual(workflow(report, tauri).steps, [
      { job: mac, name: 'Build (e2e)', n: 2, run: 630 },
      { job: win, name: 'Build (debug)', n: 1, run: 480 },
      { job: 'Build e2e (linux-x64)', name: 'Build (e2e)', n: 0, run: null }
    ])
    const rust = workflow(report, 'Rust CI')
    assert.equal(rust.jobs[0].run, 1000)
    assert.deepEqual(rust.steps, [
      { job: swift, name: 'Regenerate bindings', n: 1, run: 360 },
      { job: swift, name: 'Build XCFramework', n: 1, run: 420 }
    ])
    assert.match(formatReport(report), /Build e2e \(macos-arm64\) +Build \(e2e\) +2 +10\.5/)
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
    const note = report.notes.find((n) => /2 job logs unavailable/.test(n))
    assert.match(note, /\d{12}: logs expired/) // a job id and the error
    assert.equal(report.notes.filter((n) => /logs unavailable/.test(n)).length, 1)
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
    assert.ok(report.notes.some((n) => new RegExp(`1 runs left out.*${RUST_RUN}: 502`).test(n)))
  })

  it('keeps a re-run out of the medians and does not read its jobs', async () => {
    const client = fakeClient({ runIds: [...DEFAULT_RUNS, RERUN_RUN] })
    const report = await collect(client, opts)
    const rust = workflow(report, 'Rust CI')
    assert.deepEqual(
      { runs: rust.runs, real: rust.real, rerun: rust.rerun, wall: rust.wallMedian },
      { runs: 3, real: 1, rerun: 1, wall: 25 * 60 + 41 }
    )
    assert.ok(!client.calls.jobs.includes(RERUN_RUN))
    assert.match(formatReport(report), /== Rust CI: 3 runs, 1 real, 0 no-op, 1 cancelled, 1 rerun/)
  })

  it('reads the logs of the jobs that run sccache and cargo, Static checks included', () => {
    const { logJobs } = parseArgs([])
    for (const name of [
      'Static checks',
      'IPC bindings',
      'E2E model specs (linux-x64)',
      'Build debug (linux-x64)',
      'Rust tests build (windows-2022)',
      'Rust tests core 1/1 (ubuntu-22.04)',
      'Rust tests desktop 3/8 (ubuntu-22.04)',
      'Rust tests app 1/1 (ubuntu-22.04)'
    ]) {
      assert.match(name, new RegExp(logJobs))
    }
    assert.doesNotMatch('Renderer tests (1/3)', new RegExp(logJobs))
    // The archive partitions build nothing.
    assert.doesNotMatch('Rust tests 2/10 (windows-2022)', new RegExp(logJobs))
  })

  it('warns when the API truncated the window', async () => {
    const client = { ...fakeClient(), runs: async () => ({ runs, total: 1500 }) }
    assert.ok((await collect(client, opts)).notes.some((n) => /1500 runs/.test(n)))
  })

  it('prints the numbers a unit compares before and after', async () => {
    const text = formatReport(await collect(fakeClient(), opts))
    assert.match(text, /== Rust CI: 2 runs, 1 real, 0 no-op, 1 cancelled, 0 rerun, 0 unfinished/)
    assert.match(text, /wall clock: median 25\.7, p90 25\.7/)
    assert.match(
      text,
      /latest-finisher chain \(inferred from timestamps; run 49601789737, 25\.7 min\): CI tier .* -> Rust CI gate/
    )
    assert.match(
      text,
      /cargo job +logs +hit +partial +miss +mixed +none +lost +crates +sccache Rust/
    )
    assert.match(text, /Rust tests build \(ubuntu-22\.04\) +1 +0 +0 +1 +0 +0 +0 +5 +-/)
    assert.match(text, /Rust budget \(ubuntu-22\.04\) +0 +0 +0 +0 +0 +0 +1 +- +-/)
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
