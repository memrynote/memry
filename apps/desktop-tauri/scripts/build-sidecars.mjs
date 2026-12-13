#!/usr/bin/env node
// Builds what a release bundle adds to the app, for `tauri build --config src-tauri/tauri.release.conf.json`:
// the release-profile sidecars as `src-tauri/binaries/<name>-<triple>[.exe]` (Tauri's `externalBin`
// naming), and the pinned pdfium library and its LICENSE in `src-tauri/binaries/pdfium/`. It checks
// the committed English OCR data against the sha256 the app checks at run time.
//
//   node apps/desktop-tauri/scripts/build-sidecars.mjs --target <triple>
//
// The worker links ONNX Runtime statically, so every target but macOS arm64 needs
// `ORT_LIB_LOCATION` (crates/AGENTS.md, ONNX Runtime), and Tesseract, built with cmake from the
// sources `scripts/fetch-tesseract-sources.mjs` pins.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const TAURI_DIR = join(ROOT, 'apps/desktop-tauri/src-tauri')
const OCR_SOURCE = join(ROOT, 'crates/memry-desktop/src/services/file_text/ocr.rs')
export const OCR_DATA = join(TAURI_DIR, 'resources/tessdata/eng.traineddata.gz')

/**
 * The Rust binaries bundled through `externalBin`, by crate and bin name. `memrynote-cli` is the
 * binary the terminal command shim runs from beside the app binary (`memrynote_cli::shim`). The
 * macOS `memry-eventkit` helper is not a cargo bin: the app's build.rs builds it.
 */
export const SIDECARS = [
  { crate: 'memry-ml-worker', bin: 'memry-ml-worker' },
  { crate: 'memrynote-cli', bin: 'memrynote-cli' }
]

/** A Rust target triple to the `scripts/fetch-pdfium.mjs --target` of its pdfium build. */
const PDFIUM_TARGETS = {
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'x86_64-pc-windows-msvc': 'win32-x64',
  'aarch64-pc-windows-msvc': 'win32-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64'
}

export function pdfiumTarget(triple) {
  const target = PDFIUM_TARGETS[triple]
  if (!target) {
    throw new Error(`no release target ${triple}; known: ${Object.keys(PDFIUM_TARGETS).join(', ')}`)
  }
  return target
}

const exe = (triple) => (triple.includes('windows') ? '.exe' : '')

/** The file `externalBin: ["binaries/<bin>"]` expects for `triple`. */
export const sidecarFile = (bin, triple) => `${bin}-${triple}${exe(triple)}`

/** `BUNDLED_PACK_SHA256` of `file_text/ocr.rs`, the one pin of the English data. */
export function bundledPackSha256(ocrSource) {
  const pin = /BUNDLED_PACK_SHA256: &str =\s*"([0-9a-f]{64})"/.exec(ocrSource)
  if (!pin) throw new Error('ocr.rs declares no BUNDLED_PACK_SHA256')
  return pin[1]
}

/**
 * A sidecar's release cargo build. It runs from `crates/` so `crates/.cargo/config.toml` applies:
 * its `[env]` turns off whisper.cpp's `-march=native`. The static VC runtime (`/MT`) comes from the
 * repo-root `.cargo/config.toml` (`+crt-static`), which cargo reads from here too; that file's
 * `[env]` entries keep whisper.cpp `/MT` even when a `RUSTFLAGS` variable replaces the flag.
 * `output` is where cargo leaves the binary, under `CARGO_TARGET_DIR` (relative to `crates/`) or
 * `crates/target`.
 */
export function sidecarBuild(crate, bin, triple, env = process.env) {
  const crates = join(ROOT, 'crates')
  let targetDir = env.CARGO_TARGET_DIR
    ? resolve(crates, env.CARGO_TARGET_DIR)
    : join(crates, 'target')
  const args = ['build', '-p', crate, '--bin', bin, '--release', '--target', triple]
  if (crate === 'memry-ml-worker') {
    // The release profile is `opt-level = "s"` for the app's size (#7414). OCR, transcription and
    // embeddings are CPU-bound, so the worker builds at 3. At "s" it was also larger: 45.0 MB
    // against 36.8 MB on Linux x64. At 3 it shares no compiled crate with the app or the CLI, so
    // it gets a target dir of its own and builds while the CLI does: cargo locks a target dir for
    // the whole build, and each fat-LTO link runs on one core (#7573). One letter: MSBuild fails
    // on a path over 260 chars, and whisper.cpp's cmake checks already come within 14 of that on
    // Windows CI.
    targetDir = join(targetDir, 'w')
    args.push('--config', 'profile.release.opt-level=3', '--target-dir', targetDir)
  } else {
    // Resolves features as `tauri build` does for the app (`--features tauri/custom-protocol`), so
    // the app's build reuses every crate this one compiled. Resolved alone, the CLI enabled fewer
    // features of shared crates (proc-macro2 without `span-locations`, among others), and
    // `tauri build` compiled the whole graph again: 7 to 33 min of a macOS release job (#7573).
    // The sidecar CLI then runs with the same features as the app binary's `--cli`.
    args.push('-p', 'memry-tauri', '--features', 'tauri/custom-protocol')
  }
  return { cwd: crates, args, output: join(targetDir, triple, 'release', `${bin}${exe(triple)}`) }
}

function cargo(args, cwd) {
  console.log(`$ cargo ${args.join(' ')}`)
  return new Promise((done, fail) => {
    spawn('cargo', args, { cwd, stdio: 'inherit' })
      .on('error', fail)
      .on('exit', (code, signal) =>
        code === 0 ? done() : fail(new Error(`cargo ${args[2]} exited with ${code ?? signal}`))
      )
  })
}

function run(command, args, cwd = ROOT) {
  console.log(`$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.status !== 0)
    throw new Error(`${command} exited with ${result.status ?? result.signal}`)
}

async function main(argv) {
  const index = argv.indexOf('--target')
  const triple = index === -1 ? undefined : argv[index + 1]
  if (!triple) throw new Error('usage: build-sidecars.mjs --target <triple>')
  const pdfium = pdfiumTarget(triple)

  const pinned = bundledPackSha256(readFileSync(OCR_SOURCE, 'utf8'))
  const actual = createHash('sha256').update(readFileSync(OCR_DATA)).digest('hex')
  if (actual !== pinned) throw new Error(`${OCR_DATA} has sha256 ${actual}, ocr.rs pins ${pinned}`)

  run(process.execPath, ['scripts/fetch-tesseract-sources.mjs'])
  const binaries = join(TAURI_DIR, 'binaries')
  mkdirSync(binaries, { recursive: true })
  // rustup installs what `crates/rust-toolchain.toml` lists on the first cargo run there; two
  // concurrent first runs race on its download dir and one fails.
  run('cargo', ['--version'], join(ROOT, 'crates'))
  const builds = SIDECARS.map(({ crate, bin }) => ({ bin, ...sidecarBuild(crate, bin, triple) }))
  const results = await Promise.allSettled(builds.map(({ args, cwd }) => cargo(args, cwd)))
  const failed = results.filter((result) => result.status === 'rejected')
  if (failed.length > 0) throw new Error(failed.map((result) => result.reason.message).join('; '))
  for (const { bin, output } of builds) {
    copyFileSync(output, join(binaries, sidecarFile(bin, triple)))
  }

  // A fresh dir per build, so a library of another target or a fetch stamp never ships.
  const staged = join(binaries, 'pdfium')
  const fetched = mkdtempSync(join(tmpdir(), 'memry-release-pdfium-'))
  try {
    run(process.execPath, ['scripts/fetch-pdfium.mjs', '--target', pdfium, '--out', fetched])
    rmSync(staged, { recursive: true, force: true })
    mkdirSync(staged)
    for (const name of readdirSync(fetched).filter((entry) => !entry.startsWith('.'))) {
      copyFileSync(join(fetched, name), join(staged, name))
    }
  } finally {
    rmSync(fetched, { recursive: true, force: true })
  }
  console.log(`sidecars and pdfium for ${triple} in ${binaries}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}
