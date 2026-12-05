// Port of apps/desktop/tests/e2e/attachment-upload-redrive.e2e.ts (#2651). A file that lands in a
// note's attachments folder without a save event is queued only by the backfill, and a reconnect
// re-runs the backfill and the outbox drain: a file added after the start reaches the server once
// the connection comes back, without a restart. Electron's `window.api.notes.*` and
// `syncOps.triggerSync` are the `notes_*` and `sync_trigger` commands its renderer port invokes.
//
// Electron set `currentVault` through `__memryDebug.store` because its harness opened the vault
// without recording it; the Tauri harness opens `currentVault` itself (HOOKS.md), and the backfill
// scans the open vault, so that step has no counterpart here.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { bootstrapSyncDevice, expect, test } from '../../fixtures/sync-auth-fixtures'
import { waitForAppReady } from '../../harness/app-helpers'
import { goOffline, goOnline } from '../../harness/network-control'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import type { SharedSyncBootstrap } from '../../harness/sync-backend'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

async function signIn(app: TauriApp, page: Page, bootstrap: SharedSyncBootstrap): Promise<void> {
  await bootstrapSyncDevice(app, bootstrap.deviceA)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await waitForAppReady(page)
  await expect
    .poll(() => invoke<{ success: boolean }>(page, 'sync_trigger').then((r) => r.success), {
      timeout: 60_000
    })
    .toBe(true)
}

/** The account's chunk count on the server: above zero once any file uploaded. */
function uploadedChunks(bootstrap: SharedSyncBootstrap): () => Promise<number> {
  return async () => {
    const db = await bootstrap.server.getD1()
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS c FROM blob_chunks
           WHERE user_id = (SELECT id FROM users WHERE email = ?)`
      )
      .bind(bootstrap.email)
      .first<{ c: number }>()
    return row?.c ?? 0
  }
}

test.describe('Attachment upload re-drive', () => {
  test('uploads a file added mid-session once the connection comes back', async ({
    app,
    page,
    testVaultPath,
    syncBootstrap
  }) => {
    test.setTimeout(300_000)

    const note = await createNote(page, { title: 'upload redrive', content: 'body' })
    await signIn(app, page, syncBootstrap)
    const chunks = uploadedChunks(syncBootstrap)

    const dir = join(testVaultPath, 'attachments', note.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'mid-session.txt'), 'added after the sync runtime started')
    await page.waitForTimeout(5_000)
    // Nothing uploads the file before the reconnect.
    expect(await chunks()).toBe(0)

    await goOffline(app)
    await goOnline(app)

    // The reconnect re-drive uploads the file.
    await expect.poll(chunks, { timeout: 60_000 }).toBeGreaterThan(0)
  })

  // TODO(#3517): OWNER-EMBEDDED-FILES-UPLOAD-ON-WRITE unskips this when an API body write uploads its embeds.
  test.skip('uploads a vault file at once when a note body written through the API embeds it', async ({
    app,
    page,
    testVaultPath,
    syncBootstrap
  }) => {
    test.setTimeout(300_000)

    const note = await createNote(page, { title: 'embeds a file', content: 'body' })
    await signIn(app, page, syncBootstrap)
    const chunks = uploadedChunks(syncBootstrap)

    mkdirSync(join(testVaultPath, 'sources'), { recursive: true })
    writeFileSync(join(testVaultPath, 'sources', 'shot.txt'), 'a file placed beside the note')
    expect(await chunks()).toBe(0)

    await invoke(page, 'notes_update', {
      input: { id: note.id, content: '![shot](sources/shot.txt)' }
    })

    // The write uploads the embedded file without a reconnect.
    await expect.poll(chunks, { timeout: 60_000 }).toBeGreaterThan(0)
  })
})
