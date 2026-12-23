import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildOutputManifest,
  discoverWorkspacePackages,
  runBuildRenderer
} from './build-renderer.mjs'

const REAL_APP_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const REAL_WORKSPACE_ROOT = resolve(REAL_APP_ROOT, '../..')

function writeText(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

function makeFixture(t) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'build-renderer-test-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const appRoot = join(workspaceRoot, 'apps', 'desktop-tauri')
  const outDir = join(appRoot, 'dist', 'renderer')
  const stampPath = join(appRoot, 'dist', '.renderer-build-stamp.json')

  writeText(join(workspaceRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
  writeText(
    join(appRoot, 'package.json'),
    JSON.stringify({
      name: '@memry/desktop-tauri',
      dependencies: {
        '@memry/contracts': 'workspace:*',
        '@memry/editor-schema': 'workspace:*'
      }
    })
  )
  writeText(
    join(appRoot, 'vite.config.ts'),
    `const aliases = { '@memry/shared': resolve(root, 'packages/shared/src') }\n`
  )
  writeText(join(appRoot, 'tsconfig.json'), '{}\n')
  writeText(join(appRoot, 'tsconfig.web.json'), '{}\n')
  writeText(join(appRoot, 'scripts', 'excalidraw-subset-worker-plugin.ts'), 'export {}\n')
  writeText(join(appRoot, 'scripts', 'pdfjs-legacy-plugin.ts'), 'export {}\n')
  writeText(join(appRoot, 'src', 'renderer', 'index.html'), '<html><body>root</body></html>\n')
  writeText(join(appRoot, 'src', 'renderer', 'src', 'App.tsx'), 'export const App = () => "v1"\n')
  writeText(join(appRoot, 'src', 'renderer', 'src', 'assets', 'base.css'), 'body { color: red; }\n')
  writeText(join(appRoot, 'src', 'generated', 'bindings.ts'), 'export const commands = {}\n')
  writeText(join(appRoot, 'src', 'preload', 'index.d.ts'), 'export {}\n')
  writeText(join(appRoot, 'e2e', 'fixtures', 'record.html'), '<html><body>record</body></html>\n')
  writeText(join(appRoot, 'e2e', 'fixtures', 'record.tsx'), 'console.log("record v1")\n')
  writeText(
    join(workspaceRoot, 'packages', 'contracts', 'package.json'),
    JSON.stringify({ name: '@memry/contracts' })
  )
  writeText(join(workspaceRoot, 'packages', 'contracts', 'src', 'index.ts'), 'export const c = 1\n')
  writeText(
    join(workspaceRoot, 'packages', 'editor-schema', 'package.json'),
    JSON.stringify({ name: '@memry/editor-schema' })
  )
  writeText(
    join(workspaceRoot, 'packages', 'editor-schema', 'src', 'index.ts'),
    'export const e = 1\n'
  )
  writeText(
    join(workspaceRoot, 'packages', 'shared', 'package.json'),
    JSON.stringify({ name: '@memry/shared' })
  )
  writeText(join(workspaceRoot, 'packages', 'shared', 'src', 'index.ts'), 'export const s = 1\n')

  let viteCalls = 0
  let nextStatus = 0
  let onBeforeWrite = null

  const runVite = ({ env }) => {
    viteCalls += 1
    if (onBeforeWrite) onBeforeWrite()
    if (nextStatus !== 0) return nextStatus
    rmSync(outDir, { recursive: true, force: true })
    mkdirSync(join(outDir, 'assets'), { recursive: true })
    writeText(join(outDir, 'index.html'), `<!doctype html><!-- build ${viteCalls} -->\n`)
    writeText(join(outDir, 'assets', 'app.js'), `console.log(${viteCalls});\n`)
    if (env.VITE_MEMRY_E2E === '1') {
      writeText(join(outDir, 'record.html'), `<!doctype html><!-- e2e ${viteCalls} -->\n`)
    }
    return 0
  }

  const build = (overrides = {}) =>
    runBuildRenderer({
      workspaceRoot,
      appRoot,
      outDir,
      stampPath,
      argv: overrides.argv ?? [],
      env: overrides.env ?? { VITE_MEMRY_DEV_API_PROXY: '1', VITE_MEMRY_E2E: '1' },
      runVite: overrides.runVite ?? runVite,
      log: () => {}
    })

  return {
    workspaceRoot,
    appRoot,
    outDir,
    stampPath,
    build,
    getViteCalls: () => viteCalls,
    setNextStatus: (status) => {
      nextStatus = status
    },
    setOnBeforeWrite: (fn) => {
      onBeforeWrite = fn
    }
  }
}

describe('build-renderer.mjs', () => {
  it('skips Vite on unchanged repeats without touching dist/renderer and stores stamp outside it', (t) => {
    const fx = makeFixture(t)
    const first = fx.build()
    assert.equal(first.status, 0)
    assert.equal(first.skipped, false)
    assert.equal(first.stamped, true)
    assert.equal(fx.getViteCalls(), 1)
    assert.equal(existsSync(fx.stampPath), true)
    assert.equal(fx.stampPath.startsWith(fx.outDir), false)

    const indexPath = join(fx.outDir, 'index.html')
    const beforeStat = statSync(indexPath, { bigint: true })

    const second = fx.build()
    assert.equal(second.status, 0)
    assert.equal(second.skipped, true)
    assert.equal(fx.getViteCalls(), 1)

    const afterStat = statSync(indexPath, { bigint: true })
    assert.equal(afterStat.ino, beforeStat.ino)
    assert.equal(afterStat.mtimeNs, beforeStat.mtimeNs)
  })

  it('rebuilds when any authoritative source, config, lockfile, or workspace package file changes', (t) => {
    const fx = makeFixture(t)
    assert.equal(fx.build().skipped, false)

    const mutations = [
      [
        'React source',
        join(fx.appRoot, 'src', 'renderer', 'src', 'App.tsx'),
        'export const App = () => "v2"\n'
      ],
      [
        'CSS source',
        join(fx.appRoot, 'src', 'renderer', 'src', 'assets', 'base.css'),
        'body { color: blue; }\n'
      ],
      [
        'generated bindings',
        join(fx.appRoot, 'src', 'generated', 'bindings.ts'),
        'export const commands = { a: 1 }\n'
      ],
      ['preload types', join(fx.appRoot, 'src', 'preload', 'index.d.ts'), 'export type X = 1\n'],
      [
        'vite.config.ts',
        join(fx.appRoot, 'vite.config.ts'),
        '/* changed */ const aliases = { "@memry/shared": resolve(root, "packages/shared/src") }\n'
      ],
      [
        'Vite plugin',
        join(fx.appRoot, 'scripts', 'pdfjs-legacy-plugin.ts'),
        'export const v = 2\n'
      ],
      ['pnpm-lock.yaml', join(fx.workspaceRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9.1\n'],
      [
        'aliased workspace pkg',
        join(fx.workspaceRoot, 'packages', 'shared', 'src', 'index.ts'),
        'export const s = 2\n'
      ],
      [
        'workspace:* dep pkg',
        join(fx.workspaceRoot, 'packages', 'editor-schema', 'src', 'index.ts'),
        'export const e = 2\n'
      ],
      [
        'e2e record.html',
        join(fx.appRoot, 'e2e', 'fixtures', 'record.html'),
        '<html><body>record v2</body></html>\n'
      ],
      [
        'e2e record.tsx',
        join(fx.appRoot, 'e2e', 'fixtures', 'record.tsx'),
        'console.log("record v2")\n'
      ]
    ]

    let expectedCalls = 1
    for (const [label, file, content] of mutations) {
      writeText(file, content)
      const outcome = fx.build()
      expectedCalls += 1
      assert.equal(outcome.skipped, false, `expected rebuild for ${label}`)
      assert.equal(fx.getViteCalls(), expectedCalls, label)
      assert.equal(fx.build().skipped, true, `expected skip after ${label}`)
    }
  })

  it('rebuilds when toggling VITE_MEMRY_E2E or changing any VITE_* / NODE_ENV variable and blocks record.html leaks', (t) => {
    const fx = makeFixture(t)
    const e2eEnv = { VITE_MEMRY_DEV_API_PROXY: '1', VITE_MEMRY_E2E: '1' }
    const nonE2eEnv = { VITE_MEMRY_DEV_API_PROXY: '1' }

    assert.equal(fx.build({ env: e2eEnv }).skipped, false)
    assert.equal(existsSync(join(fx.outDir, 'record.html')), true)

    assert.equal(fx.build({ env: nonE2eEnv }).skipped, false)
    assert.equal(existsSync(join(fx.outDir, 'record.html')), false)

    assert.equal(fx.build({ env: nonE2eEnv }).skipped, true)

    assert.equal(fx.build({ env: { ...nonE2eEnv, NODE_ENV: 'development' } }).skipped, false)
    assert.equal(fx.build({ env: { ...nonE2eEnv, VITE_CUSTOM_FLAG: 'on' } }).skipped, false)

    // Non-E2E build must reject a leaked record.html.
    writeText(join(fx.outDir, 'record.html'), 'leaked')
    assert.throws(
      () => buildOutputManifest(fx.outDir, { e2e: false }),
      /must not contain record\.html/
    )
  })

  it('fails closed on missing, modified, or extra output assets and corrupt stamps', (t) => {
    const fx = makeFixture(t)
    assert.equal(fx.build().skipped, false)

    // Missing output file
    unlinkSync(join(fx.outDir, 'assets', 'app.js'))
    assert.equal(fx.build().skipped, false)

    // Modified output file
    writeText(join(fx.outDir, 'assets', 'app.js'), 'tampered();')
    assert.equal(fx.build().skipped, false)

    // Extra untracked file in dist/renderer
    writeText(join(fx.outDir, 'assets', 'stray.js'), 'stray();')
    assert.equal(fx.build().skipped, false)
    assert.equal(existsSync(join(fx.outDir, 'assets', 'stray.js')), false)

    // Corrupt stamp JSON
    writeText(fx.stampPath, '{not json')
    assert.equal(fx.build().skipped, false)

    // macOS Finder .DS_Store metadata in inputs or outputs must not trigger spurious rebuilds
    writeText(join(fx.appRoot, 'src', 'renderer', '.DS_Store'), 'finder-input-meta')
    writeText(join(fx.outDir, '.DS_Store'), 'finder-output-meta')
    assert.equal(fx.build().skipped, true)
  })

  it('always rebuilds on --force, MEMRY_FORCE_RENDERER_BUILD=1, and CI, and clears stale stamps on failure', (t) => {
    const fx = makeFixture(t)
    assert.equal(fx.build().skipped, false)
    assert.equal(fx.build().skipped, true)

    assert.equal(fx.build({ argv: ['--force'] }).skipped, false)
    assert.equal(
      fx.build({
        env: { VITE_MEMRY_DEV_API_PROXY: '1', VITE_MEMRY_E2E: '1', MEMRY_FORCE_RENDERER_BUILD: '1' }
      }).skipped,
      false
    )

    // CI never skips and removes any pre-existing stamp.
    assert.equal(
      fx.build({ env: { VITE_MEMRY_DEV_API_PROXY: '1', VITE_MEMRY_E2E: '1', CI: 'true' } }).skipped,
      false
    )
    assert.equal(existsSync(fx.stampPath), false)

    // Establish stamp, then fail a forced build: stamp must be deleted so the next run rebuilds.
    assert.equal(fx.build().skipped, false)
    assert.equal(existsSync(fx.stampPath), true)
    fx.setNextStatus(1)
    assert.equal(fx.build({ argv: ['--force'] }).status, 1)
    assert.equal(existsSync(fx.stampPath), false)

    fx.setNextStatus(0)
    assert.equal(fx.build().skipped, false)
  })

  it('does not write a stamp when an input changes while Vite is running', (t) => {
    const fx = makeFixture(t)
    fx.setOnBeforeWrite(() => {
      writeText(
        join(fx.appRoot, 'src', 'renderer', 'src', 'App.tsx'),
        'export const App = () => "mid-build"\n'
      )
      fx.setOnBeforeWrite(null)
    })
    const outcome = fx.build()
    assert.equal(outcome.status, 0)
    assert.equal(outcome.stamped, false)
    assert.equal(existsSync(fx.stampPath), false)
    assert.equal(fx.build().skipped, false)
  })

  it('discovers every real aliased and workspace:* package and keeps package.json scripts wired', () => {
    const pkgs = discoverWorkspacePackages(REAL_WORKSPACE_ROOT, REAL_APP_ROOT)
    for (const expected of [
      'packages/contracts',
      'packages/db-schema',
      'packages/domain-inbox',
      'packages/domain-notes',
      'packages/domain-tasks',
      'packages/editor-schema',
      'packages/i18n',
      'packages/importers',
      'packages/rpc',
      'packages/shared',
      'packages/storage-data',
      'packages/storage-vault',
      'packages/sync-core'
    ]) {
      assert.ok(pkgs.includes(expected), `missing ${expected} in ${pkgs.join(', ')}`)
    }

    const pkgJson = JSON.parse(readFileSync(join(REAL_APP_ROOT, 'package.json'), 'utf8'))
    assert.match(pkgJson.scripts['build:renderer'], /scripts\/build-renderer\.mjs/)
    assert.match(
      pkgJson.scripts['build:renderer:e2e'],
      /VITE_MEMRY_E2E=1.*scripts\/build-renderer\.mjs/
    )
    assert.equal(pkgJson.scripts['dev:renderer'], 'cross-env VITE_MEMRY_DEV_API_PROXY=1 vite')
  })
})
