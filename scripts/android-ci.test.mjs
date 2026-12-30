import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { matchesGlob } from 'node:path'
import { test } from 'node:test'

const { parse } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('yaml')
const workflow = new URL('../.github/workflows/android-ci.yml', import.meta.url)
const { on } = parse(readFileSync(workflow, 'utf8'))

const cli = 'crates/memry-cli/examples/private_recovery.rs'
const android = 'apps/android/app/src/test/kotlin/com/memrynote/app/seams/SocketConnectionTest.kt'

for (const event of ['pull_request', 'push']) {
  const matches = (file) => on[event].paths.some((pattern) => matchesGlob(file, pattern))

  test(`${event} skips changes outside Android`, () => {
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
    assert.deepEqual(unrelated.filter(matches), [])
  })

  test(`${event} runs for Android inputs, including mixed changes`, () => {
    assert.ok([cli, android].some(matches))
    for (const file of [
      'apps/android/gradle/libs.versions.toml',
      'packages/kotlin/MemryCore/src/main/kotlin/com/memrynote/core/memry_core.kt',
      'crates/memry-core/build-android.sh',
      'crates/memry-core/uniffi.toml',
      'scripts/dev-android.sh',
      'packages/contracts/test-vectors/embedding-input.json',
      '.github/workflows/android-ci.yml',
      '.github/workflows/android-native.yml'
    ]) {
      assert.ok(matches(file), file)
    }
  })
}

test('Android CI limits pushes to main and keeps nightly and manual runs', () => {
  assert.deepEqual(on.push.branches, ['main'])
  assert.deepEqual(on.schedule, [{ cron: '41 3 * * *' }])
  assert.ok(Object.hasOwn(on, 'workflow_dispatch'))
})
