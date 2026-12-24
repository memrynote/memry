// Deleting rows from the folder view (#3517 E2E-FOLDER-VIEW-ROW-DELETE). The page's confirm
// (`pages/folder-view.tsx` handleDeleteConfirm, Electron `apps/desktop/src/renderer/src/pages/
// folder-view.tsx:761-803`) runs the delete guard, fades the rows out, drops them from the table,
// deletes the notes in parallel and, only when every delete succeeded, the tasks the user chose to
// delete with them. Two rows that hold task blocks are selected and deleted with "Also delete the
// tasks inside" ticked: the rows leave the table, the files leave the disk, the tasks leave Tasks,
// and a restart brings none of them back. A third note in the folder, with its own task, stays.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { openFolderView, tableRow } from '../../harness/folder-view'
import { createNote, vaultOpen, type NoteView } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { unique } from '../../harness/tags'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { createTaskInDb, listTasks } from '../tasks/task-specs'

interface SeededNote {
  note: NoteView
  taskIds: string[]
}

/** Every table row that shows `title`; empty once the row is gone. */
const rowsWith = (page: Page, title: string) => page.locator('tbody tr').filter({ hasText: title })

/** A note in `folder` whose body holds one task block per title, each a real task in Tasks. */
async function seedNoteWithTasks(
  page: Page,
  testVaultPath: string,
  folder: string,
  title: string,
  taskTitles: string[]
): Promise<SeededNote> {
  const taskIds: string[] = []
  for (const taskTitle of taskTitles) taskIds.push(await createTaskInDb(page, taskTitle))
  const content = taskTitles.map((taskTitle, i) => `- [ ] ${taskTitle} {task:${taskIds[i]}}`)
  const note = await createNote(page, { title, folder, content: content.join('\n') })
  // The carried-task scan reads these lines from the file, so they must be on disk as written.
  const text = readFileSync(join(testVaultPath, note.path), 'utf8')
  for (const id of taskIds) expect(text).toContain(`{task:${id}}`)
  return { note, taskIds }
}

const liveTaskIds = async (page: Page): Promise<string[]> =>
  (await listTasks(page)).map((task) => task.id)

test('deleting two selected rows with their tasks removes rows, files and tasks for good', async ({
  app,
  page,
  testVaultPath
}) => {
  test.slow()
  await vaultOpen(page)
  const id = unique()
  const folder = `RowDelete${id}`
  const first = await seedNoteWithTasks(page, testVaultPath, folder, `Row delete A ${id}`, [
    `Carried A1 ${id}`,
    `Carried A2 ${id}`
  ])
  const second = await seedNoteWithTasks(page, testVaultPath, folder, `Row delete B ${id}`, [
    `Carried B1 ${id}`
  ])
  const keeper = await seedNoteWithTasks(page, testVaultPath, folder, `Row keep C ${id}`, [
    `Kept C1 ${id}`
  ])
  const deleted = [first, second]
  const deletedTaskIds = new Set(deleted.flatMap((seeded) => seeded.taskIds))

  await openFolderView(page, folder)
  for (const { note } of [...deleted, keeper]) {
    await expect(tableRow(page, note.title)).toBeVisible({ timeout: 20_000 })
  }

  // The row box shows only on hover or during a selection; WKWebView sets no `:hover` for a
  // WebDriver pointer, so it is clicked through its transparency, as the select-all box is.
  for (const { note } of deleted) {
    const box = tableRow(page, note.title).getByRole('checkbox', { name: 'Select note' })
    await box.click({ force: true })
    await expect(box).toBeChecked()
  }

  await page
    .getByRole('toolbar', { name: 'Bulk actions' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click()
  const dialog = page.getByRole('alertdialog')
  // Exact: a substring match also takes the description, "Are you sure you want to delete 2 notes?".
  await expect(dialog.getByText('Delete 2 Notes', { exact: true })).toBeVisible()

  // Main counts the tasks the two notes carry; the keeper's task is not one of them. The box is
  // the dialog's only checkbox, named by the label wrapped around it, which the user clicks.
  const tasksLabel = dialog.getByText('Also delete the 3 tasks inside')
  await expect(tasksLabel).toBeVisible({ timeout: 10_000 })
  const tasksBox = dialog.getByRole('checkbox')
  await expect(tasksBox).not.toBeChecked()
  await tasksLabel.click()
  await expect(tasksBox).toBeChecked()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()

  const expectDeletedGone = async (): Promise<void> => {
    for (const { note } of deleted) {
      await expect(rowsWith(page, note.title)).toHaveCount(0, { timeout: 15_000 })
      await expect.poll(() => existsSync(join(testVaultPath, note.path))).toBe(false)
    }
    await expect
      .poll(async () => (await liveTaskIds(page)).filter((task) => deletedTaskIds.has(task)))
      .toEqual([])
    await expect(tableRow(page, keeper.note.title)).toBeVisible()
    expect(existsSync(join(testVaultPath, keeper.note.path))).toBe(true)
    expect(await liveTaskIds(page)).toContain(keeper.taskIds[0])
  }

  await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 15_000 })
  await expectDeletedGone()

  await restart(app)
  await vaultOpen(page)
  await openFolderView(page, folder)
  await expect(tableRow(page, keeper.note.title)).toBeVisible({ timeout: 20_000 })
  await expectDeletedGone()
})
