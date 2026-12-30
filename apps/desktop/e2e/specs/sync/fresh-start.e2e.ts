import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, signInDevice, test as base } from '../../fixtures/sync-auth-fixtures'
import { invoke, vaultStatus, type SelectResponse } from '../../harness/vault-commands'

// Keep the download and the original vault inside the fixture's disposable directory.
const test = base.extend<{ testVaultPath: string }>({
  testVaultPath: async ({ testVaultPath }, use) => {
    const original = join(testVaultPath, 'Original')
    mkdirSync(join(original, '.memry'), { recursive: true })
    await use(original)
  }
})

test('after a reset only explicitly created vaults take account slots', async ({
  app,
  page,
  syncBootstrap,
  testVaultPath
}) => {
  const marker = join(testVaultPath, 'local.txt')
  writeFileSync(marker, 'local only')
  const db = await syncBootstrap.server.getD1()
  await db
    .prepare('UPDATE users SET sync_reset_at = 1 WHERE email = ?')
    .bind(syncBootstrap.email)
    .run()
  await signInDevice(app, page, syncBootstrap.deviceA)
  const remote = async () =>
    (
      await db
        .prepare(
          'SELECT vault_id FROM sync_vaults WHERE user_id = (SELECT id FROM users WHERE email = ?)'
        )
        .bind(syncBootstrap.email)
        .all<{ vault_id: string }>()
    ).results.map((row) => row.vault_id)
  const create = page.getByRole('button', { name: 'Create new vault', exact: true })
  await expect(create).toBeVisible({ timeout: 15000 })
  await expect(
    page.getByText('A vault is a folder of Markdown files. You can move it later.')
  ).toBeVisible()
  expect(await remote()).toEqual([])
  await create.click()
  const activeVaultId = async () => {
    const { isOpen, path } = await vaultStatus(page)
    if (!isOpen || !path || path === testVaultPath) return null
    const { vaults } = await invoke<{ vaults: { path: string; vaultUuid?: string }[] }>(
      page,
      'vault_list'
    )
    return vaults.find((vault) => vault.path === path)?.vaultUuid ?? null
  }
  await expect.poll(remote, { timeout: 30000 }).toHaveLength(1)
  const [first] = await remote()
  expect(first).not.toBe(syncBootstrap.vaultId)
  await expect.poll(activeVaultId, { timeout: 30000 }).toBe(first)
  const second = await invoke<SelectResponse>(page, 'vault_create', {
    parentPath: dirname(testVaultPath),
    name: 'Second'
  })
  expect(second.success).toBe(true)
  const ids = await remote()
  expect(ids).toHaveLength(2)
  expect(ids).toContain(first)
  expect(ids).not.toContain(syncBootstrap.vaultId)
  await expect.poll(activeVaultId).toBe(ids.find((id) => id !== first))
  await expect
    .poll(() => vaultStatus(page))
    .toMatchObject({
      isOpen: true,
      path: join(dirname(testVaultPath), 'Second')
    })
  await db
    .prepare(
      'UPDATE sync_entitlements SET max_vaults = 2 WHERE user_id = (SELECT id FROM users WHERE email = ?)'
    )
    .bind(syncBootstrap.email)
    .run()
  const local = await invoke<SelectResponse>(page, 'vault_create', {
    parentPath: dirname(testVaultPath),
    name: 'Local only'
  })
  expect(local.success).toBe(true)
  await expect
    .poll(() => vaultStatus(page))
    .toMatchObject({
      isOpen: true,
      path: join(dirname(testVaultPath), 'Local only')
    })
  expect(await remote()).toEqual(ids)
  expect(readFileSync(marker, 'utf8')).toBe('local only')
})
