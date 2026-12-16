import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import {
  CRATE,
  kernelModules,
  lockfile,
  moveKernel,
  rewriteReferences,
  reexportStatement
} from './move-desktop-kernel.mjs'

const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()

// The move runs on a scratch worktree of HEAD, never on this checkout.
describe('the kernel move on a scratch worktree of HEAD', () => {
  const root = join(mkdtempSync(join(tmpdir(), 'kernel-move-')), 'wt')
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  const read = (path) => readFileSync(join(root, path), 'utf8')
  let modules
  let first

  before(() => {
    execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '--quiet', root, 'HEAD'])
    modules = kernelModules(root)
    first = moveKernel(root)
  })
  after(() => {
    execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', root])
    rmSync(join(root, '..'), { recursive: true, force: true })
  })

  it('moves every kernel module out of memry-desktop and into the kernel crate', () => {
    const kernelLib = read(`crates/${CRATE}/src/lib.rs`)
    assert.ok(modules.length > 20, 'the KERNEL list was read')
    for (const mod of modules) {
      for (const path of [`src/${mod}.rs`, `src/${mod}`]) {
        assert.ok(!existsSync(join(root, 'crates/memry-desktop', path)), `${path} left behind`)
      }
      const file = ['.rs', '/mod.rs'].some((end) =>
        existsSync(join(root, `crates/${CRATE}/src/${mod}${end}`))
      )
      const declared = new RegExp(`^pub mod ${mod};$`, 'm').test(kernelLib)
      const reexported = new RegExp(`^pub use \\w+::\\{[^}]*\\b${mod}\\b`, 'm').test(kernelLib)
      assert.ok((file && declared) || (!file && reexported), `kernel lib.rs lacks ${mod}`)
    }
  })

  it('moves by renames: no kernel source is deleted without its new path', () => {
    const status = git('diff', '--cached', '-M100%', '--name-status')
    const deleted = status.split('\n').filter((l) => l.startsWith('D\tcrates/memry-desktop/src/'))
    assert.deepEqual(deleted, [])
  })

  it('re-exports the kernel from memry-desktop, which no longer declares it', () => {
    const lib = read('crates/memry-desktop/src/lib.rs')
    const use = lib.match(/^pub use memry_desktop_kernel::\{([^}]*)\};$/m)
    assert.ok(use, 'memry-desktop re-exports the kernel')
    assert.deepEqual(
      use[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      modules.toSorted()
    )
    for (const mod of modules) assert.doesNotMatch(lib, new RegExp(`mod ${mod};`))
  })

  it('wires the crate into the workspace, the lockfile and memry-desktop', () => {
    assert.match(read('crates/Cargo.toml'), new RegExp(`"${CRATE}",`))
    assert.match(read('crates/Cargo.lock'), new RegExp(`name = "${CRATE}"\\n`))
    assert.match(read('crates/memry-desktop/Cargo.toml'), new RegExp(`^${CRATE} = \\{ path`, 'm'))
    assert.match(read(`crates/${CRATE}/Cargo.toml`), new RegExp(`^name = "${CRATE}"$`, 'm'))
  })

  it('points the guard at the kernel crate: its lib.rs declares KERNEL, its files are scanned', () => {
    const guard = read('crates/memry-desktop/tests/kernel_boundary.rs')
    assert.match(guard, new RegExp(`join\\("\\.\\./${CRATE}/src"\\)`))
    assert.match(guard, /\[\(src\(\), FEATURES\), \(kernel_src\(\), KERNEL\)\]/)
    const scan = guard.slice(guard.indexOf('fn no_kernel_module_references_a_feature_module'))
    assert.doesNotMatch(scan.slice(0, scan.indexOf('\n}\n')), /[^_]src\(\)/)
  })

  it('leaves no file naming a kernel path under memry-desktop/src', () => {
    const pattern = `memry-desktop/src/(${modules.join('|')})([^A-Za-z0-9_]|$)`
    const self = ':!scripts/move-desktop-kernel*.mjs'
    const grep = spawnSync('git', ['-C', root, 'grep', '-nE', pattern, '--', '.', self], {
      encoding: 'utf8'
    })
    assert.equal(grep.stdout, '')
    // The script and its test hold the old paths as data, and stay as they were.
    git(
      'diff',
      '--quiet',
      'HEAD',
      '--',
      'scripts/move-desktop-kernel.mjs',
      'scripts/move-desktop-kernel.test.mjs'
    )
  })

  it('changes nothing on a second run', () => {
    assert.ok(first.renamed.length > 0 && first.edited.length > 0)
    const status = git('status', '--porcelain')
    const again = moveKernel(root)
    assert.deepEqual(again, { renamed: [], edited: [] })
    assert.equal(git('status', '--porcelain'), status)
  })
})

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
