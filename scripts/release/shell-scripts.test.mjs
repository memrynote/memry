// check-glibc.sh, repack-deb.sh, make-dmg.sh and sign-macos-bundle.sh against the real tools where the host has them,
// with stubs only for what needs Apple credentials (codesign, notarytool, stapler).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

const here = import.meta.dirname
const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0

function inTemp(fn) {
  // The real path: macOS make-dmg.sh prints $PWD, which resolves /var to /private/var.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'release-sh-')))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function stub(binDir, name, body) {
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(binDir, name), `#!/bin/sh\n${body}\n`)
  chmodSync(path.join(binDir, name), 0o755)
}

const run = (script, args, { cwd, binDir } = {}) =>
  spawnSync(path.join(here, script), args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...(binDir && { PATH: `${binDir}:${process.env.PATH}` }) }
  })

describe('check-glibc.sh', () => {
  // objdump is stubbed to print the dynamic symbol table kept beside each fake ELF file, so the
  // version rule runs on any host. The real tool runs in the release job and the PR's container proof.
  function payload(dir, files) {
    const root = path.join(dir, 'AppDir')
    for (const [name, versions] of Object.entries(files)) {
      const file = path.join(root, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, Buffer.concat([Buffer.from([0x7f]), Buffer.from('ELF payload')]))
      const table = versions.map((v) => `0000 DF *UND* 0000 (${v}) sym`).join('\n')
      writeFileSync(`${file}.symbols`, `${table}\n`)
    }
    stub(path.join(dir, 'bin'), 'objdump', 'cat "$2.symbols"')
    return root
  }

  it('passes when nothing needs more than GLIBC_2.35', () =>
    inTemp((dir) => {
      const root = payload(dir, {
        'usr/bin/memrynote': ['GLIBC_2.2.5', 'GLIBC_2.34', 'GLIBC_PRIVATE'],
        'usr/lib/libpdfium.so': ['GLIBC_2.35', 'GLIBC_2.17']
      })
      const result = run('check-glibc.sh', [root], { binDir: path.join(dir, 'bin') })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /newest: GLIBC_2\.35 across 2 ELF files/)
    }))

  it('names each file that needs a newer glibc', () =>
    inTemp((dir) => {
      const root = payload(dir, {
        'usr/bin/memrynote': ['GLIBC_2.34'],
        'usr/bin/memry-ml-worker': ['GLIBC_2.38', 'GLIBC_2.4'],
        'usr/lib/libx.so': ['GLIBC_2.35.1']
      })
      const result = run('check-glibc.sh', [root], { binDir: path.join(dir, 'bin') })
      assert.equal(result.status, 1)
      assert.match(result.stderr, /memry-ml-worker needs GLIBC_2\.38, newer than GLIBC_2\.35/)
      assert.match(result.stderr, /libx\.so needs GLIBC_2\.35\.1/)
      assert.doesNotMatch(result.stderr, /memrynote needs/)
    }))

  it('fails when there is no ELF file to check', () =>
    inTemp((dir) => {
      mkdirSync(path.join(dir, 'empty'))
      writeFileSync(path.join(dir, 'empty', 'readme'), 'text')
      const result = run('check-glibc.sh', [path.join(dir, 'empty')])
      assert.equal(result.status, 1)
      assert.match(result.stderr, /no ELF file/)
    }))
})

describe('normalize-linux-desktop.sh', () => {
  it('renames MemryNote.desktop to memrynote.desktop in usr/share/applications and AppDir root', () =>
    inTemp((dir) => {
      const root = path.join(dir, 'MemryNote.AppDir')
      mkdirSync(path.join(root, 'usr/share/applications'), { recursive: true })
      writeFileSync(
        path.join(root, 'usr/share/applications/MemryNote.desktop'),
        '[Desktop Entry]\nName=MemryNote\n'
      )
      writeFileSync(
        path.join(root, 'MemryNote.desktop'),
        '[Desktop Entry]\nName=MemryNote\nX-AppImage-Version=1.0.0\n'
      )
      const result = run('normalize-linux-desktop.sh', [root])
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(readdirSync(path.join(root, 'usr/share/applications')), [
        'memrynote.desktop'
      ])
      assert.ok(!readdirSync(root).includes('MemryNote.desktop'))
      assert.ok(readdirSync(root).includes('memrynote.desktop'))
      // Idempotent on an already normalized directory.
      const again = run('normalize-linux-desktop.sh', [root])
      assert.equal(again.status, 0, again.stderr)
      assert.deepEqual(readdirSync(path.join(root, 'usr/share/applications')), [
        'memrynote.desktop'
      ])
    }))

  it('fails when neither MemryNote.desktop nor memrynote.desktop exists', () =>
    inTemp((dir) => {
      const root = path.join(dir, 'empty')
      mkdirSync(root)
      const result = run('normalize-linux-desktop.sh', [root])
      assert.equal(result.status, 1)
      assert.match(result.stderr, /missing .*memrynote\.desktop/)
    }))
})

describe('repack-deb.sh', { skip: !has('dpkg-deb') && 'needs dpkg-deb' }, () => {
  it('renames the package, normalizes the desktop entry, sets Depends and Homepage and keeps the payload', () =>
    inTemp((dir) => {
      const root = path.join(dir, 'root')
      mkdirSync(path.join(root, 'DEBIAN'), { recursive: true })
      mkdirSync(path.join(root, 'usr/bin'), { recursive: true })
      mkdirSync(path.join(root, 'usr/share/applications'), { recursive: true })
      writeFileSync(path.join(root, 'usr/bin/memrynote'), '#!/bin/sh\n')
      chmodSync(path.join(root, 'usr/bin/memrynote'), 0o755)
      writeFileSync(
        path.join(root, 'usr/share/applications/MemryNote.desktop'),
        '[Desktop Entry]\nName=MemryNote\nStartupWMClass=memrynote\n'
      )
      // The control file tauri-bundler 2 writes.
      writeFileSync(
        path.join(root, 'DEBIAN/control'),
        [
          'Package: memry-note',
          'Version: 2026.1101.1',
          'Architecture: amd64',
          'Installed-Size: 1',
          'Maintainer: memrynote',
          'Priority: optional',
          'Depends: libwebkit2gtk-4.1-0,',
          ' libgtk-3-0',
          'Description: MemryNote',
          ' A local-first notes app.',
          ''
        ].join('\n')
      )
      const tauriDeb = path.join(dir, 'tauri.deb')
      assert.equal(spawnSync('dpkg-deb', ['-b', root, tauriDeb]).status, 0)
      const out = path.join(dir, 'MemryNote-2026.1101.1-amd64.deb')
      const result = run('repack-deb.sh', [tauriDeb, out])
      assert.equal(result.status, 0, result.stderr)
      const field = (name) =>
        spawnSync('dpkg-deb', ['-f', out, name], { encoding: 'utf8' }).stdout.trim()
      assert.equal(field('Package'), 'memrynote')
      assert.equal(field('Version'), '2026.1101.1')
      assert.equal(
        field('Depends'),
        'libwebkit2gtk-4.1-0, libgtk-3-0, libsoup-3.0-0, libayatana-appindicator3-1, libsecret-1-0, libenchant-2-2, xdg-utils'
      )
      assert.equal(field('Homepage'), 'https://github.com/memrynote/memry')
      assert.equal(field('Description'), 'MemryNote\n A local-first notes app.')
      const listing = spawnSync('dpkg-deb', ['-c', out], { encoding: 'utf8' }).stdout
      assert.match(listing, /-rwxr-xr-x root\/root .* \.\/usr\/bin\/memrynote/)
      assert.match(listing, /\.\/usr\/share\/applications\/memrynote\.desktop/)
      assert.doesNotMatch(listing, /\.\/usr\/share\/applications\/MemryNote\.desktop/)
    }))
})

const submission = '2efe2717-52ef-43a5-96dc-0797e4ca1041'
const submitted = `echo '{"id":"${submission}"}'`
const accepted = `echo '{"id":"${submission}","status":"Accepted"}'`

describe('make-dmg.sh notarization', () => {
  const url = `https://appstoreconnect.apple.com/notary/v2/submissions/${submission}?`
  const timeout = `echo 'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out." UserInfo={_NSURLErrorRelatedURLSessionTaskErrorKey=(
    "LocalDataTask <${submission}>.<13>"
), NSLocalizedDescription=The request timed out., NSErrorFailingURLStringKey=${url}, NSErrorFailingURLKey=${url}, _kCFStreamErrorDomainKey=1})' >&2
exit 1`
  const once = 'create sign submit wait'
  for (const [name, submit, wait, expected, failGate] of [
    [
      'resumes the same submission after a polling timeout',
      submitted,
      `if [ ! -f waited ]; then touch waited; ${timeout}; fi; ${accepted}`,
      once + ' wait staple validate'
    ],
    ['stops after two timeouts', submitted, timeout, once + ' wait'],
    ['never repeats an ambiguous upload', submitted + '; exit 1', accepted, 'create sign submit'],
    ['rejects a malformed ID', 'echo \'{"id":"bad"}\'', accepted, 'create sign submit'],
    ['stops on rejection', submitted, accepted.replace('Accepted', 'Invalid'), once],
    ['rejects a different ID', submitted, accepted.replace('2efe', 'ffff'), once],
    ['rejects missing status', submitted, submitted, once],
    [
      'stops on credentials failure',
      submitted,
      'echo "Error: HTTP status code: 401" >&2; exit 1',
      once
    ],
    ['stops on unknown failure', submitted, 'exit 1', once],
    [
      'ignores a timeout on another URL',
      submitted,
      timeout.replaceAll('submissions/', 'other/'),
      once
    ],
    ['does not retry mixed errors', submitted, 'echo "Error: unknown" >&2; ' + timeout, once],
    ['does not retry a failed wait with a result', submitted, accepted + '; ' + timeout, once],
    ['requires staple', submitted, accepted, once + ' staple', 'staple'],
    ['requires validation', submitted, accepted, once + ' staple validate', 'validate']
  ]) {
    it(name, () =>
      inTemp((dir) => {
        const bin = path.join(dir, 'bin')
        mkdirSync(path.join(dir, 'A.app'))
        stub(bin, 'ditto', ':')
        stub(bin, 'hdiutil', 'echo create >> calls')
        stub(bin, 'codesign', 'echo sign >> calls')
        stub(bin, 'sleep', ':')
        stub(
          bin,
          'xcrun',
          `echo "$2" >> calls
case "$2" in
  submit) if [ "$4" = --wait ]; then ${wait}; else ${submit}; fi ;;
  wait) [ "$3" = "${submission}" ] || exit 2; ${wait} ;;
  staple|validate) [ "$2" != "${failGate}" ] ;;
  *) exit 2 ;;
esac`
        )
        const result = run('make-dmg.sh', ['A.app', 'x64', '1.0.0', 'id'], {
          cwd: dir,
          binDir: bin
        })
        assert.equal(
          readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').join(' '),
          expected
        )
        assert.equal(
          result.status,
          expected.endsWith('validate') && !failGate ? 0 : 1,
          result.stderr
        )
      })
    )
  }
})

describe('make-dmg.sh', { skip: process.platform !== 'darwin' && 'needs hdiutil' }, () => {
  it('builds the dmg with the app and an Applications link, then signs, notarizes and staples', () =>
    inTemp((dir) => {
      const app = path.join(dir, 'in', 'MemryNote.app')
      mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true })
      writeFileSync(path.join(app, 'Contents/MacOS/MemryNote'), 'bin')
      const bin = path.join(dir, 'bin')
      const calls = path.join(dir, 'calls')
      stub(bin, 'codesign', `echo "codesign $*" >> "${calls}"`)
      stub(
        bin,
        'xcrun',
        `echo "xcrun $*" >> "${calls}"
case "$2" in
  submit) ${submitted} ;;
  wait) ${accepted} ;;
esac`
      )
      const result = run('make-dmg.sh', [app, 'arm64', '2026.1101.1', 'Developer ID', 'kc'], {
        cwd: dir,
        binDir: bin
      })
      assert.equal(result.status, 0, result.stderr)
      const dmg = path.join(dir, 'MemryNote-2026.1101.1-arm64.dmg')
      assert.equal(result.stdout.trim().split('\n').at(-1), dmg)
      assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [
        `codesign --force --timestamp --keychain kc --sign Developer ID ${dmg}`,
        `xcrun notarytool submit ${dmg} --output-format json --keychain-profile memry-notary --keychain kc`,
        `xcrun notarytool wait ${submission} --output-format json --keychain-profile memry-notary --keychain kc`,
        `xcrun stapler staple ${dmg}`,
        `xcrun stapler validate ${dmg}`
      ])
      // lzma: a zlib (UDZO) dmg of the release app is over the 100 MiB installer budget (#7572).
      const info = spawnSync('hdiutil', ['imageinfo', dmg], { encoding: 'utf8' }).stdout
      assert.match(info, /^Format: ULMO$/m)
      const mount = path.join(dir, 'mnt')
      const attach = ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg]
      assert.equal(spawnSync('hdiutil', attach).status, 0)
      try {
        assert.ok(existsSync(path.join(mount, 'MemryNote.app/Contents/MacOS/MemryNote')))
        assert.ok(lstatSync(path.join(mount, 'Applications')).isSymbolicLink())
        assert.equal(readlinkSync(path.join(mount, 'Applications')), '/Applications')
        assert.deepEqual(
          readFileSync(path.join(mount, '.background/background.tiff')),
          readFileSync(path.join(here, 'dmg/background.tiff'))
        )
        assert.deepEqual(
          readFileSync(path.join(mount, '.DS_Store')),
          readFileSync(path.join(here, 'dmg/DS_Store'))
        )
      } finally {
        spawnSync('hdiutil', ['detach', mount, '-force'])
      }
    }))

  it('refuses an unknown arch', () =>
    inTemp((dir) => {
      mkdirSync(path.join(dir, 'A.app'))
      const result = run('make-dmg.sh', [path.join(dir, 'A.app'), 'universal', '1.0.0', 'id'])
      assert.equal(result.status, 2)
    }))
})

describe(
  'sign-macos-bundle.sh',
  { skip: process.platform !== 'darwin' && 'needs PlistBuddy' },
  () => {
    const eventkitEntitlements = path.resolve(
      here,
      '../../apps/desktop/eventkit/entitlements.plist'
    )
    const workerEntitlements = path.resolve(
      here,
      '../../apps/desktop/src-tauri/entitlements.ml-worker.plist'
    )

    it('gives the app entitlements to the main binary and the bundle only, and each sidecar its own file', () =>
      inTemp((dir) => {
        const app = path.join(dir, 'MemryNote.app')
        const files = {
          'Contents/Info.plist':
            '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
            '<key>CFBundleExecutable</key><string>MemryNote</string></dict></plist>',
          'Contents/MacOS/MemryNote': 'bin',
          'Contents/MacOS/memry-ml-worker': 'bin',
          'Contents/MacOS/memry-eventkit': 'bin',
          'Contents/Resources/pdfium/libpdfium.dylib': 'lib'
        }
        for (const [rel, body] of Object.entries(files)) {
          mkdirSync(path.dirname(path.join(app, rel)), { recursive: true })
          writeFileSync(path.join(app, rel), body)
        }
        const bin = path.join(dir, 'bin')
        const calls = path.join(dir, 'calls')
        stub(bin, 'codesign', `echo "codesign $*" >> "${calls}"`)
        const result = run('sign-macos-bundle.sh', [app, 'Developer ID', 'app.plist', 'kc'], {
          binDir: bin
        })
        assert.equal(result.status, 0, result.stderr)
        const signing = '--force --timestamp --options runtime'
        assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [
          `codesign ${signing} --entitlements ${workerEntitlements} --keychain kc --sign Developer ID ${app}/Contents/MacOS/memry-ml-worker`,
          `codesign ${signing} --entitlements ${eventkitEntitlements} --keychain kc --sign Developer ID ${app}/Contents/MacOS/memry-eventkit`,
          `codesign ${signing} --keychain kc --sign Developer ID ${app}/Contents/Resources/pdfium/libpdfium.dylib`,
          `codesign ${signing} --entitlements app.plist --keychain kc --sign Developer ID ${app}/Contents/MacOS/MemryNote`,
          `codesign ${signing} --entitlements app.plist --keychain kc --sign Developer ID ${app}`,
          `codesign --verify --strict --verbose=2 ${app}`
        ])
      }))

    for (const missing of ['Contents/MacOS/memry-eventkit', 'Contents/MacOS/memry-ml-worker']) {
      it(`fails before signing when the manifest's ${path.basename(missing)} is not in the bundle`, () =>
        inTemp((dir) => {
          const app = path.join(dir, 'MemryNote.app')
          const files = {
            'Contents/Info.plist':
              '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
              '<key>CFBundleExecutable</key><string>MemryNote</string></dict></plist>',
            'Contents/MacOS/MemryNote': 'bin',
            'Contents/MacOS/memry-ml-worker': 'bin',
            'Contents/MacOS/memry-eventkit': 'bin',
            'Contents/Resources/pdfium/libpdfium.dylib': 'lib'
          }
          delete files[missing]
          for (const [rel, body] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(app, rel)), { recursive: true })
            writeFileSync(path.join(app, rel), body)
          }
          const bin = path.join(dir, 'bin')
          const calls = path.join(dir, 'calls')
          stub(bin, 'codesign', `echo "codesign $*" >> "${calls}"`)
          const result = run('sign-macos-bundle.sh', [app, 'Developer ID', 'app.plist', 'kc'], {
            binDir: bin
          })
          assert.notEqual(result.status, 0)
          assert.match(result.stderr, new RegExp(`missing .*${path.basename(missing)}`))
          assert.equal(existsSync(calls), false)
        }))
    }
  }
)

describe('the sidecar entitlements table in sign-macos-bundle.sh', () => {
  const table = readFileSync(path.join(here, 'sign-macos-bundle.sh'), 'utf8').match(
    /^sidecars='([^']*)'$/m
  )
  const lines = (table?.[1] ?? '').split('\n').map((row) => row.split(' '))
  const rows = Object.fromEntries(lines)
  // The grants each sidecar's code uses (the script's comment above the table says why).
  const grants = {
    'memry-ml-worker': [],
    'memry-eventkit': ['com.apple.security.personal-information.calendars']
  }

  // The script signs with the first row of a name and the object above keeps the last.
  it('names each sidecar once', () => {
    const names = lines.map(([name]) => name)
    assert.deepEqual(
      names.filter((name, index) => names.indexOf(name) !== index),
      [],
      'repeated sidecar rows'
    )
  })

  it('names every macOS executable of the payload manifest but the main binary', () => {
    const manifest = JSON.parse(readFileSync(path.join(here, 'payload-manifest.json'), 'utf8'))
    assert.ok(table, 'sign-macos-bundle.sh has no sidecars table')
    assert.deepEqual(
      Object.keys(rows).toSorted(),
      manifest.platforms.macos.executables.filter((name) => name !== 'MemryNote').toSorted()
    )
  })

  it('signs each sidecar with a file that grants exactly what its code uses', () => {
    assert.deepEqual(Object.keys(rows).toSorted(), Object.keys(grants).toSorted())
    for (const [name, file] of Object.entries(rows)) {
      const plist = readFileSync(path.resolve(here, '../..', file), 'utf8')
      assert.match(plist, /<plist version="1\.0">\s*<dict\s*\/?>/, `${file} is not a plist dict`)
      const keys = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1])
      assert.deepEqual(keys, grants[name], `${name} is signed with ${file}`)
      assert.equal([...plist.matchAll(/<key>/g)].length, keys.length, `${file} has a non-true key`)
    }
  })
})

it('the EventKit helper entitlements grant calendars and nothing else', () => {
  const plist = readFileSync(
    path.resolve(here, '../../apps/desktop/eventkit/entitlements.plist'),
    'utf8'
  )
  assert.deepEqual(
    [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]),
    ['com.apple.security.personal-information.calendars']
  )
  assert.equal([...plist.matchAll(/<key>/g)].length, 1)
})

describe(
  'stage-squirrel-relaunch-shim.sh',
  { skip: process.platform !== 'darwin' && 'needs xcrun clang' },
  () => {
    for (const [triple, arch] of [
      ['aarch64-apple-darwin', 'arm64'],
      ['x86_64-apple-darwin', 'x86_64']
    ]) {
      it(`builds a valid ${arch} Squirrel.framework relaunch shim`, () =>
        inTemp((dir) => {
          const app = path.join(dir, 'MemryNote.app')
          mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true })
          const result = run('stage-squirrel-relaunch-shim.sh', [app, triple])
          assert.equal(result.status, 0, result.stderr)

          const fw = path.join(app, 'Contents/Frameworks/Squirrel.framework')
          const shipit = path.join(fw, 'Resources/ShipIt')
          assert.ok(lstatSync(path.join(fw, 'Resources')).isSymbolicLink())
          assert.equal(readlinkSync(path.join(fw, 'Resources')), 'Versions/Current/Resources')
          assert.ok(lstatSync(path.join(fw, 'Versions/Current')).isSymbolicLink())
          assert.equal(readlinkSync(path.join(fw, 'Versions/Current')), 'A')
          assert.ok(existsSync(shipit))

          const lipo = spawnSync('lipo', ['-archs', shipit], { encoding: 'utf8' })
          assert.equal(lipo.status, 0, lipo.stderr)
          assert.equal(lipo.stdout.trim(), arch)
        }))
    }

    it('exits 0 on non-launch args and 1 when the target bundle is missing', () =>
      inTemp((dir) => {
        const app = path.join(dir, 'MemryNote.app')
        mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true })
        const hostTriple = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
        const staged = run('stage-squirrel-relaunch-shim.sh', [app, hostTriple])
        assert.equal(staged.status, 0, staged.stderr)

        const shipit = path.join(app, 'Contents/Frameworks/Squirrel.framework/Resources/ShipIt')
        const ignored = spawnSync(shipit, ['com.memrynote.memry.ShipIt', '/tmp/ignored'], {
          encoding: 'utf8'
        })
        assert.equal(ignored.status, 0, ignored.stderr)

        const missing = spawnSync(shipit, ['___launch___', path.join(dir, 'Missing.app')], {
          encoding: 'utf8'
        })
        assert.equal(missing.status, 1, missing.stderr)
      }))

    it('refuses an unknown target triple', () =>
      inTemp((dir) => {
        const app = path.join(dir, 'MemryNote.app')
        mkdirSync(path.join(app, 'Contents'), { recursive: true })
        const result = run('stage-squirrel-relaunch-shim.sh', [app, 'universal-apple-darwin'])
        assert.equal(result.status, 2)
      }))
  }
)
