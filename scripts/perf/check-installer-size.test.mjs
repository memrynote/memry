import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

import {
  INSTALLER_LIMIT_BYTES,
  LINUX_INSTALLER_LIMIT_BYTES,
  sizedAssets,
  WINDOWS_INSTALLER_LIMIT_BYTES
} from './check-installer-size.mjs'

const v = '2026.1101.1'
const script = path.join(import.meta.dirname, 'check-installer-size.mjs')

// The installers of #3558 Design, installer size: names from `releaseAssets` (required-assets.mjs).
const MAC_INSTALLERS = ['MemryNote-2026.1101.1-arm64.dmg', 'MemryNote-2026.1101.1-x64.dmg']
const LINUX_INSTALLERS = [
  'MemryNote-2026.1101.1-x86_64.AppImage',
  'MemryNote-2026.1101.1-amd64.deb'
]
const CI_INSTALLERS = [...MAC_INSTALLERS, ...LINUX_INSTALLERS]
const WINDOWS_INSTALLERS = [
  'MemryNote-Setup-win-x64.exe',
  'MemryNote-win-arm64-Setup.exe',
  'MemryNote-2026.1101.1-setup.exe'
]
const CI_FULLS = [
  'MemryNote-2026.1101.1-osx-arm64-full.nupkg',
  'MemryNote-2026.1101.1-osx-x64-full.nupkg',
  'MemryNote-2026.1101.1-linux-full.nupkg'
]
const WINDOWS_FULLS = [
  'MemryNote-2026.1101.1-full.nupkg',
  'MemryNote-2026.1101.1-win-arm64-full.nupkg'
]

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true })
})

/** An asset dir where every name is a sparse file of `sizes[name]` bytes (default: its limit). */
function assetDir(names, sizes = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'installer-size-'))
  dirs.push(dir)
  for (const name of names) {
    const file = path.join(dir, name)
    writeFileSync(file, '')
    const limit = LINUX_INSTALLERS.includes(name)
      ? LINUX_INSTALLER_LIMIT_BYTES
      : WINDOWS_INSTALLERS.includes(name)
        ? WINDOWS_INSTALLER_LIMIT_BYTES
        : INSTALLER_LIMIT_BYTES
    truncateSync(file, sizes[name] ?? limit)
  }
  return dir
}

const runCli = (dir, ...args) =>
  spawnSync(process.execPath, [script, dir, '--version', v, ...args], { encoding: 'utf8' })

describe('check-installer-size', () => {
  it('limits macOS installers to 100 MiB, Windows to 110 MiB, Linux to 180 MiB, and only reports fulls', () => {
    const withLimit = (set, limit) =>
      sizedAssets(v, set)
        .filter((asset) => asset.limit === limit)
        .map((asset) => asset.name)
        .toSorted()
    assert.deepEqual(withLimit('ci', INSTALLER_LIMIT_BYTES), MAC_INSTALLERS.toSorted())
    assert.deepEqual(withLimit('ci', LINUX_INSTALLER_LIMIT_BYTES), LINUX_INSTALLERS.toSorted())
    assert.deepEqual(withLimit('release', INSTALLER_LIMIT_BYTES), MAC_INSTALLERS.toSorted())
    assert.deepEqual(
      withLimit('release', WINDOWS_INSTALLER_LIMIT_BYTES),
      WINDOWS_INSTALLERS.toSorted()
    )
    assert.deepEqual(withLimit('release', LINUX_INSTALLER_LIMIT_BYTES), LINUX_INSTALLERS.toSorted())
    assert.deepEqual(withLimit('release', null), [...CI_FULLS, ...WINDOWS_FULLS].toSorted())
    assert.equal(INSTALLER_LIMIT_BYTES, 100 * 1024 * 1024)
    assert.equal(WINDOWS_INSTALLER_LIMIT_BYTES, 110 * 1024 * 1024)
    assert.equal(LINUX_INSTALLER_LIMIT_BYTES, 180 * 1024 * 1024)
  })

  it('passes every installer at exactly its limit', () => {
    const names = [...CI_INSTALLERS, ...WINDOWS_INSTALLERS, ...CI_FULLS, ...WINDOWS_FULLS]
    const result = runCli(assetDir(names), '--set', 'release')
    assert.equal(result.status, 0, result.stderr)
    assert.match(
      result.stdout,
      /\| MemryNote-Setup-win-x64\.exe \| 115343360 \| 110\.0 \| 110\.0 \| pass \|/
    )
    assert.match(
      result.stdout,
      /\| MemryNote-2026\.1101\.1-x86_64\.AppImage \| 188743680 \| 180\.0 \| 180\.0 \| pass \|/
    )
  })

  it('fails a Linux installer one byte over 180 MiB, naming it', () => {
    const names = [...CI_INSTALLERS, ...CI_FULLS]
    const over = 'MemryNote-2026.1101.1-amd64.deb'
    const result = runCli(assetDir(names, { [over]: LINUX_INSTALLER_LIMIT_BYTES + 1 }))
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      new RegExp(
        `over: ${over} is ${LINUX_INSTALLER_LIMIT_BYTES + 1} bytes, limit ${LINUX_INSTALLER_LIMIT_BYTES}`
      )
    )
    assert.doesNotMatch(result.stderr, /arm64\.dmg|AppImage/)
  })

  it('fails a dmg one byte over 100 MiB, naming it', () => {
    const names = [...CI_INSTALLERS, ...CI_FULLS]
    const over = 'MemryNote-2026.1101.1-arm64.dmg'
    const result = runCli(assetDir(names, { [over]: INSTALLER_LIMIT_BYTES + 1 }))
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      new RegExp(
        `over: ${over} is ${INSTALLER_LIMIT_BYTES + 1} bytes, limit ${INSTALLER_LIMIT_BYTES}`
      )
    )
    assert.doesNotMatch(result.stderr, /x64\.dmg|amd64\.deb|AppImage/)
  })

  it('fails a Windows Setup one byte over 110 MiB, naming it', () => {
    const names = [...CI_INSTALLERS, ...WINDOWS_INSTALLERS, ...CI_FULLS, ...WINDOWS_FULLS]
    const over = 'MemryNote-win-arm64-Setup.exe'
    const result = runCli(
      assetDir(names, { [over]: WINDOWS_INSTALLER_LIMIT_BYTES + 1 }),
      '--set',
      'release'
    )
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      new RegExp(
        `over: ${over} is ${WINDOWS_INSTALLER_LIMIT_BYTES + 1} bytes, limit ${WINDOWS_INSTALLER_LIMIT_BYTES}`
      )
    )
    assert.doesNotMatch(result.stderr, /win-x64\.exe|setup\.exe|dmg/)
  })

  it('does not limit a full package over 100 MiB', () => {
    const names = [...CI_INSTALLERS, ...CI_FULLS]
    const full = 'MemryNote-2026.1101.1-linux-full.nupkg'
    const result = runCli(assetDir(names, { [full]: 3 * INSTALLER_LIMIT_BYTES }))
    assert.equal(result.status, 0, result.stderr)
    assert.match(
      result.stdout,
      new RegExp(`\\| ${full} \\| ${3 * INSTALLER_LIMIT_BYTES} \\| 300\\.0 \\| - \\| report \\|`)
    )
  })

  it('fails closed on a missing installer', () => {
    const names = [...CI_INSTALLERS, ...CI_FULLS].filter((name) => !name.endsWith('.AppImage'))
    const result = runCli(assetDir(names))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /missing: MemryNote-2026\.1101\.1-x86_64\.AppImage/)
  })

  it('needs the Windows Setups only in the release set', () => {
    const names = [...CI_INSTALLERS, ...CI_FULLS]
    assert.equal(runCli(assetDir(names), '--set', 'ci').status, 0)
    const release = runCli(assetDir(names), '--set', 'release')
    assert.equal(release.status, 1)
    for (const name of WINDOWS_INSTALLERS)
      assert.match(release.stderr, new RegExp(`missing: ${name}`))
  })

  it('sizes only the AppImage and the Linux full package in the linux set', () => {
    const appImage = 'MemryNote-2026.1101.1-x86_64.AppImage'
    const full = 'MemryNote-2026.1101.1-linux-full.nupkg'
    assert.deepEqual(sizedAssets(v, 'linux'), [
      { name: appImage, limit: LINUX_INSTALLER_LIMIT_BYTES },
      { name: full, limit: null }
    ])
    assert.equal(runCli(assetDir([appImage, full]), '--set', 'linux').status, 0)
    const over = runCli(
      assetDir([appImage, full], { [appImage]: LINUX_INSTALLER_LIMIT_BYTES + 1 }),
      '--set',
      'linux'
    )
    assert.equal(over.status, 1)
    assert.match(over.stderr, new RegExp(`over: ${appImage.replaceAll('.', '\\.')} is`))
    const missing = runCli(assetDir([full]), '--set', 'linux')
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /missing: MemryNote-2026\.1101\.1-x86_64\.AppImage/)
  })

  it('lists the names it checks without sizing anything', () => {
    const result = spawnSync(
      process.execPath,
      [script, '--list', '--version', v, '--set', 'release'],
      { encoding: 'utf8' }
    )
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(
      result.stdout.trim().split('\n').toSorted(),
      [...CI_INSTALLERS, ...WINDOWS_INSTALLERS, ...CI_FULLS, ...WINDOWS_FULLS].toSorted()
    )
  })

  it('rejects an unknown set', () => {
    const result = runCli(assetDir([]), '--set', 'nightly')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /usage:/)
  })
})
