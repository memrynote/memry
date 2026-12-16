import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  expiredEntries,
  filterset,
  PACKAGES,
  parseQuarantine,
  QUARANTINE,
  validate
} from './check-quarantine.mjs'

const today = new Date('2026-11-20T12:00:00Z')
const entry = (fields) =>
  ['[[quarantine]]', ...Object.entries(fields).map(([key, value]) => `${key} = "${value}"`)].join(
    '\n'
  )
const complete = {
  test: 'memry-desktop::integration move_journal::an_open_that_keeps_both_copies_says_so',
  issue: 'https://github.com/memrynote/memry/issues/5900',
  owner: 'h4yfans',
  expires: '2026-12-01'
}
const errorsFor = (text) => {
  const { entries, errors } = parseQuarantine(text)
  return [...errors, ...validate(entries, today)]
}

test('a complete entry passes and the scheduled filter skips it', () => {
  const text = `# comment\n\n${entry(complete)}  # trailing\n`
  assert.deepEqual(errorsFor(text), [])
  assert.equal(
    filterset(parseQuarantine(text).entries, today),
    'not ((binary_id(=memry-desktop::integration) & test(=move_journal::an_open_that_keeps_both_copies_says_so)))'
  )
})

// nextest refuses a filterset whose binary_id() matches no binary of the run ("no binary IDs matched
// this"), so a Linux group leg (#7683) skips only the entries of its own packages.
test('a package group skips only the entries of its own packages', () => {
  const { entries } = parseQuarantine(
    `${entry(complete)}\n${entry({ ...complete, test: 'memry-core a::b' })}`
  )
  const desktop =
    'not ((binary_id(=memry-desktop::integration) & test(=move_journal::an_open_that_keeps_both_copies_says_so)))'
  assert.equal(
    filterset(entries, today, ['memry-core', 'memry-web']),
    'not ((binary_id(=memry-core) & test(=a::b)))'
  )
  assert.equal(filterset(entries, today, ['memry-desktop']), desktop)
  assert.equal(filterset(entries, today, ['memry-tauri', 'xtask']), 'all()')
  const cli = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('check-quarantine.mjs', import.meta.url)),
      '--filter',
      '-p',
      'memry-core',
      '-p',
      'xtask'
    ],
    { encoding: 'utf8', timeout: 60_000 }
  )
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /^(all\(\)|not \(.+\))\n$/)
  assert.doesNotMatch(cli.stdout, /binary_id\(=(?!memry-core\b|xtask\b)/)
})

test('an empty list runs every test', () => {
  assert.equal(filterset([], today), 'all()')
})

test('an expired entry is no longer skipped and is reported, but is not a structural error', () => {
  const { entries } = parseQuarantine(
    `${entry({ ...complete, expires: '2026-11-19' })}\n${entry({ ...complete, test: 'memry-core a::b', expires: '2026-11-20' })}`
  )
  assert.deepEqual(validate(entries, today), [])
  assert.equal(filterset(entries, today), 'not ((binary_id(=memry-core) & test(=a::b)))')
  assert.equal(expiredEntries(entries, today).length, 1)
  assert.match(
    expiredEntries(entries, today)[0],
    /expired on 2026-11-19 and runs on the schedule again/
  )
})

test('an entry without an issue, owner or expiry is refused', () => {
  for (const key of ['test', 'issue', 'owner', 'expires']) {
    const { [key]: _, ...rest } = complete
    assert.ok(
      errorsFor(entry(rest)).some((e) => e.endsWith(`missing ${key}`)),
      `missing ${key}`
    )
  }
})

test('an expiry more than 30 days out or a bad date is refused', () => {
  assert.deepEqual(errorsFor(entry({ ...complete, expires: '2026-12-20' })), [])
  assert.match(errorsFor(entry({ ...complete, expires: '2026-12-21' })).join(), /more than 30 days/)
  assert.match(errorsFor(entry({ ...complete, expires: '2026-02-30' })).join(), /YYYY-MM-DD/)
})

test('a malformed test, issue, owner, unknown key, duplicate or stray line is refused', () => {
  const cases = [
    [{ ...complete, test: 'move_journal::x' }, /binary id/],
    [{ ...complete, test: 'a b) | all(' }, /binary id/],
    [
      { ...complete, test: 'memry-ml::lane a::b' },
      /memry-ml is not run by the scheduled Test step/
    ],
    [{ ...complete, issue: 'https://github.com/other/repo/issues/1' }, /issue URL/],
    [{ ...complete, owner: '<github login>' }, /GitHub login/],
    [{ ...complete, reason: 'x' }, /unknown key reason/]
  ]
  for (const [fields, pattern] of cases) assert.match(errorsFor(entry(fields)).join(), pattern)
  assert.match(errorsFor(`${entry(complete)}\n${entry(complete)}`).join(), /listed twice/)
  assert.match(errorsFor(`test = "x"`).join(), /expected \[\[quarantine\]\]/)
  assert.match(errorsFor(`${entry(complete)}\nexpires = 2026-12-01`).join(), /expected/)
})

test("the packages match rust-ci.yml's suite, and every scheduled run of it applies the filter", () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/rust-ci.yml', import.meta.url),
    'utf8'
  )
  // The suite is built by test-archive (`cargo nextest archive`, Windows and macOS) and by
  // lint-and-test's macOS Test step; test-partitions runs the archive.
  const builds = [
    ...workflow.matchAll(
      /^ {10}cargo nextest (?:run|archive) (-p .*--features memry-core\/markdown.*)$/gm
    )
  ].map(([, args]) => args)
  assert.equal(builds.length, 2, 'test-archive and the macOS Test step build the suite')
  for (const args of builds)
    assert.deepEqual(
      [...args.matchAll(/-p (\S+)/g)].map(([, p]) => p),
      PACKAGES
    )
  // On Linux the package groups of rust-legs.jq build it, in rust-tests-linux (#7683).
  const listed = spawnSync(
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
        base: 'feat/tauri-v2'
      }).flatMap(([k, v]) => ['--arg', k, v]),
      '-f',
      fileURLToPath(new URL('../.github/actions/ci-tier/rust-legs.jq', import.meta.url))
    ],
    { encoding: 'utf8' }
  )
  assert.equal(listed.status, 0, listed.stderr)
  const legs = JSON.parse(listed.stdout)
  const grouped = new Set(legs.filter((l) => l.group).map((l) => l.packages))
  assert.deepEqual(
    [...grouped]
      .flatMap((args) => [...args.matchAll(/-p (\S+)/g)].map(([, p]) => p))
      .toSorted((a, b) => a.localeCompare(b)),
    PACKAGES.toSorted((a, b) => a.localeCompare(b))
  )
  const runs = [
    ...workflow.matchAll(/^ {10}(cargo nextest run .*\$\{FILTER:\+-E "\$FILTER"\}.*)$/gm)
  ]
  assert.equal(
    runs.length,
    3,
    'rust-tests-linux, test-partitions and the macOS Test step apply the filter'
  )
  const sets = [
    ...workflow.matchAll(
      /if \[ "\$NEXTEST_PROFILE" = scheduled \]; then FILTER=\$\(node \.\.\/scripts\/check-quarantine\.mjs --filter( \$PACKAGES)?\); fi/g
    )
  ]
  assert.equal(sets.length, 3)
  // A group leg builds part of the suite, so it filters its own packages' entries only.
  assert.equal(sets.filter(([, group]) => group).length, 1)
})

test('the committed list parses', () => {
  const { errors } = parseQuarantine(readFileSync(QUARANTINE, 'utf8'))
  assert.deepEqual(errors, [])
})

// The entry check compared `process.argv[1]` with the module URL, so node started through a symlinked
// directory printed nothing and exited 0: rust-ci.yml's FILTER came out empty and the scheduled run ran
// every quarantined test.
test('--filter prints the filterset when started through a symlinked directory', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'check-quarantine-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const link = join(dir, 'scripts')
  try {
    symlinkSync(fileURLToPath(new URL('.', import.meta.url)), link, 'dir')
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') {
      t.skip('Windows refuses this user symlinks')
      return
    }
    throw error
  }
  const result = spawnSync(process.execPath, [join(link, 'check-quarantine.mjs'), '--filter'], {
    encoding: 'utf8',
    // A kill for a hung child, not a performance bound.
    timeout: 60_000
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /^(all\(\)|not \(.+\))\n$/)
})
