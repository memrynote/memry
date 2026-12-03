// The note's outline (`components/shared/outline-info-panel.tsx`), which note-header.e2e.ts only
// hovers for its word count. Electron has no spec for it; the panel is the same
// (apps/desktop/src/renderer/src/components/shared/outline-info-panel.tsx:161). The collapsed
// rail draws a line per heading, its width by level (24, 16 and 10 px for H1, H2 and H3+); the
// hover popup lists the heading texts in document order. A click on a heading scrolls the
// editor to that block (`navigateFromOutline`, `lib/scroll-to-heading.ts`) and writes nothing
// to the file. A heading typed into the note joins the list, and a note with no headings lists
// none. Counts and order are asserted, not pixel positions.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { typeInEditor } from '../../harness/editor'
import {
  createNote,
  NOTE_EDITOR,
  NOTE_TITLE,
  openFromSidebar,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { vaultBody } from '../../harness/table'
import { test, expect } from '../../harness/test'
import { sleep } from '../../harness/wait'

const TIMEOUT = { timeout: 30_000 }
const INDICATOR = '.outline-indicator'
const RAIL_LINES = `${INDICATOR} .outline-line`
const OUTLINE_ROWS = `${INDICATOR} nav[aria-label="Document outline"] button`

/** Enough paragraphs under each heading that the next one starts below the window. */
const filler = (section: string): string =>
  Array.from({ length: 40 }, (_, index) => `Filler ${index + 1} of the ${section} section.`).join(
    '\n\n'
  )

const LONG_BODY = [
  '# Alpha heading',
  filler('alpha'),
  '## Beta heading',
  filler('beta'),
  '### Gamma heading',
  filler('gamma')
].join('\n\n')

const railWidths = (page: Page): Promise<string[]> =>
  page.evaluate(
    (selector: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector)).map((line) => line.style.width),
    RAIL_LINES
  )

const outlineRows = (page: Page): Promise<string[]> => page.locator(OUTLINE_ROWS).allTextContents()

/** Whether the editor's heading with `text` lies wholly inside the window. */
const headingInView = (page: Page, text: string): Promise<boolean> =>
  page.evaluate(
    ([editorSelector, wanted]: [string, string]) => {
      const heading = Array.from(
        document.querySelectorAll(
          `${editorSelector} h1, ${editorSelector} h2, ${editorSelector} h3`
        )
      ).find((element) => element.textContent?.trim() === wanted)
      if (!heading) return false
      const rect = heading.getBoundingClientRect()
      return rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight
    },
    [NOTE_EDITOR, text]
  )

/** The file's bytes once two reads a second apart agree. */
async function settledBytes(absPath: string): Promise<string> {
  let last = readFileSync(absPath, 'utf8')
  await expect
    .poll(
      () => {
        const next = readFileSync(absPath, 'utf8')
        const settled = next === last
        last = next
        return settled
      },
      { timeout: 20_000, intervals: [1000] }
    )
    .toBe(true)
  return last
}

/** Puts the caret in an empty block at the end of the document, focused. */
async function caretOnNewLastBlock(page: Page): Promise<void> {
  const lastIsEmpty = await page.evaluate(() => {
    const editor = (
      window as unknown as {
        __memryActiveEditor?: {
          document: Array<{ id: string; content?: unknown }>
          setTextCursorPosition(id: string, where: 'end'): void
          focus(): void
        }
      }
    ).__memryActiveEditor
    if (!editor) throw new Error('window.__memryActiveEditor not exposed')
    const last = editor.document[editor.document.length - 1]
    editor.focus()
    editor.setTextCursorPosition(last.id, 'end')
    return Array.isArray(last.content) && last.content.length === 0
  })
  if (!lastIsEmpty) await page.keyboard.press('Enter')
}

test('the outline lists the headings in order, jumps to one, and takes a typed heading', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const note = await createNote(page, {
    title: `Outline ${Date.now()}`,
    content: LONG_BODY,
    folder: 'notes'
  })
  await openFromSidebar(page, note)
  await page.locator(NOTE_EDITOR).first().waitFor({ state: 'visible', timeout: 15_000 })

  // One rail line per heading, narrower with each level.
  await expect.poll(() => railWidths(page), TIMEOUT).toEqual(['24px', '16px', '10px'])

  await page.locator(INDICATOR).hover()
  await expect
    .poll(() => outlineRows(page), TIMEOUT)
    .toEqual(['Alpha heading', 'Beta heading', 'Gamma heading'])

  const absPath = join(testVaultPath, note.path)
  const before = await settledBytes(absPath)
  expect(await headingInView(page, 'Gamma heading')).toBe(false)

  await page.locator(OUTLINE_ROWS).nth(2).click()
  await expect.poll(() => headingInView(page, 'Gamma heading'), TIMEOUT).toBe(true)
  // Navigating is not an edit: the file keeps its bytes.
  await sleep(3000)
  expect(readFileSync(absPath, 'utf8')).toBe(before)

  await caretOnNewLastBlock(page)
  await typeInEditor(page, '## Delta heading')
  await expect
    .poll(() => vaultBody(testVaultPath, note.path), TIMEOUT)
    .toContain('## Delta heading')

  // Leave the panel so it folds back to the rail, then open it again on the new list.
  await page.locator(NOTE_TITLE).first().hover()
  await expect.poll(() => railWidths(page), TIMEOUT).toEqual(['24px', '16px', '10px', '16px'])
  await page.locator(INDICATOR).hover()
  await expect
    .poll(() => outlineRows(page), TIMEOUT)
    .toEqual(['Alpha heading', 'Beta heading', 'Gamma heading', 'Delta heading'])
})

test('a note with no headings shows no outline list', async ({ page }) => {
  await vaultOpen(page)
  const note = await createNote(page, {
    title: `No Outline ${Date.now()}`,
    content: 'Only a paragraph here.\n\nAnd a second one.',
    folder: 'notes'
  })
  await openFromSidebar(page, note)
  await expect(page.locator(NOTE_EDITOR).first()).toContainText('And a second one.', TIMEOUT)

  await page.locator(INDICATOR).hover()
  // The popup opens on the note's counts alone.
  await expect(page.locator(INDICATOR)).toContainText('words')
  await expect(page.locator(RAIL_LINES)).toHaveCount(0)
  await expect(page.locator(`${INDICATOR} nav`)).toHaveCount(0)
})
