import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const repoRoot = new URL('..', import.meta.url).pathname
const rootPackage = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
const desktopPackage = JSON.parse(readFileSync(join(repoRoot, 'apps/desktop/package.json'), 'utf8'))

function workspacePackages() {
  const pkgs = new Map()
  for (const parent of ['apps', 'packages', 'tests']) {
    const dir = join(repoRoot, parent)
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir)) {
      const manifest = join(dir, entry, 'package.json')
      if (!existsSync(manifest)) continue
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
      if (pkg.name) pkgs.set(pkg.name, pkg)
    }
  }
  return pkgs
}

describe('environment scripts', () => {
  it('keeps dev local and adds an explicit staging command', () => {
    assert.equal(rootPackage.scripts.dev, 'pnpm dev:desktop')
    assert.equal(rootPackage.scripts.staging, 'pnpm --filter @memry/desktop dev:staging')
    assert.equal(rootPackage.scripts.staing, undefined)
  })

  it('exposes explicit sync-server deploy commands', () => {
    assert.equal(
      rootPackage.scripts['deploy:sync:staging'],
      'pnpm --filter @memry/sync-server deploy:staging'
    )
    assert.equal(
      rootPackage.scripts['deploy:sync:production'],
      'pnpm --filter @memry/sync-server deploy:production'
    )
  })

  it('wires every root --filter <pkg> <script> to a real workspace package and script', () => {
    const pkgs = workspacePackages()
    for (const [name, cmd] of Object.entries(rootPackage.scripts)) {
      for (const match of cmd.matchAll(/pnpm --filter (@memry\/[\w-]+) ([\w:-]+)/g)) {
        const [, pkgName, script] = match
        if (script === 'exec') continue
        const pkg = pkgs.get(pkgName)
        assert.ok(pkg, `root script ${name} references missing package ${pkgName}`)
        assert.ok(
          pkg.scripts?.[script],
          `root script ${name} references missing script ${pkgName}#${script}`
        )
      }
    }
  })
})

describe('bench scripts', () => {
  it('runs the launch bench against the desktop app', () => {
    assert.equal(rootPackage.scripts['bench:launch'], 'node scripts/launch-bench.mjs')
  })

  it('measures memory through cargo xtask and query latency through the criterion bench', () => {
    assert.equal(rootPackage.scripts['bench:memory'], 'cd crates && cargo xtask measure-memory')
    assert.equal(
      rootPackage.scripts['bench:queries'],
      'cd crates && cargo bench -p memry-desktop --bench vault_queries'
    )
  })
})

describe('sandbox vault script', () => {
  it('builds the sandbox with cargo xtask', () => {
    assert.equal(rootPackage.scripts.sandbox, 'cd crates && cargo xtask sandbox')
  })
})

describe('seed scripts', () => {
  it('seeds the bench vault through cargo xtask, from crates/ where the alias lives', () => {
    assert.equal(rootPackage.scripts.seed1k, 'cd crates && cargo xtask seed bench')
    assert.match(
      readFileSync(join(repoRoot, 'crates/.cargo/config.toml'), 'utf8'),
      /^xtask = "run -p xtask --"$/m
    )
  })
  it('seeds the demo, rich and small vaults through cargo xtask', () => {
    assert.equal(rootPackage.scripts.seed, 'cd crates && cargo xtask seed demo')
    assert.equal(rootPackage.scripts['seed:rich'], 'cd crates && cargo xtask seed rich')
    assert.equal(rootPackage.scripts['seed:1'], 'cd crates && cargo xtask seed small --variant 1')
    assert.equal(rootPackage.scripts['seed:2'], 'cd crates && cargo xtask seed small --variant 2')
  })
})

describe('turbo env', () => {
  it('passes the cargo and sccache env through to typecheck', () => {
    const turbo = JSON.parse(readFileSync(join(repoRoot, 'turbo.json'), 'utf8'))
    for (const name of ['CARGO_*', 'RUSTC_WRAPPER', 'SCCACHE_*'])
      assert.ok(turbo.tasks.typecheck.passThroughEnv?.includes(name), name)
  })
})

describe('IPC bindings check', () => {
  it('runs ipc:check:tables in the desktop typecheck', () => {
    assert.match(desktopPackage.scripts.pretypecheck, /&& pnpm ipc:check:tables$/)
    assert.ok(rootPackage.scripts.typecheck.includes('--filter=@memry/desktop '))
  })
})

describe('android scripts', () => {
  it('exposes the Android dev, check, unit test, and pinned connected suites', () => {
    assert.equal(rootPackage.scripts['dev:android'], 'bash scripts/dev-android.sh')
    assert.equal(
      rootPackage.scripts['android:check'],
      'node apps/android/scripts/check-strings.mjs && cd apps/android && ./gradlew ktlintCheck detekt :app:lintDebug :app:testDebugUnitTest'
    )
    assert.equal(
      rootPackage.scripts['android:test'],
      'cd apps/android && ./gradlew :app:testDebugUnitTest'
    )
    assert.equal(
      rootPackage.scripts['android:conformance'],
      'bash apps/android/scripts/connected.sh conformance'
    )
    assert.equal(rootPackage.scripts['android:ui'], 'bash apps/android/scripts/connected.sh ui')
    assert.equal(
      rootPackage.scripts['android:spike:editor'],
      'bash apps/android/scripts/connected.sh spike-editor'
    )
    assert.equal(
      rootPackage.scripts['android:ios-drift'],
      'node apps/android/scripts/ios-drift.mjs'
    )
    assert.match(
      rootPackage.scripts['android:conformance'],
      /apps\/android\/scripts\/connected\.sh/
    )
    assert.match(rootPackage.scripts['android:ui'], /apps\/android\/scripts\/connected\.sh/)
    assert.match(
      rootPackage.scripts['android:spike:editor'],
      /apps\/android\/scripts\/connected\.sh/
    )
  })
})
