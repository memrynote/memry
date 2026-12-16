import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const architecture = ['@memry/desktop#typecheck', '@memry/desktop-tauri#typecheck']
const worker = ['@memry/sync-harness#test', '@memry/desktop#test']
const probes = {
  'apps/ios/Memry/App/AppLink.swift': architecture,
  'apps/ios/MemryWidgets/TasksWidgets.swift': architecture,
  'apps/ios/MemryWidgetsShared/QuickAction.swift': architecture,
  'apps/sync-server/src/index.ts': worker,
  'apps/sync-server/migrations/0001_baseline.sql': worker,
  // pretypecheck compares both generated tables. CI checks Rust bindings outside Turbo.
  'crates/memry-desktop-kernel/src/shell/menu_table.generated.rs': [
    '@memry/desktop-tauri#typecheck'
  ],
  'crates/memry-desktop/src/services/ocr_languages/data.generated.rs': [
    '@memry/desktop-tauri#typecheck'
  ],
  'apps/desktop-tauri/src/generated/bindings.ts': ['@memry/desktop-tauri#typecheck'],
  'crates/memry-desktop-kernel/src/shell/menu_spec.rs': ['@memry/desktop-tauri#test'],
  'scripts/release/is-main.mjs': ['@memry/desktop-tauri#typecheck'],
  // vitest `shared` projects include tests of packages neither app declares.
  'packages/article-extract/src/index.ts': ['@memry/desktop#test', '@memry/desktop-tauri#test'],
  // help-docs.ts globs the user guide; updater-rust-fixtures.test.ts reads the Rust fixtures.
  'apps/docs/src/guide/install.md': ['@memry/desktop#test'],
  'crates/memry-desktop/tests/fixtures/electron/updater/memry-config.json': ['@memry/desktop#test'],
  // protocol-chapters.test.ts and crypto-vectors.test.ts.
  'docs/protocol/00-overview-and-versioning.md': [
    '@memry/contracts#test',
    '@memry/desktop#test',
    '@memry/desktop-tauri#test'
  ],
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

const globals = [
  'config/oxlint-typecheck.json',
  'packages/typescript-config/base.json',
  'scripts/typecheck.mjs',
  'pnpm-lock.yaml'
]

// Exercise Turbo with real manifests, without editing a contributor's working files.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'turbo cache-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['-C', dir, 'init', '-q'], { timeout: 10000 })
  const files = [
    '.gitignore',
    'package.json',
    'pnpm-workspace.yaml',
    'turbo.json',
    'scripts/run-turbo.js',
    ...globals,
    ...Object.keys(probes)
  ]
  for (const parent of ['apps', 'packages', 'tests']) {
    for (const name of readdirSync(join(root, parent))) {
      for (const file of ['package.json', 'turbo.json']) {
        const path = join(parent, name, file)
        if (existsSync(join(root, path))) files.push(path)
      }
    }
  }
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    copyFileSync(join(root, file), join(dir, file))
  }
  // The probe runs only Node; pnpm must not install the copied workspace.
  appendFileSync(join(dir, 'pnpm-workspace.yaml'), '\nverifyDepsBeforeRun: false\n')
  return dir
}

function turbo(dir, args, env = {}) {
  return execFileSync(process.execPath, ['scripts/run-turbo.js', ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      HOME: dir,
      USERPROFILE: dir,
      NODE_PATH: join(root, 'node_modules'),
      CI: '',
      TURBO_TELEMETRY_DISABLED: '1',
      TURBO_CACHE_DIR: '',
      ...env
    }
  })
}

it('invalidates each reader independently and ignores replayed package logs', (t) => {
  const dir = fixture(t)
  function hashes() {
    const run = JSON.parse(turbo(dir, ['run', 'typecheck', 'test', '--dry=json']))
    return new Map(run.tasks.map((task) => [task.taskId, task.hash]))
  }
  let before = hashes()
  const logs = join(dir, 'packages/i18n/.turbo')
  mkdirSync(logs)
  writeFileSync(join(logs, 'turbo-typecheck.log'), 'replayed')
  writeFileSync(join(dir, 'crates/memry-desktop/src/lib.rs'), '// unrelated Rust edit')
  assert.deepEqual(hashes(), before)
  const stale = []
  for (const [file, tasks] of Object.entries(probes)) {
    appendFileSync(join(dir, file), '\n')
    const after = hashes()
    for (const task of tasks)
      if (after.get(task) === before.get(task)) stale.push(file + ' -> ' + task)
    const unrelated = file.startsWith('apps/sync-server/')
      ? '@memry/shared#typecheck'
      : '@memry/sync-server#typecheck'
    assert.equal(after.get(unrelated), before.get(unrelated), file)
    before = after
  }
  assert.deepEqual(stale, [])
  for (const file of globals) {
    appendFileSync(join(dir, file), '\n')
    const after = hashes()
    for (const task of ['@memry/contracts#typecheck', '@memry/desktop#test'])
      assert.notEqual(after.get(task), before.get(task), file)
    before = after
  }
})

it('shares a real task across roots only when opted in and respects overrides', (t) => {
  const first = fixture(t)
  const second = fixture(t)
  const home = mkdtempSync(join(tmpdir(), 'turbo home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, USERPROFILE: home }
  const args = ['run', 'test', '--filter=@memry/i18n', '--only']
  for (const dir of [first, second]) {
    writeFileSync(
      join(dir, 'packages/i18n/package.json'),
      JSON.stringify({
        name: '@memry/i18n',
        version: '1.0.0',
        scripts: { test: 'node --version' }
      })
    )
  }
  const cache = join(home, '.cache/memrynote/turbo')
  assert.match(turbo(first, args, env), /cache miss/)
  assert.ok(!existsSync(cache))
  mkdirSync(cache, { recursive: true })
  assert.match(turbo(first, args, env), /cache miss/)
  assert.match(turbo(second, args, env), /cache hit/)
  assert.match(turbo(second, args, { ...env, CI: 'true' }), /cache miss/)
  const override = join(home, 'override')
  assert.match(turbo(first, args, { ...env, TURBO_CACHE_DIR: override }), /cache miss/)
  assert.match(turbo(second, [...args, '--cache-dir', override], env), /cache hit/)
  assert.match(turbo(second, [...args, '--cache-dir=' + join(home, 'empty')], env), /cache miss/)
})

it('only prunes the opted-in cache, oldest entries first, never in CI', (t) => {
  const dir = fixture(t)
  const cache = join(dir, '.cache/memrynote/turbo')
  turbo(dir, ['--version'])
  assert.ok(!existsSync(cache))
  mkdirSync(cache, { recursive: true })
  const archive = join(cache, '0123456789abcdef.tar.zst')
  writeFileSync(archive, '')
  truncateSync(archive, 1024 ** 3 + 1)
  utimesSync(archive, 1, 1)
  writeFileSync(join(cache, 'abcdef0123456789-meta.json'), '{}')
  turbo(dir, ['--version'], { CI: 'true' })
  assert.ok(existsSync(archive))
  turbo(dir, ['--version'])
  assert.deepEqual(readdirSync(cache), ['abcdef0123456789-meta.json'])
})
