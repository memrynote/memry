// Quick-add parsing through the Tasks page's CaptureBar ("Quick add task", `pages/tasks.tsx:1231`),
// the real cases behind Electron's five T539 cases (`apps/desktop/tests/e2e/tasks.e2e.ts:43-150`).
// Those type a grammar the parser never had (`!tomorrow`, `!!high`, `#inbox` read as prose and a
// tag) and assert `expect(true)`. Each case here types the shipped grammar (`@tomorrow`, `!high`,
// `+project`; `packages/domain-tasks/src/parsing/quick-add.ts`), presses Enter and reads the stored
// row back over `tasks_list`: the title without its tokens, and the parsed due date, priority and
// project. The grammar itself is unit tested (`src/renderer/src/lib/quick-add-parser.test.ts`);
// this spec covers the bar's path from typed text to `tasks_create`.
import type { Page } from '../../harness/pw-compat/page'
import { createTaskProject } from '../../harness/tasks'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { testOnTasksView as test, uniqueLabel } from './task-specs'

// `TaskView` of the generated bindings, reduced to what the cases read.
interface StoredTask {
  title: string
  dueDate: string | null
  priority: number
  projectId: string
}

// `priorityReverseMap.high` (`src/renderer/src/features/tasks/task-update-input.ts`).
const PRIORITY_HIGH = 3

async function quickAdd(page: Page, text: string): Promise<void> {
  const input = page.getByLabel('Quick add task', { exact: true })
  await input.click()
  await input.fill(text)
  await input.press('Enter')
  // The bar empties once it has handed the task over (`capture-bar.tsx` `submit`).
  await expect(input).toHaveValue('')
}

async function tasksStartingWith(page: Page, label: string): Promise<StoredTask[]> {
  const { tasks } = await invoke<{ tasks: StoredTask[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return tasks.filter((task) => task.title.startsWith(label))
}

/** The one stored task whose title starts with `label`, tokens stripped or not. */
async function storedTask(page: Page, label: string): Promise<StoredTask> {
  await expect.poll(async () => (await tasksStartingWith(page, label)).length).toBe(1)
  const [task] = await tasksStartingWith(page, label)
  return task
}

/** Tomorrow as the renderer's clock and `formatDateKey` give it (`YYYY-MM-DD`, local time). */
function tomorrowKey(page: Page): Promise<string> {
  return page.evaluate(() => {
    const date = new Date()
    date.setDate(date.getDate() + 1)
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${date.getFullYear()}-${month}-${day}`
  })
}

/**
 * A project the bar can name with `+`. It is made over `tasks_project_create`, then waited for in
 * the Tasks page's project picker, which lists the same TasksProvider projects the bar parses
 * against: typed before that list refreshes, `+name` stays in the title.
 */
async function projectTheBarKnows(page: Page): Promise<{ id: string; name: string }> {
  const name = `QuickAdd${Date.now()}`
  const id = await createTaskProject(page, name)
  await page.getByRole('combobox', { name: 'Select project' }).click()
  const option = page.getByRole('option', { name })
  await expect(option).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(option).toHaveCount(0)
  return { id, name }
}

test.describe('Tasks quick-add parsing', () => {
  test('@tomorrow sets the due date and leaves the title', async ({ page }) => {
    const label = uniqueLabel('Buy milk')
    const before = await tomorrowKey(page)

    await quickAdd(page, `${label} @tomorrow`)

    const task = await storedTask(page, label)
    expect(task.title).toBe(label)
    expect([before, await tomorrowKey(page)]).toContain(task.dueDate)
  })

  test('!high sets the priority and leaves the title', async ({ page }) => {
    const label = uniqueLabel('High priority')

    await quickAdd(page, `${label} !high`)

    expect(await storedTask(page, label)).toMatchObject({ title: label, priority: PRIORITY_HIGH })
  })

  test('+project files the task into that project and leaves the title', async ({ page }) => {
    const project = await projectTheBarKnows(page)
    const label = uniqueLabel('Task in project')

    await quickAdd(page, `${label} +${project.name}`)

    expect(await storedTask(page, label)).toMatchObject({ title: label, projectId: project.id })
  })

  test('date, priority and project parse together from one line', async ({ page }) => {
    const project = await projectTheBarKnows(page)
    const label = uniqueLabel('Buy groceries')
    const before = await tomorrowKey(page)

    await quickAdd(page, `${label} @tomorrow !high +${project.name}`)

    const task = await storedTask(page, label)
    expect(task).toMatchObject({ title: label, priority: PRIORITY_HIGH, projectId: project.id })
    expect([before, await tomorrowKey(page)]).toContain(task.dueDate)
  })
})
