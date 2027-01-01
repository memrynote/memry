import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { parse } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('yaml')
const repo = new URL('..', import.meta.url)
const workflow = (name) =>
  parse(readFileSync(new URL(`.github/workflows/${name}.yml`, repo), 'utf8'))
const rust = workflow('rust-ci')
const step = rust.jobs.plan.steps.find(({ id }) => id === 'android')
const cli = 'crates/memry-cli/examples/private_recovery.rs'
const android = 'apps/android/app/src/test/kotlin/com/memrynote/app/seams/SocketConnectionTest.kt'

function matches(files, event = 'pull_request') {
  const dir = mkdtempSync(join(tmpdir(), 'android-paths-'))
  const output = join(dir, 'output')
  try {
    if (files) {
      const entries = files.map((file) => (typeof file === 'string' ? { filename: file } : file))
      writeFileSync(
        join(dir, 'ci-tier-pr-files.jsonl'),
        entries.map((entry) => JSON.stringify(entry)).join('\n')
      )
    }
    execFileSync('bash', ['-eo', 'pipefail', '-c', step.run], {
      cwd: repo,
      env: {
        PATH: process.env.PATH,
        ...step.env,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output,
        BEFORE: '',
        GITHUB_EVENT_NAME: event
      }
    })
    return readFileSync(output, 'utf8').trim() === 'changed=true'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test(`Android CI skips changes outside Android`, () => {
  const unrelated = [
    cli,
    'crates/memry-core/src/lib.rs',
    'crates/Cargo.lock',
    'apps/desktop/package.json',
    'apps/ios/Memry/Features/Settings/GeneralScreen.swift',
    'apps/sync-server/src/services/auth.ts',
    'packages/contracts/test-vectors/embedding-input-electron.json',
    'scripts/check-architecture-boundaries.js',
    'scripts/check-line-ceilings.mjs'
  ]
  assert.equal(matches(unrelated), false)
})

test(`Android CI runs for Android inputs, including mixed changes`, () => {
  assert.ok(matches([cli, android]))
  for (const file of [
    'apps/android/gradle/libs.versions.toml',
    'packages/kotlin/MemryCore/src/main/kotlin/com/memrynote/core/memry_core.kt',
    'crates/memry-core/build-android.sh',
    'crates/memry-core/uniffi.toml',
    'scripts/dev-android.sh',
    'packages/contracts/test-vectors/embedding-input.json',
    '.github/workflows/android-app.yml',
    '.github/workflows/android-ci.yml',
    '.github/workflows/android-native.yml'
  ]) {
    assert.ok(matches([file]), file)
  }
})

test('a rename out of Android or a missing file list still runs app checks', () => {
  assert.ok(matches([{ filename: cli, previous_filename: android }]))
  assert.ok(matches())
})

test('a push replacing pending Android work compares against the last passing push', () => {
  assert.equal(step.env.BEFORE, '${{ steps.tier.outputs.push_base }}')
  assert.ok(matches(undefined, 'push'))
})

test('Android CI limits pushes to main and keeps nightly and manual coverage on both APIs', () => {
  const { on, jobs } = workflow('android-ci')
  assert.deepEqual(rust.on.push.branches, ['main'])
  assert.deepEqual(on.schedule, [{ cron: '41 3 * * *' }])
  assert.ok(Object.hasOwn(on, 'workflow_dispatch'))
  assert.equal(jobs.android.with.minimum, true)
  assert.equal(jobs.android.uses, rust.jobs['android-app'].uses)
})

test('iOS-only PRs into main start the build and shards on the same framework', () => {
  for (const id of ['ios-unit-build', 'ios-unit-tests']) {
    const job = rust.jobs[id]
    assert.equal(job.needs, 'ios-framework')
    assert.equal(job.if, undefined)
  }
})
