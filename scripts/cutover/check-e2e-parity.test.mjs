import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { run } from './check-e2e-parity.mjs'

const PARITY = 'apps/desktop-tauri/e2e/PARITY.md'
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const touch = (root, path) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), '')
}
const electron = (root, stem) => touch(root, `apps/desktop/tests/e2e/${stem}.e2e.ts`)
const tauri = (root, path) => touch(root, `apps/desktop-tauri/e2e/${path}`)

// A repo with Electron specs a, b and c, and a Tauri port of a.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'e2e-parity-'))
  roots.push(root)
  for (const stem of ['a', 'b', 'c']) electron(root, stem)
  tauri(root, 'specs/notes/a.e2e.ts')
  return root
}

function check(root, ...args) {
  const errors = []
  const code = run(args, root, { log: () => {}, error: (message) => errors.push(message) })
  return { code, errors: errors.join('\n') }
}

const parity = (root) => readFileSync(join(root, PARITY), 'utf8')
const row = (root, stem) =>
  parity(root)
    .split('\n')
    .find((line) => line.startsWith(`| \`${stem}\` `))
    ?.split('|')
    .slice(1, -1)
    .map((cell) => cell.trim())

// Hand-edits one row's Tauri and Reason cells, then regenerates the file as an editor would.
function edit(root, stem, cells) {
  const text = parity(root).replace(
    new RegExp(`^\\| \`${stem}\` .*$`, 'm'),
    `| \`${stem}\` | ${cells} |`
  )
  writeFileSync(join(root, PARITY), text)
  return check(root, '--write')
}

test('the committed ledger lists every Electron spec and matches both suites', () => {
  assert.deepEqual(check(undefined), { code: 0, errors: '' })
})

test('a spec without a row fails until --write adds it, as a port or as pending', () => {
  const root = fixture()
  const missing = check(root)
  assert.equal(missing.code, 1)
  for (const stem of ['a', 'b', 'c']) assert.match(missing.errors, new RegExp(`${stem}: no row`))

  assert.deepEqual(check(root, '--write'), { code: 0, errors: '' })
  assert.deepEqual(row(root, 'a'), ['`a`', '`specs/notes/a.e2e.ts`', ''])
  assert.deepEqual(row(root, 'b'), ['`b`', 'pending', ''])
  assert.deepEqual(check(root), { code: 0, errors: '' })

  electron(root, 'd')
  assert.match(check(root).errors, /d: no row/)
})

test('--strict fails on every pending row', () => {
  const root = fixture()
  check(root, '--write')
  const strict = check(root, '--strict')
  assert.equal(strict.code, 1)
  assert.match(strict.errors, /b: pending \(--strict\)/)
  assert.match(strict.errors, /c: pending \(--strict\)/)
  assert.doesNotMatch(strict.errors, /a: /)
})

test('a pending row whose port landed passes as info; --strict fails and --write fills it', () => {
  const root = fixture()
  check(root, '--write')
  assert.equal(edit(root, 'c', 'pending | waits on a hook').code, 0)
  tauri(root, 'specs/tasks/b.e2e.ts')

  const logs = []
  const errors = []
  const code = run([], root, { log: (m) => logs.push(m), error: (m) => errors.push(m) })
  assert.deepEqual({ code, errors }, { code: 0, errors: [] })
  assert.match(logs.join('\n'), /b: row says pending, but specs\/tasks\/b\.e2e\.ts exists/)

  const strict = check(root, '--strict')
  assert.equal(strict.code, 1)
  assert.match(strict.errors, /b: row says pending, but specs\/tasks\/b\.e2e\.ts exists/)
  check(root, '--write')
  assert.deepEqual(row(root, 'b'), ['`b`', '`specs/tasks/b.e2e.ts`', ''])
  assert.deepEqual(row(root, 'c'), ['`c`', 'pending', 'waits on a hook'])
  assert.deepEqual(check(root), { code: 0, errors: '' })
})

// Port PRs land in parallel, each running --write from the same base: each must change only its
// own row, so that two of them merge without a conflict.
test('two independent --write fills touch disjoint lines', () => {
  const root = fixture()
  electron(root, 'd')
  check(root, '--write')
  const base = parity(root)
  const filled = (path) => {
    writeFileSync(join(root, PARITY), base)
    tauri(root, path)
    assert.equal(check(root, '--write').code, 0)
    rmSync(join(root, 'apps/desktop-tauri/e2e', path))
    return parity(root).split('\n')
  }
  const lines = base.split('\n')
  const changed = (after) => {
    assert.equal(after.length, lines.length)
    return after.flatMap((line, i) => (line === lines[i] ? [] : [i]))
  }
  const b = changed(filled('specs/tasks/b.e2e.ts'))
  const d = changed(filled('specs/a-much-longer-folder-than-any-other/nested/d.e2e.ts'))
  assert.equal(b.length, 1)
  assert.equal(d.length, 1)
  assert.notEqual(b[0], d[0])
})

test('dropped takes only a reason from the fixed list, and the CRDT store reason only its specs', () => {
  const root = fixture()
  electron(root, 'crdt-store-late-open')
  check(root, '--write')

  assert.equal(edit(root, 'b', 'dropped | electron-updater: checks the feed URL').code, 0)
  assert.equal(edit(root, 'crdt-store-late-open', 'dropped | crdt-store-process').code, 0)
  assert.deepEqual(check(root), { code: 0, errors: '' })

  const unknown = edit(root, 'c', 'dropped | flaky on CI')
  assert.equal(unknown.code, 1)
  assert.match(unknown.errors, /c: dropped needs a reason from: electron-updater, /)
  const crdt = edit(root, 'c', 'dropped | crdt-store-process')
  assert.equal(crdt.code, 1)
  assert.match(crdt.errors, /c: crdt-store-process drops only crdt-store-late-open, /)
  assert.match(edit(root, 'c', 'dropped |').errors, /c: dropped needs a reason/)
})

test('a dropped spec whose port exists fails', () => {
  const root = fixture()
  check(root, '--write')
  const ported = edit(root, 'a', 'dropped | pdfjs-worker-chromium')
  assert.equal(ported.code, 1)
  assert.match(ported.errors, /a: dropped, but specs\/notes\/a\.e2e\.ts exists/)
})

test('a port under another stem needs an existing path and a reason', () => {
  const root = fixture()
  check(root, '--write')
  tauri(root, 'specs/shell/tray.e2e.ts')

  const bare = edit(root, 'b', '`specs/shell/tray.e2e.ts` |')
  assert.equal(bare.code, 1)
  assert.match(bare.errors, /b: specs\/shell\/tray\.e2e\.ts has another stem; say in Reason/)
  assert.equal(edit(root, 'b', '`specs/shell/tray.e2e.ts` | close hides the window').code, 0)
  assert.deepEqual(check(root), { code: 0, errors: '' })

  assert.match(
    edit(root, 'c', '`specs/shell/gone.e2e.ts` | x').errors,
    /c: .*gone.* does not exist/
  )
  assert.match(
    edit(root, 'c', '`specs/../../c.e2e.ts` | x').errors,
    /c: Tauri spec .* is not specs/
  )
  assert.match(edit(root, 'c', 'ported |').errors, /c: Tauri spec "ported" is not specs/)
})

test('a row for a removed Electron spec fails until --write drops it', () => {
  const root = fixture()
  check(root, '--write')
  rmSync(join(root, 'apps/desktop/tests/e2e/b.e2e.ts'))

  const stale = check(root)
  assert.equal(stale.code, 1)
  assert.match(stale.errors, /b: no Electron spec apps\/desktop\/tests\/e2e\/b\.e2e\.ts/)
  check(root, '--write')
  assert.equal(row(root, 'b'), undefined)
  assert.deepEqual(check(root), { code: 0, errors: '' })
})

test('two Tauri specs with one stem need the row to name one', () => {
  const root = fixture()
  tauri(root, 'specs/notes/b.e2e.ts')
  tauri(root, 'specs/tasks/b.e2e.ts')
  const ambiguous = check(root, '--write')
  assert.equal(ambiguous.code, 1)
  assert.match(ambiguous.errors, /b: specs\/notes\/b\.e2e\.ts and specs\/tasks\/b\.e2e\.ts share/)
  assert.equal(edit(root, 'b', '`specs/tasks/b.e2e.ts` |').code, 0)
})

test('a hand edit that --write would format differently fails the check', () => {
  const root = fixture()
  check(root, '--write')
  writeFileSync(join(root, PARITY), parity(root).replace('| `b`', '|`b`'))
  assert.match(check(root).errors, /PARITY\.md is not what --write produces/)
})

// An Electron-spec-only change can make the ledger stale, so it must start the workflow that
// checks it on a PR (the plan job's include regex filters it) and on the schedule.
test('a change to an Electron spec starts Desktop Tauri CI', () => {
  const ci = readFileSync(
    fileURLToPath(new URL('../../.github/workflows/desktop-tauri-ci.yml', import.meta.url)),
    'utf8'
  )
  assert.match('apps/desktop/tests/e2e/inbox.e2e.ts', new RegExp(ci.match(/include: '([^']+)'/)[1]))
  // No push filter to keep in step: Desktop Tauri CI has no push trigger (#7681), and the schedule
  // runs every job.
  assert.doesNotMatch(ci, /^ {2}push:/m)
})

// The CI parity step and the Step 43 --strict run used to exit 0 without checking anything when
// started through a symlinked checkout, because `process.argv[1]` was compared with the realpathed
// module URL. A copy of the script checks the fixture it sits in, whose specs have no rows.
test('fails a missing row when started through a symlinked path', () => {
  const root = fixture()
  const scripts = fileURLToPath(new URL('..', import.meta.url))
  for (const path of ['cutover/check-e2e-parity.mjs', 'release/is-main.mjs']) {
    mkdirSync(dirname(join(root, 'scripts', path)), { recursive: true })
    copyFileSync(join(scripts, path), join(root, 'scripts', path))
  }
  const link = mkdtempSync(join(tmpdir(), 'e2e-parity-link-'))
  roots.push(link)
  symlinkSync(root, join(link, 'repo'), process.platform === 'win32' ? 'junction' : 'dir')

  const child = spawnSync(
    process.execPath,
    [join(link, 'repo', 'scripts', 'cutover', 'check-e2e-parity.mjs')],
    { encoding: 'utf8', timeout: 60_000 }
  )
  assert.equal(child.status, 1, child.stderr)
  assert.match(child.stderr, /a: no row/)
})
