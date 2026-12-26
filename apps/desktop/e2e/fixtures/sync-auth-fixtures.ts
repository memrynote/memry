// Binds both instances to one shared sync account: the port of
// tests/e2e/fixtures/sync-auth-fixtures.ts, over `e2e_bootstrap_sync_device` (HOOKS.md).
import { waitForAppReady } from '../harness/app-helpers'
import { invokeTest } from '../harness/invoke-test'
import { expect } from '../harness/pw-compat/expect'
import type { Page } from '../harness/pw-compat/page'
import { startSharedSyncBootstrap, type SharedSyncBootstrap } from '../harness/sync-backend'
import type { TauriApp } from '../harness/tauri-lifecycle'
import { test as base } from './sync-fixtures'

/**
 * Bind one app profile to the shared sync account.
 *
 * Exported so a spec can stage devices one at a time: a fresh-device test needs A seeded and
 * pushed before B ever authenticates, which the `bootstrappedSyncPair` fixture cannot express.
 */
export async function bootstrapSyncDevice(
  app: TauriApp,
  input: SharedSyncBootstrap['deviceA']
): Promise<void> {
  await invokeTest(app, 'e2e_bootstrap_sync_device', { input })
}

/**
 * Bind one app profile to the shared account, then reload its window, as the Electron specs'
 * `signIn` did. Electron then wrote `currentVault` to its store; the e2e sign-in binds the open
 * vault, which `fresh()` already made the current one.
 */
export async function signInDevice(
  app: TauriApp,
  page: Page,
  input: SharedSyncBootstrap['deviceA']
): Promise<void> {
  await bootstrapSyncDevice(app, input)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await waitForAppReady(page)
}

async function waitForSyncedDeviceList(page: Page, email: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          (
            window.__TAURI__.core.invoke('sync_get_devices') as Promise<{
              email: string | null
              devices: { isCurrentDevice: boolean }[]
            }>
          ).then((result) => ({
            email: result.email,
            deviceCount: result.devices.length,
            currentDeviceCount: result.devices.filter((device) => device.isCurrentDevice).length
          }))
        ),
      { timeout: 30_000 }
    )
    .toMatchObject({ email, deviceCount: 2, currentDeviceCount: 1 })
}

export const test = base.extend<{
  syncBootstrap: SharedSyncBootstrap
  syncServerUrl: string | null
  bootstrappedSyncPair: void
}>({
  syncBootstrap: async ({}, use) => {
    // workerd (Miniflare's runtime) ships no win32-arm64 build.
    base.skip(
      process.platform === 'win32' && process.arch === 'arm64',
      'workerd has no win32-arm64 build'
    )
    const bootstrap = await startSharedSyncBootstrap()
    try {
      await use(bootstrap)
    } finally {
      await bootstrap.server.stop()
    }
  },

  syncServerUrl: async ({ syncBootstrap }, use) => {
    await use(syncBootstrap.serverUrl)
  },

  bootstrappedSyncPair: async ({ app, appB, page, pageB, syncBootstrap }, use) => {
    await bootstrapSyncDevice(app, syncBootstrap.deviceA)
    await bootstrapSyncDevice(appB, syncBootstrap.deviceB)

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await waitForAppReady(page)

    await pageB.reload()
    await pageB.waitForLoadState('domcontentloaded')
    await waitForAppReady(pageB)

    await waitForSyncedDeviceList(page, syncBootstrap.email)
    await waitForSyncedDeviceList(pageB, syncBootstrap.email)

    await use()
  }
})

export { expect }
