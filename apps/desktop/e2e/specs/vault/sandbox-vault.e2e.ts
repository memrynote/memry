// The sandbox vault (Step 32j2, #3549; Electron `prepareSandboxVault` and `ensureSandboxVault`):
// generated in the app's own data folder from the bundled template, opened like any vault, and
// kept out of the vault list and out of "last vault", so a relaunch lands on the user's vault.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { appReady } from '../../harness/app-ready'
import { appInfo } from '../../harness/tauri-lifecycle'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke, vaultList, vaultStatus, type SelectResponse } from '../../harness/vault-commands'

test('the sandbox is generated in the app data folder, opened, and never listed', async ({
  app,
  page,
  testVaultPath
}) => {
  const { appDataDir, version } = await appInfo(app)
  const sandbox = join(appDataDir, 'Sandbox')

  const prepared = await invoke<{ path: string }>(page, 'vault_prepare_sandbox', { reset: null })
  expect(prepared.path).toBe(sandbox)
  expect(existsSync(join(sandbox, '.memry', 'core', 'data.db'))).toBe(true)
  expect(JSON.parse(readFileSync(join(appDataDir, 'sandbox-vault.json'), 'utf8'))).toEqual({
    appVersion: version
  })

  const switched = await invoke<SelectResponse>(page, 'vault_switch', { path: sandbox })
  expect(switched.success).toBe(true)
  expect((await vaultStatus(page)).path).toBe(sandbox)
  const listed = await vaultList(page)
  expect(listed.vaults.map((vault) => vault.path)).not.toContain(sandbox)
  expect(listed.currentVault).toBe(testVaultPath)

  // Inside the sandbox, a reset is refused and the folder is left as it is.
  const probe = join(sandbox, 'probe.md')
  writeFileSync(probe, '# probe\n')
  const refused = await page.evaluate(() =>
    window.__TAURI__.core.invoke('vault_prepare_sandbox', { reset: true }).then(
      () => 'resolved',
      (error: unknown) => JSON.stringify(error)
    )
  )
  expect(refused).toContain('Leave the sandbox before resetting it')
  expect(existsSync(probe)).toBe(true)

  // Back on the user's vault, a reset generates a fresh sandbox.
  expect(
    (await invoke<SelectResponse>(page, 'vault_switch', { path: testVaultPath })).success
  ).toBe(true)
  await invoke(page, 'vault_prepare_sandbox', { reset: true })
  expect(existsSync(probe)).toBe(false)
  expect(existsSync(join(sandbox, '.memry', 'core', 'data.db'))).toBe(true)
})

/** The renderer's today, as the journal page picks it and the generator rebases to. */
function rendererToday(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  })
}

// Electron `vault/sandbox.ts:62-87` generates on the current day, so the template's
// `journal/2026-01-14.md` is today's journal day. Opened from the vault switcher's Sandbox row
// (`vault-switcher.tsx:163-183`), as a user opens it.
test('the sandbox opens from the vault switcher on Home, with today\u2019s journal day', async ({
  app,
  page
}) => {
  await appReady(page)
  const sandbox = join((await appInfo(app)).appDataDir, 'Sandbox')
  const today = await rendererToday(page)
  await invoke(page, 'vault_prepare_sandbox', { reset: null })
  expect(existsSync(join(sandbox, 'journal', `${today}.md`))).toBe(true)

  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Shift+O`)
  await page.locator('[data-slot="picker-content"] [data-sandbox-vault]').first().click()
  await expect.poll(async () => (await vaultStatus(page)).path, { timeout: 45_000 }).toBe(sandbox)
  // The workspace of the vault left behind stays mounted, hidden, before the sandbox's
  // (`App.tsx` VaultStack, most recent last), so every locator below takes the last match.
  await page.locator('[data-sidebar="trigger"]').last().waitFor({ state: 'visible' })

  // The sandbox lands on Home, with the template's tasks.
  const home = page.locator('[data-testid="home-page"]').last()
  await expect(home).toBeVisible({ timeout: 15_000 })
  await expect(home).toContainText('Send client invoices')
  const day = await invoke<{ content: string } | null>(page, 'journal_get_entry', { date: today })
  expect(day?.content).toContain('so today is for the contrast audit')
  await page.locator('[data-testid="rail-journal"]').last().click()
  await expect(
    page.getByText('Woke up thinking about the essay ending again', { exact: false }).last()
  ).toBeVisible({ timeout: 15_000 })
})
