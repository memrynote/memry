// A note's Tags row in the running app (#3517 E2E-NOTE-TAGS-ROW). Electron's T533 "should create
// a note with tags" (apps/desktop/tests/e2e/notes.e2e.ts:79-94) never found the tag input and
// asserted `true`. Here a tag is created from the row's popup, a vault tag is picked from it,
// one is removed from its chip, and a name typed in another case lands on the existing tag. The
// file's `tags:`, `notes_get`, the sidebar's Tags section and a restart agree at each step.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'yaml'

import { openNoteByHandle } from '../../harness/note-sync-helpers'
import { getNote, openDetailsMenu } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expandTagsSection, listedTags, unique, vaultOpen } from '../../harness/tags'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface CreatedNote {
  id: string
  title: string
  path: string
}

function fileTags(vaultPath: string, note: CreatedNote): unknown {
  const text = readFileSync(join(vaultPath, note.path), 'utf8')
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  return (parse(block) as Record<string, unknown> | null)?.tags
}

const tagsRow = (page: Page) => page.getByRole('list', { name: 'Tags', exact: true }).first()
const rowChip = (page: Page, tag: string) =>
  tagsRow(page).getByRole('option', { name: tag, exact: true })
const popupInput = (page: Page) => page.getByPlaceholder('Type tag name...')

async function openTagPopup(page: Page): Promise<void> {
  // With tags present the row owns the add button; before that it lives in the details menu.
  const rowAdd = tagsRow(page).getByRole('button', { name: 'Add tag', exact: true })
  if (await rowAdd.isVisible()) {
    await rowAdd.click()
  } else {
    await openDetailsMenu(page)
    await page.getByRole('menuitem', { name: 'Add tag', exact: true }).click()
  }
  await expect(popupInput(page)).toBeVisible()
}

async function expectHeaderTags(
  page: Page,
  vaultPath: string,
  note: CreatedNote,
  tags: string[]
): Promise<void> {
  await expect.poll(() => fileTags(vaultPath, note), { timeout: 15_000 }).toEqual(tags)
  await expect.poll(async () => (await getNote(page, note.id))?.headerTags).toEqual(tags)
}

test('the tags row creates, picks, removes and folds a tag into the file', async ({
  app,
  page,
  testVaultPath
}) => {
  await vaultOpen(page)
  const id = unique()
  const created = `fresh${id}`
  const shared = `shared${id}`
  const other = await invoke<CreatedNote>(page, 'notes_create', {
    input: { title: `Tag owner ${id}`, content: 'Note body', tags: [shared] }
  })
  const note = await invoke<CreatedNote>(page, 'notes_create', {
    input: { title: `Tags row ${id}` }
  })
  await openNoteByHandle(page, { id: note.id, title: note.title })

  // A new name offers its create row, and Enter creates it.
  await openTagPopup(page)
  await popupInput(page).fill(created)
  await expect(page.getByRole('button', { name: `Create #${created}` })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(rowChip(page, created)).toBeVisible({ timeout: 10_000 })
  await expectHeaderTags(page, testVaultPath, note, [created])
  await expect
    .poll(async () => (await listedTags(page)).find((tag) => tag.name === created)?.count)
    .toBe(1)
  await expandTagsSection(page)
  await expect(page.locator(`button[title="${created} (1)"]`)).toBeVisible({ timeout: 10_000 })

  // A tag another note holds is offered under All Tags, and picking it adds it.
  await openTagPopup(page)
  const allTags = page.locator('[data-slot="picker-section"]').filter({ hasText: 'All Tags' })
  const offered = allTags.getByRole('option', { name: shared, exact: true })
  await expect(offered).toBeVisible()
  await offered.click()
  await expect(rowChip(page, shared)).toBeVisible({ timeout: 10_000 })
  await expectHeaderTags(page, testVaultPath, note, [created, shared])

  // Removing the chip takes the tag off this note only.
  await rowChip(page, shared).hover()
  await page.getByRole('button', { name: `Remove tag: ${shared}` }).click()
  await expect(rowChip(page, shared)).toHaveCount(0)
  await expectHeaderTags(page, testVaultPath, note, [created])
  expect(fileTags(testVaultPath, other)).toEqual([shared])
  expect((await getNote(page, other.id))?.headerTags).toEqual([shared])

  // The same name in another case is the existing tag, not a second one.
  await openTagPopup(page)
  await popupInput(page).fill(shared.toUpperCase())
  await expect(page.getByRole('button', { name: `Create #${shared.toUpperCase()}` })).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(rowChip(page, shared)).toBeVisible({ timeout: 10_000 })
  await expectHeaderTags(page, testVaultPath, note, [created, shared])
  const folded = (await listedTags(page)).filter(
    (tag) => tag.name.toLowerCase() === shared.toLowerCase()
  )
  expect(folded.map(({ name, count }) => ({ name, count }))).toEqual([{ name: shared, count: 2 }])

  await restart(app)
  await vaultOpen(page)
  await expectHeaderTags(page, testVaultPath, note, [created, shared])
  expect(fileTags(testVaultPath, other)).toEqual([shared])
  await openNoteByHandle(page, { id: note.id, title: note.title })
  await expect(rowChip(page, created)).toBeVisible({ timeout: 10_000 })
  await expect(rowChip(page, shared)).toBeVisible()
})
