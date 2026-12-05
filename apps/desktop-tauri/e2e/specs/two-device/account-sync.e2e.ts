// Port of apps/desktop/tests/e2e/account-sync.e2e.ts. Electron's `account.getInfo` answered
// `{ email, joinedAt }`, joinedAt being the earliest device `linkedAt`
// (apps/desktop/src/main/ipc/account-handlers.ts:39-60). `account_get_info` answers
// `{ signedIn, email, deviceId, needsRecoveryConfirmation }`, so the spec reads `linkedAt` from the
// device list and `signedIn` for the signed-out state. `sync_remove_device` answers null and
// throws on failure where Electron answered `{ success }`.
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { triggerSync } from '../../harness/network-control'
import type { Page } from '../../harness/pw-compat/page'
import { invoke } from '../../harness/vault-commands'

interface AccountInfo {
  signedIn: boolean
  email: string | null
  deviceId: string | null
}

interface DeviceList {
  email: string | null
  devices: { id: string; isCurrentDevice: boolean; linkedAt: number }[]
}

const accountInfo = (page: Page): Promise<AccountInfo> => invoke(page, 'account_get_info')
const deviceList = (page: Page): Promise<DeviceList> => invoke(page, 'sync_get_devices')
const syncStatus = (page: Page): Promise<{ status: string; errorCategory?: string | null }> =>
  invoke(page, 'sync_get_status')

const REVOKED = 'This device has been removed'

test.describe('Account sync E2E', () => {
  test('shows bootstrapped account devices and signs out through account IPC', async ({
    page,
    syncBootstrap,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    const account = await accountInfo(page)
    const devices = await deviceList(page)

    expect(account.email).toBe(syncBootstrap.email)
    expect(account.signedIn).toBe(true)
    expect(devices.devices.some((device) => device.linkedAt > 0)).toBe(true)
    expect(devices.email).toBe(syncBootstrap.email)
    expect(devices.devices.some((device) => device.isCurrentDevice)).toBe(true)

    const signOut = await invoke<{ success: boolean }>(page, 'account_sign_out')
    expect(signOut.success).toBe(true)

    expect(await accountInfo(page)).toMatchObject({ signedIn: false, email: null })
  })

  // TODO(#3517): OWNER-SYNC-REVOKE-STATUS unskips this when a revoked device reports device_revoked instead of idle.
  test.skip('revokes another device and forces that device to re-authenticate', async ({
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(180_000)
    const [devicesA, devicesB] = await Promise.all([deviceList(page), deviceList(pageB)])
    const currentA = devicesA.devices.find((device) => device.isCurrentDevice)?.id ?? null
    const remoteA = devicesA.devices.find((device) => !device.isCurrentDevice)?.id ?? null
    const currentB = devicesB.devices.find((device) => device.isCurrentDevice)?.id ?? null
    expect(currentA).toBeTruthy()
    expect(remoteA).toBe(currentB)

    await invoke(page, 'sync_remove_device', { deviceId: remoteA })

    await expect(page.getByRole('alertdialog').filter({ hasText: REVOKED })).toHaveCount(0)

    await triggerSync(pageB)

    await expect(pageB.getByRole('alertdialog').filter({ hasText: REVOKED })).toBeVisible({
      timeout: 30_000
    })
    await expect
      .poll(
        async () => {
          const status = await syncStatus(pageB)
          return { status: status.status, errorCategory: status.errorCategory }
        },
        { timeout: 30_000 }
      )
      .toMatchObject({ status: 'error', errorCategory: 'device_revoked' })

    await pageB.getByRole('button', { name: 'Sign Out' }).click()
    await expect(pageB.getByRole('alertdialog')).toHaveCount(0)
    await expect.poll(() => accountInfo(pageB)).toMatchObject({ signedIn: false, email: null })
    await expect(pageB.getByRole('button', { name: 'Sync disabled' })).toBeVisible()

    await pageB.getByRole('button', { name: 'Sync disabled' }).click()
    await expect(pageB.getByText('Set up Sync')).toBeVisible()
  })
})
