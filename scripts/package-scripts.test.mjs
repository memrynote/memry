import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const rootPackage = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const desktopPackage = JSON.parse(
  readFileSync(new URL('../apps/desktop/package.json', import.meta.url), 'utf8')
)

describe('environment scripts', () => {
  it('keeps dev local and adds an explicit staging command', () => {
    assert.equal(rootPackage.scripts.dev, 'pnpm dev:desktop')
    assert.equal(
      rootPackage.scripts.staging,
      'MEMRY_ENV=staging pnpm --filter @memry/desktop dev:staging'
    )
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

  it('builds the desktop app with the production runtime environment', () => {
    assert.match(desktopPackage.scripts.build, /MEMRY_ENV=production/)
    assert.match(desktopPackage.scripts['dev:staging'], /MEMRY_ENV=staging/)
  })
})

describe('bench scripts', () => {
  it('runs the launch bench against the Tauri app', () => {
    assert.equal(rootPackage.scripts['bench:launch'], 'node scripts/launch-bench.mjs')
  })
})

describe('sandbox vault script', () => {
  it('builds the sandbox with cargo xtask and keeps the CLI generator', () => {
    const cliPackage = JSON.parse(
      readFileSync(new URL('../apps/cli/package.json', import.meta.url), 'utf8')
    )
    assert.equal(rootPackage.scripts.sandbox, 'cd crates && cargo xtask sandbox')
    assert.equal(cliPackage.scripts.sandbox, 'node bin/sandbox.mjs')
    assert.match(
      readFileSync(new URL('../apps/cli/bin/sandbox.mjs', import.meta.url), 'utf8'),
      /ELECTRON_RUN_AS_NODE: '1'/
    )
  })
})

describe('native warm-up scripts', () => {
  it('warms the native build from postinstall instead of a stampless rebuild', () => {
    // A bare `electron-rebuild` here never wrote node_modules/.native-build-target,
    // so predev rebuilt everything again on the first `pnpm dev` of a worktree.
    assert.match(desktopPackage.scripts.postinstall, /warm-native\.mjs/)
    assert.match(desktopPackage.scripts.postinstall, /--background/)
    assert.doesNotMatch(desktopPackage.scripts.postinstall, /electron-rebuild/)
    // The skip switch belongs inside warm-native.mjs, not in a shell guard here:
    // pnpm runs this through cmd.exe on Windows, where `[ "$X" = '1' ] || ...`
    // never guards anything.
    assert.doesNotMatch(desktopPackage.scripts.postinstall, /SKIP_ELECTRON_REBUILD/)
    assert.match(
      readFileSync(new URL('./warm-native.mjs', import.meta.url), 'utf8'),
      /process\.env\.SKIP_ELECTRON_REBUILD === '1'/
    )
  })

  it('exposes manual warm-up entry points at the root', () => {
    assert.equal(rootPackage.scripts.warm, 'node scripts/warm-native.mjs --target electron')
    assert.equal(
      rootPackage.scripts['warm:bg'],
      'node scripts/warm-native.mjs --background --target electron'
    )
    assert.equal(rootPackage.scripts['warm:log'], 'node scripts/warm-native.mjs --log')
  })

  it('keeps predev on the stamp-aware guard', () => {
    assert.match(desktopPackage.scripts.predev, /ensure-native\.sh electron/)
  })
})

describe('seed scripts', () => {
  it('seeds the bench vault through cargo xtask, from crates/ where the alias lives', () => {
    assert.equal(rootPackage.scripts.seed1k, 'cd crates && cargo xtask seed bench')
    assert.match(
      readFileSync(new URL('../crates/.cargo/config.toml', import.meta.url), 'utf8'),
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

describe('bench scripts', () => {
  it('measures memory through cargo xtask and query latency through the criterion bench', () => {
    assert.equal(rootPackage.scripts['bench:memory'], 'cd crates && cargo xtask measure-memory')
    assert.equal(
      rootPackage.scripts['bench:queries'],
      'cd crates && cargo bench -p memry-desktop --bench vault_queries'
    )
  })
})

describe('turbo env', () => {
  // desktop-tauri's pretypecheck built export-bindings under turbo (until #7701). Strict env mode dropped the
  // CI cargo profile (CARGO_PROFILE_DEV_DEBUG), so "IPC bindings are current" rebuilt all 633
  // crates under the other profile: 7.5 minutes per Static checks run. It dropped RUSTC_WRAPPER the
  // same way, so the build skipped sccache (.github/actions/sccache) and compiled 684 crates cold.
  // Desktop Tauri CI no longer builds them under turbo (the IPC bindings job runs `ipc:check`
  // directly, #7701); the passthrough stays for any other cargo a typecheck task runs.
  it('passes the cargo and sccache env through to typecheck', () => {
    const turbo = JSON.parse(readFileSync(new URL('../turbo.json', import.meta.url), 'utf8'))
    for (const name of ['CARGO_*', 'RUSTC_WRAPPER', 'SCCACHE_*'])
      assert.ok(turbo.tasks.typecheck.passThroughEnv?.includes(name), name)
  })
})

describe('IPC bindings check', () => {
  // Desktop Tauri CI builds and diffs the Tauri bindings in its own `IPC bindings` job (#7701), so
  // desktop-tauri's typecheck checks only the generated tables; a local `pnpm ipc:check` and the
  // pre-commit `check:staged-ipc` still run the whole check (scripts/desktop-tauri-ci-gate.test.mjs).
  it('runs ipc:check in the Electron typecheck and ipc:check:tables in the Tauri one', () => {
    const tauriPackage = JSON.parse(
      readFileSync(new URL('../apps/desktop-tauri/package.json', import.meta.url), 'utf8')
    )
    assert.match(tauriPackage.scripts.pretypecheck, /&& pnpm ipc:check:tables$/)
    assert.match(desktopPackage.scripts.pretypecheck, /&& pnpm ipc:check$/)
    for (const pkg of ['@memry/desktop', '@memry/desktop-tauri']) {
      assert.ok(rootPackage.scripts.typecheck.includes(`--filter=${pkg} `))
    }
  })
})
