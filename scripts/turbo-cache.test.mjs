// Turbo shares one local cache between all worktrees (scripts/run-turbo.js), so a stale hit can
// replay a pass recorded on another branch. These tests prove the cached typecheck and test tasks hash each file outside
// their package that they read: edit it, and the task's hash changes.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'

const root = new URL('..', import.meta.url).pathname
const { pruneCache } = createRequire(import.meta.url)('./run-turbo.js')

// file -> the tasks that read it from outside their package, and who reads it.
const probes = {
  // desktop-tauri pretypecheck: `ipc:check` builds memry-tauri-bindings from the crates. When
  // pretypecheck runs only `ipc:check:tables` (#7741), this and the .cargo probe can go.
  'crates/memry-desktop/src/lib.rs': ['@memry/desktop-tauri#typecheck'],
  // ...with the root cargo config (cargo reads .cargo/ from the working directory up).
  '.cargo/config.toml': ['@memry/desktop-tauri#typecheck'],
  // ...and `ipc:check:tables` imports it.
  'scripts/release/is-main.mjs': ['@memry/desktop-tauri#typecheck'],
  // vitest `shared` projects include tests of packages neither app declares.
  'packages/article-extract/src/index.ts': ['@memry/desktop#test', '@memry/desktop-tauri#test'],
  // help-docs.ts globs the user guide; updater-rust-fixtures.test.ts reads the Rust fixtures.
  'apps/docs/src/guide/install.md': ['@memry/desktop#test'],
  'crates/memry-desktop/tests/fixtures/electron/updater/memry-config.json': ['@memry/desktop#test'],
  // protocol-chapters.test.ts and crypto-vectors.test.ts.
  'docs/protocol/00-overview-and-versioning.md': ['@memry/contracts#test'],
  'apps/desktop/src/main/crypto/keys.ts': ['@memry/contracts#test'],
  // project-links.test.ts imports desktop main modules.
  'apps/desktop/src/main/tasks/capture-url.ts': ['@memry/cli#test'],
  // A package edit misses for the package and its dependents.
  'packages/i18n/src/index.ts': [
    '@memry/i18n#typecheck',
    '@memry/desktop#typecheck',
    '@memry/desktop-tauri#typecheck'
  ]
}
// Tasks none of the probes reach: they keep their hash.
const untouched = ['@memry/contracts#typecheck', '@memry/sync-server#typecheck']

function dryRun() {
  const packages = new Set(
    [...Object.values(probes).flat(), ...untouched].map((t) => t.split('#')[0])
  )
  const result = spawnSync(
    process.execPath,
    [
      join(root, 'scripts/run-turbo.js'),
      'run',
      'typecheck',
      'test',
      '--dry=json',
      ...[...packages].map((name) => `--filter=${name}`)
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
  )
  assert.equal(result.status, 0, result.stderr)
  const run = JSON.parse(result.stdout)
  return { run, tasks: new Map(run.tasks.map((task) => [task.taskId, task])) }
}

describe('turbo task hashes', () => {
  it('hash the root configs and tool versions typecheck reads', () => {
    const { run } = dryRun()
    for (const file of [
      'config/oxlint-typecheck.json',
      'packages/typescript-config/base.json',
      'scripts/typecheck.mjs',
      'pnpm-lock.yaml'
    ])
      assert.ok(file in run.globalCacheInputs.files, file)
  })

  it('change when a file a task reads outside its package changes, and hash it', () => {
    const before = dryRun().tasks
    const originals = new Map(Object.keys(probes).map((f) => [f, readFileSync(join(root, f))]))
    let after
    try {
      for (const file of originals.keys()) appendFileSync(join(root, file), '\n')
      after = dryRun().tasks
    } finally {
      for (const [file, bytes] of originals) writeFileSync(join(root, file), bytes)
    }
    for (const task of untouched) assert.equal(after.get(task).hash, before.get(task).hash, task)
    // One edit can change a task through another probe (the crates and i18n edits reach
    // desktop-tauri both ways), so each probe must also be an input of the task itself.
    const unhashed = Object.entries(probes).flatMap(([file, tasks]) =>
      tasks
        .filter(
          (id) =>
            !(
              relative(join(root, before.get(id).directory), join(root, file)) in
              before.get(id).inputs
            )
        )
        .map((id) => `${file} -> ${id}`)
    )
    assert.deepEqual(unhashed, [])
    const stale = Object.entries(probes).flatMap(([file, tasks]) =>
      tasks
        .filter((task) => after.get(task).hash === before.get(task).hash)
        .map((task) => `${file} -> ${task}`)
    )
    assert.deepEqual(stale, [])
  })
})

describe('pruneCache', () => {
  const day = 24 * 60 * 60 * 1000
  function cache(entries) {
    const dir = mkdtempSync(join(tmpdir(), 'turbo-cache-'))
    for (const [hash, size, ageDays] of entries)
      for (const name of [`${hash}.tar.zst`, `${hash}-meta.json`]) {
        writeFileSync(join(dir, name), Buffer.alloc(size / 2))
        const time = new Date(Date.now() - ageDays * day)
        utimesSync(join(dir, name), time, time)
      }
    return dir
  }

  it('deletes the oldest entries until the cache is under the cap', () => {
    const dir = cache([
      ['aa', 100, 3],
      ['bb', 100, 2],
      ['cc', 100, 1]
    ])
    assert.deepEqual(pruneCache(dir, 150), ['aa', 'bb'])
    assert.deepEqual(readdirSync(dir).toSorted(), ['.pruned', 'cc-meta.json', 'cc.tar.zst'])
  })

  it('runs at most once a day', () => {
    const dir = cache([['aa', 100, 3]])
    assert.deepEqual(pruneCache(dir, 1000), [])
    assert.deepEqual(pruneCache(dir, 10), [])
    assert.deepEqual(pruneCache(dir, 10, Date.now() + day + 1000), ['aa'])
  })
})
