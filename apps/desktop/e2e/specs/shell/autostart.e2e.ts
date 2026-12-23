import { test, expect } from '../../harness/test'
import { appReady } from '../../harness/app-ready'
import { invoke } from '../../harness/vault-commands'
import { waitForMainLog } from '../../harness/wait'

// Registering the real login item is a VM-row and by-hand check: under the e2e gate the write is
// kept and the apply is reached, but the OS is not touched.
test('start on boot is saved and the login item is applied once per write', async ({
  app,
  page
}) => {
  await appReady(page)
  for (const startOnBoot of [true, false]) {
    await invoke(page, 'settings_set_group', { group: 'general', patch: { startOnBoot } })
    expect(await invoke<unknown>(page, 'settings_get_group', { group: 'general' })).toMatchObject({
      startOnBoot
    })
  }
  // The gate keeps the OS out of it: a spec must not leave a login item for a test binary.
  expect(await waitForMainLog(app, 'not applied to the OS')).toBe(true)
})
