// Electron's e2e fixture opened an empty vault (`.memry`, `notes`, `journal`), while the base
// `testVaultPath` here copies `fixtures/test-vault` with its two notes. A spec ported from a case
// that counts notes or shows an empty state starts from this `test` instead.
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { removeDir } from './remove-dir'
import { test as baseTest } from './test'

export { expect } from './test'

/** The base `test` with `testVaultPath` an empty vault, as Electron's fixture made it. */
export const test = baseTest.extend<{ testVaultPath: string }>({
  testVaultPath: async (_deps, use) => {
    const root = mkdtempSync(join(tmpdir(), 'memry-e2e-empty-'))
    const vault = join(root, 'vault')
    for (const dir of ['.memry', 'notes', 'journal'])
      mkdirSync(join(vault, dir), { recursive: true })
    try {
      await use(vault)
    } finally {
      removeDir(root)
    }
  }
})
