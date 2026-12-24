// Moving selected tasks to another project from the list view's bulk toolbar (#3517). The "Move
// to" dropdown calls `bulkMoveToProject` (`hooks/use-bulk-actions.ts:265`), which writes
// `tasks_bulk_move`; the core moves each task's subtasks with it (`domain/tasks/structure.rs`
// `move_in`). A wrong project id or a dropped row would hide tasks from the user, so the spec
// checks both projects in the UI and in the database, before and after a restart. Electron has no
// spec for it (`apps/desktop/src/renderer/src/hooks/use-bulk-actions.ts:36`).
import { navigateTo, showAllTasksScope } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { createTaskProject } from '../../harness/tasks'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, test, uniqueLabel } from './task-specs'

const MULTI_SELECT_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control'
const SUBTASKS_PER_MOVED_TASK = 2

interface StoredTask {
  id: string
  title: string
  projectId: string
  parentId: string | null
  dueDate: string | null
}

interface Seeded {
  id: string
  title: string
  dueDate: string
  subtaskIds: string[]
}

/** The local calendar date `days` from today, as `tasks_create` takes it. */
function localDate(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

async function createTask(page: Page, input: Record<string, unknown>): Promise<string> {
  const created = await invoke<{ success: boolean; task: { id: string } | null }>(
    page,
    'tasks_create',
    { input }
  )
  if (!created.success || !created.task) {
    throw new Error(`tasks_create failed: ${JSON.stringify(created)}`)
  }
  return created.task.id
}

async function seedTask(
  page: Page,
  projectId: string,
  label: string,
  days: number,
  subtasks: number
): Promise<Seeded> {
  const title = uniqueLabel(label)
  const dueDate = localDate(days)
  const id = await createTask(page, { projectId, title, dueDate })
  const subtaskIds: string[] = []
  for (let index = 1; index <= subtasks; index += 1) {
    subtaskIds.push(
      await createTask(page, { projectId, title: `${title} child ${index}`, parentId: id })
    )
  }
  return { id, title, dueDate, subtaskIds }
}

async function storedTasks(page: Page): Promise<Map<string, StoredTask>> {
  const { tasks } = await invoke<{ tasks: StoredTask[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return new Map(tasks.map((task) => [task.id, task]))
}

/** A top-level list row; `parent-task-row.tsx` appends `, N subtasks` while the task has some. */
const taskRow = (page: Page, task: Seeded): Locator =>
  page.locator(
    `[role="button"][aria-label="Task: ${task.title}${
      task.subtaskIds.length > 0 ? `, ${task.subtaskIds.length} subtasks` : ''
    }"]`
  )

/** Scopes the Tasks page to one project through the tab bar's project picker. */
async function showProject(page: Page, name: string): Promise<void> {
  const trigger = page.getByRole('combobox', { name: 'Select project' })
  await trigger.click()
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
  await expect(trigger).toContainText(name)
}

async function openTasksList(page: Page): Promise<void> {
  await navigateTo(page, 'tasks')
  await page.getByRole('combobox', { name: 'Task views' }).waitFor({ state: 'visible' })
  await showAllTasksScope(page)
  await page.getByRole('radio', { name: 'List view' }).click()
}

test.describe('Tasks bulk move', () => {
  test('moves two selected tasks with their subtasks to another project, across a restart', async ({
    app,
    page
  }) => {
    const stamp = Date.now()
    const nameA = `E2E Bulk Move Source ${stamp}`
    const nameB = `E2E Bulk Move Target ${stamp}`
    const projectA = await createTaskProject(page, nameA)
    const projectB = await createTaskProject(page, nameB)

    const first = await seedTask(page, projectA, 'Bulk Move First', 3, SUBTASKS_PER_MOVED_TASK)
    const second = await seedTask(page, projectA, 'Bulk Move Second', 9, SUBTASKS_PER_MOVED_TASK)
    const stays = await seedTask(page, projectA, 'Bulk Move Stays', 5, 0)
    const moved = [first, second]

    await openTasksList(page)
    await showProject(page, nameA)
    for (const task of [first, second, stays]) await expect(taskRow(page, task)).toBeVisible()

    for (const task of moved) {
      await taskRow(page, task).click({ modifiers: [MULTI_SELECT_MODIFIER] })
    }
    const toolbar = page.getByRole('toolbar', { name: 'Bulk actions' })
    await expect(toolbar).toBeVisible()
    await expect(toolbar).toContainText('2')

    await toolbar.getByRole('button', { name: /^Move to/ }).click()
    await page.getByRole('menuitem', { name: nameB, exact: true }).click()
    await expect(toolbar).toHaveCount(0)

    const expectStored = async (): Promise<void> => {
      await expect
        .poll(async () => {
          const stored = await storedTasks(page)
          return [first, second, stays].map((task) => stored.get(task.id)?.projectId)
        })
        .toEqual([projectB, projectB, projectA])
      const stored = await storedTasks(page)
      for (const task of moved) {
        expect(stored.get(task.id)).toMatchObject({
          title: task.title,
          dueDate: task.dueDate,
          parentId: null
        })
        for (const subtaskId of task.subtaskIds) {
          expect(stored.get(subtaskId)).toMatchObject({ parentId: task.id, projectId: projectB })
        }
      }
      expect(stored.get(stays.id)).toMatchObject({ title: stays.title, dueDate: stays.dueDate })
    }

    const expectShown = async (): Promise<void> => {
      await showProject(page, nameA)
      await expect(taskRow(page, stays)).toBeVisible()
      for (const task of moved) await expect(taskRow(page, task)).toHaveCount(0)
      await showProject(page, nameB)
      for (const task of moved) await expect(taskRow(page, task)).toBeVisible()
      await expect(taskRow(page, stays)).toHaveCount(0)
    }

    await expectStored()
    await expectShown()

    await restart(app)
    await ready(page)
    await expectStored()
    await openTasksList(page)
    await expectShown()
  })
})
