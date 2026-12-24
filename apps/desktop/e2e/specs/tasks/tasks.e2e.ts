// Task completion, filtering and sorting, ported case for case from Electron's `tasks.e2e.ts`
// (Step 21, #3538; T540). Electron's cases clicked selectors the app does not render and asserted
// `expect(true).toBe(true)`; each case here drives the control the app has and checks the stored
// task as `tasks_list` returns it. A row's completion control is its status button (Electron's
// `task-row.tsx` renders `InlineStatusPopover`, no checkbox), and the Tasks page narrows by title
// through the advanced filter's Title rule (the page mounts no search box). The quick-add cases
// (T539) are in `tasks-quick-add.e2e.ts`, the drag and drop cases in `tasks-drag-drop.e2e.ts`, the
// subtask and recurring cases in `tasks-subtasks-recurring.e2e.ts`.
import { createTask } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { createTaskInDb, testOnTasksView as test, uniqueLabel } from './task-specs'

interface StoredTask {
  id: string
  projectId: string
  title: string
  statusId: string | null
  completedAt: string | null
}

interface Status {
  id: string
  name: string
  isDefault: boolean
  isDone: boolean
}

/** A row in the open list; `task-row.tsx` labels it `Task: <title>`. */
const openRow = (page: Page, title: string): Locator =>
  page.locator(`[role="button"][aria-label="Task: ${title}"]`)

/** A row of a completed task, which the Done section lists. */
const doneRow = (page: Page, title: string): Locator =>
  page.locator(`[role="button"][aria-label="Task: ${title}, completed"]`)

async function storedTask(page: Page, title: string): Promise<StoredTask> {
  const { tasks } = await invoke<{ tasks: StoredTask[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  const task = tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`tasks_list has no task "${title}"`)
  return task
}

const storedState = async (
  page: Page,
  title: string
): Promise<{ statusId: string | null; completed: boolean }> => {
  const task = await storedTask(page, title)
  return { statusId: task.statusId, completed: task.completedAt !== null }
}

/** Adds a task through the quick-add bar, as Electron's case did, and reads its project's statuses. */
async function addTask(
  page: Page,
  label: string
): Promise<{ title: string; open: Status; done: Status }> {
  const title = uniqueLabel(label)
  await createTask(page, title)
  await expect(openRow(page, title)).toBeVisible()
  const { projectId } = await storedTask(page, title)
  const statuses = await invoke<Status[]>(page, 'tasks_status_list', { projectId })
  const open = statuses.find((status) => status.isDefault)
  const done = statuses.find((status) => status.isDone)
  if (!open || !done) throw new Error(`project statuses lack a default or done status`)
  return { title, open, done }
}

/** Sets a row's status through its status button, the row's completion control. */
async function setStatus(page: Page, row: Locator, status: Status): Promise<void> {
  await row.getByRole('button', { name: /^Status: / }).click()
  await page.getByRole('option', { name: status.name, exact: true }).click()
}

/** Opens the Done section, which starts collapsed (`DEFAULT_COLLAPSED_GROUPS`). */
async function expandDoneSection(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Done, \d+ tasks, collapsed$/ }).click()
  await expect(page.getByRole('button', { name: /^Done, \d+ tasks$/ })).toBeVisible()
}

/** A task in the Inbox project with the given priority (0 none to 4 urgent) and due date. */
async function seedTask(
  page: Page,
  title: string,
  fields: { priority?: number; dueDate?: string }
): Promise<void> {
  const id = await createTaskInDb(page, title)
  const result = await invoke<{ success: boolean; error?: string | null }>(page, 'tasks_update', {
    input: { id, ...fields }
  })
  if (!result.success) throw new Error(`tasks_update failed: ${JSON.stringify(result)}`)
}

/** The local date `days` from today, as a task's `dueDate` stores it. */
function dueIn(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

test.describe('Tasks Management', () => {
  test.describe('Task Completion', () => {
    test('T540: should complete a task by clicking checkbox', async ({ page }) => {
      const { title, done } = await addTask(page, 'Complete Test')

      await setStatus(page, openRow(page, title), done)

      await expect(openRow(page, title)).toHaveCount(0)
      await expect
        .poll(() => storedState(page, title))
        .toEqual({
          statusId: done.id,
          completed: true
        })
    })

    test('T540: should uncomplete a task', async ({ page }) => {
      const { title, open, done } = await addTask(page, 'Uncomplete Test')
      await setStatus(page, openRow(page, title), done)
      await expect(openRow(page, title)).toHaveCount(0)
      await expandDoneSection(page)

      await setStatus(page, doneRow(page, title), open)

      await expect(openRow(page, title)).toBeVisible()
      await expect(doneRow(page, title)).toHaveCount(0)
      await expect
        .poll(() => storedState(page, title))
        .toEqual({
          statusId: open.id,
          completed: false
        })
    })

    test('T540: should move completed task to completed section', async ({ page }) => {
      const { title, done } = await addTask(page, 'Move to Completed')

      await setStatus(page, openRow(page, title), done)
      await expandDoneSection(page)

      await expect(doneRow(page, title)).toBeVisible()
      await expect(openRow(page, title)).toHaveCount(0)
    })

    test('T540: should show completion animation', async ({ page }) => {
      const { title, done } = await addTask(page, 'Animation Test')

      await setStatus(page, openRow(page, title), done)

      // The row settles out of the open list into the collapsed Done section; no timing assert.
      await expect(openRow(page, title)).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^Done, \d+ tasks, collapsed$/ })).toBeVisible()
    })
  })

  test.describe('Task Filtering and Sorting', () => {
    test('should filter tasks by priority', async ({ page }) => {
      const label = uniqueLabel('Priority')
      const high = `${label} high`
      const medium = `${label} medium`
      const low = `${label} low`
      await seedTask(page, high, { priority: 3 })
      await seedTask(page, medium, { priority: 2 })
      await seedTask(page, low, { priority: 1 })
      for (const title of [high, medium, low]) await expect(openRow(page, title)).toBeVisible()

      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await page.getByRole('button', { name: 'Priority', exact: true }).click()
      await page.getByRole('button', { name: /^High\s*\d+$/ }).click()
      await page.keyboard.press('Escape')

      await expect(openRow(page, high)).toBeVisible()
      await expect(openRow(page, medium)).toHaveCount(0)
      await expect(openRow(page, low)).toHaveCount(0)
    })

    test('should sort tasks by due date', async ({ page }) => {
      const label = uniqueLabel('Sort')
      // Title order (A, B, C) differs from due order (B, C, A).
      const [a, b, c] = [`${label} A`, `${label} B`, `${label} C`]
      await seedTask(page, a, { dueDate: dueIn(10) })
      await seedTask(page, b, { dueDate: dueIn(1) })
      await seedTask(page, c, { dueDate: dueIn(5) })
      for (const title of [a, b, c]) await expect(openRow(page, title)).toBeVisible()

      const ourRowsInOrder = async (): Promise<string[]> =>
        (
          await page
            .locator('[role="button"][aria-label^="Task: "]')
            .evaluateAll((nodes: Element[]) =>
              nodes.map((node) => (node.getAttribute('aria-label') ?? '').slice('Task: '.length))
            )
        ).filter((title) => title.startsWith(label))

      await page.getByRole('button', { name: 'Group by options' }).click()
      await page.getByRole('option', { name: 'Title', exact: true }).click()
      await expect.poll(ourRowsInOrder).toEqual([a, b, c])

      await page.getByRole('option', { name: 'Due date', exact: true }).click()
      await page.keyboard.press('Escape')
      await expect.poll(ourRowsInOrder).toEqual([b, c, a])
    })

    test('should search tasks by title', async ({ page }) => {
      const label = uniqueLabel('Search')
      const token = `xyz${Date.now()}`
      const match = `${label} ${token}`
      const other = `${label} other`
      await seedTask(page, match, {})
      await seedTask(page, other, {})
      for (const title of [match, other]) await expect(openRow(page, title)).toBeVisible()

      await page.getByRole('button', { name: 'Filter', exact: true }).click()
      await page.getByTestId('open-advanced-filter').click()
      await page.getByRole('button', { name: 'Add rule', exact: true }).click()
      await page.getByTestId('rule-row').locator('button').first().click()
      await page.getByRole('option', { name: 'Title', exact: true }).click()
      await page.getByPlaceholder('Text in the title').fill(token)

      await expect(openRow(page, match)).toBeVisible()
      await expect(openRow(page, other)).toHaveCount(0)
      await expect(page.getByTestId('rule-match-count')).toHaveText('1 task matches')
    })
  })
})
