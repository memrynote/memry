import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { VaultNoticeList } from '../../../src/generated/bindings'
import { dataDbPath } from '../../harness/damage'
import { invokeTest } from '../../harness/invoke-test'
import { gracefulClose, restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke, vaultStatus } from '../../harness/vault-commands'

test('a late window sees the missing quarantine once without a salvage', async ({
  app,
  page,
  testVaultPath
}) => {
  const database = dataDbPath(testVaultPath)
  const marker = `${database}.recovering`
  const name = 'data.db.corrupt-17'
  const rows = () =>
    invokeTest<{ key: string; value: string }[]>(app, 'e2e_debug_query', {
      sql: "SELECT key, value FROM meta WHERE key IN ('vault.id', 'test.live') ORDER BY key"
    })
  const log = () => invokeTest(app, 'e2e_debug_query', { sql: 'SELECT * FROM recovery_log' })
  const quarantines = () =>
    readdirSync(dirname(database)).filter((entry) => entry.startsWith('data.db.corrupt-'))
  const warnings = async () =>
    (await invoke<VaultNoticeList>(page, 'vault_notices_list')).notices.filter(
      (notice) => notice.kind === 'missingQuarantine'
    )

  const identity = await rows()
  expect(identity).toHaveLength(1)
  expect(identity[0].key).toBe('vault.id')
  await gracefulClose(app)
  const db = new DatabaseSync(database)
  try {
    db.exec("INSERT INTO meta (key, value) VALUES ('test.live', 'original')")
    expect(db.prepare('SELECT * FROM recovery_log').all()).toHaveLength(0)
  } finally {
    db.close()
  }
  writeFileSync(marker, `${database}.corrupt-17`)

  await restart(app)
  await expect.poll(async () => (await vaultStatus(page)).isOpen).toBe(true)
  const expected = [{ kind: 'missingQuarantine', name }]
  expect(await warnings()).toEqual(expected)
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: name })
  await expect(toast).toHaveCount(1)
  await expect(toast).toBeVisible()
  expect(existsSync(marker)).toBe(false)
  const live = [{ key: 'test.live', value: 'original' }, ...identity]
  expect(await rows()).toEqual(live)
  expect(await log()).toEqual([])
  expect(quarantines()).toEqual([])

  await toast.getByRole('button').click()
  await expect(toast).toHaveCount(0)
  await invokeTest(app, 'e2e_emit', { event: 'vault-notices-changed-event', payload: null })
  expect(await warnings()).toEqual(expected)
  await expect(toast).toHaveCount(0)

  await restart(app)
  await expect.poll(async () => (await vaultStatus(page)).isOpen).toBe(true)
  expect(await warnings()).toEqual([])
  await expect(toast).toHaveCount(0)
  expect(await rows()).toEqual(live)
  expect(await log()).toEqual([])
  expect(quarantines()).toEqual([])
})
