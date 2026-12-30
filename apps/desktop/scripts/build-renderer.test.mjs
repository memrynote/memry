import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { computeInputSnapshot, runBuildRenderer } from './build-renderer.mjs'

const REAL_APP_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const REAL_WORKSPACE_ROOT = resolve(REAL_APP_ROOT, '../..')

function writeText(file, content) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

function makeFixture(t) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'build-renderer-test-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const appRoot = join(workspaceRoot, 'apps', 'desktop')
  const outDir = join(appRoot, 'dist', 'renderer')
  const stampPath = join(appRoot, 'dist', '.renderer-build-stamp.json')

  writeText(join(workspaceRoot, 'release-content', 'catalog.mts'), 'export {}')
  writeText(join(workspaceRoot, 'release-content', 'published.json'), '[]')
  writeText(join(workspaceRoot, 'release-content', 'desktop.json'), '[]')
  writeText(join(workspaceRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
  writeText(join(workspaceRoot, 'node_modules', '.modules.yaml'), 'hoistPattern: []\n')
  writeText(
    join(appRoot, 'package.json'),
    JSON.stringify({
      name: '@memry/desktop',
      dependencies: {
        '@memry/contracts': 'workspace:*',
        '@memry/editor-schema': 'workspace:*'
      }
    })
  )
  writeText(
    join(appRoot, 'vite.config.ts'),
    `// comment packages/ignored-comment-pkg/src\nconst aliases = { '@memry/shared': resolve(root, 'packages/shared/src') }\n`
  )
  writeText(join(appRoot, 'tsconfig.json'), '{}\n')
  writeText(join(appRoot, 'tsconfig.web.json'), '{}\n')
  writeText(join(appRoot, 'src-tauri', 'icons', 'icon.png'), 'png-bytes-v1')
  writeText(join(appRoot, 'src-tauri', 'agent-mcp', 'desktop-api-pending.json'), '[]\n')
  writeText(join(appRoot, 'scripts', 'excalidraw-subset-worker-plugin.ts'), 'export {}\n')
  writeText(join(appRoot, 'scripts', 'pdfjs-legacy-plugin.ts'), 'export {}\n')
  writeText(join(appRoot, 'src', 'renderer', 'index.html'), '<html><body>root</body></html>\n')
  writeText(join(appRoot, 'src', 'renderer', 'src', 'App.tsx'), 'export const App = () => "v1"\n')
  writeText(join(appRoot, 'src', 'renderer', 'src', 'assets', 'base.css'), 'body { color: red; }\n')
  writeText(join(appRoot, 'src', 'generated', 'bindings.ts'), 'export const commands = {}\n')
  writeText(join(appRoot, 'e2e', 'fixtures', 'record.html'), '<html><body>record</body></html>\n')
  writeText(join(appRoot, 'e2e', 'fixtures', 'record.tsx'), 'console.log("record v1")\n')
  writeText(join(workspaceRoot, 'packages', 'typescript-config', 'web.json'), '{"strict":true}\n')
  writeText(
    join(workspaceRoot, 'packages', 'contracts', 'package.json'),
    JSON.stringify({ name: '@memry/contracts' })
  )
  writeText(join(workspaceRoot, 'packages', 'contracts', 'src', 'index.ts'), 'export const c = 1\n')
  writeText(
    join(workspaceRoot, 'packages', 'editor-schema', 'package.json'),
    JSON.stringify({
      name: '@memry/editor-schema',
      dependencies: { '@memry/transitive-leaf': 'workspace:*' }
    })
  )
  writeText(join(workspaceRoot, 'packages', 'editor-schema', 'tsconfig.json'), '{"extends":"x"}\n')
  writeText(
    join(workspaceRoot, 'packages', 'editor-schema', 'src', 'index.ts'),
    'export const e = 1\n'
  )
  writeText(
    join(workspaceRoot, 'packages', 'transitive-leaf', 'package.json'),
    JSON.stringify({ name: '@memry/transitive-leaf' })
  )
  writeText(
    join(workspaceRoot, 'packages', 'transitive-leaf', 'src', 'index.ts'),
    'export const leaf = 1\n'
  )
  writeText(
    join(workspaceRoot, 'packages', 'shared', 'package.json'),
    JSON.stringify({ name: '@memry/shared' })
  )
  writeText(join(workspaceRoot, 'packages', 'shared', 'src', 'index.ts'), 'export const s = 1\n')

  let viteCalls = 0
  let nextStatus = 0
  let leakRecordHtml = false
  let emitDsStore = false
  let onBeforeWrite = null
  /** @type {string[][]} */
  const seenViteArgs = []
  /** @type {string[]} */
  const warnings = []

  const runVite = ({ env, viteArgs }) => {
    viteCalls += 1
    seenViteArgs.push([...viteArgs])
    if (onBeforeWrite) onBeforeWrite()
    if (nextStatus !== 0) return nextStatus
    if (viteArgs.includes('--help') || viteArgs.includes('-h')) return 0
    rmSync(outDir, { recursive: true, force: true })
    mkdirSync(join(outDir, 'assets'), { recursive: true })
    writeText(join(outDir, 'index.html'), `<!doctype html><!-- build ${viteCalls} -->\n`)
    writeText(join(outDir, 'assets', 'app.js'), `console.log(${viteCalls});\n`)
    if (env.VITE_MEMRY_E2E === '1' || leakRecordHtml) {
      writeText(join(outDir, 'record.html'), `<!doctype html><!-- e2e ${viteCalls} -->\n`)
    }
    if (emitDsStore) {
      writeText(join(outDir, '.DS_Store'), 'finder-meta')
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
      env: overrides.env ?? { VITE_MEMRY_E2E: '1' },
      runVite: overrides.runVite ?? runVite,
      log: () => {},
      warn: (line) => warnings.push(line)
    })

  return {
    workspaceRoot,
    appRoot,
    outDir,
    stampPath,
    build,
    seenViteArgs,
    warnings,
    getViteCalls: () => viteCalls,
    setNextStatus: (status) => {
      nextStatus = status
    },
    setLeakRecordHtml: (value) => {
      leakRecordHtml = value
    },
    setEmitDsStore: (value) => {
      emitDsStore = value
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

    const stamp = JSON.parse(readFileSync(fx.stampPath, 'utf8'))
    assert.equal(typeof stamp.outputDigest, 'string')
    assert.equal(stamp.fileCount, 3)
    assert.equal(stamp.hasIndex, true)
    assert.equal(stamp.hasRecord, true)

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

  it('rebuilds when any authoritative source, icon, config, lockfile, or transitive workspace file changes', (t) => {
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
      ['app icon', join(fx.appRoot, 'src-tauri', 'icons', 'icon.png'), 'png-bytes-v2'],
      [
        'desktop-api-pending.json',
        join(fx.appRoot, 'src-tauri', 'agent-mcp', 'desktop-api-pending.json'),
        '["new_op"]\n'
      ],
      [
        'node_modules/.modules.yaml',
        join(fx.workspaceRoot, 'node_modules', '.modules.yaml'),
        'hoistPattern: ["*"]\n'
      ],
      [
        'typescript-config json',
        join(fx.workspaceRoot, 'packages', 'typescript-config', 'web.json'),
        '{"strict":false}\n'
      ],
      [
        'workspace pkg tsconfig',
        join(fx.workspaceRoot, 'packages', 'editor-schema', 'tsconfig.json'),
        '{"extends":"y"}\n'
      ],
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
      [
        'pending release',
        join(fx.workspaceRoot, 'release-content', 'desktop.json'),
        '[{"tag":"v2098-04-21"}]'
      ],
      [
        'published history',
        join(fx.workspaceRoot, 'release-content', 'published.json'),
        '[{"tag":"v2098-04-20"}]'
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
        '2-hop transitive workspace:* pkg',
        join(fx.workspaceRoot, 'packages', 'transitive-leaf', 'src', 'index.ts'),
        'export const leaf = 2\n'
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

    // Deleting an optional input file must also invalidate via the explicit absent marker.
    unlinkSync(join(fx.appRoot, 'src-tauri', 'agent-mcp', 'desktop-api-pending.json'))
    assert.equal(fx.build().skipped, false)
    assert.equal(fx.build().skipped, true)
  })

  it('dereferences symlinked input targets and fails closed on dangling symlinks or cycles', (t) => {
    const fx = makeFixture(t)
    const externalDir = mkdtempSync(join(tmpdir(), 'build-renderer-sym-'))
    t.after(() => rmSync(externalDir, { recursive: true, force: true }))
    const externalEnv = join(externalDir, 'linked.env')
    writeText(externalEnv, 'VITE_LINKED=one\n')
    symlinkSync(externalEnv, join(fx.appRoot, 'src', 'renderer', '.env.local'))

    assert.equal(fx.build().skipped, false)
    assert.equal(fx.build().skipped, true)

    // Mutating the symlink target must invalidate even though the symlink path is unchanged.
    writeText(externalEnv, 'VITE_LINKED=two\n')
    assert.equal(fx.build().skipped, false)
    assert.equal(fx.build().skipped, true)

    // Dangling symlink must fail closed.
    unlinkSync(externalEnv)
    assert.throws(() => fx.build(), /ENOENT/)
    unlinkSync(join(fx.appRoot, 'src', 'renderer', '.env.local'))

    // Directory symlink cycle must fail closed.
    symlinkSync(
      join(fx.appRoot, 'src', 'renderer'),
      join(fx.appRoot, 'src', 'renderer', 'src', 'loop')
    )
    assert.throws(() => fx.build(), /Symlink cycle/)
  })

  it('rebuilds when toggling VITE_MEMRY_E2E or changing env vars and blocks record.html leaks', (t) => {
    const fx = makeFixture(t)
    const e2eEnv = { VITE_MEMRY_E2E: '1' }
    const nonE2eEnv = {}

    assert.equal(fx.build({ env: e2eEnv }).skipped, false)
    assert.equal(existsSync(join(fx.outDir, 'record.html')), true)

    assert.equal(fx.build({ env: nonE2eEnv }).skipped, false)
    assert.equal(existsSync(join(fx.outDir, 'record.html')), false)
    assert.equal(fx.build({ env: nonE2eEnv }).skipped, true)

    assert.equal(fx.build({ env: { ...nonE2eEnv, NODE_ENV: 'development' } }).skipped, false)
    assert.equal(fx.build({ env: { ...nonE2eEnv, VITE_CUSTOM_FLAG: 'on' } }).skipped, false)

    // Pre-existing leaked record.html on disk triggers a non-E2E rebuild that removes it.
    assert.equal(fx.build({ env: nonE2eEnv }).skipped, false)
    writeText(join(fx.outDir, 'record.html'), 'leaked-on-disk')
    assert.equal(fx.build({ env: nonE2eEnv }).skipped, false)
    assert.equal(existsSync(join(fx.outDir, 'record.html')), false)

    // If a non-E2E Vite run itself emits record.html, runBuildRenderer fails closed and writes no stamp.
    fx.setLeakRecordHtml(true)
    assert.throws(
      () => fx.build({ env: nonE2eEnv, argv: ['--force'] }),
      /Non-E2E renderer output must not contain record\.html/
    )
    assert.equal(existsSync(fx.stampPath), false)
  })

  it('fails closed on missing, modified, or extra output assets, corrupt stamps, and strips .DS_Store on both paths', (t) => {
    const fx = makeFixture(t)
    fx.setEmitDsStore(true)
    assert.equal(fx.build().skipped, false)
    // Stripped on rebuild path so Tauri never embeds it.
    assert.equal(existsSync(join(fx.outDir, '.DS_Store')), false)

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

    // Finder .DS_Store dropped before a cache-hit run is removed while still skipping Vite.
    writeText(join(fx.appRoot, 'src', 'renderer', '.DS_Store'), 'finder-input-meta')
    writeText(join(fx.outDir, '.DS_Store'), 'finder-output-meta')
    assert.equal(fx.build().skipped, true)
    assert.equal(existsSync(join(fx.outDir, '.DS_Store')), false)
  })

  it('strips --force, bypasses custom Vite flags, preserves stamp on --help, and clears stamp on failure or CI', (t) => {
    const fx = makeFixture(t)
    assert.equal(fx.build().skipped, false)
    assert.equal(fx.build().skipped, true)

    assert.equal(fx.build({ argv: ['--force'] }).skipped, false)
    assert.deepEqual(fx.seenViteArgs.at(-1), [])

    assert.equal(
      fx.build({
        env: { VITE_MEMRY_E2E: '1', MEMRY_FORCE_RENDERER_BUILD: '1' }
      }).skipped,
      false
    )

    // Informational flags bypass cache without deleting the valid stamp.
    assert.equal(existsSync(fx.stampPath), true)
    assert.equal(fx.build({ argv: ['--help'] }).skipped, false)
    assert.deepEqual(fx.seenViteArgs.at(-1), ['--help'])
    assert.equal(existsSync(fx.stampPath), true)
    assert.equal(fx.build().skipped, true)

    // Non-informational custom Vite flags bypass cache and clear the stamp.
    assert.equal(fx.build({ argv: ['--mode', 'staging'] }).skipped, false)
    assert.deepEqual(fx.seenViteArgs.at(-1), ['--mode', 'staging'])
    assert.equal(existsSync(fx.stampPath), false)

    // CI never skips and removes any pre-existing stamp.
    assert.equal(fx.build().skipped, false)
    assert.equal(fx.build({ env: { VITE_MEMRY_E2E: '1', CI: 'true' } }).skipped, false)
    assert.equal(existsSync(fx.stampPath), false)

    // Failed forced build removes old stamp and writes no new stamp.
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
    assert.ok(fx.warnings.some((line) => line.includes('inputs changed during Vite build')))
    assert.equal(fx.build().skipped, false)
  })

  it('resolves all real repo inputs cleanly for E2E and non-E2E builds and wires package.json', () => {
    const e2eSnap = computeInputSnapshot({
      workspaceRoot: REAL_WORKSPACE_ROOT,
      appRoot: REAL_APP_ROOT,
      env: { VITE_MEMRY_E2E: '1' }
    })
    const nonE2eSnap = computeInputSnapshot({
      workspaceRoot: REAL_WORKSPACE_ROOT,
      appRoot: REAL_APP_ROOT,
      env: {}
    })
    assert.match(e2eSnap.digest, /^[0-9a-f]{64}$/)
    assert.match(nonE2eSnap.digest, /^[0-9a-f]{64}$/)
    assert.notEqual(e2eSnap.digest, nonE2eSnap.digest)

    const pkgJson = JSON.parse(readFileSync(join(REAL_APP_ROOT, 'package.json'), 'utf8'))
    assert.match(pkgJson.scripts['build:renderer'], /scripts\/build-renderer\.mjs/)
    assert.match(
      pkgJson.scripts['build:renderer:e2e'],
      /VITE_MEMRY_E2E=1.*scripts\/build-renderer\.mjs/
    )
    assert.doesNotMatch(pkgJson.scripts['dev:renderer'], /build-renderer\.mjs/)
  })
})
