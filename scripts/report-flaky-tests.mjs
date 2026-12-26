// Posts the tests that passed only on retry in a scheduled run of rust-ci.yml to the flaky-test
// issue (#3967). Input: a directory of downloaded `nextest-junit-<os>-<n>` artifacts, each holding
// JUnit reports of nextest's `scheduled` profile (crates/.config/nextest.toml): a tests leg's
// junit.xml, or a seams leg's one report per nextest step (`<step>.xml`). Logging is best
// effort: every error ends in a warning and exit 0, so the scheduled run never fails on it.
//
// `--alarm` (flake-alarm.yml) looks at the finished scheduled runs of the last 24 hours instead. A
// test that failed every retry on two different SHAs and passed in a run between them fails on and
// off on its runner whatever the commit, so it turns scheduled runs red until someone acts: it gets an
// issue labelled `flaky` with a quarantine entry ready to paste into crates/.config/quarantine.toml.
// A test that fails with no pass between is a steady regression: quarantining it would hide it from
// the only run that tests its leg, so it is left to the scheduled run's `post-merge-ci` issue.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isMain } from './release/is-main.mjs'

const ISSUE = '3967'

const attr = (tag, key) => tag.match(new RegExp(`\\s${key}="([^"]*)"`))?.[1] ?? ''
const unescape = (s) =>
  s.replace(
    /&(lt|gt|quot|apos|amp);/g,
    (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]
  )

// nextest writes a test that failed and then passed on retry as a <testcase> with one
// <flakyFailure> or <flakyError> per failed attempt. A test that failed every attempt has
// <failure> and <rerunFailure> instead.
export function flakyTests(xml) {
  const flaky = []
  for (const [, open, body = ''] of xml.matchAll(
    /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g
  )) {
    const failedAttempts = (body.match(/<flaky(Failure|Error)\b/g) ?? []).length
    if (failedAttempts === 0) continue
    flaky.push({
      name: `${unescape(attr(open, 'classname'))} ${unescape(attr(open, 'name'))}`,
      failedAttempts
    })
  }
  return flaky
}

// The <testcase> elements of a report whose body matches `keep`, by name.
function testcases(xml, keep) {
  const names = []
  for (const [, open, body = ''] of xml.matchAll(
    /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g
  )) {
    if (keep(body))
      names.push(`${unescape(attr(open, 'classname'))} ${unescape(attr(open, 'name'))}`)
  }
  return names
}

// A test that failed every attempt: its <testcase> holds a <failure> or <error>.
export const exhaustedTests = (xml) => testcases(xml, (body) => /<(failure|error)\b/.test(body))

// A test that ran and passed, at once or on a retry: no <failure>, <error> or <skipped>.
export const passedTests = (xml) =>
  testcases(xml, (body) => !/<(failure|error|skipped)\b/.test(body))

// [leg, JUnit report text] for each report of every `nextest-junit-<leg>-<n>` directory under root.
function* junitFiles(root) {
  for (const dir of readdirSync(root).toSorted()) {
    const leg = dir.match(/^nextest-junit-(.+)-\d+$/)?.[1]
    if (!leg) continue
    let reports
    try {
      reports = readdirSync(join(root, dir))
        .filter((file) => file.endsWith('.xml'))
        .toSorted()
        .map((file) => readFileSync(join(root, dir, file), 'utf8'))
    } catch (error) {
      console.log(`::warning::${dir} could not be read: ${error.message}`)
      continue
    }
    if (reports.length === 0) console.log(`::warning::${dir} has no JUnit report`)
    for (const xml of reports) yield [leg, xml]
  }
}

// Map of test name to the legs it was flaky on, over every artifact directory.
export function collectFlaky(root) {
  const byTest = new Map()
  for (const [leg, xml] of junitFiles(root)) {
    for (const { name, failedAttempts } of flakyTests(xml)) {
      const legs = byTest.get(name) ?? []
      legs.push({ leg, failedAttempts })
      byTest.set(name, legs)
    }
  }
  return byTest
}

export const runMarker = (runId) => `<!-- flaky-report run ${runId} -->`

export function commentBody(byTest, { runId, runUrl, sha }) {
  const lines = [...byTest].map(([name, legs]) => {
    const where = legs
      .map(({ leg, failedAttempts }) => `${leg}, failed ${failedAttempts}x before passing`)
      .join('; ')
    return `- \`${name}\` (${where})`
  })
  return [
    runMarker(runId),
    `Flaky in the scheduled run (passed on retry) of ${sha || 'an unknown commit'}, run ${runUrl}`,
    '',
    ...lines
  ].join('\n')
}

// runs: [{ id, url, sha, tests, passed }], the finished scheduled runs of the window, oldest first,
// with the tests that failed every attempt in each and the tests that passed. A rerun of one SHA tests
// the same code again, so it does not count twice. Returns the tests that failed every attempt on two
// or more SHAs and passed in a run between their first and last failure, with their failed runs.
export function repeatOffenders(runs) {
  const offenders = []
  for (const test of new Set(runs.flatMap((run) => (run.sha ? run.tests : [])))) {
    const failedAt = runs.flatMap((run, i) => (run.sha && run.tests.includes(test) ? [i] : []))
    const hits = failedAt.map((i) => runs[i])
    if (new Set(hits.map(({ sha }) => sha)).size < 2) continue
    const between = runs.slice(failedAt[0] + 1, failedAt.at(-1))
    if (!between.some(({ passed = [] }) => passed.includes(test))) {
      console.log(
        `${test} failed on every scheduled run since ${hits[0].sha}: a steady failure, not a flake.`
      )
      continue
    }
    offenders.push({ test, runs: hits })
  }
  return offenders
}

export const alarmMarker = (test) => `<!-- flake-alarm ${test} -->`
const alarmRunMarker = (id) => `<!-- flake-alarm run ${id} -->`
const runLine = ({ id, url, sha }) => `- ${sha}: ${url} ${alarmRunMarker(id)}`

// Expires in 14 days: the quarantine checker allows at most 30.
export function quarantineEntry(test, issueUrl, today = new Date()) {
  const expires = new Date(today.getTime() + 14 * 86_400_000).toISOString().slice(0, 10)
  return [
    '[[quarantine]]',
    `test = "${test}"`,
    `issue = "${issueUrl}"`,
    'owner = "<github login>"',
    `expires = "${expires}"`
  ].join('\n')
}

export function alarmBody(test, runs, issueUrl, today = new Date()) {
  return [
    alarmMarker(test),
    `\`${test}\` failed every retry in the scheduled runs of ${new Set(runs.map(({ sha }) => sha)).size} commits within 24 hours, and passed in a scheduled run between those failures. Retries cannot save it: it fails on and off on its runner whatever the commit, and turns scheduled runs red.`,
    '',
    ...runs.map(runLine),
    '',
    'Fix it, or quarantine it while it is fixed: paste this into `crates/.config/quarantine.toml`, set the owner, and run `node scripts/check-quarantine.mjs`.',
    '',
    '```toml',
    quarantineEntry(test, issueUrl, today),
    '```'
  ].join('\n')
}

const gh = (args, options = {}) =>
  execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options })

function withBodyFile(name, body, fn) {
  const file = join(tmpdir(), `${name}.md`)
  writeFileSync(file, body)
  return fn(file)
}

function alarm() {
  const { GITHUB_REPOSITORY: repo } = process.env
  const since = new Date(Date.now() - 86_400_000).toISOString().slice(0, 19)
  const listed = gh([
    'api',
    '--paginate',
    `repos/${repo}/actions/workflows/rust-ci.yml/runs?event=schedule&status=completed&created=${encodeURIComponent(`>=${since}Z`)}&per_page=100`,
    '--jq',
    '.workflow_runs[] | select(.conclusion == "success" or .conclusion == "failure") | {id, url: .html_url, sha: .head_sha, created: .created_at}'
  ])
  const runs = []
  for (const { id, url, sha } of listed
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .toSorted((a, b) => a.created.localeCompare(b.created) || a.id - b.id)) {
    const dir = mkdtempSync(join(tmpdir(), `junit-${id}-`))
    try {
      gh(
        [
          'run',
          'download',
          String(id),
          '--repo',
          repo,
          '--pattern',
          'nextest-junit-*',
          '--dir',
          dir
        ],
        {
          stdio: 'ignore'
        }
      )
    } catch {
      console.log(`::warning::run ${url} has no nextest JUnit artifacts`)
      continue
    }
    const reports = [...junitFiles(dir)].map(([, xml]) => xml)
    runs.push({
      id,
      url,
      sha,
      tests: reports.flatMap(exhaustedTests),
      passed: reports.flatMap(passedTests)
    })
  }
  const offenders = repeatOffenders(runs)
  if (offenders.length === 0) {
    console.log(`No test failed on and off on two SHAs in ${runs.length} finished scheduled runs.`)
    return
  }
  const open = JSON.parse(
    gh([
      'issue',
      'list',
      '--repo',
      repo,
      '--label',
      'flaky',
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      'number,url,body'
    ])
  )
  for (const { test, runs: hits } of offenders) {
    const issue = open.find(({ body }) => body.includes(alarmMarker(test)))
    if (issue) {
      const seen =
        issue.body +
        gh([
          'api',
          '--paginate',
          `repos/${repo}/issues/${issue.number}/comments`,
          '--jq',
          '.[].body'
        ])
      const fresh = hits.filter(({ id }) => !seen.includes(alarmRunMarker(id)))
      if (fresh.length === 0) continue
      const body = [`\`${test}\` failed every retry again:`, '', ...fresh.map(runLine)].join('\n')
      withBodyFile(`flake-alarm-${issue.number}`, body, (file) =>
        gh(['issue', 'comment', String(issue.number), '--repo', repo, '--body-file', file], {
          stdio: 'inherit'
        })
      )
      continue
    }
    try {
      gh(
        [
          'label',
          'create',
          'flaky',
          '--repo',
          repo,
          '--color',
          'd93f0b',
          '--description',
          'A test that fails on some runs'
        ],
        {
          stdio: 'ignore'
        }
      )
    } catch {
      // The label exists.
    }
    const url = withBodyFile('flake-alarm-new', alarmBody(test, hits, '<this issue>'), (file) =>
      gh([
        'issue',
        'create',
        '--repo',
        repo,
        '--label',
        'flaky',
        '--title',
        `Flaky in the scheduled run: ${test}`,
        '--body-file',
        file
      ])
    ).trim()
    withBodyFile('flake-alarm-edit', alarmBody(test, hits, url), (file) =>
      gh(['issue', 'edit', url, '--repo', repo, '--body-file', file], { stdio: 'inherit' })
    )
    console.log(`Opened ${url} for ${test}.`)
  }
}

function main() {
  const [root] = process.argv.slice(2)
  const {
    GITHUB_REPOSITORY: repo,
    GITHUB_SERVER_URL: server,
    GITHUB_RUN_ID: runId,
    HEAD_SHA: sha = ''
  } = process.env
  const byTest = collectFlaky(root)
  if (byTest.size === 0) {
    console.log('No flaky tests.')
    return
  }
  const runUrl = `${server}/${repo}/actions/runs/${runId}`
  const body = commentBody(byTest, { runId, runUrl, sha })
  console.log(body)
  // A rerun of a job in this run downloads the same artifacts again: post once per run.
  const existing = execFileSync(
    'gh',
    ['api', '--paginate', `repos/${repo}/issues/${ISSUE}/comments`, '--jq', '.[].body'],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  )
  if (existing.includes(runMarker(runId))) {
    console.log(`Run ${runId} is already reported on #${ISSUE}.`)
    return
  }
  const file = join(tmpdir(), `flaky-${runId}.md`)
  writeFileSync(file, body)
  execFileSync('gh', ['issue', 'comment', ISSUE, '--repo', repo, '--body-file', file], {
    stdio: 'inherit'
  })
}

const started = isMain(import.meta)
if (started && process.argv[2] === '--alarm') {
  alarm()
} else if (started) {
  try {
    main()
  } catch (error) {
    console.log(`::warning::Could not report flaky tests to #${ISSUE}: ${error.message}`)
  }
}
