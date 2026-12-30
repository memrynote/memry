// Deleting a vault from the signed-in account (`vault_delete_from_account`): the port of
// apps/desktop/tests/e2e/vault-deletion.e2e.ts. The server forgets the vault and the device
// forgets its local entry, and the files on disk stay. The open vault is refused.
//
// Electron resets the vault directory throttle with a test hook before it lists the seeded
// cloud-only vault (vault-deletion.e2e.ts:206-215). This port needs no hook: a listing that is
// not forced refreshes at most every 30 s (`REFRESH_THROTTLE`), so the spec polls
// `vault_list_account` for up to 45 s, and a delete refreshes with force.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bootstrapSyncDevice, expect, signInDevice, test } from '../../fixtures/sync-auth-fixtures'
import { invokeTest } from '../../harness/invoke-test'
import type { Page } from '../../harness/pw-compat/page'
import { removeDir } from '../../harness/remove-dir'
import type { SharedSyncBootstrap } from '../../harness/sync-backend'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { invoke, vaultStatus } from '../../harness/vault-commands'

/** Longer than `REFRESH_THROTTLE` (30 s), so a listing polled this long refreshes once. */
const DIRECTORY_REFRESH_MS = 45_000
const POLL = { timeout: DIRECTORY_REFRESH_MS, intervals: [1_000] }

interface AccountVault {
  vaultUuid: string
  localPath: string | null
}

interface Created {
  success: boolean
  error?: string
  vault: { path: string } | null
}

interface ListedVault {
  path: string
  vaultUuid?: string | null
}

const listVaults = (page: Page) =>
  invoke<{ vaults: ListedVault[] }>(page, 'vault_list').then((list) => list.vaults)

const listAccount = (page: Page) => invoke<AccountVault[]>(page, 'vault_list_account')

const accountVaultIds = async (page: Page) => (await listAccount(page)).map((v) => v.vaultUuid)

/** Resolves to null, or to the serialized `CommandError` the command rejected with. */
function deleteFromAccount(page: Page, vaultUuid: string): Promise<unknown> {
  return page.evaluate(
    (id: string) =>
      window.__TAURI__.core.invoke('vault_delete_from_account', { vaultUuid: id }).then(
        () => null,
        (error: unknown) => error
      ),
    vaultUuid
  )
}

/** Whether the server's `sync_vaults` holds the vault for the account. */
async function onServer(bootstrap: SharedSyncBootstrap, vaultUuid: string): Promise<boolean> {
  const db = await bootstrap.server.getD1()
  const row = await db
    .prepare(
      `SELECT 1 AS found FROM sync_vaults
        WHERE vault_id = ? AND user_id = (SELECT id FROM users WHERE email = ?)`
    )
    .bind(vaultUuid, bootstrap.email)
    .first<{ found: number }>()
  return row !== null
}

async function waitForOpenVault(page: Page, path: string): Promise<void> {
  await expect
    .poll(() => vaultStatus(page), { timeout: 15_000 })
    .toMatchObject({ isOpen: true, path })
}

/** Signs the device in and waits for its first finished sync pass. */
async function signIn(app: TauriApp, page: Page, bootstrap: SharedSyncBootstrap): Promise<void> {
  await bootstrapSyncDevice(app, bootstrap.deviceA)
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const status = (await window.__TAURI__.core.invoke('sync_get_status')) as {
            status: string
            lastSyncAt?: number | null
            error?: string | null
          }
          return {
            status: status.status,
            error: status.error ?? null,
            synced: typeof status.lastSyncAt === 'number'
          }
        }),
      { timeout: 30_000 }
    )
    .toEqual({ status: 'idle', error: null, synced: true })
}

async function seedCloudVault(syncBootstrap: SharedSyncBootstrap): Promise<string> {
  const cloudOnly = crypto.randomUUID()
  const db = await syncBootstrap.server.getD1()
  const now = Math.floor(Date.now() / 1000)
  await db
    .prepare(
      `INSERT INTO sync_vaults (id, user_id, vault_id, encrypted_name, name_nonce, created_at, updated_at)
       VALUES (?, (SELECT id FROM users WHERE email = ?), ?, NULL, NULL, ?, ?)`
    )
    .bind(crypto.randomUUID(), syncBootstrap.email, cloudOnly, now, now)
    .run()
  return cloudOnly
}

test('a long download location keeps the vault actions inside the dialog', async ({
  app,
  page,
  syncBootstrap,
  testVaultPath
}) => {
  const cloudOnly = await seedCloudVault(syncBootstrap)
  await signInDevice(app, page, syncBootstrap.deviceA)
  await expect.poll(() => accountVaultIds(page), POLL).toContain(cloudOnly)
  await page.getByTestId('sidebar-vault-header').click()
  await page.getByText('0 items', { exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  const folder = join(testVaultPath, 'long-download-location-'.repeat(5))
  await invokeTest(app, 'e2e_dialog_queue_push', { kind: 'OpenFolder', paths: [folder] })
  await dialog.getByRole('button', { name: 'Change…' }).click()
  await expect(dialog).toContainText(folder)
  expect(await dialog.evaluate((el: HTMLElement) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test.describe('vault deletion', () => {
  test('deleting a local vault that is not open from the account leaves its files', async ({
    app,
    page,
    syncBootstrap,
    testVaultPath
  }) => {
    await signIn(app, page, syncBootstrap)
    const parent = mkdtempSync(join(tmpdir(), 'memry-e2e-vault-deletion-'))
    try {
      const created = await invoke<Created>(page, 'vault_create', {
        parentPath: parent,
        name: 'Second Vault'
      })
      expect(created).toMatchObject({ success: true })
      const secondPath = created.vault?.path ?? ''
      await waitForOpenVault(page, secondPath)
      // The open stamps the id on the registry entry after the create answered.
      let secondUuid = ''
      await expect
        .poll(async () => {
          const entry = (await listVaults(page)).find((v) => v.path === secondPath)
          secondUuid = entry?.vaultUuid ?? ''
          return secondUuid
        })
        .toBeTruthy()

      // The empty vault binds for sync on open, and that binding registers it with the account
      // in a forced directory refresh. The delete route refuses a vault the server never saw.
      await expect.poll(() => onServer(syncBootstrap, secondUuid), POLL).toBe(true)

      const switched = await invoke<Created>(page, 'vault_switch', { path: testVaultPath })
      expect(switched).toMatchObject({ success: true })
      await waitForOpenVault(page, testVaultPath)

      mkdirSync(join(secondPath, 'notes'), { recursive: true })
      writeFileSync(join(secondPath, 'notes', 'keep-me.md'), '# keep me\n')

      expect(await deleteFromAccount(page, secondUuid)).toBeNull()

      expect({
        folder: existsSync(secondPath),
        database: existsSync(join(secondPath, '.memry', 'core', 'data.db'))
      }).toEqual({ folder: true, database: true })
      expect(readFileSync(join(secondPath, 'notes', 'keep-me.md'), 'utf8')).toBe('# keep me\n')
      expect(await onServer(syncBootstrap, secondUuid)).toBe(false)
      expect((await listVaults(page)).map((v) => v.path)).not.toContain(secondPath)
      await expect.poll(() => accountVaultIds(page), POLL).not.toContain(secondUuid)
    } finally {
      removeDir(parent)
    }
  })

  test('deletes a vault only the account holds', async ({ app, page, syncBootstrap }) => {
    await signIn(app, page, syncBootstrap)
    const cloudOnly = await seedCloudVault(syncBootstrap)

    await expect
      .poll(async () => {
        const entry = (await listAccount(page)).find((v) => v.vaultUuid === cloudOnly)
        return entry ? { localPath: entry.localPath } : null
      }, POLL)
      .toEqual({ localPath: null })

    expect(await deleteFromAccount(page, cloudOnly)).toBeNull()

    expect(await onServer(syncBootstrap, cloudOnly)).toBe(false)
    await expect.poll(() => accountVaultIds(page), POLL).not.toContain(cloudOnly)
  })

  test('refuses to delete the open vault', async ({ app, page, syncBootstrap, testVaultPath }) => {
    await signIn(app, page, syncBootstrap)

    const refused = (await deleteFromAccount(page, syncBootstrap.vaultId)) as {
      code?: string
      message?: string
    } | null
    expect(refused?.code).toBe('vault_is_open')
    expect(refused?.message ?? '').toMatch(/active vault/i)

    await waitForOpenVault(page, testVaultPath)
    expect((await listVaults(page)).map((v) => v.path)).toContain(testVaultPath)
  })
})
