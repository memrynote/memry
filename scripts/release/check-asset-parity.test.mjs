import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { checkAssetParity, releaseVersion, runCli } from './check-asset-parity.mjs'
import { releaseAssets } from './required-assets.mjs'
import { RETIRED_SETUP_NAME, X64_SETUP_NAME } from './vpk-args.mjs'

// The assets of v2026-12-02, the Electron production release that was latest on 2026-12-04.
const BASELINE_TAG = 'v2026-12-02'
const BASELINE = [
  'latest-linux.yml',
  'latest-mac.yml',
  'latest.yml',
  'MemryNote-2026.1202.1-amd64.deb',
  'MemryNote-2026.1202.1-arm64.dmg',
  'MemryNote-2026.1202.1-arm64.dmg.blockmap',
  'MemryNote-2026.1202.1-arm64.zip',
  'MemryNote-2026.1202.1-arm64.zip.blockmap',
  'MemryNote-2026.1202.1-delta.nupkg',
  'MemryNote-2026.1202.1-full.nupkg',
  'MemryNote-2026.1202.1-setup.exe',
  'MemryNote-2026.1202.1-setup.exe.blockmap',
  'MemryNote-2026.1202.1-x64.dmg',
  'MemryNote-2026.1202.1-x64.dmg.blockmap',
  'MemryNote-2026.1202.1-x64.zip',
  'MemryNote-2026.1202.1-x64.zip.blockmap',
  'MemryNote-2026.1202.1-x86_64.AppImage',
  'MemryNote-Setup-win-x64.exe',
  'RELEASES',
  'releases.win.json'
]
const TAG = 'v2026-12-20'
const V = '2026.1220.1'
const TAURI = [...releaseAssets(V).required, ...releaseAssets(V).optional]

function cli(argv, releases) {
  const asked = []
  const lines = runCli(argv, {
    latestTag: (repo) => {
      asked.push(`latest ${repo}`)
      return BASELINE_TAG
    },
    listAssets: (repo, tag) => {
      asked.push(`${repo} ${tag}`)
      return releases[tag]
    }
  })
  return { asked, lines }
}

describe('checkAssetParity', () => {
  it('passes the full Tauri release set against the Electron baseline', () => {
    const result = checkAssetParity(
      { version: '2026.1202.1', names: BASELINE },
      { version: V, names: TAURI }
    )
    assert.deepEqual(result.missing, [])
    assert.deepEqual(result.absentOptional, [])
    assert.ok(result.added.includes('releases.win-arm64.json'))
    assert.ok(!result.added.includes('MemryNote-2026.1220.1-full.nupkg'))
  })

  it('maps the retired x64 Setup of an older baseline to the name it is published under', () => {
    const result = checkAssetParity(
      { version: '2026.1001.1', names: [RETIRED_SETUP_NAME] },
      { version: V, names: [X64_SETUP_NAME] }
    )
    assert.deepEqual(result, { missing: [], absentOptional: [], added: [] })
  })
})

describe('check-asset-parity CLI', () => {
  it('fails naming a baseline asset that has no counterpart', () => {
    const names = TAURI.filter((name) => name !== `MemryNote-${V}-x86_64.AppImage`)
    assert.throws(
      () => cli([TAG], { [BASELINE_TAG]: BASELINE, [TAG]: names }),
      (error) =>
        error.message.includes(
          'missing: MemryNote-2026.1202.1-x86_64.AppImage (expected MemryNote-2026.1220.1-x86_64.AppImage)'
        ) && error.message.split('\n').filter((line) => line.startsWith('missing:')).length === 1
    )
  })

  it('names a missing unversioned asset as it is', () => {
    const names = TAURI.filter((name) => name !== 'latest.yml')
    assert.throws(
      () => cli([TAG], { [BASELINE_TAG]: BASELINE, [TAG]: names }),
      /^missing: latest\.yml$/m
    )
  })

  it('passes when only .blockmap files lack a counterpart', () => {
    const { lines } = cli([TAG], { [BASELINE_TAG]: BASELINE, [TAG]: TAURI })
    assert.ok(!lines.some((line) => line.includes('blockmap')))
    assert.equal(lines.at(-1), `${TAG} carries every asset name of ${BASELINE_TAG}`)
  })

  it('prints every new name and reads the baseline from the latest release', () => {
    const { asked, lines } = cli([TAG], { [BASELINE_TAG]: BASELINE, [TAG]: TAURI })
    assert.deepEqual(asked, [
      'latest memrynote/memry',
      `memrynote/memry ${BASELINE_TAG}`,
      `memrynote/memry ${TAG}`
    ])
    const added = lines.filter((line) => line.startsWith('new: '))
    assert.ok(added.includes(`new: MemryNote-${V}-osx-arm64-full.nupkg`))
    assert.ok(added.includes('new: MemryNote-win-arm64-Setup.exe'))
    assert.equal(added.length, TAURI.length - (BASELINE.length - 5))
  })

  it('passes and reports a baseline delta whose counterpart is optional', () => {
    const names = TAURI.filter((name) => name !== `MemryNote-${V}-delta.nupkg`)
    const { lines } = cli([TAG], { [BASELINE_TAG]: BASELINE, [TAG]: names })
    assert.ok(lines.includes(`absent, optional: MemryNote-${V}-delta.nupkg`))
  })

  it('checks a rehearsal tag on its repo against an explicit baseline', () => {
    const tag = 'rehearsal-2099.101.30'
    const names = [...releaseAssets('2099.101.30').required]
    const { asked } = cli(
      [tag, '--baseline', BASELINE_TAG, '--repo', 'memrynote/memry-update-rehearsal'],
      { [BASELINE_TAG]: BASELINE, [tag]: names }
    )
    assert.deepEqual(asked, [
      `memrynote/memry ${BASELINE_TAG}`,
      `memrynote/memry-update-rehearsal ${tag}`
    ])
  })

  it('refuses a baseline that is the tag itself', () => {
    assert.throws(
      () => cli([BASELINE_TAG], { [BASELINE_TAG]: BASELINE }),
      /baseline is v2026-12-02 itself/
    )
  })
})

describe('releaseVersion', () => {
  it('reads release and rehearsal tags', () => {
    assert.equal(releaseVersion('v2026-12-02'), '2026.1202.1')
    assert.equal(releaseVersion('v2026-12-02.3'), '2026.1202.3')
    assert.equal(releaseVersion('rehearsal-2099.101.29'), '2099.101.29')
    assert.throws(() => releaseVersion('electron-final'), /not a release tag/)
  })
})
