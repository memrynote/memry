import { SELECTORS } from './app-helpers'
import {
  getCrdtDocBodyById,
  normalizeBodyText,
  readNoteBodyText,
  type NoteHandle
} from './note-sync-helpers'
import { getNote, vaultOpen } from './notes'
import { expect } from './pw-compat/expect'
import type { Page } from './pw-compat/page'
import { passOverDocument, writebackDebug } from './seeded-note'
import { vaultBody } from './table'
import type { Fixtures } from './test'

// A WebDriver click in a long document can move the caret into the middle of the body.
export async function appendAtEnd(page: Page, suffix: string): Promise<void> {
  await page.evaluate((text: string) => {
    interface Editor {
      document: { id: string; content: unknown[] }[]
      focus(): void
      setTextCursorPosition(id: string, position: 'end'): void
      insertInlineContent(content: string[], options: { updateSelection: boolean }): void
    }
    const editor = (window as Window & { __memryActiveEditor?: Editor }).__memryActiveEditor
    const last = editor?.document.findLast((block) => block.content.length > 0)
    if (!editor || !last) throw new Error('No nonempty paragraph in the active note')
    editor.focus()
    editor.setTextCursorPosition(last.id, 'end')
    editor.insertInlineContent([text], { updateSelection: true })
  }, suffix)
}

// No open, click or navigation here: a manually reopened note would mask lost tab state.
export async function expectRestoredNote(
  { app, page, testVaultPath }: Pick<Fixtures, 'app' | 'page' | 'testVaultPath'>,
  note: NoteHandle,
  body: string,
  markdown = body
): Promise<void> {
  await vaultOpen(page)
  const tab = page.locator(SELECTORS.tab).filter({ hasText: note.title })
  await expect(tab).toHaveCount(1, { timeout: 30_000 })
  await expect(tab).toBeVisible()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator(SELECTORS.noteTitle).first()).toHaveValue(note.title)
  const stored = await getNote(page, note.id)
  if (!stored) throw new Error(`Missing restored note ${note.id}`)
  const read = async () => ({
    editor: await readNoteBodyText(page),
    document: await getCrdtDocBodyById(app, note.id),
    file: normalizeBodyText(vaultBody(testVaultPath, stored.path))
  })
  const expected = { editor: body, document: body, file: markdown }
  await expect.poll(read, { timeout: 60_000 }).toEqual(expected)
  // An intact file at launch can still be overwritten by the restored document's next save.
  await passOverDocument(app, note.id)
  expect((await writebackDebug(app, note.id))?.lastError).toBeNull()
  expect(await read()).toEqual(expected)
}
