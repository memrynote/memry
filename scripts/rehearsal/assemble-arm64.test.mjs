import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { parseManifest, validateManifest } from '../validate-mac-update-manifest.mjs'
import { writeRehearsalFeeds } from './rehearse.mjs'

test('assemble bridges the ARM64 rehearsal without inventing an Intel download', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'arm-rehearsal-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  symlinkSync(path.resolve(import.meta.dirname, '..'), path.join(root, 'scripts'))
  const version = '2099.201.1'
  writeFileSync(
    path.join(root, 'gh'),
    `#!${process.execPath}
const fs = require('node:fs')
const out = process.argv[process.argv.indexOf('-D') + 1]
for (const [target, name] of [['osx-arm64', 'MemryNote-osx-arm64-Portable.zip'], ['linux-x64', 'MemryNote.AppImage']]) {
  const dir = out + '/rehearsal-' + target
  fs.mkdirSync(dir, {recursive:true})
  fs.writeFileSync(dir + '/' + name, target)
}
`,
    { mode: 0o755 }
  )
  const result = spawnSync(
    process.execPath,
    [
      '--preserve-symlinks-main',
      path.join(root, 'scripts/rehearsal/rehearse.mjs'),
      'assemble',
      version,
      '--run',
      '1',
      '--no-windows'
    ],
    { cwd: root, env: { PATH: root }, encoding: 'utf8' }
  )
  assert.equal(result.status, 0, result.stderr)
  const assets = path.join(root, '.rehearsal-state', version, 'assets')
  const manifest = parseManifest(readFileSync(path.join(assets, 'latest-mac.yml'), 'utf8'))
  const zip = 'MemryNote-2099.201.1-arm64.zip'
  assert.equal(manifest.minimumSystemVersion, '22.0.0')
  assert.equal(manifest.version, version)
  assert.deepEqual(
    readdirSync(assets).filter((name) => name.endsWith('.zip')),
    [zip]
  )
  const bytes = readFileSync(path.join(assets, zip))
  assert.equal(bytes.toString(), 'osx-arm64')
  assert.deepEqual(manifest.files, [
    {
      url: zip,
      size: String(bytes.length),
      sha512: createHash('sha512').update(bytes).digest('base64')
    }
  ])
  assert.ok(validateManifest(manifest).errors.some((error) => error.includes('Missing x64')))
  assert.equal(readdirSync(assets).includes('latest.yml'), false)
  const linux = parseManifest(readFileSync(path.join(assets, 'latest-linux.yml'), 'utf8'))
  assert.equal(linux.files[0].url, 'MemryNote-2099.201.1-x86_64.AppImage')

  const date = '2027-01-02T00:00:00.000Z'
  assert.throws(() => writeRehearsalFeeds(assets, '2027.102.1', date, true), /Rehearsal versions/)
  writeFileSync(path.join(assets, 'MemryNote-Setup-win-x64.exe'), 'signed setup')
  writeRehearsalFeeds(assets, version, date, true)
  const windows = parseManifest(readFileSync(path.join(assets, 'latest.yml'), 'utf8'))
  assert.equal(windows.files[0].url, 'MemryNote-2099.201.1-setup.exe')
  assert.equal(readFileSync(path.join(assets, windows.files[0].url), 'utf8'), 'signed setup')
})
