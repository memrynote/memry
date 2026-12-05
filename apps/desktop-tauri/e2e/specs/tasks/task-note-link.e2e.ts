// T559 in the running app: a task's drawer links a note through Related, the task row shows the
// link, the link survives a restart, each side opens the other, and Remove unlinks it. Electron's
// "Task Note Linking" cases (apps/desktop/tests/e2e/integration.e2e.ts:174-286) probed test ids
// the app never had and asserted `true`; this drives the drawer Electron ships
// (apps/desktop/src/renderer/src/components/tasks/task-detail-drawer.tsx:597) and the note's
// Linked Tasks section (apps/desktop/src/renderer/src/pages/note.tsx:2196).
import { SELECTORS, navigateTo, showAllTasksScope } from '../../harness/app-helpers'
import { NOTE_TITLE, createNote } from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { createTask, createTaskProject } from '../../harness/tasks'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, test } from './task-specs'

const DRAWER = 'aside[aria-label="Task details"][data-state="open"]'

interface Found {
  groups: { results: { id: string }[] }[]
}

const linkedNoteIds = async (page: Page, id: string): Promise<string[] | null> =>
  (await invoke<{ linkedNoteIds: string[] } | null>(page, 'tasks_get', { id }))?.linkedNoteIds ??
  null

const taskRow = (page: Page, title: string): Locator =>
  page.locator(SELECTORS.taskItem).filter({ hasText: title }).first()

/**
 * Opens the task's drawer from its row on the Tasks page, as a user does. The open task is tab
 * view state (`openTaskId` in pages/tasks.tsx), so a restart brings the drawer back on it, and a
 * click on the open task's row closes it. Once the row is on screen the task list has loaded, so
 * a restored drawer has rendered by then.
 */
async function openTaskDrawer(page: Page, title: string): Promise<Locator> {
  await navigateTo(page, 'tasks')
  await showAllTasksScope(page)
  const row = taskRow(page, title)
  await expect(row).toBeVisible()
  const drawer = page.locator(DRAWER)
  const name = drawer.getByRole('textbox', { name: 'Task name' })
  if ((await name.count()) === 0 || (await name.inputValue()) !== title) await row.click()
  await expect(name).toHaveValue(title)
  return drawer
}

test.describe('Task Note Linking', () => {
  test('T559: links a note from the drawer, keeps it over a restart, and unlinks it', async ({
    app,
    page
  }) => {
    const stamp = Date.now()
    const note = await createNote(page, {
      title: `Task Link Target ${stamp}`,
      content: 'This note will be linked to a task.'
    })
    const taskTitle = `Task to link ${stamp}`
    const taskId = await createTask(
      page,
      await createTaskProject(page, `Link Project ${stamp}`),
      taskTitle
    )
    // The picker queries the index once per typed query and does not retry, so the note must be
    // indexed before the title is typed.
    await expect
      .poll(
        async () =>
          (
            await invoke<Found>(page, 'search_query', {
              input: { text: note.title, types: ['note'], limit: 10 }
            })
          ).groups.flatMap((group) => group.results.map((result) => result.id)),
        { timeout: 20_000 }
      )
      .toContain(note.id)

    // Link: Related -> Add related item -> Search related… -> the note.
    let drawer = await openTaskDrawer(page, taskTitle)
    await drawer.getByRole('button', { name: 'Add related item' }).click()
    await drawer.getByRole('textbox', { name: 'Search related…' }).fill(note.title)
    await drawer.getByRole('button', { name: note.title, exact: true }).click()
    await expect.poll(() => linkedNoteIds(page, taskId), { timeout: 10_000 }).toEqual([note.id])
    await expect(drawer.getByRole('button', { name: note.title, exact: true })).toBeVisible({
      timeout: 10_000
    })
    await expect(
      taskRow(page, taskTitle).getByRole('button', { name: `Open ${note.title}`, exact: true })
    ).toBeVisible({ timeout: 10_000 })

    // The link is stored, not held by the renderer.
    await restart(app)
    await ready(page)
    expect(await linkedNoteIds(page, taskId)).toEqual([note.id])

    // From the drawer, the related note opens in its tab.
    drawer = await openTaskDrawer(page, taskTitle)
    await expect(
      taskRow(page, taskTitle).getByRole('button', { name: `Open ${note.title}`, exact: true })
    ).toBeVisible({ timeout: 10_000 })
    const relatedNote = drawer.getByRole('button', { name: note.title, exact: true })
    await expect(relatedNote).toBeVisible({ timeout: 10_000 })
    await relatedNote.click()
    await expect(page.locator(NOTE_TITLE).first()).toHaveValue(note.title)

    // The note lists the task under Linked Tasks, and the task opens from there.
    await expect(page.getByRole('button', { name: /^Linked Tasks\s*\(1\)$/ })).toBeVisible({
      timeout: 10_000
    })
    await page
      .locator('#linked-tasks-list')
      .getByRole('button', { name: taskTitle, exact: true })
      .click()
    drawer = page.locator(DRAWER)
    await expect(drawer.getByRole('textbox', { name: 'Task name' })).toHaveValue(taskTitle)

    // Remove unlinks it: the task keeps no note and the note's section goes.
    await drawer.getByRole('button', { name: `Remove related item ${note.title}` }).click()
    await expect.poll(() => linkedNoteIds(page, taskId), { timeout: 10_000 }).toEqual([])
    await expect(drawer.getByRole('button', { name: note.title, exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Linked Tasks/ })).toHaveCount(0, {
      timeout: 10_000
    })
  })
})
