// Deleting a note that carries task blocks, from the note page's "More actions" menu. The delete
// dialog asks "Also delete the task inside" (Electron `pages/note.tsx:1237-1252`, the same
// `useNoteTasksChoice` here): left unticked the tasks stay in Tasks, ticked they go once the note
// is gone. These are the real versions of Electron's T537 stubs (`tests/e2e/notes.e2e.ts:286`,
// `:342`): delete with the confirm, and the file leaves the disk.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import {
  type NoteView,
  chooseFromNoteMenu,
  createNote,
  getNote,
  listedIds,
  openFromSidebar,
  vaultOpen
} from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { createTaskInDb, listTasks, noteFile } from '../tasks/task-specs'

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

interface Carrier {
  note: NoteView
  taskIds: string[]
}

/** A note in `notes/` whose body holds a `- [ ] Title {task:<id>}` line for each new task. */
async function seedCarrier(
  page: Page,
  vaultPath: string,
  title: string,
  taskTitles: string[]
): Promise<Carrier> {
  await vaultOpen(page)
  const taskIds: string[] = []
  for (const taskTitle of taskTitles) taskIds.push(await createTaskInDb(page, taskTitle))
  const content = taskTitles.map((taskTitle, i) => `- [ ] ${taskTitle} {task:${taskIds[i]}}`)
  const note = await createNote(page, {
    title,
    content: `${content.join('\n')}\n`,
    folder: 'notes'
  })
  // The carried-task check reads the note's file: each line is on disk before the delete.
  for (const id of taskIds) {
    await expect.poll(() => noteFile(vaultPath, note.path)).toContain(`{task:${id}}`)
  }
  return { note, taskIds }
}

/** Opens the note's delete dialog from its menu, once the carried-task check offers the box. */
async function openDeleteDialog(page: Page, note: NoteView, label: string): Promise<Locator> {
  await openFromSidebar(page, note)
  await chooseFromNoteMenu(page, 'Delete note')
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText(label, { exact: true })).toBeVisible()
  return dialog
}

async function expectNoteGone(page: Page, vaultPath: string, note: NoteView): Promise<void> {
  await expect.poll(async () => (await listedIds(page)).includes(note.id)).toBe(false)
  expect(await getNote(page, note.id)).toBeNull()
  expect(existsSync(join(vaultPath, note.path))).toBe(false)
}

/** Which of `ids` Tasks still lists. */
async function listedOf(page: Page, ids: string[]): Promise<string[]> {
  const listed = new Set((await listTasks(page)).map((task) => task.id))
  return ids.filter((id) => listed.has(id))
}

test('a delete with the box unticked keeps the note tasks, through a restart', async ({
  app,
  page,
  testVaultPath
}) => {
  const { note, taskIds } = await seedCarrier(page, testVaultPath, `Keep Tasks ${stamp()}`, [
    `Kept first ${stamp()}`,
    `Kept second ${stamp()}`
  ])

  const dialog = await openDeleteDialog(page, note, 'Also delete the 2 tasks inside')
  // Each opening starts unticked.
  await expect(dialog.getByRole('checkbox')).toHaveAttribute('aria-checked', 'false')
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()

  await expectNoteGone(page, testVaultPath, note)
  expect(await listedOf(page, taskIds)).toEqual(taskIds)

  await restart(app)
  await vaultOpen(page)
  expect(await listedOf(page, taskIds)).toEqual(taskIds)
  expect(existsSync(join(testVaultPath, note.path))).toBe(false)
})

test('a delete with the box ticked takes the note task with the file', async ({
  page,
  testVaultPath
}) => {
  const { note, taskIds } = await seedCarrier(page, testVaultPath, `Drop Task ${stamp()}`, [
    `Dropped ${stamp()}`
  ])

  const dialog = await openDeleteDialog(page, note, 'Also delete the task inside')
  const box = dialog.getByRole('checkbox')
  await box.click()
  await expect(box).toHaveAttribute('aria-checked', 'true')
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()

  await expectNoteGone(page, testVaultPath, note)
  await expect.poll(() => listedOf(page, taskIds)).toEqual([])
})
