import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'

import {
  assertSameEntries,
  BUNDLE_MARKER,
  rebuildSetup,
  redeflate,
  redeflateWindowsPack,
  setupBundle,
  updateFeeds,
  zipEntries
} from './redeflate.mjs'
import { assetNames } from './vpk-args.mjs'

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true })
})
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'redeflate-'))
  dirs.push(dir)
  return dir
}

const PROGRAM_BYTES = 0x400
const HEADER_AT = 0x200
// PE32+: e_lfanew 0x80, optional header at 0x98, certificate table entry at 0x98 + 112 + 32.
const SECURITY_ENTRY = 0x98 + 112 + 32

/** A Velopack Setup as vpk writes it: program, package, then the signature `vpk` appended. */
function setupOf(pkg, { signatureAt } = {}) {
  const program = Buffer.alloc(PROGRAM_BYTES)
  program.writeUInt32LE(0x80, 0x3c)
  program.writeUInt32LE(0x4550, 0x80)
  program.writeUInt16LE(0x20b, 0x98)
  program.writeBigInt64LE(BigInt(PROGRAM_BYTES), HEADER_AT)
  program.writeBigInt64LE(BigInt(pkg.length), HEADER_AT + 8)
  BUNDLE_MARKER.copy(program, HEADER_AT + 16)
  const signature = Buffer.from('authenticode signature')
  program.writeUInt32LE(signatureAt ?? PROGRAM_BYTES + pkg.length, SECURITY_ENTRY)
  program.writeUInt32LE(signature.length, SECURITY_ENTRY + 4)
  return Buffer.concat([program, pkg, signature])
}

/** A zip as vpk writes it (deflate), from `files` of name to text. */
function zipOf(files) {
  const dir = temp()
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, 'in', name)), { recursive: true })
    writeFileSync(path.join(dir, 'in', name), text)
  }
  const result = spawnSync('zip', ['-q', '-X', '-1', '-r', '../in.zip', '.'], {
    cwd: path.join(dir, 'in'),
    encoding: 'utf8'
  })
  assert.equal(result.status, 0, result.stderr)
  return readFileSync(path.join(dir, 'in.zip'))
}

const PACKAGE_FILES = {
  '[Content_Types].xml': '<Types/>',
  'MemryNote.nuspec': '<package><metadata><version>2099.1.1</version></metadata></package>',
  'lib/app/Memrynote.exe': 'MZ'.padEnd(200_000, 'program text that deflates well '),
  'lib/app/sandbox/vault/Space race/One small step.md': '# One small step\n'.repeat(500),
  'lib/app/sandbox/vault/what*if?.md': 'a name 7-Zip must not read as a pattern'
}

describe('setupBundle and rebuildSetup', () => {
  it('reads the package range the bundle header names', () => {
    const pkg = Buffer.from('the full package')
    assert.deepEqual(setupBundle(setupOf(pkg)), {
      header: HEADER_AT,
      offset: PROGRAM_BYTES,
      length: pkg.length
    })
  })

  it('puts the new package after the program, names its length and drops the signature', () => {
    const smaller = Buffer.from('smaller')
    const rebuilt = rebuildSetup(setupOf(Buffer.from('the full package')), smaller)

    assert.equal(rebuilt.length, PROGRAM_BYTES + smaller.length)
    assert.deepEqual(setupBundle(rebuilt), {
      header: HEADER_AT,
      offset: PROGRAM_BYTES,
      length: smaller.length
    })
    assert.ok(rebuilt.subarray(PROGRAM_BYTES).equals(smaller))
    assert.equal(rebuilt.readUInt32LE(SECURITY_ENTRY), 0, 'no signature left for jsign to keep')
    assert.equal(rebuilt.readUInt32LE(SECURITY_ENTRY + 4), 0)
  })

  it('refuses a Setup signed inside its installer program', () => {
    const setup = setupOf(Buffer.from('pkg'), { signatureAt: 0x300 })
    assert.throws(() => rebuildSetup(setup, Buffer.from('x')), /signed inside its installer/)
  })

  it('refuses a file with no bundle header or a header past its end', () => {
    assert.throws(() => setupBundle(Buffer.alloc(PROGRAM_BYTES)), /no single Velopack bundle/)
    const setup = setupOf(Buffer.from('pkg'))
    setup.writeBigInt64LE(BigInt(setup.length), HEADER_AT + 8)
    assert.throws(() => setupBundle(setup), /does not hold/)
  })
})

describe('redeflate', () => {
  it('refuses a duplicate in place of another file', () => {
    const entries = zipEntries(zipOf({ a: 'same', b: 'same' }))
    const duplicate = [entries[0], entries[0]]
    assert.throws(() => assertSameEntries(entries, duplicate), /duplicate|same files/)
    assert.throws(() => assertSameEntries(duplicate, entries), /duplicate|same files/)
  })

  it('rejects changed stored bytes even if both directory records are unchanged', () => {
    const zip = zipOf({ payload: 'xyz' })
    const changed = Buffer.from(zip)
    const data = changed.indexOf('xyz')
    assert.ok(data > 0)
    changed[data] ^= 1
    assert.throws(() => assertSameEntries(zipEntries(zip), zipEntries(changed)), /same files/)
  })

  it('refuses damaged deflate data even with an unchanged central directory', () => {
    const zip = zipOf({ payload: 'compress me'.repeat(1000) })
    const damaged = Buffer.from(zip)
    const data = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28)
    damaged[data] |= 6 // reserved deflate block type
    assert.throws(() => assertSameEntries(zipEntries(zip), zipEntries(damaged)), /invalid|corrupt/i)
  })

  it('keeps every file, byte for byte, deflated or stored, in fewer bytes', () => {
    const zip = zipOf(PACKAGE_FILES)

    const out = redeflate(zip)

    const key = ({ name, crc, size }) => `${name} ${crc} ${size}`
    assert.deepEqual(zipEntries(out).map(key).toSorted(), zipEntries(zip).map(key).toSorted())
    assert.ok(zipEntries(out).every(({ method }) => method === 0 || method === 8))
    assert.ok(out.length < zip.length, `${out.length} >= ${zip.length}`)
    const dir = temp()
    writeFileSync(path.join(dir, 'out.zip'), out)
    const test = spawnSync('unzip', ['-t', path.join(dir, 'out.zip')], { encoding: 'utf8' })
    assert.equal(test.status, 0, test.stdout)
  })
})

describe('updateFeeds', () => {
  it('rewrites the full entry of both feeds and leaves the delta', () => {
    const dir = temp()
    const names = assetNames('win-arm64', '2099.1.2')
    const delta = { FileName: names.delta, Type: 'Delta', SHA1: 'D', SHA256: 'D', Size: 1 }
    const full = { FileName: names.full, Type: 'Full', SHA1: 'F', SHA256: 'F', Size: 2 }
    writeFileSync(path.join(dir, names.releases), JSON.stringify({ Assets: [delta, full] }))
    const legacy = `\uFEFF${'A'.repeat(40)} ${names.full} 2\n${'B'.repeat(40)} ${names.delta} 1`
    writeFileSync(path.join(dir, names.legacyReleases), legacy)
    const bytes = Buffer.from('new full package')

    updateFeeds(dir, names, names.full, bytes)

    const sha1 = createHash('sha1').update(bytes).digest('hex').toUpperCase()
    const sha256 = createHash('sha256').update(bytes).digest('hex').toUpperCase()
    const feed = JSON.parse(readFileSync(path.join(dir, names.releases), 'utf8'))
    assert.deepEqual(feed.Assets, [
      delta,
      { ...full, SHA1: sha1, SHA256: sha256, Size: bytes.length }
    ])
    assert.equal(
      readFileSync(path.join(dir, names.legacyReleases), 'utf8'),
      `\uFEFF${sha1} ${names.full} ${bytes.length}\n${'B'.repeat(40)} ${names.delta} 1`
    )
  })
})

describe('redeflateWindowsPack', () => {
  it('shrinks the full package and the Setup, keeps the feeds true, then signs the Setup', () => {
    const dir = temp()
    const names = assetNames('win-x64', '2099.1.2')
    const full = zipOf(PACKAGE_FILES)
    writeFileSync(path.join(dir, names.full), full)
    writeFileSync(path.join(dir, names.setup), setupOf(full))
    const entry = { FileName: names.full, Type: 'Full', SHA1: 'F', SHA256: 'F', Size: full.length }
    writeFileSync(path.join(dir, names.releases), JSON.stringify({ Assets: [entry] }))
    writeFileSync(path.join(dir, names.legacyReleases), `${'F'.repeat(40)} ${names.full} 1`)
    const signed = []

    const sizes = redeflateWindowsPack('win-x64', '2099.1.2', dir, (file) => signed.push(file))

    const after = readFileSync(path.join(dir, names.full))
    const setup = readFileSync(path.join(dir, names.setup))
    const { offset, length } = setupBundle(setup)
    assert.ok(setup.subarray(offset, offset + length).equals(after))
    assert.deepEqual(sizes.full, { before: full.length, after: after.length })
    assert.ok(after.length < full.length)
    const feed = JSON.parse(readFileSync(path.join(dir, names.releases), 'utf8'))
    assert.equal(feed.Assets[0].Size, after.length)
    assert.equal(
      feed.Assets[0].SHA256,
      createHash('sha256').update(after).digest('hex').toUpperCase()
    )
    assert.deepEqual(signed, [path.join(dir, names.setup)])
  })

  it('refuses a Setup that does not hold the full package', () => {
    const dir = temp()
    const names = assetNames('win-arm64', '2099.1.2')
    writeFileSync(path.join(dir, names.full), zipOf(PACKAGE_FILES))
    writeFileSync(path.join(dir, names.setup), setupOf(Buffer.from('another package')))
    assert.throws(
      () => redeflateWindowsPack('win-arm64', '2099.1.2', dir),
      new RegExp(`does not hold ${names.full.replaceAll('.', '\\.')}`)
    )
  })
})
