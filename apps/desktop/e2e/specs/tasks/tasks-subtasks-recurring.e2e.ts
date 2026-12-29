// Subtasks on the Tasks page, ported case for case from Electron's `tasks.e2e.ts` (Step 21, #3538;
// T542). Electron's cases clicked selectors the app does not render and asserted
// `expect(true).toBe(true)`; each case here drives the control the app has and checks the stored
// task as `tasks_list` returns it. A subtask is added from the parent's detail drawer
// (`task-subissues-section.tsx`), the parent row carries the subtask count in its label and the
// `completed/total` progress indicator (`parent-task-row.tsx`), and a subtask row is labelled
// `Subtask: <title>` (`sortable-subtask-row.tsx`). The recurring cases (T543) are in their own spec.
import { createTask } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { createTaskInDb, setTaskParent, testOnTasksView as test, uniqueLabel } from './task-specs'

const DRAWER = 'aside[aria-label="Task details"][data-state="open"]'

interface StoredTask {
  id: string
  parentId: string | null
  title: string
  completedAt: string | null
  position: number
}

/** A top-level row; `parent-task-row.tsx` appends `, N subtasks` while the task has some. */
const taskRow = (page: Page, title: string, subtasks = 0, completed = false): Locator =>
  page.locator(
    `[role="button"][aria-label="Task: ${title}${completed ? ', completed' : ''}${subtasks > 0 ? `, ${subtasks} subtasks` : ''}"]`
  )

/** A nested row of an expanded parent (`sortable-subtask-row.tsx`). */
const subtaskRow = (page: Page, title: string, completed = false): Locator =>
  page.locator(
    `[data-testid="subtask-row"][aria-label="Subtask: ${title}${completed ? ', completed' : ''}"]`
  )

async function storedTasks(page: Page): Promise<StoredTask[]> {
  const { tasks } = await invoke<{ tasks: StoredTask[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return tasks
}

/** Whether each task id is stored and completed; `null` for a task that is gone. */
async function completion(page: Page, ids: string[]): Promise<(boolean | null)[]> {
  const tasks = await storedTasks(page)
  return ids.map((id) => {
    const task = tasks.find((candidate) => candidate.id === id)
    return task ? task.completedAt !== null : null
  })
}

/** A parent in the Inbox with the given subtasks, written over `tasks_*` as Electron's seeds are. */
async function seedParent(
  page: Page,
  label: string,
  subtaskLabels: string[]
): Promise<{ parent: { id: string; title: string }; subtasks: { id: string; title: string }[] }> {
  const parentTitle = uniqueLabel(label)
  const parentId = await createTaskInDb(page, parentTitle)
  const subtasks: { id: string; title: string }[] = []
  for (const subtaskLabel of subtaskLabels) {
    const title = uniqueLabel(subtaskLabel)
    const id = await createTaskInDb(page, title)
    await setTaskParent(page, id, parentId)
    subtasks.push({ id, title })
  }
  await expect(taskRow(page, parentTitle, subtasks.length)).toBeVisible()
  return { parent: { id: parentId, title: parentTitle }, subtasks }
}

/** Opens a parent's subtask list through its chevron (`expand-chevron.tsx`); lists start collapsed. */
async function expandSubtasks(row: Locator): Promise<void> {
  await row.getByRole('button', { name: 'Expand subtasks', exact: true }).click()
  await expect(row.getByRole('button', { name: 'Collapse subtasks', exact: true })).toBeVisible()
}

test.describe('Tasks Management', () => {
  test.describe('Subtask Management', () => {
    test('T542: should create a subtask under parent task', async ({ page }) => {
      const parentTitle = uniqueLabel('Parent Task')
      const subtaskTitle = uniqueLabel('Subtask 1')
      await createTask(page, parentTitle)
      await expect(taskRow(page, parentTitle)).toBeVisible()
      await taskRow(page, parentTitle).click()

      const drawer = page.locator(DRAWER)
      await expect(drawer.getByRole('textbox', { name: 'Task name' })).toHaveValue(parentTitle)
      await drawer.getByRole('button', { name: 'Add sub-issue', exact: true }).click()
      const input = drawer.getByRole('textbox', { name: 'Add sub-issue…' })
      await input.fill(subtaskTitle)
      await input.press('Enter')

      const parent = (await storedTasks(page)).find((task) => task.title === parentTitle)
      if (!parent) throw new Error(`tasks_list has no task "${parentTitle}"`)
      await expect
        .poll(async () =>
          (await storedTasks(page))
            .filter((task) => task.title === subtaskTitle)
            .map((task) => task.parentId)
        )
        .toEqual([parent.id])
      await expect(
        drawer.locator('[data-testid="drawer-subtask-row"]').filter({ hasText: subtaskTitle })
      ).toBeVisible()
      await expect(taskRow(page, parentTitle, 1)).toHaveCount(1)
    })

    test('dragging a sub-issue above its sibling persists the drawer order', async ({ page }) => {
      const { parent } = await seedParent(page, 'Reorder Parent', ['Draft', 'Review', 'Publish'])
      await taskRow(page, parent.title, 3).click()
      const rows = page.locator(DRAWER).locator('[data-testid="drawer-subtask-row"]')
      await expect(rows).toHaveCount(3)
      const [first, second, last] = await rows.allTextContents()
      await rows
        .last()
        .getByRole('button', { name: /Drag to reorder/ })
        .scrollIntoViewIfNeeded()

      // WebKit's WebDriver mouse actions don't emit the pointer events the sensor needs.
      const dragLastToFirst = (outside: boolean): Promise<void> =>
        page.evaluate(async (dropOutside: boolean) => {
          const elements = document.querySelectorAll('[data-testid="drawer-subtask-row"]')
          const handle = elements[2].querySelector('button[aria-label^="Drag to reorder"]')
          if (!handle) throw new Error('Missing reorder handle')
          const start = handle.getBoundingClientRect()
          const end = elements[0].getBoundingClientRect()
          const send = (type: string, clientY: number): void => {
            handle.dispatchEvent(
              new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                pointerId: 1,
                isPrimary: true,
                pointerType: 'mouse',
                buttons: type === 'pointerup' ? 0 : 1,
                clientX:
                  dropOutside && type !== 'pointerdown' ? end.left - 40 : start.x + start.width / 2,
                clientY
              })
            )
          }
          const frame = (): Promise<void> =>
            new Promise((resolve) => requestAnimationFrame(() => resolve()))
          send('pointerdown', start.y + start.height / 2)
          send('pointermove', start.y + start.height / 2 - 10)
          await frame()
          await frame()
          send('pointermove', end.y + end.height / 2)
          await frame()
          await frame()
          send('pointerup', end.y + end.height / 2)
        }, outside)

      const storedOrder = async (): Promise<[string, number][]> =>
        (await storedTasks(page))
          .filter((task) => task.parentId === parent.id)
          .toSorted((a, b) => a.position - b.position)
          .map((task) => [task.title, task.position])
      const before = await storedOrder()
      await dragLastToFirst(true)
      expect(await storedOrder()).toEqual(before)

      await dragLastToFirst(false)
      const expected = [last, first, second]
      await expect.poll(storedOrder).toEqual(expected.map((title, index) => [title, index]))
      await expect.poll(() => rows.allTextContents()).toEqual(expected)
    })

    test('T542: should display subtask progress indicator', async ({ page }) => {
      const { parent, subtasks } = await seedParent(page, 'Progress Parent', ['Progress Sub'])
      const [subtask] = subtasks
      await expect(taskRow(page, parent.title, 1)).toContainText('0/1')

      await expandSubtasks(taskRow(page, parent.title, 1))
      await subtaskRow(page, subtask.title)
        .getByRole('button', { name: 'Mark complete', exact: true })
        .click()

      // Completing the last open subtask completes the parent a second later: Electron's
      // `autoCompleteParent` setting defaults to on (`use-task-settings.ts:32`,
      // `use-subtask-management.ts:585`). The parent then sits in the Done section with 1/1.
      await expect.poll(() => completion(page, [subtask.id, parent.id])).toEqual([true, true])
      await expect(taskRow(page, parent.title, 1)).toHaveCount(0)
      await page.getByRole('button', { name: /^Done, \d+ tasks, collapsed$/ }).click()
      await expect(taskRow(page, parent.title, 1, true)).toContainText('1/1')
    })

    test('T542: should complete subtask independently', async ({ page }) => {
      const { parent, subtasks } = await seedParent(page, 'Independent Parent', [
        'Independent Sub A',
        'Independent Sub B'
      ])
      const [first, second] = subtasks
      const parentRow = taskRow(page, parent.title, 2)
      await expandSubtasks(parentRow)

      await subtaskRow(page, first.title)
        .getByRole('button', { name: 'Mark complete', exact: true })
        .click()

      await expect(subtaskRow(page, first.title, true)).toBeVisible()
      await expect(parentRow).toContainText('1/2')
      await expect
        .poll(() => completion(page, [first.id, second.id, parent.id]))
        .toEqual([true, false, false])
      await expect(subtaskRow(page, second.title)).toBeVisible()
    })

    test('T542: should expand/collapse subtask list', async ({ page }) => {
      const { parent, subtasks } = await seedParent(page, 'Expand Parent', ['Expand Sub'])
      const [subtask] = subtasks
      const parentRow = taskRow(page, parent.title, 1)
      await expect(subtaskRow(page, subtask.title)).toHaveCount(0)

      await expandSubtasks(parentRow)
      await expect(subtaskRow(page, subtask.title)).toBeVisible()

      await parentRow.getByRole('button', { name: 'Collapse subtasks', exact: true }).click()
      await expect(
        parentRow.getByRole('button', { name: 'Expand subtasks', exact: true })
      ).toBeVisible()
      await expect(subtaskRow(page, subtask.title)).toHaveCount(0)
    })

    test('T542: should delete subtask', async ({ page }) => {
      const { parent, subtasks } = await seedParent(page, 'Delete Parent', ['Delete Sub'])
      const [subtask] = subtasks
      await expandSubtasks(taskRow(page, parent.title, 1))

      await subtaskRow(page, subtask.title).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()

      await expect(subtaskRow(page, subtask.title)).toHaveCount(0)
      await expect.poll(() => completion(page, [subtask.id, parent.id])).toEqual([null, false])
      await expect(taskRow(page, parent.title)).toBeVisible()
    })
  })
})
