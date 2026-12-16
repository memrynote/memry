import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, test } from 'node:test'
import { run } from './list-leftovers.mjs'

// A git hook exports GIT_DIR and GIT_INDEX_FILE, which would point the fixture's git (and the
// script's) at the outer repo.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name]

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

// A git repo holding `files` (path -> content), all tracked except `untracked`.
function repo(files, untracked = {}) {
  const root = mkdtempSync(join(tmpdir(), 'list-leftovers-'))
  roots.push(root)
  execFileSync('git', ['init', '-q', root])
  for (const [path, text] of Object.entries({ ...files, ...untracked })) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  execFileSync('git', ['-C', root, 'add', '--', ...Object.keys(files)])
  return root
}

// Runs the script and parses its Markdown table into row objects keyed by the header cells.
function list(root, ...args) {
  const out = []
  const errors = []
  const code = run(args, root, { log: (m) => out.push(m), error: (m) => errors.push(m) })
  const lines = out
    .join('\n')
    .split('\n')
    .filter((line) => line.startsWith('| '))
  const cells = (line) => line.slice(2, -2).split(' | ')
  const head = cells(lines[0])
  const rows = lines
    .slice(2)
    .map((line) => Object.fromEntries(cells(line).map((c, i) => [head[i], c])))
  return { code, rows, out: out.join('\n'), errors: errors.join('\n') }
}

const row = (rows, file) => rows.find((r) => r.File === file)

test('a file at the same path is not listed; a same-stem file elsewhere is moved', () => {
  const root = repo({
    'apps/desktop/src/renderer/src/app.tsx': '',
    'apps/desktop-tauri/src/renderer/src/app.tsx': '',
    'apps/desktop/src/main/vault/vault-watcher.ts': '',
    'crates/memry-desktop-kernel/src/vault/vault_watcher.rs': '',
    'apps/desktop/scripts/gen-icons.mjs': '',
    'apps/desktop-tauri/scripts/gen-icons.ts': ''
  })
  const { code, rows, out } = list(root)
  assert.equal(code, 0)
  assert.equal(row(rows, 'src/renderer/src/app.tsx'), undefined)
  assert.deepEqual(row(rows, 'src/main/vault/vault-watcher.ts'), {
    Folder: 'src/main',
    File: 'src/main/vault/vault-watcher.ts',
    Fate: 'moved',
    'Counterpart or reason': 'crates/memry-desktop-kernel/src/vault/vault_watcher.rs',
    'Stem candidates': ''
  })
  assert.equal(
    row(rows, 'scripts/gen-icons.mjs')['Counterpart or reason'],
    'apps/desktop-tauri/scripts/gen-icons.ts'
  )
  assert.match(out, /1 of 3 files have a file at the same path/)
})

test('a file without a counterpart or a reason is missing and fails', () => {
  const root = repo({
    'apps/desktop/src/main/ipc/agent-api-notes.ts': '',
    'apps/desktop/scripts/i18n/check.mjs': ''
  })
  const { code, rows, errors } = list(root)
  assert.equal(code, 1)
  assert.equal(row(rows, 'src/main/ipc/agent-api-notes.ts').Fate, 'missing')
  assert.equal(row(rows, 'scripts/i18n/check.mjs').Fate, 'missing')
  assert.match(errors, /2 missing files/)
})

test('a counterpart counts only when tracked', () => {
  const root = repo(
    { 'apps/desktop/src/main/sync/outbox.ts': '' },
    { 'crates/memry-core/src/sync/outbox.rs': '', 'apps/desktop-tauri/src/main/sync/outbox.ts': '' }
  )
  const { code, rows } = list(root)
  assert.equal(code, 1)
  assert.equal(row(rows, 'src/main/sync/outbox.ts').Fate, 'missing')
})

// The wrong matches REVIEW-6782 found on the repo: a shared stem in an unrelated folder.
test('a same-stem file in another folder is a candidate, not a move', () => {
  const root = repo({
    'apps/desktop/README.md': '',
    'crates/memry-desktop/assets/fonts/noto-color-emoji/README.md': '',
    'apps/desktop/src/main/stickies/text.ts': '',
    'crates/memry-core/src/crdt/body_edit/text.rs': '',
    'apps/desktop/src/main/database/client.ts': '',
    'crates/memry-desktop/src/calendar_providers/google/client.rs': '',
    'crates/memry-desktop/src/readwise/client.rs': '',
    'apps/desktop/src/main/calendar/index.ts': '',
    'apps/desktop-tauri/src/renderer/src/index.ts': ''
  })
  const { code, rows, errors } = list(root)
  assert.equal(code, 1)
  assert.match(errors, /4 missing files/)
  const hint = (file) => [row(rows, file).Fate, row(rows, file)['Stem candidates']]
  assert.deepEqual(hint('README.md'), [
    'missing',
    'crates/memry-desktop/assets/fonts/noto-color-emoji/README.md'
  ])
  assert.deepEqual(hint('src/main/stickies/text.ts'), [
    'missing',
    'crates/memry-core/src/crdt/body_edit/text.rs'
  ])
  assert.deepEqual(hint('src/main/database/client.ts'), [
    'missing',
    'crates/memry-desktop/src/calendar_providers/google/client.rs, crates/memry-desktop/src/readwise/client.rs'
  ])
  assert.deepEqual(hint('src/main/calendar/index.ts'), [
    'missing',
    'apps/desktop-tauri/src/renderer/src/index.ts'
  ])
})

test('two same-stem files in a folder of the same name are candidates, not a move', () => {
  const root = repo({
    'apps/desktop/src/main/sync/queue.ts': '',
    'crates/memry-core/src/sync/queue.rs': '',
    'crates/memry-desktop-kernel/src/sync/queue.rs': ''
  })
  const { code, rows } = list(root)
  assert.equal(code, 1)
  assert.equal(row(rows, 'src/main/sync/queue.ts').Fate, 'missing')
  assert.match(row(rows, 'src/main/sync/queue.ts')['Stem candidates'], /memry-core.*memry-desktop/)
})

test('electron-builder configs, playwright config, native/ and build/ are deleted by design', () => {
  const root = repo({
    'apps/desktop/config/electron-builder.yml': '',
    'apps/desktop/config/electron-builder.staged-local-mac.yml': '',
    'apps/desktop/electron-builder.env.example': '',
    'apps/desktop/config/playwright.config.ts': '',
    'apps/desktop/electron.vite.config.ts': '',
    'apps/desktop/native/eventkit/main.swift': '',
    'apps/desktop/build/installer.nsh': ''
  })
  const { code, rows } = list(root)
  assert.equal(code, 0)
  assert.equal(rows.length, 7)
  for (const r of rows) {
    assert.equal(r.Fate, 'deleted-by-design', r.File)
    assert.notEqual(r['Counterpart or reason'], '', r.File)
  }
  assert.match(row(rows, 'config/playwright.config.ts')['Counterpart or reason'], /WebdriverIO/)
  // A reason covers its own paths only: another config file still needs a counterpart.
  const other = list(repo({ 'apps/desktop/config/vitest.config.ts': '' }))
  assert.equal(other.code, 1)
})

test('rows group by top-level folder, src/ by its second segment', () => {
  const root = repo({
    'apps/desktop/tests/utils/render.ts': '',
    'apps/desktop/README.md': '',
    'apps/desktop/src/preload/bridge.ts': '',
    'apps/desktop/src/main/a.ts': '',
    'apps/desktop/scripts/z.mjs': '',
    'apps/desktop/src/main/b.ts': ''
  })
  assert.deepEqual(
    list(root).rows.map((r) => [r.Folder, r.File]),
    [
      ['.', 'README.md'],
      ['scripts', 'scripts/z.mjs'],
      ['src/main', 'src/main/a.ts'],
      ['src/main', 'src/main/b.ts'],
      ['src/preload', 'src/preload/bridge.ts'],
      ['tests', 'tests/utils/render.ts']
    ]
  )
})

test('--readers lists each reader with a fate and fails on a blank one', () => {
  const root = repo({
    'apps/desktop/scripts/i18n/check.mjs': '',
    'apps/desktop-tauri/scripts/i18n/check.mjs': '',
    'docs/guide.md': 'Run apps/desktop/scripts/i18n/check.mjs.\nSee apps/desktop/scripts/i18n/.\n',
    'crates/memry-core/src/notes.rs': '// Port of apps/desktop/src/main/notes/save.ts:40\n',
    'crates/memry-desktop/tests/fixtures/gen-vault-vectors.mjs':
      "import x from '../../../../apps/desktop/src/main/vault/frontmatter.ts'\n",
    'crates/memry-ml/tests/golden/generate.mjs': '// reads apps/desktop/build/icon.png\n',
    '.github/workflows/release.yml': 'icon: apps/desktop/build/icon.ico\n',
    'packages/swift/Generated/core.swift': 'a\0b\n// apps/desktop/src/main/c.ts\n',
    'docs/a:b.md': 'apps/desktop/scripts/i18n/check.mjs\n',
    'apps/desktop/package.json': '"apps/desktop/build/icon.ico"\n',
    'apps/cli/src/a.ts': '// apps/desktop/src/main/a.ts\n',
    'release-notes/v1.md': 'apps/desktop/src/main/a.ts\n',
    'package.json':
      '"dev:desktop": "pnpm --filter @memry/desktop dev",\n' +
      '"typecheck": "pnpm --filter=@memry/desktop typecheck && pnpm --filter @memry/desktop-tauri x"\n',
    '.github/workflows/ci.yml':
      'run: pnpm --filter @memry/desktop ipc:check\nworking-directory: apps/desktop\n',
    'scripts/check.js': "const app = path.resolve(repoRoot, 'apps/desktop')\n",
    'docs/dev.md': 'pnpm --filter @memry/desktop dev\n'
  })
  const { code, rows, errors } = list(root, '--readers')
  assert.equal(code, 1)
  const fate = (reader, line) => rows.find((r) => r.Reader === reader && r.Line === line)?.Fate
  assert.equal(fate('docs/guide.md', '1'), 'same path in apps/desktop-tauri/')
  assert.equal(
    rows.find((r) => r.Reader === 'docs/guide.md' && r.Line === '1').Path,
    'apps/desktop/scripts/i18n/check.mjs'
  )
  assert.equal(fate('docs/guide.md', '2'), 'same path in apps/desktop-tauri/')
  // A citation in Rust gets its fate by hand: a Rust test may read the file at run time.
  assert.equal(fate('crates/memry-core/src/notes.rs', '1'), '')
  assert.match(
    fate('crates/memry-desktop/tests/fixtures/gen-vault-vectors.mjs', '1'),
    /^generator deleted/
  )
  assert.match(fate('crates/memry-ml/tests/golden/generate.mjs', '1'), /^generator deleted/)
  assert.equal(fate('.github/workflows/release.yml', '1'), '')
  // A binary file and a colon in a file name still give one row each.
  assert.equal(
    rows.find((r) => r.Reader === 'packages/swift/Generated/core.swift').Path,
    'apps/desktop/src/main/c.ts'
  )
  assert.equal(fate('docs/a:b.md', '1'), 'same path in apps/desktop-tauri/')
  assert.deepEqual(
    rows.map((r) => r.Reader).filter((r) => /^(apps\/desktop|apps\/cli|release-notes)\//.test(r)),
    []
  )
  // The folder named alone, and each --filter @memry/desktop command of package.json and .github.
  assert.deepEqual(
    rows
      .filter((r) => /^(package\.json|\.github\/workflows\/ci|scripts|docs\/dev)/.test(r.Reader))
      .map((r) => [r.Reader, r.Line, r.Path, r.Fate]),
    [
      ['.github/workflows/ci.yml', '2', 'apps/desktop', ''],
      ['scripts/check.js', '1', 'apps/desktop', ''],
      ['.github/workflows/ci.yml', '1', '--filter @memry/desktop ipc:check', ''],
      ['package.json', '1', '--filter @memry/desktop dev', ''],
      ['package.json', '2', '--filter=@memry/desktop typecheck', '']
    ]
  )
  assert.match(errors, /8 readers without a fate/)
})

test('--readers passes when every reader has a fate, and with no readers', () => {
  const root = repo({
    'apps/desktop-tauri/AGENTS.md': '',
    'docs/a.md': 'apps/desktop/AGENTS.md\n'
  })
  assert.equal(list(root, '--readers').code, 0)
  assert.deepEqual(list(repo({ 'docs/a.md': 'nothing\n' }), '--readers').code, 0)
})
