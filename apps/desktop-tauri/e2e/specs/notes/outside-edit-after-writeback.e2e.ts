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

// Electron clicks the editor's top-left corner, presses End and types. WebKit's driver sends key
// actions to no editable element, and a click in the editor's padding places no caret there, so
// the caret goes to the end of the first line's text, where End leaves it (the outside line can
// join the first paragraph as a line break, so the block's end is past it), and the text goes in
// as `note-outside-edit.e2e.ts` types (`insertText`).
async function typeAtEndOfFirstLine(page: Page, text: string): Promise<void> {
  await page.locator(SELECTORS.noteEditor).first().click()
  await page.evaluate((selector: string) => {
    const root = document.querySelector<HTMLElement>(selector)
    if (!root) throw new Error('no note editor')
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let line = walker.nextNode()
    while (line && !line.textContent?.trim()) line = walker.nextNode()
    if (!line) throw new Error('the note editor holds no text')
    root.focus()
    window.getSelection()?.collapse(line, line.textContent?.length ?? 0)
  }, SELECTORS.noteEditor)
  await page.keyboard.insertText(text)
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
    let scheduledAtWrite = -1
    await expect
      .poll(
        async () => {
          const state = await getWritebackDebugById(app, note.id)
          scheduledAtWrite = state?.scheduledCount ?? -1
          return (
            (state?.performedCount ?? 0) > before &&
            state?.pending === false &&
            readFileSync(file, 'utf8').includes('First line. Typed here.')
          )
        },
        { timeout: 20_000, intervals: [50] }
      )
      .toBe(true)

    // Another program appends a line right after that write, with no write-back pending.
    // Electron bounded the gap at 1 s, its watcher's drop window after an own write. The Tauri
    // echo guard has no time window (`vault/watch/echo.rs`), so the order is the proof: nothing
    // runs between the pass seen above and this write, instead of a wall-clock bound.
    writeFileSync(file, `${readFileSync(file, 'utf8')}\nOutside line.\n`)

    // The edit reaches the editor through the watcher alone: no write-back was scheduled since,
    // so no second write-back cycle (and no "body wins" pass, which schedules one) brought it in,
    // and the file still holds it. Electron bounded this at 2 s instead. A rescan runs only after
    // a watcher error or burst, or every 10 min on Windows (`vault/watch/safety.rs`), so a
    // dropped event fails here.
    await expect(editor).toContainText('Outside line.')
    expect((await getWritebackDebugById(app, note.id))?.scheduledCount).toBe(scheduledAtWrite)
    expect(readFileSync(file, 'utf8')).toContain('Outside line.')

    // Typing again keeps both edits, in the editor and in the file.
    // Electron's checks, the editor's first: a failure then says whether the typing or its
    // write-back went missing, and the file poll names the file's text.
    await typeAtEndOfFirstLine(page, ' And more.')
    await expect(editor).toContainText('First line. Typed here. And more.')
    await expect(editor).toContainText('Outside line.')
    await expect
      .poll(() => readFileSync(file, 'utf8'), { timeout: 20_000 })
      .toMatch(/^(?=[\s\S]*First line\. Typed here\. And more\.)(?=[\s\S]*Outside line\.)/)
      .catch(async (error: unknown) => {
        const writeback = await getWritebackDebugById(app, note.id)
        throw new Error(`${String(error)}; write-back: ${JSON.stringify(writeback)}`)
      })
  })
})
