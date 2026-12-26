import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ALLOWLIST_PATH,
  CONTENT_PATTERNS,
  PATH_PATTERNS,
  checkNoElectron,
  gitFiles
} from './check-no-electron.mjs'

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'check-no-electron.mjs')

// One line per content pattern, so a pattern added without a sample fails below.
const CONTENT_SAMPLES = {
  '@memry/desktop-tauri': 'pnpm --filter @memry/desktop-tauri dev',
  'desktop-tauri': 'cd apps/desktop-tauri',
  'apps/desktop/src/main': 'see apps/desktop/src/main/index.ts',
  'apps/desktop/src/preload': 'see apps/desktop/src/preload/index.ts',
  'window.api': 'await window.api.notes.list()',
  'electron-vite': 'electron-vite build',
  ELECTRON_RUN_AS_NODE: 'ELECTRON_RUN_AS_NODE=1 node x.js',
  "from 'electron'": "import { app } from 'electron'",
  '@playwright/test': "import { test } from '@playwright/test'",
  'playwright-memry': 'use the playwright-memry MCP',
  '@memry/app-core': 'depends on @memry/app-core',
  '@memry/rpc': "import { notes } from '@memry/rpc/notes'",
  '@memry/sync-client': "import { push } from '@memry/sync-client'"
}

const tempDirs = []
test.after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

/** A temp git repo holding `tree` (path -> string or Buffer), every file tracked. */
function repo(tree) {
  const dir = mkdtempSync(join(tmpdir(), 'check-no-electron-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  for (const [path, content] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  execFileSync('git', ['add', '--all'], { cwd: dir })
  return dir
}

function scan(tree, allowlist = []) {
  const dir = repo(tree)
  return checkNoElectron({
    files: gitFiles(dir),
    read: (file) => readFileSync(join(dir, file)),
    allowlist
  })
}

test('each banned path fails, with the path pattern named', () => {
  const samples = [
    ['^apps/desktop-tauri/', 'apps/desktop-tauri/src/main.tsx'],
    ['electron-builder', 'config/electron-builder.yml'],
    ['electron.vite', 'apps/desktop/electron.vite.config.ts'],
    ['playwright.config', 'apps/desktop/playwright.config.ts'],
    ['electron', 'scripts/Electron-notes.md'],
    ...PATH_PATTERNS[1].name
      .match(/\(([^)]+)\)/)[1]
      .split('|')
      .map((pkg) => [PATH_PATTERNS[1].name, `packages/${pkg}/src/index.ts`])
  ]
  assert.equal(samples.filter(([pattern]) => pattern === PATH_PATTERNS[1].name).length, 10)
  for (const { name } of PATH_PATTERNS) {
    assert.ok(
      samples.some(([pattern]) => pattern === name),
      `no sample for ${name}`
    )
  }
  const tree = Object.fromEntries(samples.map(([, file]) => [file, 'clean\n']))
  tree['apps/desktop/src/renderer/main.tsx'] = 'clean\n'
  const { violations } = scan(tree)
  assert.ok(
    !violations.some((violation) => violation.file === 'apps/desktop/src/renderer/main.tsx')
  )
  for (const [pattern, file] of samples) {
    assert.ok(
      violations.some(
        (violation) =>
          violation.file === file && violation.line === null && violation.pattern === pattern
      ),
      `${file} should fail ${pattern}: ${JSON.stringify(violations)}`
    )
  }
})

test('each banned content pattern fails with its line', () => {
  assert.deepEqual(
    CONTENT_PATTERNS.map(({ name }) => name).toSorted(),
    Object.keys(CONTENT_SAMPLES).toSorted()
  )
  const lines = Object.entries(CONTENT_SAMPLES)
  const { violations } = scan({
    'README.md': `clean first line\n${lines.map(([, line]) => line).join('\n')}\n`
  })
  lines.forEach(([pattern, line], index) => {
    assert.ok(
      violations.some(
        (violation) =>
          violation.file === 'README.md' &&
          violation.line === index + 2 &&
          violation.pattern === pattern
      ),
      `${line} should fail ${pattern}: ${JSON.stringify(violations)}`
    )
  })
  assert.deepEqual(
    scan({ 'a.ts': "window.apiKey = 1\nimport x from 'electron-store'\n" }).violations,
    []
  )
})

test('an allowlisted line passes; the entry covers only its path and pattern', () => {
  const tree = { 'README.md': 'uses @memry/app-core\n', 'docs/other.md': 'uses @memry/app-core\n' }
  const { violations, problems } = scan(tree, [
    { path: 'README.md', pattern: '@memry/app-core', reason: 'history of the package split' }
  ])
  assert.deepEqual(problems, [])
  assert.deepEqual(violations, [{ file: 'docs/other.md', line: 1, pattern: '@memry/app-core' }])
})

test('a glob entry without a pattern covers every hit under a matching directory', () => {
  const { violations, problems } = scan(
    {
      'crates/memry-desktop/tests/fixtures/electron-vault/a.md': 'note\n',
      'crates/memry-desktop/tests/fixtures/electron/profile.json': '{}\n'
    },
    [
      {
        path: 'crates/memry-desktop/tests/fixtures/electron*',
        reason: 'Electron profile import evidence'
      }
    ]
  )
  assert.deepEqual(violations, [])
  assert.deepEqual(problems, [])
})

test('an allowlist entry without a reason fails', () => {
  for (const entry of [
    { path: 'README.md', pattern: '@memry/app-core' },
    { path: 'README.md', pattern: '@memry/app-core', reason: '  ' }
  ]) {
    const { violations, problems } = scan({ 'README.md': 'uses @memry/app-core\n' }, [entry])
    assert.deepEqual(violations, [])
    assert.deepEqual(problems, ['allowlist entry 0 (README.md): missing reason'])
  }
})

test('a stale allowlist entry fails', () => {
  const { problems } = scan({ 'README.md': 'clean\n' }, [
    { path: 'README.md', pattern: '@memry/app-core', reason: 'was here once' },
    { path: 'gone/**', reason: 'deleted folder' }
  ])
  assert.deepEqual(problems, [
    'allowlist entry 0 (README.md): matches nothing; delete the entry',
    'allowlist entry 1 (gone/**): matches nothing; delete the entry'
  ])
})

test('binary files are skipped', () => {
  const binary = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]),
    Buffer.from('window.api @memry/rpc')
  ])
  assert.deepEqual(scan({ 'assets/logo.png': binary }).violations, [])
})

test('skipped trees and history lines are not scanned for content', () => {
  const line = 'from @memry/app-core\n'
  assert.deepEqual(
    scan({
      'pnpm-lock.yaml': line,
      'release-notes/v1.md': line,
      'apps/docs/src/guide.md': line,
      'packages/contracts/test-vectors/x.json': line,
      'crates/memry-core/src/a.rs': '// ported from apps/desktop/src/main/sync.ts\n',
      'apps/ios/Memry/A.swift': '/// see @memry/rpc\n',
      'packages/contracts/scripts/a.ts': "const oracle = 'electron-final desktop-tauri'\n"
    }).violations,
    []
  )
  assert.deepEqual(
    scan({ 'scripts/a.mjs': '// ported from apps/desktop/src/main/sync.ts\n' }).violations,
    [{ file: 'scripts/a.mjs', line: 1, pattern: 'apps/desktop/src/main' }]
  )
  assert.deepEqual(
    scan({ 'crates/memry-core/src/a.rs': 'let p = "apps/desktop/src/main";\n' }).violations,
    [{ file: 'crates/memry-core/src/a.rs', line: 1, pattern: 'apps/desktop/src/main' }]
  )
})

test('the CLI prints file:line pattern, exits 1, and passes once the hit is allowlisted', () => {
  const dir = repo({ 'README.md': 'intro\nawait window.api.ping()\n', [ALLOWLIST_PATH]: '[]\n' })
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  copyFileSync(script, join(dir, 'scripts/check-no-electron.mjs'))
  copyFileSync(
    script.replace(/\.mjs$/, '.test.mjs'),
    join(dir, 'scripts/check-no-electron.test.mjs')
  )
  execFileSync('git', ['add', '--all'], { cwd: dir })
  const run = (...args) =>
    spawnSync(process.execPath, [join(dir, 'scripts/check-no-electron.mjs'), ...args], {
      cwd: join(dir, 'scripts'),
      encoding: 'utf8'
    })

  const failing = run()
  assert.equal(failing.status, 1)
  assert.match(failing.stderr, /^README\.md:2 window\.api$/m)

  const seed = run('--seed')
  assert.equal(seed.status, 0)
  const draft = JSON.parse(seed.stdout)
  assert.deepEqual(draft, [{ path: 'README.md', pattern: 'window.api', reason: '' }])

  writeFileSync(join(dir, ALLOWLIST_PATH), JSON.stringify(draft))
  assert.match(run().stderr, /allowlist entry 0 \(README\.md\): missing reason/)

  draft[0].reason = 'quotes the removed bridge'
  writeFileSync(join(dir, ALLOWLIST_PATH), JSON.stringify(draft))
  const passing = run()
  assert.equal(passing.status, 0, passing.stderr)
  assert.match(passing.stdout, /check-no-electron: passed/)
})

test('an allowlist entry for a file a sparse checkout leaves out is not stale', () => {
  const allowlist = [
    { path: 'marketing/scenes.mjs', pattern: 'window.api', reason: 'quotes the removed bridge' }
  ]
  const dir = repo({
    'marketing/scenes.mjs': 'await window.api.ping()\n',
    'scripts/check-no-electron.mjs': readFileSync(script),
    [ALLOWLIST_PATH]: JSON.stringify(allowlist)
  })
  const run = () =>
    spawnSync(process.execPath, [join(dir, 'scripts/check-no-electron.mjs')], { encoding: 'utf8' })
  const git = (...args) => execFileSync('git', args, { cwd: dir })
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'seed')

  git('sparse-checkout', 'set', '--no-cone', '/*', '!/marketing/')
  const sparse = run()
  assert.equal(sparse.status, 0, sparse.stderr)

  git('sparse-checkout', 'disable')
  writeFileSync(join(dir, 'marketing/scenes.mjs'), 'nothing left\n')
  assert.match(run().stderr, /allowlist entry 0 \(marketing\/scenes\.mjs\): matches nothing/)
})
