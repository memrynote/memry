import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { setupExeName, writeBridgeFeeds } from '../release/bridge-feeds.mjs'
import { ciAssets, releaseAssets } from '../release/required-assets.mjs'
import { assetNames, TARGETS } from '../release/vpk-args.mjs'

const version = '2099.101.30'
const repo = 'memrynote/memry-update-rehearsal'
const confirm = ['--confirm-repo', repo]

function sandbox(t, subject = version) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'publish-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = path.join(root, 'staging')
  mkdirSync(cwd)
  symlinkSync(path.resolve(import.meta.dirname, '..'), path.join(root, 'scripts'))
  const driver = path.join(root, 'scripts/rehearsal/rehearse.mjs')
  const log = path.join(root, 'calls')
  writeFileSync(
    path.join(root, 'gh'),
    '#!' +
      process.execPath +
      '\nrequire("node:fs").appendFileSync(process.env.LOG,JSON.stringify(process.argv.slice(2))+"\\n")',
    { mode: 0o755 }
  )
  const state = path.join(root, '.rehearsal-state')
  const fallback = path.join(state, version, 'assets')
  const dir = path.join(cwd, 'RC 30/assets')
  function invoke(args, command = 'publish') {
    writeFileSync(log, '')
    const result = spawnSync(
      process.execPath,
      ['--preserve-symlinks-main', driver, command, ...args],
      {
        cwd,
        env: { PATH: root, LOG: log },
        encoding: 'utf8'
      }
    )
    assert.ifError(result.error)
    return { ...result, calls: readFileSync(log, 'utf8') }
  }
  function reject(args, reason, command) {
    const { status, stderr, calls } = invoke(args, command)
    assert.equal(calls, '', args.join(' '))
    assert.equal(status, 1)
    assert.match(stderr, reason)
  }
  function accept(args, files) {
    const tag = 'rehearsal-' + subject
    const { status, stderr, calls } = invoke([subject, ...args])
    assert.equal(status, 0, stderr)
    assert.deepEqual(JSON.parse(calls), [
      'release',
      'create',
      tag,
      '--repo',
      repo,
      '--title',
      tag,
      '--notes',
      'Rehearsal feed for Step 07 (#3524). Not a product release.',
      '--latest',
      ...files
    ])
  }
  return { dir, state, fallback, accept, reject }
}

function stage(dir, delta = false, targetVersion = version) {
  mkdirSync(dir, { recursive: true })
  const names = releaseAssets(targetVersion).required
  if (delta) names.push(assetNames('win-x64', targetVersion).delta)
  const file = (name) => path.join(dir, name)
  for (const name of names) writeFileSync(file(name), name)
  copyFileSync(file(assetNames('win-x64', targetVersion).setup), file(setupExeName(targetVersion)))
  writeBridgeFeeds(dir, { version: targetVersion })
  for (const target of Object.keys(TARGETS)) {
    const n = assetNames(target, targetVersion)
    const Assets = [n.full, n.delta]
      .filter((name) => names.includes(name))
      .map((FileName) => {
        const bytes = readFileSync(file(FileName))
        const digest = (algorithm) =>
          createHash(algorithm).update(bytes).digest('hex').toUpperCase()
        return {
          FileName,
          Version: targetVersion,
          Type: FileName === n.full ? 'Full' : 'Delta',
          Size: bytes.length,
          SHA1: digest('sha1'),
          SHA256: digest('sha256')
        }
      })
    Assets.push({
      ...Assets[0],
      Version: '2026.101.1',
      FileName: n.full.replace(targetVersion, '2026.101.1')
    })
    writeFileSync(file(n.releases), JSON.stringify({ Assets }))
    writeFileSync(
      file(n.legacyReleases),
      Assets.map((a) => [a.SHA1, a.FileName, a.Size].join(' ')).join('\n')
    )
  }
  return names.toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).map(file)
}

test('explicit assets use only the complete candidate, from either side of confirmation', (t) => {
  const { dir, state, fallback, accept } = sandbox(t)
  const files = stage(dir)
  assert.equal(files.length, 27)
  accept(['--assets', dir, ...confirm], files)
  assert.ok(!existsSync(state))
  mkdirSync(fallback, { recursive: true })
  writeFileSync(path.join(fallback, 'old'), 'old')
  const withDelta = stage(dir, true)
  assert.equal(withDelta.length, 28)
  accept([...confirm, '--assets', 'RC 30/assets'], withDelta)
})

test('build and assemble reject real versions and unused flags before running tools', (t) => {
  const { reject } = sandbox(t)
  for (const command of ['build', 'assemble']) {
    reject(['2026.1202.2'], /Rehearsal versions/, command)
    reject([version, '--assets', 'dir'], /--assets/, command)
    reject([version, '--previous-tag', '--dry-run'], /requires a value/, command)
    reject([version, '--previous-tag', 'a', '--previous-tag', 'b'], /Duplicate/, command)
  }
  reject([version, '--with-latest'], /requires/, 'assemble')
  reject([version, '--no-windows', '--unsigned-windows'], /--no-windows/, 'assemble')
  reject(['--dry-run'], /calendar/, 'electron-baseline')
  reject(['v2026-12-02', '--dry-run'], /--dry-run/, 'electron-baseline')
})

test('calendar candidates require explicit prebuilt bytes, never an assembled fallback', (t) => {
  const candidate = '2026.1202.2'
  const { dir, accept, reject } = sandbox(t, candidate)
  const files = stage(dir, true, candidate)
  accept(['--assets', dir, ...confirm], files)
  reject([candidate, ...confirm], /Rehearsal versions/)
  reject(['2026.229.2', ...confirm, '--assets', dir], /calendar/)
  reject(['2026.1202.1', ...confirm, '--assets', dir], /missing/)
})

for (const extra of [['--dry-run'], ['--asset', 'D']]) {
  test(`default rejects ${extra.join(' ')} before assembly lookup`, (t) => {
    const { fallback, reject } = sandbox(t)
    mkdirSync(fallback, { recursive: true })
    writeFileSync(path.join(fallback, 'latest-mac.yml'), 'mac')
    reject([version, ...confirm, ...extra], /--assets/)
  })
}

test('default retains partial assemblies; invalid selectors never fall back', (t) => {
  const { dir, fallback, accept, reject } = sandbox(t)
  reject([version, ...confirm, 'extra'], /--assets/)
  assert.ok(!existsSync(path.dirname(fallback)))
  reject([version, ...confirm], /Run assemble first/)
  mkdirSync(fallback)
  reject([version, ...confirm], /No assembled assets/)
  const mac = path.join(fallback, 'latest-mac.yml')
  writeFileSync(mac, 'mac')
  accept(confirm, [mac])
  for (const args of [
    ['--assets'],
    ['--assets', ''],
    ['--assets', '  '],
    ['--assets', '--dry-run'],
    ['--assets=' + dir],
    ['--assets', dir, '--assets', dir],
    ['--assets', dir, '--dry-run'],
    ['--assets', dir, ...confirm]
  ]) {
    reject([version, ...confirm, ...args], /--assets/)
  }
  reject([version, '--assets', ...confirm], /--assets/)
  reject(['2026.101.30', ...confirm, '--assets', dir], /ENOENT/)
  reject([version, '--assets', dir], /confirm-repo/)
  reject([version, '--confirm-repo', 'memrynote/memry', '--assets', dir], /confirm-repo/)
  writeFileSync(path.join(fallback, 'MemryNote-win-Setup.exe'), 'old')
  reject([version, ...confirm], /MemryNote-win-Setup/)
})

test('explicit assets reject unsafe paths, incomplete sets and inconsistent feeds before upload', (t) => {
  const { dir, state, reject } = sandbox(t)
  const check = (reason, input = dir) => reject([version, ...confirm, '--assets', input], reason)
  check(/ENOENT/)
  mkdirSync(dir, { recursive: true })
  check(/missing/i)
  const ci = path.join(dir, 'ci')
  mkdirSync(ci)
  for (const name of ciAssets(version).required) writeFileSync(path.join(ci, name), name)
  check(/missing.*latest\.yml/i, ci)
  rmSync(ci, { recursive: true })
  stage(dir, true)
  if (process.getuid() !== 0) {
    for (const input of [dir, path.join(dir, assetNames('win-arm64', version).setup)]) {
      chmodSync(input, 0)
      try {
        check(/EACCES/)
      } finally {
        chmodSync(input, 0o700)
      }
    }
  }
  const file = (name) => path.join(dir, name)
  symlinkSync(dir, dir + '-link')
  check(/directory/, dir + '-link')
  check(/directory/, file('latest.yml'))
  for (const name of ['.DS_Store', 'MemryNote-win-Setup.exe', 'MemryNote-2099.101.31-full.nupkg']) {
    writeFileSync(file(name), 'extra')
    check(new RegExp(name))
    rmSync(file(name))
  }
  const win = assetNames('win-x64', version)
  for (const name of ['latest.yml', 'MemryNote-2099.101.30-arm64.dmg', win.full]) {
    rmSync(file(name))
    check(/missing/i)
    mkdirSync(file(name))
    check(/regular file/)
    rmSync(file(name), { recursive: true })
    symlinkSync(file('latest-linux.yml'), file(name))
    check(/regular file/)
    rmSync(file(name))
    writeFileSync(file(name), '')
    check(/nonempty/)
    stage(dir, true)
  }
  for (const [name, from, to, reason] of [
    ['latest-linux.yml', 'version: ' + version, 'version: 2099.101.31', /version/],
    ['latest-mac.yml', '22.0.0', '21.0.0', /minimumSystemVersion/],
    ['latest-linux.yml', 'url: ', 'url: ../', /url/i],
    [assetNames('osx-x64', version).squirrelZip, '.zip', 'oops', /sha512/],
    [win.setup, '.exe', 'oops', /copy/],
    [win.releases, version, '2099.101.31', /releases.win.json/],
    [win.legacyReleases, win.delta, 'wrong', /RELEASES/],
    [win.delta, 'delta', 'other', /delta.nupkg/],
    [win.full, 'full', 'fake', /full.nupkg/]
  ]) {
    const original = readFileSync(file(name), 'utf8')
    writeFileSync(file(name), original.replaceAll(from, to))
    check(reason)
    writeFileSync(file(name), original)
  }
  assert.ok(!existsSync(state))
})
