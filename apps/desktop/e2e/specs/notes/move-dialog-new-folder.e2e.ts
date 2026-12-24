// The Move to folder dialog's create row: the search text names a folder that does not exist, and
// "Create" makes it (`notes_create_folder`, nested parents included) and then moves the note into
// it. Electron's dialog does the same (apps/desktop/src/renderer/src/components/folder-view/
// move-to-folder-dialog.tsx:246-298); note-menu-actions moves only into a folder that is there.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  NOTE_TITLE,
  type NoteView,
  chooseFromNoteMenu,
  createNote,
  getNote,
  openFromSidebar,
  treeRow,
  vaultOpen
} from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const BODY = 'First line of the body.\n\nSecond paragraph stays put.'

async function seedAndOpen(page: Page, title: string): Promise<NoteView> {
  await vaultOpen(page)
  const note = await createNote(page, { title, content: BODY, folder: 'notes' })
  await openFromSidebar(page, note)
  return note
}

async function openMoveDialog(page: Page) {
  await chooseFromNoteMenu(page, 'Move to folder…')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return { dialog, search: dialog.getByPlaceholder('Search folders...') }
}

const createRow = (dialog: Locator, name: string) =>
  dialog.getByRole('button', { name: `Create "${name}"`, exact: true })

test('Create in the move dialog makes the nested folder and moves the note into it', async ({
  page,
  testVaultPath
}) => {
  const title = `Into New Folder ${stamp()}`
  const note = await seedAndOpen(page, title)
  const fileName = note.path.split('/').pop()!
  const before = readFileSync(join(testVaultPath, note.path))
  // The breadcrumb leaves out the leading `notes` folder, so a note at the top of it has none
  // (note-breadcrumb.tsx renders nothing without a folder segment, as Electron's does).
  const crumbs = page.getByRole('navigation', { name: 'Note location' })
  await expect(crumbs).toHaveCount(0)

  const { dialog, search } = await openMoveDialog(page)
  await search.type('Area/Sub')
  await createRow(dialog, 'Area/Sub').click()
  await expect(dialog).toHaveCount(0)

  const moved = `Area/Sub/${fileName}`
  await expect.poll(async () => (await getNote(page, note.id))?.path).toBe(moved)
  // The folder and its parent are on disk, the file moved into it byte for byte.
  expect(existsSync(join(testVaultPath, 'Area', 'Sub'))).toBe(true)
  expect(existsSync(join(testVaultPath, note.path))).toBe(false)
  expect(readFileSync(join(testVaultPath, moved)).equals(before)).toBe(true)

  // The open tab stays on the note, and its breadcrumb names the new folder.
  const tab = page.getByRole('tab', { name: title })
  await expect(tab).toHaveCount(1)
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator(NOTE_TITLE).first()).toHaveValue(title)
  await expect(crumbs).toContainText('Area')
  await expect(crumbs).toContainText('Sub')
  await expect(crumbs).toContainText(title)

  // The tree lists the new folder and its parent, and the note under them: openFromSidebar
  // waits for each folder row, opens it, and clicks the note's row.
  await openFromSidebar(page, { id: note.id, path: moved, title })
  await expect(treeRow(page, note.id)).toBeVisible()
})

test('typing an existing folder name offers that folder and makes no second one', async ({
  page,
  testVaultPath
}) => {
  // A note made in the folder makes the folder, and the folder list hears of it.
  await vaultOpen(page)
  await createNote(page, { title: 'Already archived', folder: 'Archive' })
  const note = await seedAndOpen(page, `Into Existing Folder ${stamp()}`)

  const { dialog, search } = await openMoveDialog(page)
  const archive = dialog.getByRole('button', { name: 'Archive', exact: true })
  // The exact name and a spelling that differs in case only both match the folder that is there.
  for (const typed of ['Archive', 'ARCHIVE']) {
    await search.fill('')
    await search.type(typed)
    await expect(search).toHaveValue(typed)
    await expect(archive).toBeVisible()
    await expect(createRow(dialog, typed)).toHaveCount(0)
  }
  await archive.click()
  await expect(dialog).toHaveCount(0)

  const moved = `Archive/${note.path.split('/').pop()}`
  await expect.poll(async () => (await getNote(page, note.id))?.path).toBe(moved)
  const folders = await invoke<{ path: string }[]>(page, 'notes_get_folders')
  expect(folders.filter((f) => f.path.toLowerCase() === 'archive').map((f) => f.path)).toEqual([
    'Archive'
  ])
  expect(readdirSync(testVaultPath).filter((name) => name.toLowerCase() === 'archive')).toEqual([
    'Archive'
  ])
})
