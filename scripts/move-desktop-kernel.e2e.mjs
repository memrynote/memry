// The end-to-end run of scripts/move-desktop-kernel.mjs on a scratch worktree of HEAD (~2 min).
// It lives outside the `scripts/*.test.mjs` glob of desktop-ci's "Test repo scripts": its anchors
// name text in files other PRs edit, so it runs by hand, with every change to the script:
//   node --test scripts/move-desktop-kernel.e2e.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { CRATE, kernelModules, moveKernel } from './move-desktop-kernel.mjs'

const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()

// The move runs on a scratch worktree of HEAD, never on this checkout.
describe('the kernel move on a scratch worktree of HEAD', () => {
  const root = join(mkdtempSync(join(tmpdir(), 'kernel-move-')), 'wt')
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  const read = (path) => readFileSync(join(root, path), 'utf8')
  let modules
  let first

  let refused

  before(() => {
    execFileSync('git', ['-C', repo, 'worktree', 'prune'])
    execFileSync('git', ['-C', repo, 'worktree', 'add', '--detach', '--quiet', root, 'HEAD'])
    modules = kernelModules(root)
    // Refusals first, on the untouched tree: from a subdirectory, and with an uncommitted edit.
    const dirty = 'crates/memry-desktop/src/lib.rs'
    refused = { subdir: attempt(join(root, 'crates')) }
    appendFileSync(join(root, dirty), '// stray edit\n')
    refused.dirty = attempt(root)
    refused.dirtyStatus = git('status', '--porcelain')
    git('checkout', '--', dirty)
    first = moveKernel(root)
  })
  after(() => {
    execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', root])
    rmSync(join(root, '..'), { recursive: true, force: true })
    execFileSync('git', ['-C', repo, 'worktree', 'prune'])
  })

  it('refuses a path below the top of the worktree', () => {
    assert.match(refused.subdir, /not the top of its worktree/)
  })

  it('refuses a tree with uncommitted changes and writes nothing', () => {
    assert.match(refused.dirty, /uncommitted changes/)
    assert.equal(refused.dirtyStatus, ' M crates/memry-desktop/src/lib.rs\n')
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

  it('exports sync_dir to desktop callers on both Unix and Windows', () => {
    const source = read(`crates/${CRATE}/src/vault/fs_atomic.rs`)
    for (const platform of ['unix', 'windows']) {
      assert.ok(
        source.includes(`#[cfg(${platform})]\npub fn sync_dir(`),
        `${platform}: sync_dir is not public`
      )
    }
  })

  it('resolves the shared build script watch from both package roots', () => {
    const script = 'crates/memry-desktop/build.rs'
    const watch = read(script).match(/cargo:rerun-if-changed=([^"{}]*build\.rs)"/)
    assert.ok(watch, 'shared build script watch')
    for (const pkg of ['memry-desktop', CRATE]) {
      assert.equal(join(root, 'crates', pkg, watch[1]), join(root, script))
    }
  })

  it('keeps architecture maps rooted at the crate that owns each file', () => {
    for (const page of ['crdt', 'cryptography']) {
      const text = read(`apps/docs/src/architecture/${page}.md`)
      const maps = [
        ...text.matchAll(/^(crates\/memry-desktop(?:-kernel)?\/src\/)\n((?:[├└]─ .*\n)+)/gm)
      ]
      assert.ok(maps.length, `${page}: missing desktop map`)
      for (const [, dir, entries] of maps) {
        for (const [, path] of entries.matchAll(/^[├└]─ (\S+)/gm)) {
          assert.ok(existsSync(join(root, dir, path)), `${page}: missing ${dir}${path}`)
        }
      }
    }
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
      'scripts/move-desktop-kernel.test.mjs',
      'scripts/move-desktop-kernel.e2e.mjs'
    )
  })

  it('changes nothing on a second run over the committed move', () => {
    assert.ok(first.renamed.length > 0 && first.edited.length > 0)
    // Commit the move without hooks or a branch: the second run needs a clean tree.
    git('add', '-u')
    git('add', '--', `crates/${CRATE}`)
    const tree = git('write-tree').trim()
    const commit = git('commit-tree', tree, '-p', 'HEAD', '-m', 'kernel move').trim()
    git('update-ref', '--no-deref', 'HEAD', commit)
    assert.equal(git('status', '--porcelain'), '')
    assert.deepEqual(moveKernel(root), { renamed: [], edited: [] })
    assert.equal(git('status', '--porcelain'), '')
  })
})

function attempt(root) {
  try {
    moveKernel(root)
  } catch (error) {
    return error.message
  }
  return 'ran to completion'
}
