import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  CRATE,
  lockfile,
  patch,
  rewriteReferences,
  reexportStatement
} from './move-desktop-kernel.mjs'

describe('the reference rewrites', () => {
  it('moves kernel paths, adds the crate to lists and leaves feature paths', () => {
    const text = [
      'see crates/memry-desktop/src/vault/mod.rs and memry-desktop/src/notes, not memry-desktop/src/notesx',
      'crates/memry-desktop/src/agent/mod.rs',
      "const ROOTS = ['crates/memry-desktop/src', 'apps/x']",
      "  { dir: 'crates/memry-desktop/src', extension: '.rs' },",
      '    for dir in [\n        "crates/memry-desktop/src",\n        "apps/y",\n    ] {',
      '^(crates/memry-tauri/|crates/memry-desktop/|crates/x/)',
      'cargo nextest run -p memry-core -p memry-desktop -p memry-media --no-fail-fast',
      'cargo test -p memry-desktop --features live-os-secrets --test keyring_live',
      'logged("memry_desktop::vault::fs_atomic", f); logged("memry_desktop::agent::x", g); "memry_desktop::notes"; memry_desktop::vault::open()'
    ].join('\n')
    const once = rewriteReferences(text, ['vault', 'notes'])
    assert.equal(
      once,
      [
        `see crates/${CRATE}/src/vault/mod.rs and ${CRATE}/src/notes, not memry-desktop/src/notesx`,
        'crates/memry-desktop/src/agent/mod.rs',
        `const ROOTS = ['crates/memry-desktop/src', 'crates/${CRATE}/src', 'apps/x']`,
        "  { dir: 'crates/memry-desktop/src', extension: '.rs' },",
        `    for dir in [\n        "crates/memry-desktop/src",\n        "crates/${CRATE}/src",\n        "apps/y",\n    ] {`,
        `^(crates/memry-tauri/|crates/memry-desktop/|crates/${CRATE}/|crates/x/)`,
        `cargo nextest run -p memry-core -p memry-desktop -p ${CRATE} -p memry-media --no-fail-fast`,
        'cargo test -p memry-desktop --features live-os-secrets --test keyring_live',
        'logged("memry_desktop_kernel::vault::fs_atomic", f); logged("memry_desktop::agent::x", g); "memry_desktop_kernel::notes"; memry_desktop::vault::open()'
      ].join('\n')
    )
    assert.equal(rewriteReferences(once, ['vault', 'notes']), once)
  })

  it('lays a long re-export out as rustfmt does', () => {
    const names = Array.from({ length: 12 }, (_, i) => `module_${i}`)
    assert.equal(reexportStatement('k', names.slice(0, 2)), 'pub use k::{module_0, module_1};')
    const long = reexportStatement('memry_desktop_kernel', names)
    assert.ok(long.split('\n').every((line) => line.length <= 100))
    assert.match(long, /^pub use memry_desktop_kernel::\{\n {4}module_0, module_1,/)
  })

  it('adds the kernel to the lockfile once, beside memry-desktop', () => {
    const lock = [
      'version = 4',
      '',
      '[[package]]\nname = "memry-desktop"\nversion = "0.0.0"\ndependencies = [\n "memry-core",\n "serde",\n]',
      '',
      '[[package]]\nname = "memry-media"\nversion = "0.0.0"',
      ''
    ].join('\n')
    const next = lockfile(lock)
    assert.match(
      next,
      /dependencies = \[\n "memry-core",\n "memry-desktop-kernel",\n "serde",\n\]\n\n\[\[package\]\]\nname = "memry-desktop-kernel"\nversion = "0.0.0"\ndependencies = \[\n "memry-core",\n "serde",\n\]\n\n\[\[package\]\]\nname = "memry-media"/
    )
    assert.equal(lockfile(next), next)
  })
})

describe('an anchored edit', () => {
  const root = mkdtempSync(join(tmpdir(), 'kernel-anchor-'))
  const write = (path, text) => writeFileSync(join(root, path), text)
  const run = (text) => {
    write('f', text)
    patch(root, write, 'f', '"-p a"', '"-p a -p b"')
    return readFileSync(join(root, 'f'), 'utf8')
  }

  it('replaces every copy of its text, once', () => {
    const once = run('["-p a", "-p a"]')
    assert.equal(once, '["-p a -p b", "-p a -p b"]')
    assert.equal(run(once), once)
  })

  it('stops, naming the file and the text, when its anchor is gone', () => {
    assert.throws(() => run('["-p c"]'), /^Error: f: neither the text .*\n {2}"-p a"$/)
  })
})
