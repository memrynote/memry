import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'check-architecture-boundaries.js')

const fixtureDirs = ['apps/desktop/src/renderer/src']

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

  for (const [form, write] of Object.entries(importForms)) {
    await t.test(`renderer ${form} import of @main/* fails`, () => {
      const file = 'apps/desktop/src/renderer/src/z.ts'
      const { status, output } = runCheck({ [file]: write('@main/foo') })
      assert.equal(status, 1, output)
      assert.match(
        output,
        new RegExp(`${file} -> @main/foo \\(renderer import of @main/\\* is not allowed\\)`)
      )
    })
  }

  await t.test('electron import in apps/desktop/src fails', () => {
    const file = 'apps/desktop/src/renderer/src/z.ts'
    const { status, output } = runCheck({ [file]: "import { app } from 'electron'\n" })
    assert.equal(status, 1, output)
    assert.match(output, /electron import is not allowed in desktop src/)
  })

  await t.test('better-sqlite3 import in apps/desktop/src fails', () => {
    const file = 'apps/desktop/src/renderer/src/z.ts'
    const { status, output } = runCheck({ [file]: "import Database from 'better-sqlite3'\n" })
    assert.equal(status, 1, output)
    assert.match(output, /better-sqlite3 import is not allowed in desktop src/)
  })

  await t.test('node builtin import in apps/desktop/src fails', () => {
    const file = 'apps/desktop/src/renderer/src/z.ts'
    const { status, output } = runCheck({ [file]: "import fs from 'node:fs'\n" })
    assert.equal(status, 1, output)
    assert.match(output, /node builtin import is not allowed in desktop src/)
  })

  await t.test('direct @tauri-apps/api import outside generated/allowlist fails', () => {
    const file = 'apps/desktop/src/renderer/src/z.ts'
    const { status, output } = runCheck({
      [file]: "import { invoke } from '@tauri-apps/api/core'\n"
    })
    assert.equal(status, 1, output)
    assert.match(output, /direct @tauri-apps\/api import outside src\/generated\/\*\* or allowlist/)
  })

  await t.test('@tauri-apps/api import in src/generated and allowlisted seam passes', () => {
    const { status, output } = runCheck({
      'apps/desktop/src/generated/bindings.ts': "import { invoke } from '@tauri-apps/api/core'\n",
      'apps/desktop/src/renderer/src/lib/ipc-binary.ts':
        "import { invoke } from '@tauri-apps/api/core'\n"
    })
    assert.equal(status, 0, output)
  })

  await t.test('node builtin in non-Node client (apps/extension/src) fails', () => {
    const file = 'apps/extension/src/z.ts'
    const { status, output } = runCheck({ [file]: "import fs from 'node:fs'\n" })
    assert.equal(status, 1, output)
    assert.match(output, /node builtin reachable from a non-Node client/)
  })
})
