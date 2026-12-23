// Deleting a project's custom status from the project editor keeps the tasks that were in it.
// Electron's `reconcileProjectStatuses` (electron-final:src/main/database/queries/projects.ts:533)
// deletes a status the editor dropped, and its tasks lose the status (`onDelete: 'set null'`,
// projects.ts:265). Here the tasks keep the deleted id: a peer can always deliver a task naming a
// status another device deleted, so readers adopt an unknown id instead (task_views.rs:13,
// `groupTasksByStatus`). The board has to do the same and show them under the project's first
// status, or they are still counted but nowhere to be seen.
import { navigateTo, showAllTasksScope } from '../../harness/app-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { createTask, createTaskProject } from '../../harness/tasks'
import { invoke } from '../../harness/vault-commands'
import { test, uniqueLabel } from './task-specs'

interface StatusRow {
  id: string
  name: string
}

interface ProjectTask {
  id: string
}

function projectStatuses(page: Page, projectId: string): Promise<StatusRow[]> {
  return invoke<StatusRow[]>(page, 'tasks_status_list', { projectId })
}

async function projectTasks(page: Page, projectId: string): Promise<ProjectTask[]> {
  const result = await invoke<{ tasks: ProjectTask[] }>(page, 'tasks_list', {
    input: { projectId, includeCompleted: true, includeArchived: true }
  })
  return result.tasks
}

/** The Tasks page scoped to one project, on the Kanban board. */
async function openProjectBoard(page: Page, projectName: string): Promise<void> {
  await navigateTo(page, 'tasks')
  await showAllTasksScope(page)
  await page.getByRole('combobox', { name: 'Select project' }).click()
  await page.getByRole('option', { name: projectName }).click()
  await page.getByRole('radio', { name: 'Kanban view' }).click()
  await expect(page.getByLabel('Kanban board')).toBeVisible()
}

test.describe('Task status delete', () => {
  test('keeps the tasks of a deleted status under the first status, across a reload', async ({
    page
  }) => {
    const projectName = uniqueLabel('Status Project')
    const statusName = uniqueLabel('Review')
    const titles = [uniqueLabel('Status Task A'), uniqueLabel('Status Task B')]

    const projectId = await createTaskProject(page, projectName)
    const created = await invoke<{ success: boolean; error?: string | null; status?: StatusRow }>(
      page,
      'tasks_status_create',
      { input: { projectId, name: statusName, color: '#8b5cf6' } }
    )
    if (!created.success || !created.status) throw new Error(created.error ?? 'status failed')
    const deletedId = created.status.id

    const taskIds: string[] = []
    for (const title of titles) {
      const id = await createTask(page, projectId, title)
      const moved = await invoke<{ success: boolean; error?: string | null }>(
        page,
        'tasks_update',
        { input: { id, statusId: deletedId } }
      )
      if (!moved.success) throw new Error(moved.error ?? 'status move failed')
      taskIds.push(id)
    }

    await openProjectBoard(page, projectName)
    await expect(page.getByLabel(`${statusName} column, 2 tasks`)).toBeVisible()

    // Delete the status the way a user does: the project's editor, then Save.
    await page.getByRole('combobox', { name: 'Select project' }).click()
    await page.getByRole('button', { name: `Edit ${projectName}` }).click()
    const editor = page.getByRole('dialog')
    await expect(editor).toBeVisible()
    await editor
      .locator(
        `div[draggable="true"]:has(input[value="${statusName}"]) button[aria-label="Delete status"]`
      )
      .click()
    await expect(editor.locator(`input[value="${statusName}"]`)).toHaveCount(0)
    await editor.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editor).toHaveCount(0)

    const assertKept = async (): Promise<void> => {
      await expect
        .poll(async () => (await projectStatuses(page, projectId)).map((status) => status.name))
        .not.toContain(statusName)
      await expect
        .poll(async () =>
          (await projectTasks(page, projectId))
            .map((task) => task.id)
            .filter((id) => taskIds.includes(id))
            .toSorted()
        )
        .toEqual(taskIds.toSorted())

      await expect(page.getByLabel(new RegExp(`^${statusName} column`))).toHaveCount(0)
      await expect(page.getByLabel('Backlog column, 2 tasks')).toBeVisible()
      for (const title of titles) {
        await expect(page.getByRole('button', { name: title })).toBeVisible()
      }
    }

    await assertKept()

    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await openProjectBoard(page, projectName)
    await assertKept()
  })
})
