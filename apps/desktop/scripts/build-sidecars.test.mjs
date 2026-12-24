import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  bundledPackSha256,
  OCR_DATA,
  pdfiumTarget,
  sidecarBuild,
  sidecarFile,
  SIDECARS
} from './build-sidecars.mjs'

const RELEASE_CONFIG = JSON.parse(
  readFileSync(new URL('../src-tauri/tauri.release.conf.json', import.meta.url), 'utf8')
)

describe('build-sidecars', () => {
  it('names each sidecar as externalBin expects it per target', () => {
    assert.equal(
      sidecarFile('memry-ml-worker', 'aarch64-pc-windows-msvc'),
      'memry-ml-worker-aarch64-pc-windows-msvc.exe'
    )
    assert.equal(
      sidecarFile('memry-ml-worker', 'x86_64-apple-darwin'),
      'memry-ml-worker-x86_64-apple-darwin'
    )
  })

  it('builds every Rust sidecar the release config bundles', () => {
    assert.deepEqual(
      SIDECARS.map(({ bin }) => `binaries/${bin}`),
      RELEASE_CONFIG.bundle.externalBin
    )
  })

  it('builds a sidecar from crates/ where repo-root .cargo/config.toml applies', () => {
    const { cwd, args } = sidecarBuild(
      'memry-ml-worker',
      'memry-ml-worker',
      'x86_64-pc-windows-msvc'
    )
    const root = fileURLToPath(new URL('../../..', import.meta.url))
    assert.equal(cwd, join(root, 'crates'))
    assert.ok(!args.includes('--manifest-path'))
    const rootCargoConfig = join(root, '.cargo/config.toml')
    assert.ok(existsSync(rootCargoConfig))
    const text = readFileSync(rootCargoConfig, 'utf8')
    assert.match(text, /GGML_NATIVE = "OFF"/)
    assert.match(text, /GGML_CCACHE = "OFF"/)
    assert.match(text, /CMAKE_POLICY_DEFAULT_CMP0091 = "NEW"/)
    assert.match(text, /CMAKE_MSVC_RUNTIME_LIBRARY = "MultiThreaded"/)
  })

  it('keeps Cargo [env] in repo-root .cargo/config.toml aligned with tauri.conf.json', () => {
    const root = fileURLToPath(new URL('../../..', import.meta.url))
    const rootCargoConfig = readFileSync(join(root, '.cargo/config.toml'), 'utf8')
    const cratesCargoConfig = readFileSync(join(root, 'crates/.cargo/config.toml'), 'utf8')
    const tauriConfig = JSON.parse(
      readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')
    )
    const minMacOs = tauriConfig.bundle.macOS.minimumSystemVersion
    assert.ok(minMacOs, 'tauri.conf.json must declare bundle.macOS.minimumSystemVersion')
    assert.match(
      rootCargoConfig,
      new RegExp(`^MACOSX_DEPLOYMENT_TARGET = "${minMacOs.replaceAll('.', '\\.')}"$`, 'm')
    )
    assert.match(
      rootCargoConfig,
      /^TMPDIR = \{ value = "crates\/\.tmp", relative = true, force = true \}$/m
    )
    assert.ok(existsSync(join(root, 'crates/.tmp')))
    assert.doesNotMatch(
      cratesCargoConfig,
      /^\s*\[env\]\s*$/m,
      'crates/.cargo/config.toml must not define [env]: tauri build runs from src-tauri and misses it'
    )
  })

  it('builds the worker at opt-level 3', () => {
    const { args } = sidecarBuild('memry-ml-worker', 'memry-ml-worker', 'x86_64-unknown-linux-gnu')
    assert.match(args.join(' '), /--release .* --config profile\.release\.opt-level=3 /)
  })

  it('builds the worker in a target dir of its own, under CARGO_TARGET_DIR relative to crates/', () => {
    const crates = fileURLToPath(new URL('../../../crates', import.meta.url))
    const worker = (env) =>
      sidecarBuild('memry-ml-worker', 'memry-ml-worker', 'x86_64-pc-windows-msvc', env)
    assert.equal(
      worker({}).output,
      join(crates, 'target/w/x86_64-pc-windows-msvc/release/memry-ml-worker.exe')
    )
    assert.ok(
      worker({})
        .args.join(' ')
        .endsWith(`--target-dir ${join(crates, 'target/w')}`)
    )
    assert.equal(
      worker({ CARGO_TARGET_DIR: 'out' }).output,
      join(crates, 'out/w/x86_64-pc-windows-msvc/release/memry-ml-worker.exe')
    )
  })

  it('maps the five release targets to their pdfium builds and refuses others', () => {
    assert.equal(pdfiumTarget('x86_64-apple-darwin'), 'darwin-x64')
    assert.equal(pdfiumTarget('aarch64-pc-windows-msvc'), 'win32-arm64')
    assert.equal(pdfiumTarget('x86_64-unknown-linux-gnu'), 'linux-x64')
    assert.throws(() => pdfiumTarget('i686-pc-windows-msvc'), /no release target/)
  })

  it('reads the English data pin from ocr.rs, which the committed data matches', () => {
    const ocr = readFileSync(
      new URL('../../../crates/memry-desktop/src/services/file_text/ocr.rs', import.meta.url),
      'utf8'
    )
    const pin = bundledPackSha256(ocr)
    assert.equal(pin, '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91')
    assert.equal(createHash('sha256').update(readFileSync(OCR_DATA)).digest('hex'), pin)
    assert.throws(() => bundledPackSha256('const X: &str = "";'), /no BUNDLED_PACK_SHA256/)
  })
})
