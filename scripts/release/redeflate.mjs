// Rewrites a Windows pack's full package at 7-Zip's maximum deflate, and the Setup and the feed
// with it (#7590). vpk 1.2.161 zips with .NET's deflate and has no level option. 7-Zip's deflate
// at -mx=9 makes the same package about 4 % smaller: 107.6 to 103.1 MB for the arm64 package of
// rehearsal 2099.101.32.
//
// What older installs read stays the same. The package is still a zip of deflated (method 8) and
// stored (method 0) entries with the same names and bytes; Velopack 1.2.161's `Update.exe`,
// `Setup.exe` and update manager read it with the `zip` crate built with `deflate` only
// (velopack/Cargo.toml), and check a download only against the feed's size and hashes
// (velopack/src/manager.rs `verify_package_checksum`), which `updateFeeds` rewrites. A delta
// rebuilds the full package from the files, so the compression of either side does not matter.
//
// A Setup is Velopack's installer program, the full package appended to it, and the signature
// after that. The program holds a 48-byte header: the package's offset and length (little-endian
// i64) and a fixed 32-byte marker (velopack/src/bins/src/setup.rs `BUNDLE_PLACEHOLDER`).
// `rebuildSetup` keeps the program, appends the new package, writes its length into the header and
// drops the old signature, so the caller signs the result again.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { assetNames } from './vpk-args.mjs'

export const BUNDLE_MARKER = Buffer.from([
  0x94, 0xf0, 0xb1, 0x7b, 0x68, 0x93, 0xe0, 0x29, 0x37, 0xeb, 0x34, 0xef, 0x53, 0xaa, 0xe7, 0xd4,
  0x2b, 0x54, 0xf5, 0x70, 0x7e, 0xf5, 0xd6, 0xf5, 0x78, 0x54, 0x98, 0x3e, 0x5e, 0x94, 0xed, 0x7d
])
const HEADER_BYTES = 16

/** The appended package's offset and length, and where the header that names them sits. */
export function setupBundle(setup) {
  const marker = setup.indexOf(BUNDLE_MARKER)
  if (marker < HEADER_BYTES || setup.indexOf(BUNDLE_MARKER, marker + 1) !== -1) {
    throw new Error('the Setup holds no single Velopack bundle header')
  }
  const header = marker - HEADER_BYTES
  const offset = Number(setup.readBigInt64LE(header))
  const length = Number(setup.readBigInt64LE(header + 8))
  if (offset <= header || length <= 0 || offset + length > setup.length) {
    throw new Error(`the Setup's bundle header names bytes ${offset}+${length} it does not hold`)
  }
  return { header, offset, length }
}

/** The PE security directory entry: the file offset and size of the Authenticode signature. */
function securityDirectory(exe) {
  const pe = exe.readUInt32LE(0x3c)
  if (exe.readUInt32LE(pe) !== 0x4550) throw new Error('the Setup is not a PE file')
  const optional = pe + 24
  const magic = exe.readUInt16LE(optional)
  if (magic !== 0x20b && magic !== 0x10b) throw new Error(`unknown PE optional header ${magic}`)
  // Data directory 4 (certificate table) of a PE32+ or PE32 optional header.
  return optional + (magic === 0x20b ? 112 : 96) + 4 * 8
}

/**
 * The Setup `setup` with `pkg` as its package: the installer program, unsigned, then `pkg`. The
 * program must end where the package starts, and a signature, if any, must follow the package.
 */
export function rebuildSetup(setup, pkg) {
  const { header, offset } = setupBundle(setup)
  const program = Buffer.from(setup.subarray(0, offset))
  const entry = securityDirectory(program)
  const signatureAt = program.readUInt32LE(entry)
  if (signatureAt !== 0 && signatureAt < offset) {
    throw new Error('the Setup is signed inside its installer program, not after the package')
  }
  program.writeUInt32LE(0, entry)
  program.writeUInt32LE(0, entry + 4)
  program.writeBigInt64LE(BigInt(pkg.length), header + 8)
  return Buffer.concat([program, pkg])
}

/** The central directory of a zip: each entry's name, method, CRC-32 and size, in order. */
export function zipEntries(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end === -1) throw new Error('no zip end of central directory')
  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  const entries = []
  for (let index = 0; index < count; index += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`bad central directory entry ${index}`)
    const nameLength = zip.readUInt16LE(at + 28)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    const method = zip.readUInt16LE(at + 10)
    if (method !== 0 && method !== 8) {
      throw new Error(`Velopack reads deflate and stored entries only: ${name}`)
    }
    const local = zip.readUInt32LE(at + 42)
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const data = zip.subarray(start, start + zip.readUInt32LE(at + 20))
    const size = zip.readUInt32LE(at + 24)
    const bytes = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) })
    if (bytes.length !== size) throw new Error(`corrupt zip entry: ${name}`)
    entries.push({
      name,
      method,
      digest: createHash('sha256').update(bytes).digest('hex'),
      crc: zip.readUInt32LE(at + 16),
      size
    })
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return entries
}

/** Throws unless `after` holds exactly the files of `before`, each deflated or stored. */
export function assertSameEntries(before, after) {
  const expected = new Map(before.map((entry) => [entry.name, entry]))
  if (expected.size !== before.length) throw new Error('duplicate file in original package')
  for (const entry of after) {
    const original = expected.get(entry.name)
    if (!original || original.digest !== entry.digest || original.crc !== entry.crc) {
      throw new Error(`the recompressed package does not hold the same files: ${entry.name}`)
    }
    expected.delete(entry.name)
  }
  if (expected.size) throw new Error('the recompressed package is missing files')
}

/** The 7-Zip command on PATH: `7zz` (7-Zip) or `7z` (p7zip). */
export function sevenZip() {
  for (const name of ['7zz', '7z']) {
    const probe = spawnSync(name, ['i'], { stdio: 'ignore', timeout: 10_000 })
    if (probe.error && probe.error.code !== 'ENOENT') throw probe.error
    if (probe.status === 0) return name
  }
  throw new Error('7-Zip is not on PATH (brew install sevenzip, apt install 7zip)')
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 300_000 })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
}

/** `zip` rewritten at 7-Zip's maximum deflate, checked to hold the same files. */
export function redeflate(zip) {
  const dir = mkdtempSync(path.join(tmpdir(), 'memry-redeflate-'))
  try {
    const before = zipEntries(zip)
    writeFileSync(path.join(dir, 'in.zip'), zip)
    const files = path.join(dir, 'files')
    run('unzip', ['-q', path.join(dir, 'in.zip'), '-d', files])
    writeFileSync(path.join(dir, 'list.txt'), before.map((entry) => entry.name).join('\n'))
    // -spd: the names are literal, so no `*` or `?` in a file name matches other files.
    run(
      sevenZip(),
      [
        'a',
        '-tzip',
        '-mm=Deflate',
        '-mx=9',
        '-spd',
        '-bd',
        path.join(dir, 'out.zip'),
        '@../list.txt'
      ],
      files
    )
    const out = readFileSync(path.join(dir, 'out.zip'))
    assertSameEntries(before, zipEntries(out))
    return out
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** `releases.<channel>.json` and the legacy `RELEASES` file with `name` at its new bytes. */
export function updateFeeds(outputDir, { releases, legacyReleases }, name, bytes) {
  const sha1 = createHash('sha1').update(bytes).digest('hex').toUpperCase()
  const sha256 = createHash('sha256').update(bytes).digest('hex').toUpperCase()
  const feedFile = path.join(outputDir, releases)
  const feed = JSON.parse(readFileSync(feedFile, 'utf8'))
  const entry = feed.Assets.find((asset) => asset.FileName === name)
  if (!entry) throw new Error(`${releases} lists no ${name}`)
  Object.assign(entry, { SHA1: sha1, SHA256: sha256, Size: bytes.length })
  writeFileSync(feedFile, JSON.stringify(feed))

  const legacyFile = path.join(outputDir, legacyReleases)
  const legacy = readFileSync(legacyFile, 'utf8')
  const line = new RegExp(`[0-9A-F]{40} ${name.replaceAll('.', '\\.')} \\d+`)
  if (!line.test(legacy)) throw new Error(`${legacyReleases} lists no ${name}`)
  writeFileSync(legacyFile, legacy.replace(line, `${sha1} ${name} ${bytes.length}`))
}

/**
 * Recompresses the full package of a vpk output dir under its published names (after
 * `renameToPublished`), rebuilds the Setup around it and updates both feeds. `sign` signs the new
 * Setup in place; an unsigned pack passes none. Returns the old and new sizes.
 */
export function redeflateWindowsPack(target, version, outputDir, sign) {
  const names = assetNames(target, version)
  const fullFile = path.join(outputDir, names.full)
  const setupFile = path.join(outputDir, names.setup)
  const full = readFileSync(fullFile)
  const setup = readFileSync(setupFile)
  const { offset, length } = setupBundle(setup)
  if (!setup.subarray(offset, offset + length).equals(full)) {
    throw new Error(`${names.setup} does not hold ${names.full}`)
  }
  const smaller = redeflate(full)
  const rebuilt = rebuildSetup(setup, smaller)
  writeFileSync(`${fullFile}.tmp`, smaller)
  renameSync(`${fullFile}.tmp`, fullFile)
  writeFileSync(`${setupFile}.tmp`, rebuilt)
  renameSync(`${setupFile}.tmp`, setupFile)
  updateFeeds(outputDir, names, names.full, smaller)
  sign?.(setupFile)
  return {
    full: { before: full.length, after: smaller.length },
    setup: { before: setup.length, after: readFileSync(setupFile).length }
  }
}
