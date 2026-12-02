// The Backlinks panel of an open note, the cases Electron's `notes.e2e.ts` (T536, T537) left as
// `expect(true)`: the panel lists the notes that link here, drops one whose link is edited away
// (through `notes_update`, or by a write to its file from outside the app) or whose note is
// deleted, and a click on a card opens the linking note. The reference filter over the list is
// `reference-filter.e2e.ts`.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { SELECTORS } from '../../harness/app-helpers'
import { openNoteByTitle } from '../../harness/note-sync-helpers'
import { createNote, getNote, NOTE_TITLE, vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const suffix = (): string => Math.random().toString(36).slice(2, 8)
const backlinks = (page: Page) => page.locator('section[aria-label="Backlinks"]')
const card = (page: Page, title: string) =>
  backlinks(page).getByRole('link', { name: title, exact: true })

test('an edit or an outside write that removes the link drops the card', async ({
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const s = suffix()
  const target = `Backlink Target ${s}`
  const edited = `Edited Source ${s}`
  const outside = `Outside Source ${s}`
  await createNote(page, { title: target, content: 'Body.' })
  const editedNote = await createNote(page, { title: edited, content: `See [[${target}]].` })
  const outsideNote = await createNote(page, { title: outside, content: `Also [[${target}]].` })

  await openNoteByTitle(page, target)
  await expect(card(page, edited)).toBeVisible({ timeout: 15_000 })
  await expect(card(page, outside)).toBeVisible({ timeout: 15_000 })

  await invoke(page, 'notes_update', { input: { id: editedNote.id, content: 'No link now.' } })
  await expect(card(page, edited)).toHaveCount(0, { timeout: 15_000 })
  await expect(card(page, outside)).toBeVisible()

  const file = join(testVaultPath, outsideNote.path)
  const text = readFileSync(file, 'utf8')
  expect(text).toContain(`[[${target}]]`)
  writeFileSync(file, text.replace(`[[${target}]]`, 'nothing'))
  await expect(card(page, outside)).toHaveCount(0, { timeout: 15_000 })
  await expect(backlinks(page)).toHaveCount(0)
})

test('a click on a card opens the linking note', async ({ page }) => {
  await vaultOpen(page)
  const s = suffix()
  const target = `Click Target ${s}`
  const source = `Click Source ${s}`
  await createNote(page, { title: target, content: 'Body.' })
  await createNote(page, { title: source, content: `Go to [[${target}]].` })

  await openNoteByTitle(page, target)
  await card(page, source).click()

  await expect(page.locator(NOTE_TITLE).first()).toHaveValue(source, { timeout: 15_000 })
  await expect(page.locator(SELECTORS.activeTab)).toContainText(source)
})

test('deleting the linking note removes its card', async ({ page }) => {
  await vaultOpen(page)
  const s = suffix()
  const target = `Delete Target ${s}`
  const deleted = `Deleted Source ${s}`
  const kept = `Kept Source ${s}`
  await createNote(page, { title: target, content: 'Body.' })
  const deletedNote = await createNote(page, { title: deleted, content: `See [[${target}]].` })
  await createNote(page, { title: kept, content: `Also [[${target}]].` })

  await openNoteByTitle(page, target)
  await expect(card(page, deleted)).toBeVisible({ timeout: 15_000 })
  await expect(card(page, kept)).toBeVisible({ timeout: 15_000 })

  await invoke(page, 'notes_delete', { id: deletedNote.id })
  expect(await getNote(page, deletedNote.id)).toBeNull()
  await expect(card(page, deleted)).toHaveCount(0, { timeout: 15_000 })
  await expect(card(page, kept)).toBeVisible()
})
