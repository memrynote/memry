import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

// `Desktop CI gate` is the stable check for this workflow, so a
// job it does not need can fail unseen. The IPC bindings drift check (cargo builds memry-tauri-bindings
// and diffs src/generated/bindings.ts) runs in its own `IPC bindings` job, beside Static checks (#7701):
// a stale generated binding must still fail the PR there, through the gate.
const repo = new URL('..', import.meta.url).pathname
const workflow = readFileSync(join(repo, '.github/workflows/desktop-ci.yml'), 'utf8')
const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))
const ids = [...jobs.matchAll(/^ {2}([a-z0-9-]+):\n/gm)].map((m) => m[1])
const desktopPackage = JSON.parse(readFileSync(join(repo, 'apps/desktop/package.json'), 'utf8'))
const rootPackage = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))

const byName = (a, b) => a.localeCompare(b)
const ifLine = (text) => text.match(/^ {4}if: (.*)$/m)?.[1]
const withoutComments = (text) => text.replace(/^\s*#.*$/gm, '')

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

  it('reports on PRs into any base without a trigger-level filter', () => {
    const trigger = workflow.match(/^ {2}pull_request:\n((?: {4}.*\n)*)/m)[1]
    assert.doesNotMatch(trigger, /(?:paths|branches)(?:-ignore)?:/)
    assert.equal(ifLine(gate), '${{ always() }}')
  })

  it('needs every job that runs for the PR, the report job excepted', () => {
    assert.deepEqual(
      needs.toSorted(byName),
      ids.filter((id) => id !== 'gate' && id !== 'report').toSorted(byName)
    )
    assert.ok(needs.includes('ipc-bindings'))
  })

  const script = gate.match(/ {8}run: \|\n((?: {10}.*\n|\n)+)/)[1].replace(/^ {10}/gm, '')
  const run = (
    results,
    { detect = 'success', paths = 'true', postMerge = 'false', planned } = {}
  ) =>
    spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      cwd: repo,
      env: {
        PATH: process.env.PATH,
        MIRROR: 'false',
        DETECT_RESULT: detect,
        PATHS: paths,
        POST_MERGE: postMerge,
        RESULTS: needs.map((id) => results[id] ?? 'success').join(' '),
        IPC_BINDINGS_RESULT: results['ipc-bindings'] ?? 'success',
        MODELS_PLANNED: String(planned === 'models'),
        MODELS_RESULT: results['e2e-models'] ?? 'skipped',
        ...Object.fromEntries(
          ['linux', 'windows', 'windows-arm64', 'macos'].flatMap((os) => {
            const key = os.toUpperCase().replaceAll('-', '_')
            return [
              [`E2E_${key}_PLANNED`, String(planned === os)],
              [`E2E_BUILD_${key}_RESULT`, results[`e2e-build-${os}`] ?? 'skipped'],
              [`E2E_${key}_RESULT`, results[`e2e-${os}`] ?? 'skipped']
            ]
          })
        )
      },
      encoding: 'utf8'
    }).status

  it('passes when every needed job succeeded', () => {
    assert.equal(run({}), 0)
  })

  for (const result of ['failure', 'cancelled']) {
    it(`fails when any one needed job ${result === 'failure' ? 'failed' : 'was cancelled'}`, () => {
      for (const id of needs) {
        if (id.startsWith('e2e-')) continue // the e2e rule has its own cases in scripts/ci-tier.test.mjs
        assert.equal(run({ [id]: result }), 1, id)
      }
    })
  }

  it('does not pass when IPC bindings was skipped on a PR that changed desktop paths', () => {
    assert.equal(run({ 'ipc-bindings': 'skipped' }), 1)
  })

  it('lets IPC bindings be skipped where its job has nothing to check', () => {
    assert.equal(run({ 'ipc-bindings': 'skipped' }, { paths: 'false' }), 0)
    assert.equal(run({ 'ipc-bindings': 'skipped' }, { postMerge: 'covered' }), 0)
  })

  for (const planned of ['linux', 'windows', 'windows-arm64', 'macos', 'models']) {
    it(`rejects skipped ${planned} specs when the plan selects them`, () => {
      assert.equal(run({}, { planned }), 1)
      assert.equal(run({}, { planned, paths: 'false' }), 0)
      assert.equal(run({}, { planned, postMerge: 'covered' }), 0)
      const passed = { [`e2e-build-${planned}`]: 'success', [`e2e-${planned}`]: 'success' }
      assert.equal(run(passed, { planned }), 0)
    })
  }

  it('requires Windows ARM e2e on a full post-merge run even if its build was skipped', () => {
    const results = { 'e2e-build-windows-arm64': 'success', 'e2e-windows-arm64': 'success' }
    assert.equal(run(results, { postMerge: 'true' }), 0)
    for (const id of Object.keys(results))
      assert.equal(run({ ...results, [id]: 'skipped' }, { postMerge: 'true' }), 1)
    assert.equal(run({}, { postMerge: 'true' }), 1)
  })

  it('fails when the detection job did not succeed', () => {
    assert.equal(run({}, { detect: 'skipped' }), 1)
  })
})

describe('IPC bindings job', () => {
  const ipc = job('ipc-bindings')
  const code = withoutComments(ipc)

  it('is named for the gate and runs the full drift check beside Static checks', () => {
    assert.match(ipc, /^ {4}name: IPC bindings$/m)
    assert.deepEqual(
      [...code.matchAll(/^\s+run: (.*)$/gm)].map((m) => m[1]).filter((r) => /ipc/.test(r)),
      ['pnpm --filter @memry/desktop ipc:check']
    )
    assert.match(code, /uses: \.\/\.github\/actions\/sccache$/m)
    assert.doesNotMatch(code, /^\s+needs: .*static/m)
  })

  it('cannot be turned off from inside the job: the check step has no if and no continue-on-error', () => {
    const step = code.match(/^ {6}- name: IPC bindings are current\n((?: {8}.*\n)+)/m)?.[1]
    assert.ok(step, 'no `IPC bindings are current` step')
    assert.match(step, /^ {8}run: pnpm --filter @memry\/desktop ipc:check$/m)
    assert.doesNotMatch(step, /^ {8}(if|continue-on-error):/m)
  })

  it('starts for every run that starts Static checks and for a covered push that writes sccache', () => {
    const condition = ifLine(ipc)
    assert.ok(condition)
    const covered = "needs.plan.outputs.post_merge != 'covered'"
    assert.equal(
      condition,
      ifLine(job('static')).replace(covered, `(${covered} || github.event_name == 'push')`)
    )
  })

  it('is the one job that builds the bindings: Static checks only checks the tables', () => {
    const staticChecks = withoutComments(job('static'))
    assert.doesNotMatch(staticChecks, /cargo|sccache|ipc:check(?!:tables)/)
    assert.doesNotMatch(withoutComments(job('renderer-tests')), /cargo|ipc:check/)
  })
})

describe('IPC bindings scripts', () => {
  const { scripts } = desktopPackage

  it('keeps ipc:check the whole check: the tables, then the exporter diffed against the committed file', () => {
    assert.equal(scripts['ipc:check'], 'pnpm ipc:check:tables && node scripts/check-bindings.mjs')
    assert.equal(rootPackage.scripts['ipc:check'], 'pnpm --filter @memry/desktop ipc:check')
  })

  it('typechecks without building the bindings; the tables check stays', () => {
    assert.match(scripts.pretypecheck, /&& pnpm ipc:check:tables$/)
    assert.doesNotMatch(scripts.pretypecheck, /cargo|ipc:check(?!:tables)/)
    assert.ok(rootPackage.scripts.typecheck.includes('--filter=@memry/desktop '))
  })
})
