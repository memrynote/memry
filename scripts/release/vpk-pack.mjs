#!/usr/bin/env node
// Runs `vpk pack` for one target with the argument list of vpk-args.mjs.
// Usage: node scripts/release/vpk-pack.mjs <target> --version V --pack-dir D --output-dir O
//        [--release-notes P] [--delta None|BestSpeed|BestSize] [--icon P] [--sign-template T]
//        [--identity I --entitlements P --notary-profile N --keychain K]
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { isMain } from './is-main.mjs'
import { assertNoRedist } from './pe-imports.mjs'
import { redeflateWindowsPack } from './redeflate.mjs'
import { buildPackArgs, PACK_ID, publishedName, TARGETS } from './vpk-args.mjs'
import { assertBootstrapperPacked } from './webview2-bootstrapper.mjs'

const repoRoot = path.resolve(import.meta.dirname, '../..')

/** The humanized notes of a release, as `pnpm release:humanize` writes them. */
export function releaseNotesPath(version) {
  return path.join(repoRoot, 'release-notes', `${version}.md`)
}

/**
 * Throws when `packDir` cannot become a `target` pack: a Windows one ships the pinned WebView2
 * bootstrapper and an exe that needs no Visual C++ redistributable. `pin` defaults to the
 * committed one (`webview2-bootstrapper.json`).
 */
export function assertPackable(target, packDir, pin) {
  if (!target.startsWith('win-')) return
  assertBootstrapperPacked(packDir, pin)
  assertNoRedist(path.join(packDir, TARGETS[target].mainExe))
}

/**
 * Renames vpk's outputs in `outputDir` to their published names, and the entries of vpk's
 * `assets.<channel>.json` index with them, so the index names the files on disk.
 */
export function renameToPublished(outputDir) {
  for (const name of readdirSync(outputDir)) {
    const file = path.join(outputDir, name)
    const published = publishedName(name)
    if (published !== name) renameSync(file, path.join(outputDir, published))
    if (/^assets\..+\.json$/.test(name)) {
      const entries = JSON.parse(readFileSync(file, 'utf8'))
      const renamed = entries.map((entry) => ({
        ...entry,
        RelativeFileName: publishedName(entry.RelativeFileName)
      }))
      writeFileSync(file, JSON.stringify(renamed))
    }
  }
}

// The Linux AppImage's squashfs is zstd (#7415): 170.2 MiB against 197.8 MiB with vpk's gzip for
// the 9 Dec rehearsal's AppDir. zstd also decompresses faster than gzip at launch. vpk 1.2.161
// cannot ask for it: its validator allows only gzip and xz (LinuxPackOptionsValidator.cs), and its
// xz uses 16 KiB blocks (192.5 MiB). Its AppImage runtime (squashfuse 0.5.2) reads zstd. So
// vpk-pack puts this `mksquashfs` first on vpk's PATH (vpk runs the system one by name,
// AppImageTool.cs). It swaps vpk's `-comp gzip` for zstd and refuses any other compressor, so a
// vpk that changes its call fails the pack instead of shipping gzip.
export const SQUASHFS_ZSTD_ARGS = ['-Xcompression-level', '19', '-b', '1M']
// The squashfs superblock's compression id for zstd (squashfs_fs.h, ZSTD_COMPRESSION).
const SQUASHFS_ZSTD = 6

/** The text of the `mksquashfs` shim that runs `real` with zstd. */
export function zstdSquashfsShim(real) {
  return [
    '#!/bin/sh',
    'prev=',
    'for a do',
    '  shift',
    '  if [ "$prev" = -comp ]; then',
    '    [ "$a" = gzip ] || { echo "vpk-pack mksquashfs: expected -comp gzip, got $a" >&2; exit 2; }',
    '    a=zstd',
    '  fi',
    '  set -- "$@" "$a"',
    '  prev=$a',
    'done',
    `exec '${real.replaceAll("'", `'\\''`)}' "$@" ${SQUASHFS_ZSTD_ARGS.join(' ')}`,
    ''
  ].join('\n')
}

/**
 * The squashfs compression id of an AppImage: its superblock follows the ELF runtime, which ends
 * at the section header table.
 */
export function appImageCompression(file) {
  const fd = openSync(file, 'r')
  try {
    const read = (offset, length) => {
      const buffer = Buffer.alloc(length)
      if (readSync(fd, buffer, 0, length, offset) !== length)
        throw new Error(`${file} is truncated`)
      return buffer
    }
    const elf = read(0, 64)
    if (elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 2)
      throw new Error(`${file} is no ELF64 AppImage`)
    const end = Number(elf.readBigUInt64LE(0x28)) + elf.readUInt16LE(0x3a) * elf.readUInt16LE(0x3c)
    const superblock = read(end, 22)
    if (superblock.toString('latin1', 0, 4) !== 'hsqs')
      throw new Error(`${file} has no squashfs after its runtime`)
    return superblock.readUInt16LE(20)
  } finally {
    closeSync(fd)
  }
}

/** Runs vpk for `target`; a Linux pack gets the zstd shim and must come out zstd. */
function runVpk(target, args, outputDir) {
  const vpk = process.env.VPK_BIN ?? 'vpk'
  if (!target.startsWith('linux-')) return spawnSync(vpk, args, { stdio: 'inherit' })
  const real = spawnSync('sh', ['-c', 'command -v mksquashfs'], { encoding: 'utf8' }).stdout.trim()
  if (!real) throw new Error('mksquashfs is not on PATH (apt install squashfs-tools)')
  const shimDir = mkdtempSync(path.join(tmpdir(), 'vpk-mksquashfs-'))
  try {
    writeFileSync(path.join(shimDir, 'mksquashfs'), zstdSquashfsShim(real))
    chmodSync(path.join(shimDir, 'mksquashfs'), 0o755)
    const env = { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH}` }
    const result = spawnSync(vpk, args, { stdio: 'inherit', env })
    if (result.status === 0) {
      const appImage = path.join(outputDir, `${PACK_ID}.AppImage`)
      const id = appImageCompression(appImage)
      if (id !== SQUASHFS_ZSTD)
        throw new Error(`${appImage} is squashfs compression ${id}, not zstd`)
    }
    return result
  } finally {
    rmSync(shimDir, { recursive: true, force: true })
  }
}

export function parsePackCli(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      version: { type: 'string' },
      'pack-dir': { type: 'string' },
      'output-dir': { type: 'string' },
      'release-notes': { type: 'string' },
      delta: { type: 'string' },
      icon: { type: 'string' },
      'sign-template': { type: 'string' },
      identity: { type: 'string' },
      entitlements: { type: 'string' },
      'notary-profile': { type: 'string' },
      keychain: { type: 'string' }
    }
  })
  return {
    target: positionals[0],
    options: {
      version: values.version,
      packDir: values['pack-dir'],
      outputDir: values['output-dir'],
      releaseNotes: values['release-notes'] ?? releaseNotesPath(values.version),
      delta: values.delta,
      iconPath: values.icon,
      signTemplate: values['sign-template'],
      identity: values.identity,
      entitlements: values.entitlements,
      notaryProfile: values['notary-profile'],
      keychain: values.keychain
    }
  }
}

if (isMain(import.meta)) {
  const { target, options } = parsePackCli(process.argv.slice(2))
  // The rebuilt Setup must be signed again, which only `pnpm release` and rehearse.mjs do.
  if (target.startsWith('win-') && options.signTemplate) {
    throw new Error('vpk-pack.mjs packs Windows unsigned; pnpm release signs a Windows pack')
  }
  assertPackable(target, options.packDir)
  if (!existsSync(options.releaseNotes)) {
    throw new Error(
      `No release notes at ${options.releaseNotes}. Run pnpm release:humanize, or pass --release-notes.`
    )
  }
  const args = buildPackArgs(target, options)
  console.log(`vpk ${args.join(' ')}`)
  const result = runVpk(target, args, options.outputDir)
  if (result.status === 0) {
    renameToPublished(options.outputDir)
    if (target.startsWith('win-')) {
      const sizes = redeflateWindowsPack(target, options.version, options.outputDir)
      console.log(`${target} Setup: ${sizes.setup.before} -> ${sizes.setup.after} bytes`)
    }
  }
  process.exit(result.status ?? 1)
}
