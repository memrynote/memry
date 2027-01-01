import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { runInNewContext } from 'node:vm'

// `Rust CI gate` is a stable required check regardless of PR base (#5221, #3517, #7681). A
// required check that never reports blocks the PR forever, and a skipped one counts as passed, so the
// gate must report on every PR, fail when a needed job failed, and on a PR that changes a Rust CI
// path pass only when the Rust legs ran and passed.
const repo = new URL('..', import.meta.url).pathname
const pathsAction = join(repo, '.github/actions/paths-changed')
const listFilter = readFileSync(join(pathsAction, 'action.yml'), 'utf8').match(/--jq '([^']+)'/)[1]
const workflow = readFileSync(join(repo, '.github/workflows/rust-ci.yml'), 'utf8')
// The plan job's `Detect changed paths` step is the first include in the file.
const include = workflow.match(/include: '([^']+)'/)[1]
const pushPaths = workflow
  .match(/^          push-paths: \|\n((?:            .*\n)+)/m)[1]
  .trim()
  .split(/\s+/)
const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))
const gateStart = jobs.indexOf('\n  gate:\n')
const gateEnd = jobs.slice(gateStart + 1).search(/\n {2}[a-z0-9-]+:\n/)
const gate = jobs.slice(gateStart, gateEnd === -1 ? undefined : gateStart + 1 + gateEnd)
// Noop `labeled` and `opened` events mirror the latest real check regardless of the base.
const noop = workflow.match(/^ {2}group: rust-ci-.*?\$\{\{ (\(\(.*?\)\)\)) && format\('-noop-/m)[1]
// Android app checks keep their independent status. Other exclusions: the iOS unit plan (intermittent tests
// on the shared macOS pool), the flaky-test report (logging a flake never ejects a PR) and the
// scheduled-failure report (it needs the gate).
const notGated = ['android-app', 'ios-unit-build', 'ios-unit-tests', 'flaky-report', 'report']

// `files` are paths, or `{ filename, previous_filename }` for a rename. They go through the files
// API's entry shape and the action's own jq filter, as the action lists them.
function changed(files) {
  const page = files.map((file) =>
    typeof file === 'string'
      ? { filename: file, status: 'modified' }
      : { status: 'renamed', ...file }
  )
  const listed = spawnSync('jq', ['-c', listFilter], {
    input: JSON.stringify(page),
    encoding: 'utf8'
  })
  assert.equal(listed.status, 0, listed.stderr)
  const result = spawnSync('bash', [join(pathsAction, 'changed.sh')], {
    input: listed.stdout,
    env: { PATH: process.env.PATH, INCLUDE: include, EXCLUDE: '^$' },
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

function runGate(env) {
  const script = gate.match(/ {8}run: \|\n((?: {10}.*\n|\n)+)/)[1].replace(/^ {10}/gm, '')
  return spawnSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8'
  }).status
}

describe('Rust CI gate', () => {
  it('runs on every pull request, and a noop run reports the latest real gate', () => {
    const pullRequest = workflow.match(/^ {2}pull_request:\n((?: {4}.*\n)*)/m)[1]
    assert.doesNotMatch(pullRequest, /^ {4}(paths|paths-ignore|branches|branches-ignore):/m)
    const types = pullRequest.match(/^ {4}types: \[([^\]]+)\]/m)
    if (types) {
      for (const type of ['opened', 'synchronize', 'reopened'])
        assert.ok(types[1].split(/,\s*/).includes(type), type)
    }
    // No merge queue runs a gate after the PR (#7681).
    assert.doesNotMatch(workflow, /^ {2}merge_group:/m)
    assert.match(gate, /^ {4}name: Rust CI gate\n/m)
    // Never skipped: a skipped noop gate would read as passed over a red real one. A noop run on any
    // base mirrors the newest finished gate of a real run on the head commit.
    assert.equal(gate.match(/^ {4}if: (.*)$/m)[1], '${{ always() }}')
    assert.equal(gate.match(/^ {10}MIRROR: \$\{\{ (.*) \}\}$/m)[1], noop)
  })

  it('runs the Rust jobs for every file the push filter lists, and none for a docs-only PR', () => {
    for (const path of pushPaths)
      assert.equal(changed([path.replace('**', 'x/y.rs').replace('*', '')]), 'true', path)
    for (const [, action] of workflow.matchAll(/uses: \.\/\.github\/actions\/([a-z0-9-]+)/g))
      assert.ok(pushPaths.includes(`.github/actions/${action}/**`), action)
    // The flaky report and the quarantine check run inside Rust CI's scheduled legs.
    for (const script of ['report-flaky-tests', 'check-quarantine'])
      for (const file of [`scripts/${script}.mjs`, `scripts/${script}.test.mjs`])
        assert.equal(changed([file]), 'true', file)
    assert.equal(changed(['apps/docs/src/contribute/testing.md', 'README.md']), 'false')
  })

  it('runs the Rust jobs for a rename out of crates/', () => {
    const moved = { filename: 'docs/old-lib.rs', previous_filename: 'crates/memry-core/src/lib.rs' }
    assert.equal(changed([moved]), 'true')
    assert.equal(changed([{ ...moved, previous_filename: 'apps/docs/old-lib.rs' }]), 'false')
  })

  it('runs the Rust jobs for a list of 3000 files, where the API stops', () => {
    const docs = Array.from({ length: 3000 }, (_, i) => `apps/docs/src/generated/page-${i}.md`)
    assert.equal(changed(docs), 'true')
    assert.equal(changed(docs.slice(1)), 'false')
  })

  it('needs every other job but the ones it leaves out on purpose', () => {
    const ids = [...jobs.matchAll(/^ {2}([a-z0-9-]+):\n/gm)].map((m) => m[1])
    for (const id of notGated) assert.ok(ids.includes(id), id)
    const needs = gate
      .match(/needs:\s*\[([^\]]+)\]/)[1]
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
    assert.deepEqual(
      needs.toSorted(),
      ids.filter((id) => id !== 'gate' && !notGated.includes(id)).toSorted()
    )
  })

  it('fails on a failed job, and on a PR that changes a Rust CI path unless the Rust legs passed', () => {
    assert.match(
      gate,
      /^ {10}RUST_RESULTS: \$\{\{ needs\.lint-and-test\.result \}\} \$\{\{ needs\.rust-tests-linux\.result \}\}$/m
    )
    assert.match(
      gate,
      /^ {10}WINDOWS_RESULTS: \$\{\{ needs\.test-archive-windows\.result \}\} \$\{\{ needs\.test-partitions-windows\.result \}\}$/m
    )
    // Linux builds no archive (#7683): only the other OSes pair an archive with its partitions.
    assert.match(
      gate,
      /^ {10}ARCHIVE_PAIRS: \$\{\{ needs\.test-archive-windows\.result \}\}:\$\{\{ needs\.test-partitions-windows\.result \}\} \$\{\{ needs\.test-archive-windows-arm\.result \}\}:\$\{\{ needs\.test-partitions-windows-arm\.result \}\} \$\{\{ needs\.test-archive-macos\.result \}\}:\$\{\{ needs\.test-partitions-macos\.result \}\}$/m
    )
    const noPairs = 'skipped:skipped skipped:skipped skipped:skipped'
    const pr = {
      DETECT_RESULT: 'success',
      EVENT: 'pull_request',
      CHANGED: 'true',
      WINDOWS_RESULTS: 'skipped skipped',
      ARCHIVE_PAIRS: noPairs
    }
    // RESULTS: plan, lint-and-test, rust-tests-linux, then the other needed jobs.
    const rustPassed = 'success success'
    const rustSkipped = 'skipped skipped'
    const passed = 'success success success success success success'
    const skipped = 'success skipped skipped skipped skipped skipped'
    assert.equal(
      runGate({ ...pr, CHANGED: 'false', RUST_RESULTS: rustSkipped, RESULTS: skipped }),
      0
    )
    assert.equal(runGate({ ...pr, RUST_RESULTS: rustPassed, RESULTS: passed }), 0)
    // The tier skips the legs a diff cannot break.
    const tiered = 'success success success skipped skipped success'
    assert.equal(runGate({ ...pr, RUST_RESULTS: rustPassed, RESULTS: tiered }), 0)
    for (const os of ['WINDOWS', 'WINDOWS_ARM', 'MACOS']) {
      const selected = {
        ...pr,
        RUST_RESULTS: rustPassed,
        RESULTS: tiered,
        [`${os}_PLANNED`]: 'true'
      }
      assert.equal(runGate({ ...selected, [`${os}_RESULTS`]: 'skipped skipped' }), 1)
      assert.equal(runGate({ ...selected, [`${os}_RESULTS`]: 'success success' }), 0)
    }
    // A main push that holds the clock skips tests unless it needs cache writers.
    const covered = {
      ...pr,
      EVENT: 'push',
      POST_MERGE: 'covered',
      RUST_RESULTS: rustSkipped,
      RESULTS: skipped
    }
    assert.equal(runGate(covered), 0)
    assert.equal(runGate({ ...pr, RUST_RESULTS: rustSkipped, RESULTS: skipped }), 1)
    // The Linux test matrix skipped (the plan emitted no leg) on a PR that changes a Rust CI path: no pass.
    const noLinuxTests = 'success success skipped skipped skipped success'
    assert.equal(runGate({ ...pr, RUST_RESULTS: 'success skipped', RESULTS: noLinuxTests }), 1)
    // A scheduled run that tests its SHA (post_merge=true) runs the Linux and Windows Rust legs, so a
    // skip is no pass, whatever the paths. A covered scheduled run (a SHA an earlier one passed) skips
    // them and passes.
    const scheduled = {
      ...pr,
      EVENT: 'schedule',
      POST_MERGE: 'true',
      CHANGED: 'true',
      WINDOWS_RESULTS: 'success success',
      WINDOWS_ARM_RESULTS: 'success success',
      MACOS_RESULTS: 'success success',
      ARCHIVE_PAIRS: 'success:success success:success success:success'
    }
    assert.equal(
      runGate({
        ...scheduled,
        POST_MERGE: 'covered',
        RUST_RESULTS: rustSkipped,
        WINDOWS_RESULTS: 'skipped skipped',
        ARCHIVE_PAIRS: noPairs,
        RESULTS: skipped
      }),
      0
    )
    assert.equal(runGate({ ...scheduled, RUST_RESULTS: rustSkipped, RESULTS: skipped }), 1)
    assert.equal(
      runGate({ ...scheduled, CHANGED: 'false', RUST_RESULTS: rustSkipped, RESULTS: skipped }),
      1
    )
    assert.equal(
      runGate({
        ...scheduled,
        RUST_RESULTS: rustPassed,
        WINDOWS_RESULTS: 'skipped skipped',
        ARCHIVE_PAIRS: noPairs,
        RESULTS: passed
      }),
      1
    )
    assert.equal(
      runGate({ ...scheduled, RUST_RESULTS: 'success skipped', RESULTS: noLinuxTests }),
      1
    )
    assert.equal(runGate({ ...scheduled, RUST_RESULTS: rustPassed, RESULTS: passed }), 0)
    assert.equal(
      runGate({
        ...scheduled,
        RUST_RESULTS: rustPassed,
        MACOS_RESULTS: 'skipped skipped',
        RESULTS: passed
      }),
      1
    )
    // A promoted main push is held to the same rule, including native Windows ARM.
    const push = { ...scheduled, EVENT: 'push' }
    assert.equal(runGate({ ...push, RUST_RESULTS: rustSkipped, RESULTS: skipped }), 1)
    assert.equal(
      runGate({
        ...push,
        RUST_RESULTS: rustPassed,
        WINDOWS_ARM_RESULTS: 'skipped skipped',
        RESULTS: passed
      }),
      1
    )
    assert.equal(runGate({ ...push, RUST_RESULTS: rustPassed, RESULTS: passed }), 0)
    // An OS whose archive succeeded but whose partitions were skipped fails the gate.
    assert.equal(
      runGate({
        ...pr,
        RUST_RESULTS: rustPassed,
        ARCHIVE_PAIRS: 'success:skipped skipped:skipped skipped:skipped',
        RESULTS: passed
      }),
      1
    )
    // One failed or cancelled Linux test leg makes rust-tests-linux `failure` or `cancelled`.
    for (const [rust, results] of [
      ['failure success', 'success failure success success success success'],
      ['cancelled success', 'success cancelled success success success success'],
      ['success failure', 'success success failure success success success'],
      ['success cancelled', 'success success cancelled success success success'],
      [rustPassed, 'success success success success success failure']
    ]) {
      assert.equal(runGate({ ...pr, RUST_RESULTS: rust, RESULTS: results }), 1, results)
      assert.equal(runGate({ ...scheduled, RUST_RESULTS: rust, RESULTS: results }), 1)
    }
    // The sync harness runs in a lint-and-test leg of its own (#7745): its failure or cancellation is
    // lint-and-test's result, and the plan job routes every leg without a `partition` there.
    const prLegs = JSON.parse(
      spawnSync(
        'jq',
        [
          '-cn',
          ...Object.entries({
            full: 'false',
            macos: 'false',
            intel: 'false',
            post_merge: 'false',
            win: 'none',
            mac: 'none',
            event: 'pull_request',
            base: 'main'
          }).flatMap(([k, v]) => ['--arg', k, v]),
          '-f',
          join(repo, '.github/actions/ci-tier/rust-legs.jq')
        ],
        { encoding: 'utf8' }
      ).stdout
    )
    assert.ok(prLegs.some((l) => l.part === 'harness' && l.harness && !l.partition))
    assert.match(workflow, /legs=\$\(jq -c 'map\(select\(\.partition \| not\)\)' <<<"\$all"\)/)
    for (const harness of ['failure', 'cancelled'])
      assert.equal(
        runGate({
          ...pr,
          RUST_RESULTS: `${harness} success`,
          RESULTS: `success ${harness} success success success success`
        }),
        1,
        harness
      )
    const noPlan = 'failure skipped skipped skipped skipped skipped'
    assert.equal(
      runGate({
        ...pr,
        DETECT_RESULT: 'failure',
        CHANGED: '',
        RUST_RESULTS: rustSkipped,
        RESULTS: noPlan
      }),
      1
    )
    assert.equal(runGate({ ...pr, CHANGED: '', RUST_RESULTS: rustSkipped, RESULTS: skipped }), 1)
  })

  // Linux builds and runs a package group per leg (#7683); every other OS builds its own nextest
  // archive and runs its own partitions without waiting for other OSes.
  describe('the nextest suite', () => {
    const job = (id) => {
      const start = jobs.indexOf(`\n  ${id}:\n`)
      assert.ok(start !== -1, id)
      const end = jobs.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/)
      return jobs.slice(start, end === -1 ? undefined : start + 1 + end)
    }
    const archive = job('test-archive-windows')
    const linux = job('rust-tests-linux')
    const lintAndTest = job('lint-and-test')
    const legsJq = join(repo, '.github/actions/ci-tier/rust-legs.jq')
    const rustLegs = (args) => {
      const out = spawnSync(
        'jq',
        ['-cn', ...args.flatMap(([k, v]) => ['--arg', k, v]), '-f', legsJq],
        {
          encoding: 'utf8'
        }
      )
      assert.equal(out.status, 0, out.stderr)
      return JSON.parse(out.stdout)
    }
    const prArgs = Object.entries({
      full: 'false',
      macos: 'true',
      intel: 'false',
      post_merge: 'false',
      win: 'none',
      mac: 'none',
      event: 'pull_request',
      base: 'main'
    })
    const linuxTests = (legs) => legs.filter((l) => l.os === 'ubuntu-22.04' && l.partition)
    const macSuite = lintAndTest.match(
      /^ {10}cargo nextest run (-p .*) --no-fail-fast --features (\S+) \$\{FILTER:\+-E "\$FILTER"\}$/m
    )
    const packages = (args) => [...args.matchAll(/-p (\S+)/g)].map((m) => m[1])

    it('runs the whole suite on Linux once, in groups whose features are the unified build', () => {
      assert.ok(macSuite, "lint-and-test's Test step runs the suite")
      const legs = linuxTests(rustLegs(prArgs))
      assert.deepEqual(
        legs.map((l) => `${l.group} ${l.partition}`),
        ['core 1/1', ...Array.from({ length: 5 }, (_, i) => `desktop ${i + 1}/5`), 'app 1/1']
      )
      const groups = Object.groupBy(legs, (l) => l.group)
      // Every package of the suite is in exactly one group, and each group's slices cover it whole.
      const grouped = Object.values(groups).flatMap((ls) => packages(ls[0].packages))
      const byName = (a, b) => a.localeCompare(b)
      assert.deepEqual(grouped.toSorted(byName), packages(macSuite[1]).toSorted(byName))
      for (const ls of Object.values(groups)) {
        assert.equal(new Set(ls.map((l) => `${l.packages} ${l.features}`)).size, 1)
        assert.deepEqual(
          ls.map((l) => l.partition),
          ls.map((_, i) => `${i + 1}/${ls.length}`)
        )
      }
      // `-p` resolves features over the group: each names what the unified build gave its crates.
      assert.equal(macSuite[2], 'memry-core/markdown')
      for (const ls of Object.values(groups))
        assert.ok(ls[0].features.split(',').includes('memry-core/markdown'), ls[0].group)
      assert.ok(groups.core[0].features.split(',').includes('memry-core/vec'))
      for (const feature of [
        'memry-core/test-support',
        'memry-desktop/test-hooks',
        'memry-desktop/import-crash-points'
      ])
        assert.ok(groups.app[0].features.split(',').includes(feature), feature)
    })

    it('builds and tests each Linux leg in one job, with no archive and no build before the run', () => {
      const runs = [...linux.matchAll(/^ {10,}(cargo nextest .*)$/gm)].map((m) => m[1])
      assert.deepEqual(runs, [
        'cargo nextest run $PACKAGES --features "$FEATURES" --no-fail-fast --partition "slice:$PARTITION" ${FILTER:+-E "$FILTER"}',
        'cargo nextest run $args --no-run || echo "::warning::could not build $args for the tests entry"'
      ])
      // The fill runs after the tests: a build before the run makes memry-tauri's build script rerun.
      assert.ok(linux.indexOf('- name: Test\n') < linux.indexOf('- name: Fill the tests entry'))
      assert.match(
        linux,
        /PACKAGES: \$\{\{ matrix\.packages \}\}\n {10}FEATURES: \$\{\{ matrix\.features \}\}\n {10}PARTITION: \$\{\{ matrix\.partition \}\}\n/
      )
      assert.match(
        linux,
        /if \[ "\$NEXTEST_PROFILE" = scheduled \]; then FILTER=\$\(node \.\.\/scripts\/check-quarantine\.mjs --filter \$PACKAGES\); fi/
      )
      assert.doesNotMatch(
        linux,
        /nextest archive|archive-file|download-artifact|cargo build\b|cargo test\b(?! --doc)/
      )
      // The doctests (#7755) run after the build, on what it built.
      assert.ok(linux.indexOf('- name: Test\n') < linux.indexOf('- name: Doctests\n'))
      assert.match(linux, /^ {4}needs: plan$/m)
      // Every scheduled leg keeps its JUnit report for the flaky-report job, under the name the
      // archive partitions used.
      assert.match(
        linux,
        /if: \$\{\{ !cancelled\(\) && needs\.plan\.outputs\.post_merge == 'true' \}\}\n(?: {8}.*\n)*? {10}name: nextest-junit-\$\{\{ matrix\.os \}\}-tests-\$\{\{ strategy\.job-index \}\}\n {10}path: crates\/target\/nextest\/scheduled\/junit\.xml\n/
      )
      assert.match(job('flaky-report'), /rust-tests-linux/)
      assert.match(job('flaky-report'), /needs\.rust-tests-linux\.result != 'skipped'/)
    })

    it('falls back to the fast-tier Linux legs when the plan job fails', () => {
      const fallback = linux.match(/fromJSON\(needs\.plan\.outputs\.tests_linux \|\| '([^']+)'\)/)
      assert.ok(fallback, 'rust-tests-linux has a fallback matrix')
      assert.deepEqual(JSON.parse(fallback[1]), linuxTests(rustLegs(prArgs)))
    })

    it('builds the same suite in the other OS archives as the macOS legs run', () => {
      const built = archive.match(/cargo nextest archive (-p .*) --features (\S+) --archive-file/)
      assert.ok(built, 'test-archive-windows runs cargo nextest archive')
      assert.deepEqual(packages(built[1]), packages(macSuite[1]))
      assert.equal(built[2], macSuite[2])
      assert.match(
        archive,
        /name: nextest-archive-\$\{\{ matrix\.os \}\}\n {10}path: \|\n {12}\$\{\{ runner\.temp \}\}\/nextest-archive\.tar\.zst\n {12}\$\{\{ runner\.temp \}\}\/nextest-archive\.workspace\n/
      )
      // memry-tauri sits outside crates/, so `--workspace-remap` leaves its cwd on the build
      // runner's checkout path, which can be on another drive on Windows.
      assert.match(
        archive,
        /echo "\$GITHUB_WORKSPACE" > "\$RUNNER_TEMP\/nextest-archive\.workspace"/
      )
      assert.match(
        job('test-partitions-windows'),
        /New-Item -ItemType Junction -Path \$built -Target \$env:GITHUB_WORKSPACE/
      )
      // No run partitions the suite in lint-and-test.
      assert.doesNotMatch(lintAndTest, /--partition/)
      assert.ok(!jobs.includes('\n  test-archive-linux:\n'))
      assert.ok(!jobs.includes('\n  test-partitions-linux:\n'))
    })

    it('runs every partition from the archive of its own OS, with no cross-OS barrier or build', () => {
      for (const suffix of ['windows', 'windows-arm', 'macos']) {
        const partitions = job(`test-partitions-${suffix}`)
        assert.match(
          partitions,
          new RegExp(`^ {4}needs: \\[plan, test-archive-${suffix}\\]$`, 'm'),
          suffix
        )
        assert.match(job('flaky-report'), new RegExp(`test-partitions-${suffix}`), suffix)
      }
      const partitions = job('test-partitions-windows')
      assert.match(
        partitions,
        /name: nextest-archive-\$\{\{ matrix\.os \}\}\n {10}path: \$\{\{ runner\.temp \}\}\/nextest-archive\n/
      )
      const runs = [...partitions.matchAll(/^ {10}(cargo nextest .*)$/gm)].map((m) => m[1])
      assert.deepEqual(runs, [
        'cargo nextest run --archive-file "$RUNNER_TEMP/nextest-archive/nextest-archive.tar.zst" --workspace-remap . --extract-to . --extract-overwrite --no-fail-fast --partition "slice:$PARTITION" ${FILTER:+-E "$FILTER"}'
      ])
      assert.match(
        partitions,
        /if \[ "\$NEXTEST_PROFILE" = scheduled \]; then FILTER=\$\(node \.\.\/scripts\/check-quarantine\.mjs --filter\); fi/
      )
      assert.doesNotMatch(
        partitions,
        /rust-cache|cargo (build|test|check|clippy|nextest archive)\b/
      )
      assert.match(
        partitions,
        /if: \$\{\{ !cancelled\(\) && needs\.plan\.outputs\.post_merge == 'true' \}\}\n(?: {8}.*\n)*? {10}name: nextest-junit-\$\{\{ matrix\.os \}\}-tests-\$\{\{ strategy\.job-index \}\}\n {10}path: crates\/target\/nextest\/scheduled\/junit\.xml\n/
      )
    })

    it('uploads scheduled seams reports after collecting them', () => {
      const lastReport = lintAndTest.lastIndexOf('cp target/nextest/scheduled/junit.xml')
      assert.ok(lastReport >= 0)
      assert.ok(lintAndTest.indexOf('name: nextest-junit-') > lastReport)
    })

    // The plan job's split of rust-legs.jq: lint-and-test gets the legs with no partition, Linux its
    // test legs, and each other OS its own partitions output.
    it('splits every tier into the legs, the Linux test legs and per-OS partitions', () => {
      const plan = job('plan')
      const split = (name) =>
        plan.match(new RegExp(`^ {10}${name}=\\$\\(jq -c '([^']+)' <<<"\\$(\\w+)"\\)$`, 'm'))
      const jq = (filter, input) => {
        const out = spawnSync('jq', ['-c', filter], {
          input: JSON.stringify(input),
          encoding: 'utf8'
        })
        assert.equal(out.status, 0, out.stderr)
        return JSON.parse(out.stdout)
      }
      const [legsFilter, partitionsFilter, linuxF, winF, winArmF, macF] = [
        'legs',
        'partitions',
        'tests_linux',
        'partitions_windows',
        'partitions_windows_arm',
        'partitions_macos'
      ].map((name) => {
        const m = split(name)
        assert.ok(m, name)
        return m
      })
      assert.equal(legsFilter[2], 'all')
      assert.equal(partitionsFilter[2], 'all')
      for (const [full, postMerge, event, win, mac, base, splitMac] of [
        ['false', 'false', 'pull_request', 'none', 'none', 'main', false],
        ['false', 'false', 'pull_request', 'tests', 'tests', 'main', true],
        ['true', 'false', 'push', 'none', 'none', '', false],
        ['true', 'false', 'pull_request', 'none', 'none', 'main', true],
        ['true', 'false', 'pull_request', 'none', 'none', 'stacked/parent', true],
        ['true', 'true', 'push', 'none', 'none', '', true],
        ['true', 'true', 'schedule', 'none', 'none', '', true]
      ]) {
        const all = rustLegs(
          Object.entries({
            full,
            macos: 'true',
            intel: 'false',
            post_merge: postMerge,
            win,
            mac,
            event,
            base
          })
        )
        const legs = jq(legsFilter[1], all)
        const parts = jq(partitionsFilter[1], all)
        const linuxParts = jq(linuxF[1], parts)
        const byOs = [
          ...linuxParts,
          ...jq(winF[1], parts),
          ...jq(winArmF[1], parts),
          ...jq(macF[1], parts)
        ]
        const where = `${event} full=${full} base=${base}`
        assert.equal(legs.length + parts.length, all.length, where)
        assert.equal(byOs.length, parts.length, where)
        assert.ok(
          legs.every((l) => !l.partition),
          where
        )
        assert.deepEqual(linuxParts, linuxTests(rustLegs(prArgs)), where)
        for (const part of parts.filter((p) => p.os !== 'ubuntu-22.04'))
          assert.deepEqual(
            Object.keys(part).toSorted(),
            ['os', 'part', 'partition', 'tests'],
            where
          )
        const oses = [...new Set(parts.map((p) => p.os))].filter((os) => os !== 'ubuntu-22.04')
        assert.equal(oses.includes('macos-15'), splitMac, where)
        assert.ok(!legs.some((l) => l.os === 'macos-15' && l.tests) || !splitMac, where)
        for (const os of oses) {
          assert.ok(!os.startsWith('macos') || os === 'macos-15', where)
          const n = os === 'macos-15' ? 4 : os === 'windows-2022' ? 10 : 6
          assert.deepEqual(
            parts.filter((p) => p.os === os).map((p) => p.partition),
            Array.from({ length: n }, (_, i) => `${i + 1}/${n}`),
            `${where} ${os}`
          )
        }
      }
    })
  })

  // The legs of rust-legs.jq carry the step groups they run; a step must name one of those groups, so
  // a leg the matrix no longer emits (the old `checks` part) cannot leave steps that never run.
  it('runs every Rust leg step under a step group rust-legs.jq emits', () => {
    const lintAndTest = jobs.slice(
      jobs.indexOf('\n  lint-and-test:\n'),
      jobs.indexOf('\n  rust-tests-linux:\n')
    )
    const legs = readFileSync(join(repo, '.github/actions/ci-tier/rust-legs.jq'), 'utf8')
    const groups = ['lint', 'seams', 'harness', 'budget', 'tests', 'perf', 'models']
    for (const group of groups) assert.match(legs, new RegExp(`\\b${group}: true\\b`), group)
    for (const [, cond] of lintAndTest.matchAll(/^ {8}if: (.*)$/gm)) {
      for (const [, field] of cond.matchAll(/matrix\.([a-z]+)/g))
        assert.ok(['os', 'partition', 'writer', ...groups].includes(field), cond)
      assert.doesNotMatch(cond, /matrix\.part/, cond)
    }
    const liveSeams = lintAndTest.match(/^ {6}LIVE_SEAMS: \$\{\{ (.*) \}\}$/m)[1]
    const enabled = (event_name, full, os) =>
      runInNewContext(liveSeams, {
        github: { event_name },
        needs: { plan: { outputs: { full } } },
        matrix: { os },
        startsWith: (text, prefix) => text.startsWith(prefix)
      })
    for (const os of ['ubuntu-22.04', 'windows-2022']) {
      assert.equal(enabled('pull_request', 'false', os), false)
      assert.equal(enabled('pull_request', 'true', os), true)
      assert.equal(enabled('push', 'true', os), true)
    }
    assert.equal(enabled('pull_request', 'false', 'macos-15'), true)
    for (const name of [
      'Keychain seam, live OS secrets (Linux)',
      'Test (memry-core, read pool contention, release)'
    ])
      assert.match(
        lintAndTest,
        new RegExp(
          `- name: ${name.replace(/[()]/g, '\\$&')}\\n {8}if: .*env\\.LIVE_SEAMS == 'true'`
        ),
        name
      )
  })

  // Retries and the quarantine filter run on the schedule only (#7681): a PR run retries nothing.
  it('retries every nextest run of a scheduled run that tests its SHA', () => {
    const profile = `NEXTEST_PROFILE: \${{ needs.plan.outputs.post_merge == 'true' && 'scheduled' || 'default' }}`
    const ids = [...jobs.matchAll(/^ {2}([a-z0-9-]+):\n/gm)].map((m) => m[1])
    for (const [i, id] of ids.entries()) {
      const start = jobs.indexOf(`\n  ${id}:\n`)
      const end = i + 1 < ids.length ? jobs.indexOf(`\n  ${ids[i + 1]}:\n`) : undefined
      const job = jobs.slice(start, end)
      if (!/cargo nextest run/.test(job)) continue
      assert.ok(job.includes(`\n      ${profile}\n`), id)
      // Only the live seams pick another profile; nothing pins `default` past the job env.
      for (const [run] of job.matchAll(/cargo nextest run[^\n']*/g))
        if (/--profile/.test(run)) assert.match(run, /--profile live /, run)
    }
  })

  // The budget's run step runs the test binary its build step listed (#7745). It must fail on a
  // missing binary, a renamed test and a run that passes nothing, not pass on them.
  it('fails the calendar range budget closed', () => {
    const step = workflow.match(
      /- name: Calendar range budget \(memry-tauri, release\)\n(?: {8}.*\n)*? {8}run: \|\n((?: {10}.*\n)+)/
    )
    const script = step[1].replace(/^ {10}/gm, '')
    const dir = mkdtempSync(join(tmpdir(), 'budget-'))
    try {
      const crates = join(dir, 'crates')
      const deps = join(crates, 'target/release/deps')
      spawnSync('mkdir', ['-p', deps, join(dir, 'apps/desktop/src-tauri'), join(dir, 'tmp')])
      const binary = join(deps, 'calendar-0123abcd')
      // A stand-in for the libtest binary: it runs the one test its arguments name exactly.
      const test = (name, outcome = 'ok') => {
        writeFileSync(
          binary,
          `#!/bin/sh\n[ "$1 $2" = "--exact ${name}" ] || { echo 'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 8 filtered out'; exit 0; }\n` +
            `[ "$(pwd -P)" = "${realpathSync(join(dir, 'apps/desktop/src-tauri'))}" ] || exit 3\n` +
            `echo 'calendar_get_range, one month of 550 items: p50 9.9ms, p95 10.3ms (budget 50 ms x 3)'\n` +
            (outcome === 'ok'
              ? "echo 'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 7 filtered out'\n"
              : "echo 'test result: FAILED. 0 passed; 1 failed'; exit 101\n")
        )
        chmodSync(binary, 0o755)
      }
      const run = (log) => {
        writeFileSync(join(dir, 'tmp/calendar-build.log'), log)
        return spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
          cwd: crates,
          env: { PATH: process.env.PATH, RUNNER_TEMP: join(dir, 'tmp') },
          encoding: 'utf8'
        })
      }
      const built =
        '    Finished `release` profile [optimized] target(s) in 16m 10s\n' +
        '  Executable tests/calendar.rs (target/release/deps/calendar-0123abcd)\n'
      test('calendar_get_range_month_perf')
      const passed = run(built)
      assert.equal(passed.status, 0, passed.stdout + passed.stderr)
      assert.match(passed.stdout, /binary: target\/release\/deps\/calendar-0123abcd/)
      assert.match(passed.stdout, /p95 10\.3ms/)
      // No binary listed, or the listed one is gone.
      assert.equal(run('    Finished `release` profile\n').status, 1)
      assert.equal(run(built.replace('0123abcd', 'ffff')).status, 1)
      // The test was renamed: libtest runs nothing and reports ok.
      test('calendar_get_range_month_perf_renamed')
      assert.equal(run(built).status, 1)
      // The budget was missed.
      test('calendar_get_range_month_perf', 'failed')
      assert.notEqual(run(built).status, 0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('saves the cargo caches only on main', () => {
    const saves = [
      ...workflow.matchAll(/uses: Swatinem\/rust-cache@v2\n(?: {8}.*\n)*? {10}save-if: (.*)\n/g)
    ].map((m) => m[1])
    assert.equal(saves.length, [...workflow.matchAll(/uses: Swatinem\/rust-cache@v2/g)].length)
    // test-archive restores lint-and-test's entry and saves none.
    for (const save of saves)
      if (save !== 'false') assert.match(save, /github\.ref == 'refs\/heads\/main'/, save)
  })

  // Every per-ref save of a large entry fills the repo's 10 GB cache cap and evicts main's
  // cargo entries, which PRs restore. Each cache step of every workflow and local
  // action saves only on main and restores elsewhere.
  it('saves every workflow cache only on main', () => {
    const dirs = [
      '.github/workflows',
      ...readdirSync(join(repo, '.github/actions')).map((a) => `.github/actions/${a}`)
    ]
    const files = dirs.flatMap((dir) =>
      readdirSync(join(repo, dir))
        .filter((f) => /\.ya?ml$/.test(f))
        .map((f) => join(dir, f))
    )
    const feat = /github\.ref == 'refs\/heads\/main'/
    let checked = 0
    for (const file of files) {
      const lines = readFileSync(join(repo, file), 'utf8').split('\n')
      // The step around line i: from its `- ` line to the next item at the same indent.
      const step = (i) => {
        let start = i
        while (!/^\s*- /.test(lines[start])) start--
        const indent = lines[start].search(/-/)
        let end = start + 1
        while (end < lines.length && !(lines[end].search(/\S/) <= indent && lines[end].trim()))
          end++
        return lines.slice(start, end).join('\n')
      }
      for (const [i, line] of lines.entries()) {
        if (/^\s*#/.test(line)) continue
        const where = `${file}:${i + 1}`
        if (/uses: Swatinem\/rust-cache@/.test(line)) {
          const save = step(i).match(/save-if: (.*)/)?.[1] ?? ''
          assert.ok(feat.test(save) || save === 'false', `${where} save-if: ${save}`)
        } else if (/uses: actions\/cache(\/save)?@/.test(line)) {
          const cond = step(i).match(/^\s*(?:- )?if: (.*)$/m)?.[1] ?? ''
          // tesseract-sources saves when its `save` input says so; its callers are checked below.
          assert.ok(feat.test(cond) || cond === "inputs.save == 'true'", `${where} if: ${cond}`)
        } else if (/uses: \.\/\.github\/actions\/tesseract-sources/.test(line)) {
          const save = step(i).match(/save: (.*)/)?.[1] ?? ''
          // The nightly Intel leg restores and never saves.
          assert.ok(feat.test(save) || save === "'false'", `${where} save: ${save}`)
        } else if (/^\s*cache: /.test(line)) {
          assert.match(line, feat, where)
        } else continue
        checked++
      }
    }
    assert.ok(checked > 20, `only ${checked} cache steps found`)
  })
})

// A noop run of each gate workflow runs .github/actions/ci-tier/noop-mirror.sh. The stub `gh` serves
// API pages by URL, and the real script and its jq decide. Each run in `runs` is a real run unless
// `noop`, and the last one is the noop run doing the mirroring.
const mirrors = [
  ['rust-ci.yml', 'Rust CI gate', 'CI tier'],
  ['desktop-ci.yml', 'Desktop CI gate', 'CI tier']
]

function gateStep(text) {
  const all = text.slice(text.indexOf('\njobs:\n'))
  const start = all.indexOf('\n  gate:\n')
  const end = all.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/)
  return all.slice(start, end === -1 ? undefined : start + 1 + end)
}

function mirror(file, runs, { failUrl } = {}) {
  const job = gateStep(readFileSync(join(repo, '.github/workflows', file), 'utf8'))
  const env = Object.fromEntries(
    [...job.matchAll(/^ {10}(GATE|DETECT): (.*)$/gm)].map(([, key, value]) => [key, value])
  )
  const self = runs.length
  const pages = {
    [`repos/o/r/actions/workflows/${file}/runs?head_sha=abc&event=pull_request&per_page=100`]: {
      workflow_runs: runs.map((run, i) => ({
        id: i + 1,
        status: i + 1 === self ? 'in_progress' : (run.status ?? 'completed'),
        run_started_at: `2026-12-16T${String(10 + i).padStart(2, '0')}:00:00Z`
      }))
    }
  }
  for (const [i, run] of runs.entries()) {
    const listed = [
      { name: env.DETECT, status: 'completed', conclusion: run.noop ? 'skipped' : 'success' }
    ]
    if (run.gate) listed.push({ name: env.GATE, status: 'completed', conclusion: run.gate })
    pages[`repos/o/r/actions/runs/${i + 1}/jobs?per_page=100`] = { jobs: listed }
  }
  if (failUrl) delete pages[failUrl]
  const dir = mkdtempSync(join(tmpdir(), 'noop-mirror-'))
  try {
    writeFileSync(join(dir, 'pages.json'), JSON.stringify(pages))
    writeFileSync(
      join(dir, 'gh'),
      [
        '#!/usr/bin/env bash',
        'url=; filter=',
        'while [ $# -gt 0 ]; do case $1 in --jq) filter=$2; shift 2 ;; api|--paginate) shift ;; *) url=$1; shift ;; esac; done',
        'body=$(jq -ce --arg u "$url" \'.[$u]\' "$GH_PAGES") || { echo "no page for $url" >&2; exit 1; }',
        'if [ -n "$filter" ]; then jq -r "$filter" <<<"$body"; else printf "%s\\n" "$body"; fi',
        ''
      ].join('\n')
    )
    chmodSync(join(dir, 'gh'), 0o755)
    const script = job.match(/ {8}run: \|\n((?: {10}.*\n|\n)+)/)[1].replace(/^ {10}/gm, '')
    return spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      cwd: repo,
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        GH_PAGES: join(dir, 'pages.json'),
        MIRROR: 'true',
        REPO: 'o/r',
        WORKFLOW_REF: `o/r/.github/workflows/${file}@refs/pull/1/merge`,
        SHA: 'abc',
        RUN_ID: String(self),
        ...env
      },
      encoding: 'utf8'
    }).status
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('noop gate mirror', () => {
  const mirroring = { noop: true }
  for (const [file, gateName, detect] of mirrors) {
    it(`${file} names its gate and detection jobs for the mirror`, () => {
      const text = readFileSync(join(repo, '.github/workflows', file), 'utf8')
      const job = gateStep(text)
      assert.match(job, new RegExp(`^ {4}name: ${gateName}\\n`, 'm'))
      assert.match(job, new RegExp(`^ {10}GATE: ${gateName}$`, 'm'))
      assert.match(job, new RegExp(`^ {10}DETECT: ${detect}$`, 'm'))
      assert.match(text, new RegExp(`^ {4}name: ${detect}\\n {4}if: `, 'm'))
      assert.match(job, /^ {6}actions: read$/m)
    })

    it(`${file} copies the newest finished real gate`, () => {
      assert.equal(mirror(file, [{ gate: 'success' }, mirroring]), 0)
      assert.equal(mirror(file, [{ gate: 'failure' }, { gate: 'success' }, mirroring]), 0)
      assert.equal(mirror(file, [{ gate: 'cancelled' }, mirroring]), 1)
    })

    it(`${file} never copies a mirror's green over a red real gate`, () => {
      // A noop run's own gate passed after the second real run's gate failed.
      const sequence = [{ gate: 'success' }, { gate: 'failure' }, { noop: true, gate: 'success' }]
      assert.equal(mirror(file, [...sequence, mirroring]), 1)
      assert.equal(mirror(file, [...sequence, { noop: true, gate: 'success' }, mirroring]), 1)
    })

    it(`${file} fails closed while a real run is open, with no real run, or on a failed lookup`, () => {
      assert.equal(mirror(file, [{ gate: 'success' }, { status: 'in_progress' }, mirroring]), 1)
      assert.equal(mirror(file, [{ status: 'queued' }, { gate: 'success' }, mirroring]), 1)
      assert.equal(mirror(file, [mirroring]), 1)
      assert.equal(mirror(file, [{ noop: true, gate: 'success' }, mirroring]), 1)
      assert.equal(
        mirror(file, [{ gate: 'success' }, mirroring], {
          failUrl: 'repos/o/r/actions/runs/1/jobs?per_page=100'
        }),
        1
      )
    })
  }
})
