import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// One pin at the root covers every cargo run in the checkout; a second one splits the target dir
// between two compilers and stops matching CI (#7764). Each case is a git checkout.
const script = resolve(dirname(fileURLToPath(import.meta.url)), 'check-rust-toolchain-pin.mjs')
const pin = (channel) => `[toolchain]\nchannel = "${channel}"\ncomponents = ["rustfmt", "clippy"]\n`
const workflow = (version) =>
  `jobs:\n  a:\n    steps:\n      - uses: dtolnay/rust-toolchain@stable\n        with:\n          toolchain: '${version}'\n`
const base = {
  'rust-toolchain.toml': pin('1.98.1'),
  'crates/memry-core/fuzz/rust-toolchain.toml': pin('nightly-2026-10-25'),
  '.github/workflows/rust-ci.yml': workflow('1.98.1')
}

function check(files) {
  const root = mkdtempSync(join(tmpdir(), 'toolchain-pin-'))
  try {
    for (const [path, text] of Object.entries(files)) {
      if (text === undefined) continue
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '--', '.github/workflows/rust-ci.yml'], { cwd: root })
    return spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('check-rust-toolchain-pin', () => {
  it('passes one root pin, the fuzz nightly and workflows that install its channel', () => {
    const run = check(base)
    assert.equal(run.status, 0, run.stderr)
  })

  const failing = {
    // main's copy, as a main -> feat/tauri-v2 sync would bring it back: same channel, fewer targets.
    'crates/rust-toolchain.toml from a sync': {
      files: { 'crates/rust-toolchain.toml': `${pin('1.98.1')}targets = ["aarch64-apple-ios"]\n` },
      reason: /crates\/rust-toolchain\.toml: a second pin \(1\.98\.1\)/
    },
    'a second pin with another channel': {
      files: { 'apps/desktop-tauri/rust-toolchain': pin('1.99.0') },
      reason: /apps\/desktop-tauri\/rust-toolchain: a second pin \(1\.99\.0\)/
    },
    'a workflow installing another version': {
      files: { '.github/workflows/rust-ci.yml': workflow('1.97.0') },
      reason: /rust-ci\.yml:6: installs Rust 1\.97\.0, rust-toolchain\.toml pins 1\.98\.1/
    },
    'no root pin': {
      files: { 'rust-toolchain.toml': undefined },
      reason: /rust-toolchain\.toml: missing/
    }
  }
  for (const [name, { files, reason }] of Object.entries(failing)) {
    it(`fails on ${name}`, () => {
      const run = check({ ...base, ...files })
      assert.equal(run.status, 1, run.stdout)
      assert.match(run.stderr, reason)
    })
  }
})
