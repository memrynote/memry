import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'check-architecture-boundaries.js')

// The script reads every root relative to its cwd, so the smallest tree it walks
// is these empty directories. The iOS and non-Node client roots are skipped when absent.
const fixtureDirs = [
  'apps/desktop/src/renderer/src',
  'apps/desktop/src/main/ipc',
  'apps/desktop/src/main/notes',
  'apps/desktop/src/main/journal',
  'apps/desktop/src/main/database/queries/notes',
  'apps/desktop-tauri/src/renderer/src'
]

function runCheck(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arch-boundaries-'))
  try {
    for (const dir of fixtureDirs) mkdirSync(join(root, dir), { recursive: true })
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), source)
    }
    const run = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' })
    return { status: run.status, output: `${run.stdout}${run.stderr}` }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const rendererFiles = [
  'apps/desktop/src/renderer/src/z.ts',
  'apps/desktop-tauri/src/renderer/src/z.ts'
]

const importForms = {
  named: (specifier) => `import { a } from '${specifier}'\n`,
  'side-effect': (specifier) => `import '${specifier}'\n`,
  dynamic: (specifier) =>
    `export async function load() {\n  return await import('${specifier}')\n}\n`,
  require: (specifier) => `const a = require('${specifier}')\n`,
  'side-effect (then a named)': (specifier) =>
    `import '${specifier}'\nimport { b } from './local'\n`
}

test('check-architecture-boundaries', async (t) => {
  await t.test('passes a clean tree', () => {
    const { status, output } = runCheck({
      'apps/desktop/src/renderer/src/ok.ts': "import './local.css'\nimport { a } from './a'\n"
    })
    assert.equal(status, 0, output)
    assert.match(output, /architecture boundary check passed/)
  })

  for (const file of rendererFiles) {
    for (const [form, write] of Object.entries(importForms)) {
      await t.test(`${file}: ${form} import of @main/* fails`, () => {
        const { status, output } = runCheck({ [file]: write('@main/foo') })
        assert.equal(status, 1, output)
        assert.match(
          output,
          new RegExp(`${file} -> @main/foo \\(renderer import of @main/\\* is not allowed\\)`)
        )
      })
    }
  }

  await t.test('a Tauri renderer reaching @main/sync fails', () => {
    const file = 'apps/desktop-tauri/src/renderer/src/z.ts'
    const { status, output } = runCheck({ [file]: "import '@main/sync/x'\n" })
    assert.equal(status, 1, output)
    assert.match(output, new RegExp(`${file} -> @main/sync/x`))
  })

  await t.test('a renderer dynamic import of main code by relative path fails', () => {
    const file = 'apps/desktop/src/renderer/src/z.ts'
    const { status, output } = runCheck({ [file]: "await import('../../main/sync/engine')\n" })
    assert.equal(status, 1, output)
    assert.match(
      output,
      new RegExp(
        `${file} -> \\.\\./\\.\\./main/sync/engine \\(renderer import of main sync code is not allowed\\)`
      )
    )
  })

  await t.test('an IPC handler dynamically importing a query module fails', () => {
    const file = 'apps/desktop/src/main/ipc/z-handlers.ts'
    const { status, output } = runCheck({
      [file]: "export const run = async () => (await import('@main/database/queries/notes')).x\n"
    })
    assert.equal(status, 1, output)
    assert.match(
      output,
      new RegExp(`${file} -> @main/database/queries/notes \\(direct IPC query import\\)`)
    )
  })

  await t.test('the IPC sync allowance covers only its own file and specifier', () => {
    const allowed = runCheck({
      'apps/desktop/src/main/ipc/vault-handlers.ts': "await import('../sync/vault-directory')\n"
    })
    assert.equal(allowed.status, 0, allowed.output)

    const file = 'apps/desktop/src/main/ipc/vault-handlers.ts'
    const { status, output } = runCheck({ [file]: "await import('../sync/engine')\n" })
    assert.equal(status, 1, output)
    assert.match(
      output,
      new RegExp(`${file} -> \\.\\./sync/engine \\(feature IPC import of sync module\\)`)
    )
  })
})
