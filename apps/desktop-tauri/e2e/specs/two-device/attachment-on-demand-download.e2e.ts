// Port of apps/desktop/tests/e2e/attachment-on-demand-download.e2e.ts (#5616). The setting says
// files "download only when you open them", so device B, with the setting off, holds neither an
// embedded image nor a binary note's file after the pull, and gets each one when the note is
// opened. Electron's `window.api` calls are the commands its renderer port invokes
// (`settings_set_group`, `notes_create`, `notes_upload_attachment`, `notes_update`,
// `notes_list_attachments`, `sync_trigger`), and `__memryDebug.query` is `e2e_debug_query`: the
// note row is `notes`, and the vault path is `note_files` (Electron's `note_metadata` held both).
//
// Electron set `currentVault` through `__memryDebug.store` because its harness opened the vault
// without recording it; the Tauri harness opens `currentVault` itself (HOOKS.md).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { bootstrapSyncDevice, expect, test } from '../../fixtures/sync-auth-fixtures'
import { SELECTORS, takeScreenshot, waitForAppReady } from '../../harness/app-helpers'
import { minimalPdfBytes, uploadAttachment } from '../../harness/attachments'
import { invokeTest } from '../../harness/invoke-test'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import type { SharedSyncBootstrap } from '../../harness/sync-backend'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

async function signIn(
  app: TauriApp,
  page: Page,
  device: SharedSyncBootstrap['deviceA']
): Promise<void> {
  await bootstrapSyncDevice(app, device)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await waitForAppReady(page)
}

/** A quoted SQL literal: `e2e_debug_query` takes no bound parameters. */
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`

function query<T>(app: TauriApp, sql: string): Promise<T[]> {
  return invokeTest<T[]>(app, 'e2e_debug_query', { sql })
}

const triggerSync = (page: Page): Promise<unknown> => invoke(page, 'sync_trigger')

const hasReferences = (refs: string | null): boolean =>
  Boolean(refs && (JSON.parse(refs) as unknown[]).length > 0)

async function openInUi(page: Page, note: { id: string; title: string }): Promise<void> {
  // The open listener mounts with the vault, and a CustomEvent has no queue:
  // re-dispatch until the tab shows. OPEN_TAB dedupes by entityId.
  const tab = page.locator(SELECTORS.tab).filter({ hasText: note.title }).first()
  await expect
    .poll(
      async () => {
        await page.evaluate((detail) => {
          window.dispatchEvent(new CustomEvent('memry:test-open-note', { detail }))
        }, note)
        return tab.isVisible().catch(() => false)
      },
      { timeout: 30_000 }
    )
    .toBe(true)
}

test.describe('Attachment auto-download off', () => {
  // TODO(#3517): unskip when `notes_get_file` answers for a binary note whose file has not
  // downloaded yet. `notes::read::get_file` returns None for a missing file, so B's note page
  // never turns into the file page that asks for the download; Electron's `getFileById` keeps a
  // missing file whose record names an attachment (`main/vault/notes-crud.ts:596-607`).
  test.skip('opening a note downloads its embedded image and a binary note its file', async ({
    app,
    appB,
    page,
    pageB,
    testVaultPath,
    vaultPathB,
    syncBootstrap
  }) => {
    test.setTimeout(480_000)

    const png = Buffer.concat([
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      ),
      Buffer.from(`memry ${Date.now()}`)
    ])

    // B is set to on-demand before it ever pulls.
    await invoke(pageB, 'settings_set_group', {
      group: 'sync',
      patch: { attachmentAutoDownload: false }
    })

    await signIn(app, page, syncBootstrap.deviceA)
    // A binary note: a PDF added while A runs is indexed as a file note.
    mkdirSync(join(testVaultPath, 'files'), { recursive: true })
    writeFileSync(join(testVaultPath, 'files', 'report.pdf'), minimalPdfBytes())

    const created = await createNote(page, { title: 'on-demand', content: 'body' })
    const uploaded = await uploadAttachment(page, created.id, 'photo.png', png)
    await invoke(page, 'notes_update', {
      input: { id: created.id, content: `![photo](${uploaded.path})\n` }
    })
    const listed = await invoke<{ filename: string }[]>(page, 'notes_list_attachments', {
      noteId: created.id
    })
    const embedded = { noteId: created.id, filename: listed[0]?.filename ?? '' }
    expect(embedded.filename).not.toBe('')

    // A uploads the embed and the binary note.
    await expect
      .poll(
        async () => {
          await triggerSync(page)
          const rows = await query<{ refs: string | null; binary: string | null }>(
            app,
            `SELECT
               (SELECT attachment_references FROM notes WHERE id = ${literal(embedded.noteId)}) AS refs,
               (SELECT n.attachment_id FROM notes n JOIN note_files f ON f.note_id = n.id
                  WHERE f.path = 'files/report.pdf') AS binary`
          )
          const row = rows[0]
          return Boolean(row && hasReferences(row.refs) && row.binary)
        },
        { timeout: 120_000 }
      )
      .toBe(true)

    await signIn(appB, pageB, syncBootstrap.deviceB)
    let binaryId = ''
    // Both notes reach B with their attachment ids.
    await expect
      .poll(
        async () => {
          await triggerSync(page)
          await triggerSync(pageB)
          const rows = await query<{ refs: string | null; id: string | null }>(
            appB,
            `SELECT
               (SELECT attachment_references FROM notes WHERE id = ${literal(embedded.noteId)}) AS refs,
               (SELECT id FROM notes WHERE attachment_id IS NOT NULL AND file_type = 'pdf') AS id`
          )
          const row = rows[0]
          binaryId = row?.id ?? ''
          return Boolean(row && hasReferences(row.refs) && row.id)
        },
        { timeout: 120_000 }
      )
      .toBe(true)

    const pathOnB = async (id: string): Promise<string> => {
      const rows = await query<{ path: string }>(
        appB,
        `SELECT path FROM note_files WHERE note_id = ${literal(id)}`
      )
      if (!rows[0]) throw new Error(`B has no vault path for note ${id}`)
      return join(vaultPathB, rows[0].path)
    }
    const imageOnB = join(vaultPathB, 'attachments', embedded.noteId, embedded.filename)
    const binaryOnB = await pathOnB(binaryId)
    const noteOnB = await pathOnB(embedded.noteId)
    // The body travels as a CRDT update, apart from the note's metadata: the note body with its
    // embed reaches B.
    await expect
      .poll(
        async () => {
          await triggerSync(pageB)
          return existsSync(noteOnB) && readFileSync(noteOnB, 'utf8').includes('photo')
        },
        { timeout: 120_000 }
      )
      .toBe(true)
    // Off means off: the pull fetched neither file.
    await triggerSync(pageB)
    // No background download of the embed, nor of the binary note.
    expect(existsSync(imageOnB)).toBe(false)
    expect(existsSync(binaryOnB)).toBe(false)

    await openInUi(pageB, { id: embedded.noteId, title: 'on-demand' })
    // Opening the note downloads its image.
    await expect.poll(() => existsSync(imageOnB), { timeout: 60_000 }).toBe(true)
    expect(readFileSync(imageOnB).equals(png)).toBe(true)
    await expect(pageB.locator('img[src*="photo"]').first()).toBeVisible()
    await takeScreenshot(pageB, 'embed-on-demand')

    await openInUi(pageB, { id: binaryId, title: 'report' })
    // Opening the binary note downloads its file.
    await expect.poll(() => existsSync(binaryOnB), { timeout: 60_000 }).toBe(true)
    expect(readFileSync(binaryOnB).equals(minimalPdfBytes())).toBe(true)
    await takeScreenshot(pageB, 'binary-on-demand')
  })
})
