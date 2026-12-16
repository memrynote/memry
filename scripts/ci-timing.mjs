#!/usr/bin/env node
// Read-only CI timing report for the PR-event runs that target a branch (epic #7679).
//
//   node scripts/ci-timing.mjs [--branch feat/tauri-v2] [--since 24h|ISO] [--until ISO] [--json]
//
// "Of a branch" means PRs whose base is that branch: the runs API filters by head branch, so the
// base comes from each run's pull_requests, or from commits/<sha>/pulls when GitHub left it empty.
// Runs are timed from their jobs (created_at, started_at, completed_at), never from the run's
// updated_at, which a rerun moves. Only `gh api` GETs are issued.

import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DEFAULT_REPO = 'memrynote/memry'
const DEFAULT_BRANCH = 'feat/tauri-v2'
// Jobs whose logs carry the rust-cache result, the crates compiled or the sccache stats: the Rust CI
// cargo legs (the Linux test legs build their group, #7683), and desktop-tauri-ci.yml's jobs that
// run ./.github/actions/sccache.
const DEFAULT_LOG_JOBS = String.raw`^(Rust (tests (build|core|desktop|app)|lint|budget|seams|harness)|Build debug|Static checks|IPC bindings|E2E model specs)\b`
// A run shorter than this did nothing: a path filter skipped every job.
const NOOP_SECONDS = 120
// A job is created when the one it needs finishes; the two timestamps agree to within a second or two.
const CHAIN_TOLERANCE_SECONDS = 2
const FETCH_CONCURRENCY = 6
// One gh call, paginated runs list included, finishes well inside this or something is stuck.
const GH_TIMEOUT_MS = 180_000

class UsageError extends Error {}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g')

export const stripAnsi = (text) => text.replace(ANSI, '')

export function percentile(values, p) {
  if (values.length === 0) return null
  const sorted = values.toSorted((a, b) => a - b)
  const at = (p / 100) * (sorted.length - 1)
  const lo = Math.floor(at)
  const hi = Math.ceil(at)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo)
}

const median = (values) => percentile(values, 50)

/**
 * Cache result, crates compiled and sccache hit rate from one job log.
 * cache: hit (full match), partial (restored from a fallback key), miss, mixed (a log with several
 * rust-cache results that differ), none (no rust-cache step).
 */
export function parseJobLog(raw) {
  const text = stripAnsi(raw)
  const restores = text.matchAll(
    /No cache found\.|Restored from cache key ".*" full match: (true|false)/g
  )
  const results = new Set(
    [...restores].map((m) => (m[1] === undefined ? 'miss' : m[1] === 'true' ? 'hit' : 'partial'))
  )
  const cache = results.size === 0 ? 'none' : results.size === 1 ? [...results][0] : 'mixed'
  const crates = (text.match(/^\S+ +Compiling /gm) ?? []).length
  const rates = [...text.matchAll(/^\S+ +Cache hits rate \(Rust\) +([\d.]+) %/gm)]
  // sccache prints its stats at start (all zero, rate "-") and at the end; the last number wins.
  const sccacheRate = rates.length ? Number(rates.at(-1)[1]) : null
  return { cache, crates, sccacheRate }
}

function buildSteps(workflow, job) {
  if (workflow === 'Rust CI' && job.name === 'Generated Swift bindings are current') {
    return ['Regenerate bindings', 'Build XCFramework']
  }
  // The matrix lists both variants (one skipped); model specs also has a Build (e2e) step.
  const build = /^Build (debug|e2e) \([^)]+\)$/.exec(job.name)
  return workflow === 'Desktop Tauri CI' && build ? [`Build (${build[1]})`] : []
}

/** Seconds of queue, run and finish (since the run's first job was created) for each job that ran. */
export function summarizeRun(run, jobs) {
  // `filter=latest` returns a job a re-run did not repeat as it was: created_at is the re-run's,
  // started_at and completed_at the earlier attempt's. Such a job started before it was created.
  const ran = jobs.filter(
    (j) =>
      j.conclusion !== 'skipped' &&
      j.created_at &&
      j.started_at &&
      j.completed_at &&
      Date.parse(j.started_at) >= Date.parse(j.created_at)
  )
  const base = {
    id: run.id,
    name: run.name,
    attempt: run.run_attempt ?? 1,
    status: run.status,
    conclusion: run.conclusion
  }
  if (ran.length === 0) return { ...base, wall: 0, jobs: [] }
  const start = Math.min(...ran.map((j) => Date.parse(j.created_at)))
  const end = Math.max(...ran.map((j) => Date.parse(j.completed_at)))
  return {
    ...base,
    wall: (end - start) / 1000,
    steps: ran.flatMap((job) =>
      buildSteps(run.name, job).map((name) => {
        const step = job.steps?.find((s) => s.name === name && s.conclusion === 'success')
        const seconds = (Date.parse(step?.completed_at) - Date.parse(step?.started_at)) / 1000
        return { job: job.name, name, run: seconds >= 0 ? seconds : null }
      })
    ),
    jobs: ran.map((j) => ({
      id: j.id,
      name: j.name,
      conclusion: j.conclusion,
      createdAt: (Date.parse(j.created_at) - start) / 1000,
      queue: (Date.parse(j.started_at) - Date.parse(j.created_at)) / 1000,
      run: (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 1000,
      finish: (Date.parse(j.completed_at) - start) / 1000
    }))
  }
}

export function classifyRun(summary) {
  if (summary.status !== 'completed') return 'unfinished'
  // A rerun's jobs mix two attempts, so its wall clock is neither what a person waited for nor
  // what the attempt cost.
  if (summary.attempt > 1) return 'rerun'
  if (summary.conclusion === 'cancelled') return 'cancelled'
  return summary.wall < NOOP_SECONDS ? 'noop' : 'real'
}

/**
 * The latest finisher, then, going back, the latest job that had finished when the previous one was
 * created. Inferred from timestamps: the API does not say which job `needs` which.
 */
export function criticalPath(jobs) {
  if (jobs.length === 0) return []
  let current = jobs.reduce((a, b) => (b.finish > a.finish ? b : a))
  const chain = [current]
  for (;;) {
    const needed = jobs
      .filter(
        (j) =>
          j.finish < current.finish &&
          j.finish <= current.createdAt &&
          j.finish >= current.createdAt - CHAIN_TOLERANCE_SECONDS
      )
      .toSorted((a, b) => b.finish - a.finish || b.run - a.run)[0]
    if (!needed) return chain.toReversed()
    chain.push(needed)
    current = needed
  }
}

const countOf = (items, value) => items.filter((x) => x === value).length

function jobRows(realRuns) {
  const byName = new Map()
  for (const run of realRuns) {
    for (const job of run.jobs) {
      if (job.conclusion !== 'success' && job.conclusion !== 'failure') continue
      byName.set(job.name, [...(byName.get(job.name) ?? []), job])
    }
  }
  return [...byName]
    .map(([name, jobs]) => ({
      name,
      n: jobs.length,
      queue: median(jobs.map((j) => j.queue)),
      run: median(jobs.map((j) => j.run)),
      finish: median(jobs.map((j) => j.finish))
    }))
    .toSorted((a, b) => b.finish - a.finish)
}

function stepRows(realRuns) {
  const steps = realRuns.flatMap((r) => r.steps ?? [])
  const groups = Map.groupBy(steps, (s) => `${s.job} / ${s.name}`)
  return [...groups.values()].map((group) => {
    const { job, name } = group[0]
    const times = group.map((s) => s.run).filter((t) => t !== null)
    return { job, name, n: times.length, run: median(times) }
  })
}

function cargoRows(realRuns, logs) {
  const byName = new Map()
  for (const run of realRuns) {
    for (const job of run.jobs) {
      if (!logs.has(job.id)) continue
      byName.set(job.name, [...(byName.get(job.name) ?? []), logs.get(job.id)])
    }
  }
  return [...byName].map(([name, parsed]) => {
    const read = parsed.filter(Boolean)
    const caches = read.map((p) => p.cache)
    const rates = read.map((p) => p.sccacheRate).filter((r) => r !== null)
    return {
      name,
      logs: read.length,
      unavailable: parsed.length - read.length,
      hit: countOf(caches, 'hit'),
      partial: countOf(caches, 'partial'),
      miss: countOf(caches, 'miss'),
      mixed: countOf(caches, 'mixed'),
      none: countOf(caches, 'none'),
      crates: median(read.map((p) => p.crates)),
      sccacheRate: median(rates),
      sccacheLogs: rates.length
    }
  })
}

function workflowReport(name, summaries, logs) {
  const kinds = summaries.map(classifyRun)
  const real = summaries.filter((_, i) => kinds[i] === 'real')
  const walls = real.map((r) => r.wall)
  const typical = median(walls)
  const nearest = real.reduce(
    (best, r) => (!best || Math.abs(r.wall - typical) < Math.abs(best.wall - typical) ? r : best),
    null
  )
  return {
    name,
    runs: summaries.length,
    real: real.length,
    noop: countOf(kinds, 'noop'),
    cancelled: countOf(kinds, 'cancelled'),
    rerun: countOf(kinds, 'rerun'),
    unfinished: countOf(kinds, 'unfinished'),
    wallMedian: typical,
    wallP90: percentile(walls, 90),
    criticalPath: nearest && {
      runId: nearest.id,
      wall: nearest.wall,
      chain: criticalPath(nearest.jobs)
    },
    jobs: jobRows(real),
    steps: stepRows(real),
    cargo: cargoRows(real, logs)
  }
}

/** summaries: summarizeRun results for every run of the branch; logs: Map(jobId -> parseJobLog | null). */
export function buildReport({ repo, branch, since, until, summaries, logs, notes = [] }) {
  const byWorkflow = new Map()
  for (const s of summaries) byWorkflow.set(s.name, [...(byWorkflow.get(s.name) ?? []), s])
  return {
    repo,
    branch,
    since,
    until,
    notes,
    workflows: [...byWorkflow]
      .map(([name, runs]) => workflowReport(name, runs, logs))
      .toSorted((a, b) => a.name.localeCompare(b.name))
  }
}

const minutes = (seconds) => (seconds === null ? '-' : (seconds / 60).toFixed(1))

function table(rows) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)))
  return rows
    .map((r) =>
      r
        .map((cell, c) =>
          c === 0 ? String(cell).padEnd(widths[c]) : String(cell).padStart(widths[c])
        )
        .join('  ')
    )
    .join('\n')
}

export function formatReport(report) {
  const out = [
    `${report.repo} PR-event runs into ${report.branch}, created ${report.since} .. ${report.until}`,
    'Minutes. Wall clock is first job created to last job completed. real = not cancelled, not a rerun',
    `(attempt 2 or later), not a no-op (under ${NOOP_SECONDS / 60} min): the only runs that feed medians.`,
    'finish = minutes after the run started. lost = job logs that could not be read.',
    ''
  ]
  for (const w of report.workflows) {
    out.push(
      `== ${w.name}: ${w.runs} runs, ${w.real} real, ${w.noop} no-op, ${w.cancelled} cancelled, ${w.rerun} rerun, ${w.unfinished} unfinished`
    )
    if (w.real === 0) {
      out.push('')
      continue
    }
    out.push(`wall clock: median ${minutes(w.wallMedian)}, p90 ${minutes(w.wallP90)}`)
    const path = w.criticalPath
    out.push(
      `latest-finisher chain (inferred from timestamps; run ${path.runId}, ${minutes(path.wall)} min): ` +
        path.chain.map((j) => `${j.name} ${minutes(j.run)}`).join(' -> ')
    )
    out.push(
      table([
        ['job', 'runs', 'queue', 'run', 'finish'],
        ...w.jobs.map((j) => [j.name, j.n, minutes(j.queue), minutes(j.run), minutes(j.finish)])
      ])
    )
    if (w.steps?.length) {
      out.push(
        '',
        table([
          ['build job', 'successful step', 'samples', 'median'],
          ...w.steps.map((s) => [s.job, s.name, s.n, minutes(s.run)])
        ])
      )
    }
    if (w.cargo.length) {
      out.push(
        '',
        table([
          [
            'cargo job',
            'logs',
            'hit',
            'partial',
            'miss',
            'mixed',
            'none',
            'lost',
            'crates',
            'sccache Rust'
          ],
          ...w.cargo.map((c) => [
            c.name,
            c.logs,
            c.hit,
            c.partial,
            c.miss,
            c.mixed,
            c.none,
            c.unavailable,
            c.crates === null ? '-' : Math.round(c.crates),
            c.sccacheLogs ? `${c.sccacheRate.toFixed(1)}% (${c.sccacheLogs})` : '-'
          ])
        ])
      )
    }
    out.push('')
  }
  out.push(...report.notes.map((n) => `note: ${n}`))
  return out.join('\n')
}

const reason = (error) => (error.stderr || error.message).trim().split('\n')[0]

/** "3 job logs unavailable: 11: expired, 12: expired" with at most five examples. */
function failureNote(count, what, failures) {
  const shown = failures.slice(0, 5).map((f) => `${f.id}: ${f.reason}`)
  const more = failures.length > shown.length ? `, and ${failures.length - shown.length} more` : ''
  return `${count} ${what}: ${shown.join(', ')}${more}`
}

async function mapPool(items, limit, fn) {
  const out = Array.from({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/**
 * client: { runs(since, until) -> { runs, total }, jobs(runId), pulls(sha) -> base refs, log(jobId) }.
 * Failures on one run or log are counted in the report notes, so a partial answer says it is partial.
 */
export async function collect(client, opts) {
  const { repo, branch, since, until, logJobs, withLogs, log } = opts
  const notes = []
  const { runs, total } = await client.runs(since, until)
  if (total > runs.length) {
    notes.push(
      `window holds ${total} runs but the API returns ${runs.length}; narrow --since/--until`
    )
  }

  const unlisted = [...new Set(runs.filter((r) => !r.pull_requests?.length).map((r) => r.head_sha))]
  const bases = new Map()
  await mapPool(unlisted, FETCH_CONCURRENCY, async (sha) => {
    try {
      bases.set(sha, await client.pulls(sha))
    } catch (error) {
      notes.push(`could not resolve the PR of ${sha}: ${reason(error)}`)
    }
  })
  const ofBranch = runs.filter((r) =>
    (r.pull_requests?.length
      ? r.pull_requests.map((p) => p.base.ref)
      : (bases.get(r.head_sha) ?? [])
    ).includes(branch)
  )
  log?.(`${ofBranch.length} of ${runs.length} PR-event runs target ${branch}; fetching jobs`)

  const unreadable = []
  const summaries = (
    await mapPool(ofBranch, FETCH_CONCURRENCY, async (run) => {
      // A rerun is counted, not timed, so its jobs are not read.
      if (run.status !== 'completed' || (run.run_attempt ?? 1) > 1) return summarizeRun(run, [])
      try {
        return summarizeRun(run, await client.jobs(run.id))
      } catch (error) {
        unreadable.push({ id: run.id, reason: reason(error) })
        return null
      }
    })
  ).filter(Boolean)
  if (unreadable.length) {
    notes.push(failureNote(unreadable.length, 'runs left out, jobs unreadable', unreadable))
  }

  const logs = new Map()
  if (withLogs) {
    const nameRe = new RegExp(logJobs)
    const wanted = summaries
      .filter((s) => classifyRun(s) === 'real')
      .flatMap((s) => s.jobs.filter((j) => j.conclusion !== 'cancelled' && nameRe.test(j.name)))
    log?.(`reading ${wanted.length} cargo job logs`)
    const lost = []
    await mapPool(wanted, FETCH_CONCURRENCY, async (job) => {
      try {
        logs.set(job.id, parseJobLog(await client.log(job.id)))
      } catch (error) {
        logs.set(job.id, null)
        lost.push({ id: job.id, reason: reason(error) })
      }
    })
    if (lost.length) notes.push(failureNote(lost.length, 'job logs unavailable', lost))
  }
  return buildReport({ repo, branch, since, until, summaries, logs, notes })
}

const api = async (args) =>
  (await execFileAsync('gh', ['api', ...args], { maxBuffer: 1 << 28, timeout: GH_TIMEOUT_MS }))
    .stdout

const pages = async (path) => JSON.parse(await api(['--paginate', '--slurp', path]))

export function ghClient(repo) {
  return {
    async runs(since, until) {
      const query = `event=pull_request&per_page=100&created=${since}..${until}`
      const result = await pages(`repos/${repo}/actions/runs?${query}`)
      return { runs: result.flatMap((p) => p.workflow_runs), total: result[0]?.total_count ?? 0 }
    },
    async jobs(runId) {
      const result = await pages(
        `repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`
      )
      return result.flatMap((p) => p.jobs)
    },
    async pulls(sha) {
      return JSON.parse(await api([`repos/${repo}/commits/${sha}/pulls`])).map((p) => p.base.ref)
    },
    // Logs carry ANSI escapes, which `gh api` refuses to print unless told to.
    log: (jobId) => api(['--allow-escape-sequences', `repos/${repo}/actions/jobs/${jobId}/logs`])
  }
}

/** "24h" and "3d" count back from `now`; anything else is an ISO timestamp. */
export function parseTime(value, now) {
  const relative = /^(\d+)([hd])$/.exec(value)
  const ms = relative
    ? now - Number(relative[1]) * (relative[2] === 'h' ? 3600e3 : 86400e3)
    : Date.parse(value)
  if (Number.isNaN(ms))
    throw new UsageError(`not a time: ${value} (use 24h, 3d or an ISO timestamp)`)
  return new Date(ms)
}

const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

const USAGE = `usage: node scripts/ci-timing.mjs [options]
  --branch <name>    base branch of the PRs (default ${DEFAULT_BRANCH})
  --since <time>     window start: 24h, 3d or ISO (default 24h)
  --until <time>     window end: ISO (default now)
  --repo <owner/repo>  (default ${DEFAULT_REPO})
  --log-jobs <regex> cargo jobs whose logs are read (default ${DEFAULT_LOG_JOBS})
  --no-logs          skip job logs: no cache result, crates or sccache columns
  --json             print the report as JSON`

export function parseArgs(argv, now = Date.now()) {
  const opts = {
    repo: DEFAULT_REPO,
    branch: DEFAULT_BRANCH,
    logJobs: DEFAULT_LOG_JOBS,
    withLogs: true,
    json: false
  }
  let since = '24h'
  let until = null
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = () => {
      if (argv[i + 1] === undefined) throw new UsageError(`${flag} needs a value`)
      return argv[++i]
    }
    if (flag === '--branch') opts.branch = value()
    else if (flag === '--repo') opts.repo = value()
    else if (flag === '--log-jobs') opts.logJobs = value()
    else if (flag === '--since') since = value()
    else if (flag === '--until') until = value()
    else if (flag === '--no-logs') opts.withLogs = false
    else if (flag === '--json') opts.json = true
    else if (flag === '--help') opts.help = true
    else throw new UsageError(`unknown option ${flag}`)
  }
  const end = until ? parseTime(until, now) : new Date(now)
  const start = parseTime(since, end.getTime())
  if (start >= end) throw new UsageError('--since must be before --until')
  return { ...opts, since: iso(start), until: iso(end) }
}

const progress = (line) => console.error(`ci-timing: ${line}`)

async function main() {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.help) return console.log(USAGE)
    const report = await collect(ghClient(opts.repo), { ...opts, log: progress })
    console.log(opts.json ? JSON.stringify(report, null, 2) : formatReport(report))
  } catch (error) {
    const usage = error instanceof UsageError
    console.error(`ci-timing: ${error.message}${usage ? `\n${USAGE}` : ''}`)
    process.exit(usage ? 2 : 1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
