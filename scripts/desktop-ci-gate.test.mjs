import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

// `Desktop CI gate` is the one check the feat/tauri-v2 ruleset requires for this workflow, so a job it
// does not need can fail unseen. The unit tests run on N shards whose blobs `unit-merge` combines: a
// shard missing from the merge drops its tests from the coverage report without failing anything.
const repo = new URL('..', import.meta.url).pathname
const workflow = readFileSync(join(repo, '.github/workflows/desktop-ci.yml'), 'utf8')
const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))
const ids = [...jobs.matchAll(/^ {2}([a-z0-9-]+):\n/gm)].map((m) => m[1])

const ifLine = (text) => text.match(/^ {4}if: (.*)$/m)?.[1]
const byName = (a, b) => a.localeCompare(b)

function job(id) {
  const start = jobs.indexOf(`\n  ${id}:\n`)
  assert.notEqual(start, -1, id)
  const end = jobs.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/)
  return jobs.slice(start, end === -1 ? undefined : start + 1 + end)
}

describe('Desktop CI gate', () => {
  const gate = job('gate')
  const needs = gate
    .match(/needs:\s*\[([^\]]+)\]/)[1]
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)

  it('needs every other job', () => {
    assert.deepEqual(needs.toSorted(byName), ids.filter((id) => id !== 'gate').toSorted(byName))
  })

  const script = gate.match(/ {8}run: \|\n((?: {10}.*\n|\n)+)/)[1].replace(/^ {10}/gm, '')
  const run = (results, detect = 'success') =>
    spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      cwd: repo,
      env: {
        PATH: process.env.PATH,
        MIRROR: 'false',
        DETECT_RESULT: detect,
        RESULTS: results.join(' ')
      },
      encoding: 'utf8'
    }).status

  it('passes when every needed job succeeded or was skipped', () => {
    assert.equal(run(needs.map(() => 'success')), 0)
    assert.equal(run(needs.map((id) => (id === 'coverage' ? 'skipped' : 'success'))), 0)
  })

  for (const result of ['failure', 'cancelled']) {
    it(`fails when any one needed job ${result === 'failure' ? 'failed' : 'was cancelled'}`, () => {
      for (const id of needs) {
        assert.equal(run(needs.map((n) => (n === id ? result : 'success'))), 1, id)
      }
    })
  }

  it('fails when the detection job did not succeed', () => {
    assert.equal(
      run(
        needs.map(() => 'success'),
        'skipped'
      ),
      1
    )
  })
})

describe('Desktop CI unit shards', () => {
  const unit = job('unit')
  const shards = unit
    .match(/^ {8}shard: \[([^\]]+)\]$/m)[1]
    .split(',')
    .map((n) => Number(n.trim()))

  it('runs 8 shards, each told the same total', () => {
    assert.deepEqual(shards, [1, 2, 3, 4, 5, 6, 7, 8])
    assert.ok(unit.includes(`(\${{ matrix.shard }}/${shards.length})`))
    assert.ok(unit.includes(`--shard=\${{ matrix.shard }}/${shards.length}`))
    assert.ok(!/\/4\b/.test(unit), 'a stale /4 shard count')
  })

  it('uploads one blob per shard and the merge downloads them all', () => {
    assert.match(unit, /^ {10}name: desktop-vitest-blob-\$\{\{ matrix\.shard \}\}$/m)
    assert.match(unit, /--outputFile\.blob=\.vitest-reports\/blob-\$\{\{ matrix\.shard \}\}\.json/)
    assert.match(job('unit-merge'), /^ {10}pattern: desktop-vitest-blob-\*$/m)
  })

  it('leaves the CLI tests and goldens to their own job', () => {
    const cli = job('cli-tests')
    assert.match(cli, /^ {4}name: CLI tests$/m)
    assert.ok(ifLine(cli), 'cli-tests has no if:')
    assert.equal(ifLine(cli), ifLine(unit))
    assert.match(cli, /run: pnpm test:cli$/m)
    assert.match(cli, /generate\.mjs --manifest --check/)
    assert.match(cli, /generate\.mjs --check/)
    assert.match(cli, /ensure-native\.sh node/)
    assert.doesNotMatch(unit.replace(/^\s*#.*$/gm, ''), /test:cli|golden/)
  })
})
