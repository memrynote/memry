import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'

// The repo's Actions cache holds 10 GB in total. Every per-ref save (a PR's merge ref, a branch push,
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
// evicted the Linux entries PRs restore: 26 of 56 Linux archive jobs compiled cold (#7682). So two
// rust-cache steps save, each the one writer of a Linux entry, and only on a warm run.
it('saves a cargo entry from the two Linux warm writers only', () => {
  const writers = []
  for (const file of files) {
    const lines = readFileSync(join(repo, file), 'utf8').split('\n')
    for (const [i, line] of lines.entries()) {
      if (/^\s*#/.test(line) || !/uses: Swatinem\/rust-cache@/.test(line)) continue
      const save = step(lines, i).match(/save-if: (.*)/)?.[1] ?? ''
      if (save === 'false') continue
      assert.match(save, /needs\.plan\.outputs\.warm == 'true'/, `${file}:${i + 1}`)
      writers.push({ file, key: step(lines, i).match(/^\s*key: (.*)$/m)?.[1], save })
    }
  }
  assert.deepEqual(
    writers.map(({ file, key }) => `${file} ${key}`),
    [
      '.github/workflows/rust-ci.yml ${{ matrix.os }}-checks-lint',
      ".github/workflows/rust-ci.yml ${{ matrix.os == 'windows-11-arm' && 'windows-11-arm-checks-lint-lint-and-test' || format('{0}-tests-test-archive', matrix.os) }}"
    ]
  )
  assert.match(writers[0].save, /matrix\.os == 'ubuntu-22\.04' && matrix\.part == 'seams'/)
  assert.match(writers[1].save, /runner\.os == 'Linux'/)

  // The entries rust-cache saves (`v0-rust-<key>-<job id>-<OS>-<arch>-`, the job id unless
  // add-job-id-key is false) are the ones the plan job looks up and the archive job restores.
  const checks = (os) => writers[0].key.replace('${{ matrix.os }}', os) + '-lint-and-test'
  const rust = readFileSync(join(repo, '.github/workflows/rust-ci.yml'), 'utf8')
  const warmKeys = rust
    .match(/warm-keys: \|\n((?:\s+v0-.*\n)+)/)[1]
    .trim()
    .split(/\s+/)
  assert.deepEqual(warmKeys, [
    'v0-rust-ubuntu-22.04-tests-test-archive-Linux-x64-',
    `v0-rust-${checks('ubuntu-22.04')}-Linux-x64-`
  ])
  assert.ok(writers[1].key.includes(`'${checks('windows-11-arm')}'`), writers[1].key)
})

// sccache writes only from the two jobs every PR reads (Static checks, Build debug (linux-x64)): the
// e2e build and the e2e model specs read, since their writes evicted the PR entries (#7682).
it('writes sccache objects from the Static checks and Build debug jobs only', () => {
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
