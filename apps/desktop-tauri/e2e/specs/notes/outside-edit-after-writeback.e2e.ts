// An edit made outside the app right after a write-back reaches the open editor at once (#5605).
// Electron's watcher dropped every event on a note's file for 5 s after the app wrote it, so an
// edit made in that window stayed on disk, out of the editor, until some later pass replaced the
// body with it. Ported from Electron's `outside-edit-after-writeback.e2e.ts`: the write-back count
// is read over `e2e_writeback_debug_state`, and the outside program is this test process writing
// the vault file.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ensureDayPanelClosed, SELECTORS, waitForAppReady } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { createNoteWithBody, getWritebackDebugById } from '../../harness/note-sync-helpers'
import { getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'

async function noteFilePath(page: Page, vaultPath: string, noteId: string): Promise<string> {
  const notePath = (await getNote(page, noteId))?.path
  if (!notePath) throw new Error(`no file for note ${noteId}`)
  return join(vaultPath, notePath)
}

async function typeAtEndOfFirstLine(page: Page, text: string): Promise<void> {
  await page
    .locator(SELECTORS.noteEditor)
    .first()
    .click({ position: { x: 2, y: 10 } })
  await page.keyboard.press('End')
  await page.keyboard.type(text)
}

test.describe('outside edit right after a write-back (#5605)', () => {
  test('shows an outside edit made within a second of a write-back, and keeps typing after it', async ({
    app,
    page,
    testVaultPath
  }) => {
    // Electron's describe-level timeout and beforeEach: the harness applies `setTimeout` to the
    // running test, and its mocha hooks take no fixtures.
    test.setTimeout(120_000)
    await appReady(page)
    await waitForAppReady(page)
    await ensureDayPanelClosed(page)

    const note = await createNoteWithBody(page, `Outside Edit ${Date.now()}`, 'First line.')
    const file = await noteFilePath(page, testVaultPath, note.id)
    const editor = page.locator(SELECTORS.noteEditor).first()

    // The user types, and the write-back writes the file.
    const before = (await getWritebackDebugById(app, note.id))?.performedCount ?? 0
    await typeAtEndOfFirstLine(page, ' Typed here.')
    await expect
      .poll(
        async () =>
          ((await getWritebackDebugById(app, note.id))?.performedCount ?? 0) > before &&
          readFileSync(file, 'utf8').includes('First line. Typed here.'),
        { timeout: 20_000, intervals: [50] }
      )
      .toBe(true)
    const writtenBackSeenAt = Date.now()

    // Another program appends a line within a second of that write.
    writeFileSync(file, `${readFileSync(file, 'utf8')}\nOutside line.\n`)
    expect(Date.now() - writtenBackSeenAt).toBeLessThan(1000)

    await expect(editor).toContainText('Outside line.', { timeout: 2000 })

    // Typing again keeps both edits, in the editor and in the file.
    await typeAtEndOfFirstLine(page, ' And more.')
    await expect
      .poll(
        () => {
          const onDisk = readFileSync(file, 'utf8')
          return (
            onDisk.includes('First line. Typed here. And more.') && onDisk.includes('Outside line.')
          )
        },
        { timeout: 20_000 }
      )
      .toBe(true)
    await expect(editor).toContainText('First line. Typed here. And more.')
    await expect(editor).toContainText('Outside line.')
  })
})
