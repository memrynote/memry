import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'
import { runInNewContext } from 'node:vm'

// The repo's Actions cache has a shared storage cap. Every per-ref save (a PR's merge ref, a branch push,
// a tag) adds an entry and evicts the oldest ones, which were feat/tauri-v2's cargo caches the PRs
// restore (#5221). So every cache step of every workflow and local action saves only on
// feat/tauri-v2 (main names its own ref in its copy of these files) and restores everywhere else.
const repo = new URL('..', import.meta.url).pathname
const saver = /github\.ref == 'refs\/heads\/feat\/tauri-v2'/

const dirs = [
  '.github/workflows',
  ...readdirSync(join(repo, '.github/actions')).map((a) => `.github/actions/${a}`)
]
// Deploy and release workflows run only on main or on tags, so their saves already land only there.
// Editing them is not free: sync-server-deploy-staging has a push path filter on its own file, so a
// change to it deploys staging on merge, which needs Kaan's separate approval.
const exempt = new Set([
  '.github/workflows/sync-server-deploy-staging.yml',
  '.github/workflows/sync-server-deploy-production.yml',
  '.github/workflows/publish-release.yml',
  '.github/workflows/publish-extension.yml'
])
const files = dirs
  .flatMap((dir) =>
    readdirSync(join(repo, dir))
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => join(dir, f))
  )
  .filter((f) => !exempt.has(f))

// The step around line i: from its `- ` line to the next line at or left of that indent.
function step(lines, i) {
  let start = i
  while (!/^\s*- /.test(lines[start])) start--
  const indent = lines[start].search(/-/)
  let end = start + 1
  while (end < lines.length && !(lines[end].search(/\S/) <= indent && lines[end].trim())) end++
  return lines.slice(start, end).join('\n')
}

it('saves every workflow cache only on feat/tauri-v2', () => {
  let checked = 0
  for (const file of files) {
    const lines = readFileSync(join(repo, file), 'utf8').split('\n')
    for (const [i, line] of lines.entries()) {
      if (/^\s*#/.test(line)) continue
      const where = `${file}:${i + 1}`
      if (/uses: Swatinem\/rust-cache@/.test(line)) {
        const save = step(lines, i).match(/save-if: (.*)/)?.[1] ?? ''
        assert.ok(saver.test(save) || save === 'false', `${where} save-if: ${save}`)
      } else if (/uses: actions\/cache(\/save)?@/.test(line)) {
        const cond = step(lines, i).match(/^\s*(?:- )?if: (.*)$/m)?.[1] ?? ''
        assert.match(cond, saver, `${where} if: ${cond}`)
      } else if (/uses: actions\/setup-node@/.test(line)) {
        // setup-node's `cache:` saves on every ref and has no save switch: the pnpm-store-cache
        // action restores and saves the store instead.
        const cache = step(lines, i).match(/^\s*cache: (.*)$/m)?.[1]
        assert.equal(cache, undefined, `${where} cache: ${cache}`)
      } else continue
      checked++
    }
  }
  assert.ok(checked >= 30, `only ${checked} cache steps found`)
})

// On 15 Dec the cargo writers saved about twice the 10 GB cap, most of it for Windows legs, and LRU
// evicted the Linux entries PRs restore: 26 of 56 Linux archive jobs compiled cold (#7682). So each
// cargo entry has one writer, a leg rust-legs.jq marks `writer` on a warm run of feat/tauri-v2 only;
// the legs of a PR restore the entry it saves, and the plan job looks every entry up (`warm-keys`)
// so a push re-warms one that was evicted.
const rust = readFileSync(join(repo, '.github/workflows/rust-ci.yml'), 'utf8')
const platform = {
  'ubuntu-22.04': 'Linux-x64',
  'windows-2022': 'Windows_NT-x64',
  'windows-11-arm': 'Windows_NT-arm64',
  'macos-15': 'Darwin-arm64',
  'macos-15-intel': 'Darwin-x64'
}

function rustLegs(args) {
  const all = { full: 'false', macos: 'false', intel: 'false', post_merge: 'false', ...args }
  const result = spawnSync(
    'jq',
    [
      '-cn',
      ...Object.entries(all).flatMap(([k, v]) => ['--arg', k, v]),
      '-f',
      join(repo, '.github/actions/ci-tier/rust-legs.jq')
    ],
    { encoding: 'utf8' }
  )
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

// A GitHub expression over one leg's matrix, on a run of `ref` (`warm` the plan job's output).
function evaluate(expression, leg, { ref, warm }) {
  const js = expression
    .replace(/^\$\{\{(.*)\}\}$/, '$1')
    .replace(/needs\.plan\.outputs\.warm/g, JSON.stringify(warm))
    .replace(/github\.ref/g, JSON.stringify(ref))
    .replace(/matrix\.(\w+)/g, (_, field) => JSON.stringify(leg[field] ?? null))
  // GitHub's format('{0}-x', a).
  const format = (text, ...args) => text.replace(/\{(\d+)\}/g, (_, n) => args[n])
  return runInNewContext(js, { format })
}

// Every rust-cache cache of rust-ci.yml: its job, key, whether the job id joins the key, save-if.
const cacheSteps = [...rust.matchAll(/uses: Swatinem\/rust-cache@v2\n((?: {8}.*\n)+)/g)].map(
  (m) => {
    const before = rust.slice(0, m.index)
    const job = [...before.matchAll(/^ {2}([a-z0-9-]+):$/gm)].at(-1)[1]
    const field = (name) => m[1].match(new RegExp(`^ {10}${name}: (.*)$`, 'm'))?.[1]
    return {
      job,
      key: field('key'),
      jobId: field('add-job-id-key') !== 'false',
      save: field('save-if')
    }
  }
)
// The entry one leg of a cache restores and, if it writes, saves.
const entry = (cache, leg) =>
  `v0-rust-${evaluate(`'${cache.key.replace(/\$\{\{(.*?)\}\}/g, "'+($1)+'")}'`, leg, {})}${cache.jobId ? `-${cache.job}` : ''}-${platform[leg.os]}-`
// The legs a job of rust-ci.yml runs, as its matrix gets them from the plan job. test-archive-windows
// holds the steps (a YAML anchor) of the three archive jobs, each one job per OS with partitions.
const jobLegs = (job, legs) =>
  job === 'lint-and-test'
    ? legs.filter((l) => !l.partition)
    : job === 'rust-tests-linux'
      ? legs.filter((l) => l.partition && l.os === 'ubuntu-22.04')
      : ['windows-2022', 'windows-11-arm', 'macos-15']
          .filter((os) => legs.some((l) => l.partition && l.os === os))
          .map((os) => ({ os }))
const feat = 'refs/heads/feat/tauri-v2'

it('saves each cargo entry from one warm writer, restored by its PR legs and looked up by the plan job', () => {
  // A warm run of feat/tauri-v2 that also runs the full matrix (the daily warm run when its SHA is
  // untested): each entry still gets one writer, the leg marked `writer`.
  const warm = rustLegs({
    full: 'true',
    macos: 'true',
    post_merge: 'true',
    win: 'none',
    mac: 'none',
    event: 'schedule',
    warm: 'true'
  })
  const writers = []
  for (const cache of cacheSteps) {
    if (cache.save === 'false') continue
    for (const leg of jobLegs(cache.job, warm))
      if (evaluate(cache.save, leg, { ref: feat, warm: 'true' })) writers.push(entry(cache, leg))
  }
  // One writer per entry.
  assert.deepEqual(writers, [...new Set(writers)])
  assert.deepEqual(writers.toSorted(), [
    'v0-rust-macos-15-checks-lint-lint-and-test-Darwin-arm64-',
    'v0-rust-macos-15-tests-test-archive-Darwin-arm64-',
    'v0-rust-ubuntu-22.04-budget-lint-and-test-Linux-x64-',
    'v0-rust-ubuntu-22.04-checks-lint-lint-and-test-Linux-x64-',
    'v0-rust-ubuntu-22.04-tests-groups-Linux-x64-',
    'v0-rust-windows-2022-checks-lint-lint-and-test-Windows_NT-x64-',
    'v0-rust-windows-2022-tests-test-archive-Windows_NT-x64-'
  ])
  // The legs of a PR restore the entries the writers save and save nothing: a fast-tier PR with every
  // optional leg, a `full-ci` PR and a PR into main (Intel). A leg writes only when marked `writer`,
  // so the same legs of a warm full run of feat/tauri-v2 save nothing either; an archive job writes
  // on any warm run of feat/tauri-v2, where it runs once per OS.
  const pr = { event: 'pull_request', base: 'feat/tauri-v2', budget: 'true' }
  const shapes = [
    rustLegs({ ...pr, win: 'tests', mac: 'tests' }),
    rustLegs({ ...pr, win: 'checks', mac: 'checks' }),
    rustLegs({ ...pr, full: 'true', macos: 'true', win: 'none', mac: 'none' }),
    rustLegs({
      ...pr,
      base: 'main',
      full: 'true',
      macos: 'true',
      intel: 'true',
      win: 'none',
      mac: 'none'
    })
  ]
  const read = new Set()
  for (const legs of shapes)
    for (const cache of cacheSteps)
      for (const leg of jobLegs(cache.job, legs)) {
        if (cache.save !== 'false') {
          const at = `${cache.job} ${leg.os} ${leg.part}`
          // An omitted save-if defaults to true in rust-cache. Require the literal action input.
          const saveInput = (ref, isWarm) =>
            String(evaluate(cache.save, leg, { ref, warm: isWarm }) ?? '')
          assert.equal(saveInput('refs/pull/1/merge', 'false'), 'false', at)
          assert.equal(saveInput('refs/pull/1/merge', 'true'), 'false', at)
          assert.equal(saveInput(feat, 'false'), 'false', at)
          if (cache.save.includes('matrix.writer'))
            assert.equal(saveInput(feat, 'true'), 'false', at)
        }
        read.add(entry(cache, leg))
      }
  // Only the full-tier-only runners stay cold: no warm run writes for them.
  const cold = [
    'v0-rust-macos-15-intel-checks-lint-lint-and-test-Darwin-x64-',
    'v0-rust-windows-11-arm-checks-lint-lint-and-test-Windows_NT-arm64-'
  ]
  const byName = (a, b) => a.localeCompare(b)
  assert.deepEqual([...read].toSorted(byName), [...writers, ...cold].toSorted(byName))
  // The plan job looks up every entry a writer saves.
  const warmKeys = rust
    .match(/warm-keys: \|\n((?:\s+v0-.*\n)+)/)[1]
    .trim()
    .split(/\s+/)
  assert.deepEqual(warmKeys.toSorted(), writers.toSorted())
})

// sccache writes only from the two jobs every PR reads (IPC bindings, Build debug (linux-x64)): the
// e2e build and the e2e model specs read, since their writes evicted the PR entries (#7682).
it('writes sccache objects from the IPC bindings and Build debug jobs only', () => {
  const uses = []
  for (const file of files) {
    const lines = readFileSync(join(repo, file), 'utf8').split('\n')
    for (const [i, line] of lines.entries()) {
      if (/^\s*#/.test(line) || !/uses: \.\/\.github\/actions\/sccache\b/.test(line)) continue
      uses.push(`${file} ${step(lines, i).match(/^\s*write: (.*)$/m)?.[1] ?? 'default'}`)
    }
  }
  const file = '.github/workflows/desktop-tauri-ci.yml'
  assert.deepEqual(uses, [
    `${file} default`,
    `${file} \${{ matrix.variant != 'e2e' }}`,
    `${file} 'false'`
  ])
})
