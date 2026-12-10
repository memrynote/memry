import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  RETIRED_SETUP_NAME,
  TARGETS,
  assertPublishable,
  assetNames,
  buildPackArgs,
  shouldPackDelta
} from './vpk-args.mjs'
import {
  SQUASHFS_ZSTD_ARGS,
  appImageCompression,
  releaseNotesPath,
  renameToPublished,
  zstdSquashfsShim
} from './vpk-pack.mjs'

const base = { version: '2099.101.1', packDir: 'pack', outputDir: 'out', releaseNotes: 'notes.md' }
const common = (os, exe, runtime, channel) => [
  `[${os}]`,
  'pack',
  '--packId',
  'MemryNote',
  '--packTitle',
  'MemryNote',
  '--packAuthors',
  'memrynote',
  '--packVersion',
  '2099.101.1',
  '--packDir',
  'pack',
  '--mainExe',
  exe,
  '--runtime',
  runtime,
  '--channel',
  channel,
  '--outputDir',
  'out'
]

describe('buildPackArgs', () => {
  it('packs Windows x64 on the production channel with the first-pack delta mode', () => {
    assert.deepEqual(
      buildPackArgs('win-x64', {
        ...base,
        delta: 'None',
        iconPath: 'icon.ico',
        signTemplate: 'sign {{file}}'
      }),
      [
        ...common('win', 'Memrynote.exe', 'win-x64', 'win'),
        '--delta',
        'None',
        '--releaseNotes',
        'notes.md',
        '--icon',
        'icon.ico',
        '--framework',
        'webview2',
        '--noPortable',
        '--aumid',
        'com.memrynote.memry',
        '--signTemplate',
        'sign {{file}}'
      ]
    )
  })

  it('packs Windows arm64 on its own channel with the arm64 runtime dependency', () => {
    assert.deepEqual(buildPackArgs('win-arm64', { ...base, iconPath: 'icon.ico' }), [
      ...common('win', 'Memrynote.exe', 'win-arm64', 'win-arm64'),
      '--delta',
      'BestSpeed',
      '--releaseNotes',
      'notes.md',
      '--icon',
      'icon.ico',
      '--framework',
      'webview2',
      '--noPortable',
      '--aumid',
      'com.memrynote.memry'
    ])
  })

  for (const arch of ['arm64', 'x64']) {
    it(`packs macOS ${arch} signed, notarized, with deep signing off`, () => {
      assert.deepEqual(
        buildPackArgs(`osx-${arch}`, {
          ...base,
          delta: 'BestSize',
          identity: 'Developer ID Application: X',
          entitlements: 'ent.plist',
          notaryProfile: 'memry-notary',
          keychain: 'kc'
        }),
        [
          ...common('osx', 'MemryNote', `osx-${arch}`, `osx-${arch}`),
          '--delta',
          'BestSize',
          '--releaseNotes',
          'notes.md',
          '--noInst',
          '--signAppIdentity',
          'Developer ID Application: X',
          '--signEntitlements',
          'ent.plist',
          '--signDisableDeep',
          '--notaryProfile',
          'memry-notary',
          '--keychain',
          'kc'
        ]
      )
    })
  }

  it('packs Linux x64 on the linux channel', () => {
    assert.deepEqual(buildPackArgs('linux-x64', base), [
      ...common('linux', 'memrynote', 'linux-x64', 'linux'),
      '--delta',
      'BestSpeed',
      '--releaseNotes',
      'notes.md'
    ])
  })

  it('rejects unknown targets, bad delta modes and missing signing inputs', () => {
    assert.throws(() => buildPackArgs('freebsd', base), /Unknown pack target/)
    assert.throws(() => buildPackArgs('linux-x64', { ...base, delta: 'Fast' }), /delta/)
    assert.throws(() => buildPackArgs('osx-arm64', base), /identity is required/)
    assert.throws(() => buildPackArgs('win-x64', base), /iconPath is required/)
  })

  // Without notes the feed has no NotesMarkdown: the popover shows no lines and the
  // release-notes tab never opens after an update (#3556, comment 6535593990).
  it('passes release notes to every target and refuses a pack without them', () => {
    for (const name of Object.keys(TARGETS)) {
      const { releaseNotes: _, ...noNotes } = base
      assert.throws(() => buildPackArgs(name, noNotes), /releaseNotes is required/, name)
    }
  })

  it('sets the AUMID on the Windows channels only', () => {
    const signing = {
      iconPath: 'i.ico',
      identity: 'I',
      entitlements: 'e',
      notaryProfile: 'n',
      keychain: 'k'
    }
    for (const name of Object.keys(TARGETS)) {
      const args = buildPackArgs(name, { ...base, ...signing })
      assert.equal(args.includes('--aumid'), name.startsWith('win-'), name)
    }
  })
})

describe('shouldPackDelta', () => {
  const electron = ['RELEASES', 'releases.win.json', 'MemryNote-2026.1025.1-full.nupkg']
  const tauri = [
    ...electron,
    'releases.win-arm64.json',
    'releases.osx-arm64.json',
    'releases.osx-x64.json',
    'releases.linux.json'
  ]

  it('packs no delta on any channel when the previous release is Electron', () => {
    for (const channel of ['win', 'win-arm64', 'osx-arm64', 'osx-x64', 'linux']) {
      assert.equal(shouldPackDelta(electron, channel), false, channel)
    }
  })

  it('packs a delta on every channel after a Tauri release', () => {
    for (const channel of ['win', 'win-arm64', 'osx-arm64', 'osx-x64', 'linux']) {
      assert.equal(shouldPackDelta(tauri, channel), true, channel)
    }
  })

  it('reads its own feed on the new channels and the macOS one on win', () => {
    assert.equal(shouldPackDelta([...electron, 'releases.linux.json'], 'linux'), true)
    assert.equal(shouldPackDelta([...electron, 'releases.linux.json'], 'osx-x64'), false)
    assert.equal(shouldPackDelta([...electron, 'releases.linux.json'], 'win'), false)
    assert.equal(shouldPackDelta(['releases.osx-arm64.json'], 'win'), true)
    assert.throws(() => shouldPackDelta(tauri, 'osx'), /Unknown channel/)
  })
})

describe('assetNames', () => {
  const v = '2099.101.1'

  // Electron builds v2026-09-12 to v2026-10-25 HEAD vpk's x64 Setup name and, on a 200, arm a
  // hand-off that hangs, so they never update. No release may carry that name again.
  it("never publishes the Setup under vpk's x64 name", () => {
    for (const name of Object.keys(TARGETS)) {
      assert.ok(!Object.values(assetNames(name, v)).includes(RETIRED_SETUP_NAME), name)
    }
    const out = mkdtempSync(path.join(tmpdir(), 'vpk-out-'))
    try {
      for (const file of [RETIRED_SETUP_NAME, `MemryNote-${v}-full.nupkg`, 'releases.win.json']) {
        writeFileSync(path.join(out, file), '')
      }
      const index = path.join(out, 'assets.win.json')
      writeFileSync(
        index,
        JSON.stringify([
          { RelativeFileName: RETIRED_SETUP_NAME, Type: 'Installer' },
          { RelativeFileName: `MemryNote-${v}-full.nupkg`, Type: 'Full' }
        ])
      )
      renameToPublished(out)
      assert.deepEqual(readdirSync(out).toSorted(), [
        'MemryNote-2099.101.1-full.nupkg',
        'MemryNote-Setup-win-x64.exe',
        'assets.win.json',
        'releases.win.json'
      ])
      assert.deepEqual(
        JSON.parse(readFileSync(index, 'utf8')).map((entry) => entry.RelativeFileName),
        ['MemryNote-Setup-win-x64.exe', `MemryNote-${v}-full.nupkg`]
      )
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
    assert.throws(() => assertPublishable(['releases.win.json', RETIRED_SETUP_NAME]), /never/)
    assert.doesNotThrow(() => assertPublishable(['MemryNote-Setup-win-x64.exe']))
  })

  it('keeps the production Windows x64 names, with the Setup renamed', () => {
    assert.deepEqual(assetNames('win-x64', v), {
      setup: 'MemryNote-Setup-win-x64.exe',
      full: `MemryNote-${v}-full.nupkg`,
      delta: `MemryNote-${v}-delta.nupkg`,
      releases: 'releases.win.json',
      legacyReleases: 'RELEASES'
    })
  })

  it('names every other target after its channel', () => {
    assert.deepEqual(assetNames('win-arm64', v), {
      setup: 'MemryNote-win-arm64-Setup.exe',
      full: `MemryNote-${v}-win-arm64-full.nupkg`,
      delta: `MemryNote-${v}-win-arm64-delta.nupkg`,
      releases: 'releases.win-arm64.json',
      legacyReleases: 'RELEASES-win-arm64'
    })
    assert.deepEqual(assetNames('osx-x64', v), {
      full: `MemryNote-${v}-osx-x64-full.nupkg`,
      delta: `MemryNote-${v}-osx-x64-delta.nupkg`,
      releases: 'releases.osx-x64.json',
      legacyReleases: 'RELEASES-osx-x64',
      portable: 'MemryNote-osx-x64-Portable.zip',
      squirrelZip: `MemryNote-${v}-x64.zip`
    })
    assert.deepEqual(assetNames('linux-x64', v), {
      full: `MemryNote-${v}-linux-full.nupkg`,
      delta: `MemryNote-${v}-linux-delta.nupkg`,
      releases: 'releases.linux.json',
      legacyReleases: 'RELEASES-linux',
      portable: 'MemryNote.AppImage',
      appImage: `MemryNote-${v}-x86_64.AppImage`
    })
  })
})

describe('vpk-pack cli', () => {
  it('maps flags to the pack options', async () => {
    const { parsePackCli } = await import('./vpk-pack.mjs')
    const { target, options } = parsePackCli([
      'linux-x64',
      '--version',
      '2099.101.1',
      '--pack-dir',
      'p',
      '--output-dir',
      'o',
      '--delta',
      'None'
    ])
    assert.equal(target, 'linux-x64')
    assert.equal(options.releaseNotes, releaseNotesPath('2099.101.1'))
    assert.match(options.releaseNotes, /release-notes[\\/]2099\.101\.1\.md$/)
    assert.deepEqual(buildPackArgs(target, options).slice(-4), [
      '--delta',
      'None',
      '--releaseNotes',
      releaseNotesPath('2099.101.1')
    ])
    const flagged = parsePackCli(['linux-x64', '--version', 'v', '--release-notes', 'r.md'])
    assert.equal(flagged.options.releaseNotes, 'r.md')
  })
})

describe('the zstd AppImage', () => {
  const dirs = []
  const scratch = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'vpk-zstd-'))
    dirs.push(dir)
    return dir
  }
  const cleanup = () => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  }

  /** An AppImage stand-in: an ELF64 header whose section table ends at 64, then a superblock. */
  const appImage = (dir, compression) => {
    const elf = Buffer.alloc(64)
    elf.writeUInt32BE(0x7f454c46, 0)
    elf[4] = 2
    elf.writeBigUInt64LE(64n, 0x28)
    const superblock = Buffer.alloc(96)
    superblock.write('hsqs', 0, 'latin1')
    superblock.writeUInt16LE(compression, 20)
    const file = path.join(dir, 'MemryNote.AppImage')
    writeFileSync(file, Buffer.concat([elf, superblock]))
    return file
  }

  it('reads the squashfs compression after the runtime', () => {
    try {
      const dir = scratch()
      assert.equal(appImageCompression(appImage(dir, 6)), 6)
      assert.equal(appImageCompression(appImage(dir, 1)), 1)
      writeFileSync(path.join(dir, 'bad'), Buffer.alloc(200))
      assert.throws(() => appImageCompression(path.join(dir, 'bad')), /no ELF64/)
    } finally {
      cleanup()
    }
  })

  it(
    "swaps vpk's gzip for zstd and refuses another compressor",
    { skip: process.platform === 'win32' },
    () => {
      try {
        const dir = scratch()
        const real = path.join(dir, "real mksquashfs's")
        writeFileSync(real, '#!/bin/sh\nprintf "%s|" "$@"\n')
        chmodSync(real, 0o755)
        const shim = path.join(dir, 'mksquashfs')
        writeFileSync(shim, zstdSquashfsShim(real))
        chmodSync(shim, 0o755)
        // vpk 1.2.161's call (AppImageTool.cs), with a path holding a space.
        const ok = spawnSync(
          shim,
          ['/app dir', 'out.tmpfs', '-comp', 'gzip', '-root-owned', '-noappend'],
          {
            encoding: 'utf8'
          }
        )
        assert.equal(ok.status, 0, ok.stderr)
        assert.equal(
          ok.stdout,
          [
            '/app dir',
            'out.tmpfs',
            '-comp',
            'zstd',
            '-root-owned',
            '-noappend',
            ...SQUASHFS_ZSTD_ARGS
          ]
            .map((a) => `${a}|`)
            .join('')
        )
        const xz = spawnSync(shim, ['a', 'b', '-comp', 'xz'], { encoding: 'utf8' })
        assert.equal(xz.status, 2)
        assert.match(xz.stderr, /expected -comp gzip, got xz/)
      } finally {
        cleanup()
      }
    }
  )
})
