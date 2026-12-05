// Port of apps/desktop/tests/e2e/inline-tag-script-sync.e2e.ts (#5716). A `#tag` in a script
// other than Latin is a tag on both devices: the chip, the note's header and the body bytes reach
// the peer, and the peer's later edit loses none of them.
// Electron composed the Korean tag through Chromium's IME (`Input.imeSetComposition`, then
// `Input.insertText`). WebDriver has no IME, so each word goes in as the text an input method
// commits, the browser's own `insertText` command, which reaches ProseMirror as `beforeinput`.
import { expect, test } from '../../fixtures/sync-auth-fixtures'
import { SELECTORS } from '../../harness/app-helpers'
import { syncBothAndWait, waitForSyncOnline } from '../../harness/network-control'
import {
  appendToNoteBody,
  createNoteWithBody,
  getNoteFileBodyByTitle,
  getNoteHandleByTitle,
  openNoteByTitle
} from '../../harness/note-sync-helpers'
import { getNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'

const SYNC_TIMEOUT = 30_000
const BODY = 'Meeting #퓨리 #привет'
/** In document order. */
const CHIPS = ['퓨리', 'привет']
/** In `toSorted()`'s UTF-16 order. */
const HEADER_TAGS = ['привет', '퓨리']

const chips = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.inline-hash-tag')].map(
      (el) => el.getAttribute('data-hash-tag') ?? ''
    )
  )

async function headerTags(page: Page, title: string): Promise<string[]> {
  const note = await getNoteHandleByTitle(page, title)
  return ((await getNote(page, note.id))?.headerTags ?? []).toSorted()
}

test.describe('Inline tags in every script across two devices (#5716)', () => {
  test('a Korean tag syncs as a tag and survives a peer edit', async ({
    page,
    pageB,
    bootstrappedSyncPair: _bootstrappedSyncPair
  }) => {
    test.setTimeout(180_000)
    const title = `Script tags ${Date.now()}`
    await Promise.all([waitForSyncOnline(page), waitForSyncOnline(pageB)])
    await createNoteWithBody(page, title, 'Meeting')

    await page.locator(SELECTORS.noteEditor).first().click()
    await page.keyboard.press('End')
    // One insert per word: the editor chips the whole tag right before the cursor.
    for (const part of [' ', '#퓨리', ' ', '#привет', ' ']) await page.keyboard.insertText(part)

    await expect.poll(() => chips(page)).toEqual(CHIPS)
    await expect.poll(() => getNoteFileBodyByTitle(page, title)).toBe(BODY)
    await expect.poll(() => headerTags(page, title)).toEqual(HEADER_TAGS)

    await syncBothAndWait(page, pageB)
    await openNoteByTitle(pageB, title)
    await expect
      .poll(() => getNoteFileBodyByTitle(pageB, title), { timeout: SYNC_TIMEOUT })
      .toBe(BODY)
    await expect.poll(() => headerTags(pageB, title)).toEqual(HEADER_TAGS)
    await expect.poll(() => chips(pageB)).toEqual(CHIPS)

    await appendToNoteBody(pageB, 'reply from B')
    const replied = `${BODY}\n\nreply from B`
    await expect.poll(() => getNoteFileBodyByTitle(pageB, title)).toBe(replied)
    await syncBothAndWait(page, pageB)

    await expect
      .poll(() => getNoteFileBodyByTitle(page, title), { timeout: SYNC_TIMEOUT })
      .toBe(replied)
    await expect.poll(() => headerTags(page, title)).toEqual(HEADER_TAGS)
    await expect.poll(() => chips(page)).toEqual(CHIPS)
  })
})
