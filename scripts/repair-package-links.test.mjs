import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./repair-package-links.js', import.meta.url))
const oldStore = '/old/checkout/node_modules/.pnpm'
const roots = []

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

// The script resolves the store from its own location (`<root>/scripts/..`), so each
// test runs a copy inside a temp root shaped like a pnpm checkout.
function makeRoot() {
  const root = mkdtempSync(path.join(tmpdir(), 'repair-links-'))
  roots.push(root)
  mkdirSync(path.join(root, 'scripts'))
  copyFileSync(script, path.join(root, 'scripts', 'repair-package-links.js'))

  const storePackage = (dir, name) => {
    const pkgDir = path.join(root, 'node_modules/.pnpm', dir, 'node_modules', name)
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(path.join(pkgDir, 'index.js'), '')
    return pkgDir
  }
  const pkg = storePackage('pkg@1.0.0', 'pkg')
  const scoped = storePackage('@scope+y@2.0.0', '@scope/y')
  const healthy = storePackage('healthy@3.0.0', 'healthy')

  const modules = path.join(root, 'apps/x/node_modules')
  mkdirSync(path.join(modules, '@scope'), { recursive: true })
  const link = (target, name) => symlinkSync(target, path.join(modules, name))
  link(`${oldStore}/pkg@1.0.0/node_modules/pkg`, 'pkg')
  link(`${oldStore}/@scope+y@2.0.0/node_modules/@scope/y`, '@scope/y')
  link(path.relative(modules, healthy), 'healthy')
  link(`${oldStore}/gone@1.0.0/node_modules/gone`, 'gone')
  // Points at a package the new store has, so only the .bin skip keeps it unchanged.
  link(`${oldStore}/pkg@1.0.0/node_modules/pkg`, '.bin')

  return { root, modules, pkg, scoped }
}

function run(root, ...args) {
  return spawnSync(
    process.execPath,
    [path.join(root, 'scripts/repair-package-links.js'), ...args],
    {
      encoding: 'utf8'
    }
  )
}

describe('repair-package-links', () => {
  it('re-points dangling store links into the current checkout with relative targets', () => {
    const { root, modules, pkg, scoped } = makeRoot()

    const result = run(root, 'apps/x')

    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'Repaired 2 package links in apps/x\n')
    for (const [name, storeDir] of [
      ['pkg', pkg],
      ['@scope/y', scoped]
    ]) {
      const linkPath = path.join(modules, name)
      const target = readlinkSync(linkPath)
      assert.equal(path.isAbsolute(target), false, `${name} -> ${target}`)
      assert.equal(target, path.relative(path.dirname(linkPath), storeDir))
      assert.equal(realpathSync(linkPath), realpathSync(storeDir))
    }
  })

  it('leaves healthy links, links with no target in the store, and .bin unchanged', () => {
    const { root, modules } = makeRoot()
    const before = Object.fromEntries(
      ['healthy', 'gone', '.bin'].map((name) => [name, readlinkSync(path.join(modules, name))])
    )

    assert.equal(run(root, 'apps/x').status, 0)

    for (const [name, target] of Object.entries(before)) {
      const linkPath = path.join(modules, name)
      assert.equal(lstatSync(linkPath).isSymbolicLink(), true, `${name} still exists as a link`)
      assert.equal(readlinkSync(linkPath), target, name)
    }
  })

  it('prints nothing when no link needed repair', () => {
    const { root } = makeRoot()
    assert.equal(run(root, 'apps/x').status, 0)

    const second = run(root, 'apps/x')

    assert.equal(second.status, 0, second.stderr)
    assert.equal(second.stdout, '')
  })

  it('exits 1 with usage when the workspace argument is missing', () => {
    const { root } = makeRoot()

    const result = run(root)

    assert.equal(result.status, 1)
    assert.match(result.stderr, /^Usage: node scripts\/repair-package-links\.js <workspace-path>/)
  })
})
