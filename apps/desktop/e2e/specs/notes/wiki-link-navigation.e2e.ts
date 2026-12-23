// A `[[Target|alias]]` link in the running app, from Electron's T535 wiki-link cases
// (`apps/desktop/tests/e2e/notes.e2e.ts:212-242`), which typed the link and asserted nothing.
// The chip reads the alias and opens the note the link names, and opening and saving the note
// leaves the alias in the file: the alias lives only in the markdown, so a write-back that drops
// it loses the name for good. A plain `[[Target]]` chip's click is owned by
// `editor/wiki-link-open-promotion.e2e.ts`.
//
// Notes are seeded through `notes_create`: typing `[[` is not reliable in WKWebView, and the
// other wiki specs seed the same way.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { getCrdtDocBodyById } from '../../harness/note-sync-helpers'
import {
  createNote,
  NOTE_EDITOR,
  NOTE_TITLE,
  openFromSidebar,
  vaultOpen
} from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { indexedBaseline, passOverDocument, writebackDebug } from '../../harness/seeded-note'
import { ACTIVE_TAB } from '../../harness/tags'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const ALIAS = 'the reading list'

/** A target note, and a source naming it twice: by its title and by an alias, inside a sentence. */
async function seedAliasedLink(page: Page) {
  const target = await createNote(page, { title: `Reading ${stamp()}`, content: 'A target.\n' })
  const source = await createNote(page, {
    title: `Alias Source ${stamp()}`,
    content: `Plainly [[${target.title}]], or by another name [[${target.title}|${ALIAS}]] here.\n`
  })
  return { target, source }
}

const chip = (page: Page, target: string, alias: string) =>
  page.locator(`[data-wiki-link][data-target="${target}"][data-alias="${alias}"]`)

/**
 * Clicks a chip on its first line. A long chip wraps onto a second line on Windows, and the
 * centre of its box then falls between the two lines, on the paragraph.
 */
async function clickChip(page: Page, target: string, alias: string): Promise<void> {
  const point = await chip(page, target, alias).evaluate((element: HTMLElement) => {
    const line = element.getClientRects()[0]
    return { x: line.x + line.width / 2, y: line.y + line.height / 2 }
  })
  await page.mouse.click(point.x, point.y)
}

test('an aliased link reads as its alias and opens the note it names in a tab', async ({
  page
}) => {
  await vaultOpen(page)
  const { target, source } = await seedAliasedLink(page)
  await openFromSidebar(page, source)

  await expect(chip(page, target.title, '')).toHaveText(target.title)
  await expect(chip(page, target.title, ALIAS)).toHaveText(ALIAS)
  // Neither link is left as markdown: no `[[` and no `|` between a target and its alias.
  const text = (await page.locator(NOTE_EDITOR).first().innerText()).replace(/\u00a0/g, ' ')
  expect(text).toContain(`or by another name ${ALIAS} here.`)
  expect({ brackets: text.includes('[['), pipe: text.includes('|') }).toEqual({
    brackets: false,
    pipe: false
  })

  await clickChip(page, target.title, ALIAS)

  await expect(page.locator(NOTE_TITLE).first()).toHaveValue(target.title, { timeout: 15_000 })
  await expect(page.locator(ACTIVE_TAB).first()).toContainText(target.title)
  // The alias named the link; it never became a note of its own.
  expect(await invoke<unknown>(page, 'notes_resolve_by_title', { title: ALIAS })).toBeNull()
})

test('the file keeps the aliased link byte for byte after the open and a write-back', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const { target, source } = await seedAliasedLink(page)
  const absPath = join(testVaultPath, source.path)
  const baseline = await indexedBaseline(page, source.title, absPath)
  expect(baseline.bytes).toContain(`[[${target.title}|${ALIAS}]]`)

  await openFromSidebar(page, source)
  await expect(chip(page, target.title, ALIAS)).toHaveText(ALIAS)
  await expect.poll(() => getCrdtDocBodyById(app, source.id), { timeout: 30_000 }).not.toBeNull()

  // One write-back pass serializes the open document and compares it with the file, so the
  // check below cannot pass because nothing saved.
  await passOverDocument(app, source.id)

  expect(readFileSync(absPath, 'utf8')).toBe(baseline.bytes)
  expect((await writebackDebug(app, source.id))?.lastError ?? null).toBeNull()
})
