import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { VaultConfig } from '@memry/contracts/vault-api'
import { expandCollections, treeRow, vaultOpen } from '../../harness/notes'
import { expect, test } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

test('atomic edits to .memry/config.json show and hide journal days in the open sidebar', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  await expandCollections(page)
  const notes = treeRow(page, 'folder-notes')
  const journal = treeRow(page, 'folder-journal')
  const day = treeRow(page, 'j2025-01-01')
  await expect(notes).toBeVisible({ timeout: 30_000 })
  await expect(journal).toHaveCount(0)

  const readConfig = () => invoke<VaultConfig>(page, 'vault_get_config')
  expect((await readConfig()).journalShowInSidebar).toBe(false)

  // Replace only the fixture's file. No vault_update_config, window focus or reload.
  const path = join(testVaultPath, '.memry', 'config.json')
  const replaceConfig = (journalShowInSidebar: boolean) => {
    const config: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('Expected a JSON object in the fixture vault config')
    }
    const staged = path + '.tmp'
    writeFileSync(staged, JSON.stringify({ ...config, journalShowInSidebar }), {
      flag: 'wx',
      mode: 0o600
    })
    renameSync(staged, path)
  }

  replaceConfig(true)
  expect((await readConfig()).journalShowInSidebar).toBe(true)
  // A folder can arrive before its days. Wait for the tree to have children.
  await expect(journal.getByRole('button', { name: /^(Expand|Collapse) folder$/ })).toBeVisible({
    timeout: 15_000
  })
  const expand = journal.getByRole('button', { name: 'Expand folder' })
  if (await expand.isVisible()) await expand.click()
  await expect(day).toBeVisible({ timeout: 15_000 })

  replaceConfig(false)
  expect((await readConfig()).journalShowInSidebar).toBe(false)
  await expect(journal).toHaveCount(0, { timeout: 15_000 })
  await expect(day).toHaveCount(0)
  await expect(notes).toBeVisible()
})
