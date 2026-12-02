import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { INSTALLER_LIMIT_BYTES, sizedAssets } from './check-installer-size.mjs'

const v = '2026.1101.1'
const script = path.join(import.meta.dirname, 'check-installer-size.mjs')

// The installers of #3558 Design, installer size: names from `releaseAssets` (required-assets.mjs).
const CI_INSTALLERS = [
  'MemryNote-2026.1101.1-arm64.dmg',
  'MemryNote-2026.1101.1-x64.dmg',
  'MemryNote-2026.1101.1-x86_64.AppImage',
  'MemryNote-2026.1101.1-amd64.deb'
]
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

/** An asset dir where every name is a sparse file of `sizes[name]` bytes (default: the limit). */
function assetDir(names, sizes = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'installer-size-'))
  dirs.push(dir)
  for (const name of names) {
    const file = path.join(dir, name)
    writeFileSync(file, '')
    truncateSync(file, sizes[name] ?? INSTALLER_LIMIT_BYTES)
  }
  return dir
}

const runCli = (dir, ...args) =>
  spawnSync(process.execPath, [script, dir, '--version', v, ...args], { encoding: 'utf8' })

describe('check-installer-size', () => {
  it('limits exactly the installers #3558 names and only reports the full packages', () => {
    const limited = (set) =>
      sizedAssets(v, set)
        .filter((asset) => asset.limit === INSTALLER_LIMIT_BYTES)
        .map((asset) => asset.name)
    const reported = (set) =>
      sizedAssets(v, set)
        .filter((asset) => asset.limit === null)
        .map((asset) => asset.name)
    assert.deepEqual(limited('ci').toSorted(), CI_INSTALLERS.toSorted())
    assert.deepEqual(
      limited('release').toSorted(),
      [...CI_INSTALLERS, ...WINDOWS_INSTALLERS].toSorted()
    )
    assert.deepEqual(reported('release').toSorted(), [...CI_FULLS, ...WINDOWS_FULLS].toSorted())
    assert.equal(INSTALLER_LIMIT_BYTES, 100 * 1024 * 1024)
  })

  it('passes installers at the limit and lists the checked names', () => {
    const names = [...CI_INSTALLERS, ...WINDOWS_INSTALLERS, ...CI_FULLS, ...WINDOWS_FULLS]
    const result = runCli(assetDir(names), '--set', 'release', '--list')
    assert.equal(result.status, 0, result.stderr)
    assert.match(
      result.stdout,
      /\| MemryNote-Setup-win-x64\.exe \| 104857600 \| 100\.0 \| 100\.0 \| pass \|/
    )
    const listed = result.stdout.split('\n').filter((line) => line !== '' && !line.startsWith('|'))
    assert.deepEqual(listed.toSorted(), names.toSorted())
  })

  it('fails an installer one byte over the limit, naming it', () => {
    const names = [...CI_INSTALLERS, ...CI_FULLS]
    const over = 'MemryNote-2026.1101.1-amd64.deb'
    const result = runCli(assetDir(names, { [over]: INSTALLER_LIMIT_BYTES + 1 }))
    assert.equal(result.status, 1)
    assert.match(result.stderr, new RegExp(`over: ${over} is ${INSTALLER_LIMIT_BYTES + 1} bytes`))
    assert.doesNotMatch(result.stderr, /arm64\.dmg/)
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

  it('rejects an unknown set', () => {
    const result = runCli(assetDir([]), '--set', 'nightly')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /usage:/)
  })
})
