import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// `check:contracts` keeps packages/contracts free of app code and the db schema. The script
// resolves paths from its cwd, so each case is a temp repo root holding packages/contracts/src.
const script = resolve(dirname(fileURLToPath(import.meta.url)), 'check-contract-boundaries.js')
const FILE = 'packages/contracts/src/channels.ts'

function check(source) {
  const root = mkdtempSync(join(tmpdir(), 'contract-boundaries-'))
  try {
    mkdirSync(dirname(join(root, FILE)), { recursive: true })
    writeFileSync(join(root, FILE), source)
    return spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const violations = {
  'a static import': "import { notes } from '@memry/db-schema'\n",
  'a type-only import': "import type { Note } from '@memry/db-schema/notes'\n",
  'a side-effect import': "import '../../../apps/desktop/src/main/x'\n",
  'a dynamic import': "export const load = () => import('@memry/desktop/foo')\n",
  'a require': "const schema = require('@memry/db-schema')\n",
  'an export star': "export * from '@memry/sync-server/routes'\n",
  'the legacy @shared alias': "import { x } from '@shared/db/schema/notes'\n",
  'a Tauri renderer path': "import { y } from '../../../apps/desktop-tauri/src/renderer/y'\n"
}

describe('check-contract-boundaries', () => {
  for (const [name, source] of Object.entries(violations))
    it(`fails on ${name}`, () => {
      const result = check(source)
      assert.equal(result.status, 1, result.stdout)
      assert.ok(result.stderr.includes(FILE), result.stderr)
    })

  it('passes imports of packages and of contracts code in every form', () => {
    const result = check(
      [
        "import { z } from 'zod'",
        "import type { Id } from './ids'",
        "import './register'",
        "export * from './notes'",
        "export const load = () => import('./lazy')",
        "const { inspect } = require('node:util')",
        ''
      ].join('\n')
    )
    assert.equal(result.status, 0, result.stderr)
  })
})
