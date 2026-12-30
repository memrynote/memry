import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  checkPayload,
  LINUX_ICON_SIZES,
  MANIFEST,
  manifestDrift,
  readPlist,
  readPngHeader
} from './assert-payload.mjs'
import { mergePatch, PLATFORMS, readReleaseConfig, TAURI_DIR } from './tauri-config.mjs'

const LINKS = {
  windows: 'kernel32.dll\nntdll.dll',
  macos: '/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)',
  linux: 'libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x0000)'
}

const INFO_PLIST = {
  NSCalendarsFullAccessUsageDescription: 'MemryNote shows the events from your calendars.',
  NSCalendarsUsageDescription: 'MemryNote shows the events from your calendars.',
  NSMicrophoneUsageDescription: 'Application requests access to the microphone.',
  CFBundleURLTypes: [{ CFBundleURLName: 'com.memry.app', CFBundleURLSchemes: ['memry'] }]
}

const LINUX_DESKTOP = [
  '[Desktop Entry]',
  'Categories=Utility;',
  'Comment=Local-first, encrypted notes app',
  'Exec=memrynote %U',
  'StartupWMClass=memrynote',
  'Icon=memrynote',
  'Name=MemryNote',
  'Terminal=false',
  'Type=Application',
  'MimeType=x-scheme-handler/memry;',
  ''
].join('\n')

function fakePng(width, height) {
  const buf = Buffer.alloc(29)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6 // RGBA
  return buf
}

/** A payload dir holding every file the manifest lists for `platform`, plus `extra`. */
function payload(platform, extra = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'assert-payload-'))
  const entry = MANIFEST.platforms[platform]
  const linuxExtras =
    platform === 'linux'
      ? {
          'usr/share/applications/memrynote.desktop': LINUX_DESKTOP,
          ...Object.fromEntries(
            LINUX_ICON_SIZES.map((size) => [
              `usr/share/icons/hicolor/${size}x${size}/apps/memrynote.png`,
              fakePng(size, size)
            ])
          )
        }
      : {}
  const files = {
    ...Object.fromEntries(entry.executables.map((n) => [path.posix.join(entry.binDir, n), 'exe'])),
    ...Object.fromEntries(
      entry.resources.map((r) => [path.posix.join(entry.resourceDir, r), 'data'])
    ),
    ...linuxExtras,
    ...extra
  }
  for (const [rel, body] of Object.entries(files)) {
    if (body === null) continue
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), body)
  }
  return root
}

const check = (platform, root, overrides = {}) =>
  checkPayload({
    platform,
    root,
    config: readReleaseConfig(platform),
    links: () => LINKS[platform],
    plist: () => INFO_PLIST,
    ...overrides
  }).errors

describe('checkPayload', () => {
  for (const platform of PLATFORMS) {
    it(`passes a complete ${platform} payload`, () => {
      assert.deepEqual(check(platform, payload(platform)), [])
    })
  }

  it('fails a payload with a shared ONNX Runtime library', () => {
    const errors = check('linux', payload('linux', { 'usr/lib/libonnxruntime.so.1.31.0': 'so' }))
    assert.match(errors.join('\n'), /usr\/lib\/libonnxruntime\.so\.1\.31\.0 is a shared ONNX/)
    const dll = check('windows', payload('windows', { 'onnxruntime.dll': 'dll' }))
    assert.match(dll.join('\n'), /onnxruntime\.dll is a shared ONNX/)
  })

  it('fails a payload with a shared Tesseract or Leptonica library', () => {
    const errors = check(
      'macos',
      payload('macos', {
        'Contents/Frameworks/libtesseract.5.dylib': 'x',
        'Contents/Frameworks/libleptonica.dylib': 'x'
      })
    )
    assert.equal(errors.length, 2)
  })

  it('fails a payload with a model file', () => {
    const errors = check(
      'windows',
      payload('windows', {
        'models/ggml-small.bin': 'm',
        'models/tr-az.tzf.gz': 'm',
        'tinylid.bin.gz': 'm',
        'silero_vad.onnx.gz': 'm',
        'model_q4.onnx': 'm'
      })
    )
    for (const file of ['tr-az.tzf.gz', 'tinylid.bin.gz', 'silero_vad.onnx.gz']) {
      assert.ok(errors.some((error) => error.includes(file + ' is a model file')))
    }
    assert.match(errors.join('\n'), /ggml-small\.bin is a model file/)
    assert.match(errors.join('\n'), /model_q4\.onnx is a model file/)
  })

  it('fails a payload without memry-ml-worker', () => {
    const errors = check('macos', payload('macos', { 'Contents/MacOS/memry-ml-worker': null }))
    assert.deepEqual(errors, ['missing Contents/MacOS/memry-ml-worker'])
  })

  it('fails a payload without the English OCR data', () => {
    const root = payload('linux', { 'usr/lib/MemryNote/tessdata/eng.traineddata.gz': null })
    assert.deepEqual(check('linux', root), [
      'missing usr/lib/MemryNote/tessdata/eng.traineddata.gz'
    ])
  })

  it('fails an executable in the binary dir that the manifest does not list', () => {
    const elf = Buffer.from('7f454c4602', 'hex')
    const machO = Buffer.from('cffaedfe07', 'hex')
    assert.deepEqual(check('linux', payload('linux', { 'usr/bin/export-bindings': elf })), [
      'usr/bin/export-bindings is an executable the manifest does not list'
    ])
    assert.deepEqual(
      check('macos', payload('macos', { 'Contents/MacOS/export-bindings': machO })),
      ['Contents/MacOS/export-bindings is an executable the manifest does not list']
    )
    assert.deepEqual(check('windows', payload('windows', { 'export-bindings.exe': 'MZ' })), [
      'export-bindings.exe is an executable the manifest does not list'
    ])
  })

  it('accepts a script in the binary dir and a binary outside it', () => {
    const root = payload('linux', {
      'usr/bin/xdg-open': '#!/bin/sh\n',
      'usr/lib/MemryNote/pdfium/libextra.so': Buffer.from('7f454c46', 'hex')
    })
    assert.deepEqual(check('linux', root), [])
  })

  it('fails a file over the size cap', () => {
    const manifest = { ...MANIFEST, maxFileBytes: 4 }
    const errors = check('windows', payload('windows', { 'big.bin': '12345' }), { manifest })
    assert.deepEqual(errors, ['big.bin is 5 bytes, over the cap of 4'])
  })

  it('fails an executable that links a shared ONNX Runtime or Tesseract library', () => {
    const links = (_platform, file) =>
      file.endsWith('memry-ml-worker')
        ? `${LINKS.linux}\nlibtesseract.so.5 => /usr/lib/libtesseract.so.5 (0x0000)`
        : LINKS.linux
    const errors = check('linux', payload('linux'), { links })
    assert.deepEqual(errors, [
      'usr/bin/memry-ml-worker links libtesseract.so.5 => /usr/lib/libtesseract.so.5 (0x0000)'
    ])
    const ort = check('macos', payload('macos'), {
      links: () =>
        `${LINKS.macos}\n@rpath/libonnxruntime.1.31.0.dylib (compatibility version 0.0.0)`
    })
    assert.equal(ort.length, MANIFEST.platforms.macos.executables.length)
  })

  it('fails a Windows executable that needs the VC++ redistributable', () => {
    const errors = check('windows', payload('windows'), {
      links: () => `${LINKS.windows}\nVCRUNTIME140.dll`
    })
    assert.match(errors.join('\n'), /Memrynote\.exe needs the VC\+\+ redistributable/)
  })

  it('fails a macOS Info.plist without a usage string, with an empty one, or with a nested one', () => {
    const plist = {
      CFBundleURLTypes: INFO_PLIST.CFBundleURLTypes,
      NSMicrophoneUsageDescription: '  ',
      // Electron shipped this shape once: `mac.extendInfo` written as a YAML list nests the keys.
      0: { NSCalendarsFullAccessUsageDescription: 'x', NSCalendarsUsageDescription: 'x' }
    }
    assert.deepEqual(check('macos', payload('macos'), { plist: () => plist }), [
      'Contents/Info.plist has no top-level NSCalendarsFullAccessUsageDescription',
      'Contents/Info.plist has no top-level NSCalendarsUsageDescription',
      'Contents/Info.plist has no top-level NSMicrophoneUsageDescription'
    ])
  })

  it('fails a macOS Info.plist that does not register the memry URL scheme', () => {
    const missing = 'Contents/Info.plist registers no CFBundleURLTypes scheme memry'
    for (const CFBundleURLTypes of [undefined, [], [{ CFBundleURLSchemes: ['other'] }], [{}]]) {
      const plist = { ...INFO_PLIST, CFBundleURLTypes }
      assert.deepEqual(check('macos', payload('macos'), { plist: () => plist }), [missing])
    }
  })

  it('fails a macOS payload whose Info.plist cannot be read', () => {
    const plist = () => {
      throw new Error('no such file')
    }
    assert.deepEqual(check('macos', payload('macos'), { plist }), [
      'Contents/Info.plist is unreadable: no such file'
    ])
  })

  it(
    'reads the usage strings of the source Info.plist through plutil',
    { skip: process.platform !== 'darwin' && 'plutil runs on macOS only' },
    () => {
      const plist = readPlist(
        path.resolve(import.meta.dirname, '../../apps/desktop/src-tauri/Info.plist')
      )
      assert.match(plist.NSCalendarsFullAccessUsageDescription, /calendars/)
      assert.match(plist.NSCalendarsUsageDescription, /calendars/)
      assert.match(plist.NSMicrophoneUsageDescription, /microphone/)
    }
  )

  it('fails an empty link listing', () => {
    const errors = check('windows', payload('windows'), { links: () => '' })
    assert.deepEqual(errors, [
      'Memrynote.exe: the link listing names no system C library',
      'memry-ml-worker.exe: the link listing names no system C library'
    ])
  })

  it('passes a normalized Linux AppDir with root memrynote.desktop and .DirIcon', () => {
    const root = payload('linux', {
      AppRun: '#!/bin/sh\n',
      'memrynote.desktop': LINUX_DESKTOP,
      '.DirIcon': fakePng(256, 256)
    })
    assert.deepEqual(check('linux', root), [])
  })

  it('fails a Linux payload with an unnormalized MemryNote.desktop filename', () => {
    const root = payload('linux', {
      'usr/share/applications/memrynote.desktop': null,
      'usr/share/applications/MemryNote.desktop': LINUX_DESKTOP
    })
    assert.deepEqual(check('linux', root), [
      'usr/share/applications/MemryNote.desktop must be renamed to usr/share/applications/memrynote.desktop to match Wayland app_id and Electron upgrades',
      'missing usr/share/applications/memrynote.desktop'
    ])
  })

  it('fails a Linux desktop entry with mismatched StartupWMClass, missing %U, or bad MimeType', () => {
    const bad = [
      '[Desktop Entry]',
      'Categories=Utility;',
      'Exec=memrynote',
      'StartupWMClass=MemryNote',
      'Icon=MemryNote',
      'Name=MemryNote',
      'Type=Application',
      'MimeType=x-scheme-handler/memry',
      ''
    ].join('\n')
    const root = payload('linux', { 'usr/share/applications/memrynote.desktop': bad })
    assert.deepEqual(check('linux', root), [
      'usr/share/applications/memrynote.desktop has StartupWMClass=MemryNote, expected memrynote',
      'usr/share/applications/memrynote.desktop has Icon=MemryNote, expected memrynote',
      'usr/share/applications/memrynote.desktop has Exec=memrynote, expected "memrynote %U"',
      'usr/share/applications/memrynote.desktop has MimeType=x-scheme-handler/memry, expected x-scheme-handler/memry;'
    ])
  })

  it('fails a Linux AppDir missing root memrynote.desktop or .DirIcon', () => {
    const root = payload('linux', {
      AppRun: '#!/bin/sh\n',
      'MemryNote.desktop': LINUX_DESKTOP
    })
    assert.deepEqual(check('linux', root), [
      'MemryNote.desktop must be renamed to memrynote.desktop at the AppDir root',
      'missing memrynote.desktop at the AppDir root',
      'missing .DirIcon at the AppDir root'
    ])
  })

  it('fails a Linux payload missing a hicolor size or placing a half-res PNG in a @2 slot', () => {
    const root = payload('linux', {
      'usr/share/icons/hicolor/48x48/apps/memrynote.png': null,
      'usr/share/icons/hicolor/256x256@2/apps/memrynote.png': fakePng(256, 256)
    })
    assert.deepEqual(check('linux', root), [
      'missing usr/share/icons/hicolor/48x48/apps/memrynote.png',
      'usr/share/icons/hicolor/256x256@2/apps/memrynote.png is 256x256, expected 512x512 for its hicolor slot'
    ])
  })
})

describe('Linux Tauri config launcher and icon invariants', () => {
  it('bundles all standard hicolor RGBA PNG sizes without @2x and puts a >=256px PNG first for _NET_WM_ICON', () => {
    const config = readReleaseConfig('linux')
    const pngs = config.bundle.icon.filter((entry) => entry.endsWith('.png'))
    assert.ok(pngs.length > 0, 'bundle.icon has no PNG entries')
    const sizes = new Map()
    for (const rel of pngs) {
      // tauri-bundler maps `@2x` filenames to `<W>x<H>@2` using the PNG's pixel width (e.g. a
      // 256x256 PNG into `256x256@2`), which GTK3 treats as 512px and renders at half resolution.
      assert.ok(!rel.includes('@2x'), `${rel} must not use @2x in bundle.icon`)
      const header = readPngHeader(readFileSync(path.join(TAURI_DIR, rel)))
      assert.ok(header, `${rel} is not a valid PNG`)
      assert.equal(header.width, header.height, `${rel} must be square`)
      assert.equal(header.colorType, 6, `${rel} must be 8-bit RGBA for tauri-codegen`)
      assert.equal(header.bitDepth, 8, `${rel} must be 8-bit RGBA`)
      sizes.set(header.width, rel)
    }
    const first = readPngHeader(readFileSync(path.join(TAURI_DIR, pngs[0])))
    assert.ok(
      first.width >= 256,
      `first PNG in bundle.icon (${pngs[0]}) is ${first.width}px; tauri-codegen embeds it as Linux _NET_WM_ICON`
    )
    for (const size of LINUX_ICON_SIZES) {
      assert.ok(sizes.has(size), `bundle.icon lacks ${size}x${size} PNG for hicolor`)
    }
  })

  it('ships a Linux desktop template with StartupWMClass, Icon, %U deep-link arg and MimeType', () => {
    const config = readReleaseConfig('linux')
    assert.equal(config.mainBinaryName, 'memrynote')
    assert.equal(config.bundle.category, 'Utility')
    assert.ok(
      typeof config.bundle.shortDescription === 'string' &&
        config.bundle.shortDescription.trim().length > 0,
      'bundle.shortDescription should be set so Comment= is user-facing'
    )
    const templateRel = config.bundle.linux?.deb?.desktopTemplate
    assert.ok(templateRel, 'tauri.linux.conf.json must set bundle.linux.deb.desktopTemplate')
    const template = readFileSync(path.join(TAURI_DIR, templateRel), 'utf8')
    assert.match(template, /^Exec=\{\{exec\}\} %U$/m)
    assert.match(template, /^StartupWMClass=\{\{exec\}\}$/m)
    assert.match(template, /^Icon=\{\{icon\}\}$/m)
    assert.match(template, /^MimeType=\{\{mime_type\}\};$/m)
  })
})

describe('manifestDrift', () => {
  for (const platform of PLATFORMS) {
    it(`finds the ${platform} manifest in step with the release config`, () => {
      assert.deepEqual(manifestDrift(platform, MANIFEST, readReleaseConfig(platform)), [])
    })
  }

  it('fails a sidecar the config bundles and the manifest does not list', () => {
    const config = mergePatch(readReleaseConfig('linux'), {
      bundle: {
        externalBin: ['binaries/memry-ml-worker', 'binaries/memry-extra']
      }
    })
    assert.deepEqual(manifestDrift('linux', MANIFEST, config), [
      'linux: the manifest lacks executables memry-extra'
    ])
  })

  it('fails a sidecar the manifest lists and the config does not bundle', () => {
    const config = mergePatch(readReleaseConfig('windows'), { bundle: { externalBin: [] } })
    assert.deepEqual(manifestDrift('windows', MANIFEST, config), [
      'windows: the config bundles no executables memry-ml-worker.exe'
    ])
  })

  it('fails a resource the config bundles and the manifest does not list', () => {
    const config = mergePatch(readReleaseConfig('macos'), {
      bundle: { resources: { 'resources/webview2/': 'webview2/' } }
    })
    assert.deepEqual(manifestDrift('macos', MANIFEST, config), [
      'macos: the manifest lists no file of the bundled resource webview2'
    ])
  })

  it('fails a resource the manifest lists and the config does not bundle', () => {
    const config = mergePatch(readReleaseConfig('linux'), {
      bundle: { resources: { 'resources/tessdata/eng.traineddata.gz': null } }
    })
    assert.deepEqual(manifestDrift('linux', MANIFEST, config), [
      'linux: the config bundles no resource tessdata/eng.traineddata.gz'
    ])
  })
})

describe('readReleaseConfig', () => {
  it('merges the platform file and the release overlay over the base config', () => {
    const config = readReleaseConfig('macos')
    assert.equal(config.mainBinaryName, 'MemryNote')
    assert.equal(config.bundle.active, true)
    assert.equal(config.bundle.macOS.minimumSystemVersion, '13.0')
  })

  it('bundles the worker on every platform and the EventKit helper on macOS only', () => {
    assert.deepEqual(readReleaseConfig('macos').bundle.externalBin, [
      'binaries/memry-ml-worker',
      '../eventkit/bin/memry-eventkit'
    ])
    for (const platform of ['windows', 'linux']) {
      assert.deepEqual(readReleaseConfig(platform).bundle.externalBin, ['binaries/memry-ml-worker'])
    }
  })

  // The terminal command runs the app binary with `--cli` (#7590): a CLI sidecar would ship the
  // same code twice, about 14 MB of every Windows Setup.
  it('ships no separate CLI binary on any platform', () => {
    for (const platform of PLATFORMS) {
      const names = MANIFEST.platforms[platform].executables
      assert.ok(!names.some((name) => name.startsWith('memrynote-cli')), platform)
    }
  })

  it('lists the EventKit helper in the macOS payload manifest', () => {
    assert.ok(MANIFEST.platforms.macos.executables.includes('memry-eventkit'))
  })

  it('passes the macOS overlay to the rehearsal workflow macOS build, as the config the checks read', () => {
    const workflow = readFileSync(
      path.resolve(import.meta.dirname, '../../.github/workflows/update-bridge-rehearsal.yml'),
      'utf8'
    )
    const macBuild = workflow
      .split('\n')
      .filter((line) => line.includes('tauri build') && line.includes('--bundles app '))
    assert.equal(macBuild.length, 1)
    assert.match(
      macBuild[0],
      /--config src-tauri\/tauri\.release\.conf\.json --config src-tauri\/tauri\.release\.macos\.conf\.json /
    )
  })

  it('applies RFC 7396: null deletes, arrays and scalars replace', () => {
    assert.deepEqual(mergePatch({ a: { b: 1, c: [1] }, d: 1 }, { a: { b: null, c: [2] }, d: 2 }), {
      a: { c: [2] },
      d: 2
    })
  })
})
