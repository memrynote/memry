// Recurring tasks (Electron's T543, `apps/desktop/tests/e2e/tasks.e2e.ts:643-705`). Electron's cases
// clicked a `repeat-picker` the app never renders and asserted `expect(true).toBe(true)`; each case
// here sets the rule through the task drawer's Repeat row (`task-repeat-section.tsx` `TaskRepeatRow`),
// completes through the row's status button, and checks the stored task as `tasks_list` returns it.
// A task is seeded with a due date over `tasks_create`/`tasks_update`: a series rolls only from a due
// date (`packages/domain-tasks/src/repeat-completion.ts:62`).
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { createTaskInDb, testOnTasksView as test, uniqueLabel } from './task-specs'

interface StoredTask {
  id: string
  projectId: string
  title: string
  dueDate: string | null
  isRepeating: boolean
  repeatConfig: {
    frequency?: string
    interval?: number
    daysOfWeek?: number[]
    endType?: string
  } | null
  completedAt: string | null
}

interface Status {
  id: string
  name: string
  isDone: boolean
}

const DRAWER = 'aside[aria-label="Task details"][data-state="open"]'
// `repeat-indicator.tsx` labels its icon `Repeating: <rule>`.
const REPEAT_INDICATOR = '[aria-label^="Repeating: "]'

/** A row in the open list; `task-row.tsx` labels it `Task: <title>`. */
const openRow = (page: Page, title: string): Locator =>
  page.locator(`[role="button"][aria-label="Task: ${title}"]`)

async function tasksTitled(page: Page, title: string): Promise<StoredTask[]> {
  const { tasks } = await invoke<{ tasks: StoredTask[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return tasks.filter((task) => task.title === title)
}

async function storedTask(page: Page, id: string): Promise<StoredTask> {
  const { tasks } = await invoke<{ tasks: StoredTask[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  const task = tasks.find((candidate) => candidate.id === id)
  if (!task) throw new Error(`tasks_list has no task ${id}`)
  return task
}

/** `YYYY-MM-DD` of a local date, as a task's `dueDate` stores it. */
function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function localDate(key: string): Date {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function addDays(key: string, days: number): string {
  const date = localDate(key)
  date.setDate(date.getDate() + days)
  return dayKey(date)
}

/** An Inbox task due today, shown as an open row. */
async function seedTaskDueToday(page: Page, label: string): Promise<StoredTask> {
  const title = uniqueLabel(label)
  const id = await createTaskInDb(page, title)
  const result = await invoke<{ success: boolean; error?: string | null }>(page, 'tasks_update', {
    input: { id, dueDate: dayKey(new Date()) }
  })
  if (!result.success) throw new Error(`tasks_update failed: ${JSON.stringify(result)}`)
  await expect(openRow(page, title)).toBeVisible()
  return storedTask(page, id)
}

async function openDrawer(page: Page, title: string): Promise<Locator> {
  await openRow(page, title).click()
  const drawer = page.locator(DRAWER)
  await expect(drawer.getByRole('textbox', { name: 'Task name' })).toHaveValue(title)
  return drawer
}

async function closeDrawer(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.locator(DRAWER)).toHaveCount(0)
}

/**
 * Sets the rule through the drawer's "Add repeat" row and its Custom Repeat dialog, which starts on
 * weekly, every 1, on the due date's weekday, never ending (`custom-repeat-dialog.tsx`).
 */
async function setRepeat(page: Page, drawer: Locator, unit: 'day' | 'week'): Promise<void> {
  await drawer.getByRole('button', { name: 'Add repeat' }).click()
  const dialog = page.getByRole('dialog', { name: 'Custom Repeat' })
  await expect(dialog).toBeVisible()
  const frequency = dialog.getByRole('combobox').first()
  if (unit === 'day') {
    await frequency.click()
    await page.getByRole('option', { name: 'day', exact: true }).click()
  }
  await expect(frequency).toHaveText(unit)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
}

/** Completes a row through its status button, the row's completion control. */
async function complete(page: Page, title: string, projectId: string): Promise<void> {
  const statuses = await invoke<Status[]>(page, 'tasks_status_list', { projectId })
  const done = statuses.find((status) => status.isDone)
  if (!done) throw new Error('project has no done status')
  await openRow(page, title)
    .getByRole('button', { name: /^Status: / })
    .click()
  await page.getByRole('option', { name: done.name, exact: true }).click()
}

const rule = (task: StoredTask): Pick<StoredTask, 'isRepeating' | 'repeatConfig'> => ({
  isRepeating: task.isRepeating,
  repeatConfig: task.repeatConfig
})

test.describe('Recurring Tasks', () => {
  test('T543: a daily repeat set in the drawer is stored and shows the repeat indicator', async ({
    page
  }) => {
    const task = await seedTaskDueToday(page, 'Daily repeat')

    await setRepeat(page, await openDrawer(page, task.title), 'day')

    await expect
      .poll(async () => rule(await storedTask(page, task.id)))
      .toMatchObject({
        isRepeating: true,
        repeatConfig: { frequency: 'daily', interval: 1, endType: 'never' }
      })
    await expect(
      page.locator(DRAWER).getByRole('button', { name: 'Repeat: Every day' })
    ).toBeVisible()
    await closeDrawer(page)
    await expect(openRow(page, task.title).locator(REPEAT_INDICATOR)).toHaveAttribute(
      'aria-label',
      'Repeating: Every day'
    )
  })

  test('T543: a weekly repeat set in the drawer is stored on the due weekday and shows the repeat indicator', async ({
    page
  }) => {
    const task = await seedTaskDueToday(page, 'Weekly repeat')
    const dueWeekday = localDate(task.dueDate!).getDay()

    await setRepeat(page, await openDrawer(page, task.title), 'week')

    await expect
      .poll(async () => rule(await storedTask(page, task.id)))
      .toMatchObject({
        isRepeating: true,
        repeatConfig: {
          frequency: 'weekly',
          interval: 1,
          daysOfWeek: [dueWeekday],
          endType: 'never'
        }
      })
    await closeDrawer(page)
    await expect(openRow(page, task.title).locator(REPEAT_INDICATOR)).toHaveAttribute(
      'aria-label',
      /^Repeating: Every week on \S+$/
    )
  })

  test('T543: completing a daily task creates its next occurrence on the next day', async ({
    page
  }) => {
    const task = await seedTaskDueToday(page, 'Next occurrence')
    await setRepeat(page, await openDrawer(page, task.title), 'day')
    await expect.poll(async () => (await storedTask(page, task.id)).isRepeating).toBe(true)
    await closeDrawer(page)

    await complete(page, task.title, task.projectId)

    // The completed occurrence keeps no rule; the one next occurrence carries it, open, a day on.
    await expect
      .poll(async () =>
        (await tasksTitled(page, task.title))
          .map((stored) => ({
            completed: stored.completedAt !== null,
            dueDate: stored.dueDate,
            frequency: stored.repeatConfig?.frequency ?? null
          }))
          .toSorted((a, b) => Number(b.completed) - Number(a.completed))
      )
      .toEqual([
        { completed: true, dueDate: task.dueDate, frequency: null },
        { completed: false, dueDate: addDays(task.dueDate!, 1), frequency: 'daily' }
      ])
    await expect(openRow(page, task.title)).toHaveCount(1)
    await expect(openRow(page, task.title).locator(REPEAT_INDICATOR)).toHaveAttribute(
      'aria-label',
      'Repeating: Every day'
    )
  })

  test('T543: Stop repeating leaves the task without a rule and completing it creates no next one', async ({
    page
  }) => {
    const task = await seedTaskDueToday(page, 'Stop repeating')
    const drawer = await openDrawer(page, task.title)
    await setRepeat(page, drawer, 'day')
    await expect.poll(async () => (await storedTask(page, task.id)).isRepeating).toBe(true)

    await drawer.getByRole('button', { name: 'Repeat: Every day' }).click()
    await page.getByRole('menuitem', { name: 'Stop repeating' }).click()
    const stopDialog = page.getByRole('alertdialog', { name: 'Stop Repeating' })
    await expect(stopDialog).toBeVisible()
    const keep = stopDialog.getByRole('radio', { name: /^Keep this task, stop future occurrences/ })
    await keep.click()
    await expect(keep).toBeChecked()
    await stopDialog.getByRole('button', { name: 'Confirm' }).click()
    await expect(stopDialog).toHaveCount(0)

    await expect
      .poll(async () => rule(await storedTask(page, task.id)))
      .toEqual({ isRepeating: false, repeatConfig: null })
    await expect(drawer.getByRole('button', { name: 'Add repeat' })).toBeVisible()
    await closeDrawer(page)
    await expect(openRow(page, task.title).locator(REPEAT_INDICATOR)).toHaveCount(0)

    await complete(page, task.title, task.projectId)

    await expect.poll(async () => (await storedTask(page, task.id)).completedAt !== null).toBe(true)
    await expect(openRow(page, task.title)).toHaveCount(0)
    expect(
      (await tasksTitled(page, task.title)).map((stored) => ({
        id: stored.id,
        completed: stored.completedAt !== null
      }))
    ).toEqual([{ id: task.id, completed: true }])
  })
})
