// Task archiving through the UI: the Kanban bulk toolbar's Archive, the Tasks tab bar's Archived
// scope with its forced list view, bulk Unarchive, and the drawer's Unarchive (#3517). Electron:
// `pages/tasks.tsx:457` (archived scope, list view), `:1462` (bulk toolbar),
// `components/tasks/tasks-tab-bar.tsx:71` (scope dropdown).
import { navigateTo, SELECTORS, showAllTasksScope } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, test, uniqueLabel } from './task-specs'

const MULTI_SELECT_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control'

interface TaskMutation {
  success: boolean
  error?: string | null
  task: { id: string } | null
}

interface TaskListItem {
  id: string
  title: string
  dueDate: string | null
  priority: number
}

/** The local calendar date `days` from today, as `tasks_create` takes it. */
function localDate(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

async function createTask(page: Page, input: Record<string, unknown>): Promise<string> {
  const created = await invoke<TaskMutation>(page, 'tasks_create', { input })
  if (!created.success || !created.task) {
    throw new Error(`tasks_create failed: ${JSON.stringify(created)}`)
  }
  return created.task.id
}

/** The open (not archived, not completed) tasks, as the All scope lists them. */
async function openTasks(page: Page): Promise<TaskListItem[]> {
  const result = await invoke<{ tasks: TaskListItem[] }>(page, 'tasks_list', {
    input: { includeCompleted: false, includeArchived: false }
  })
  return result.tasks
}

async function archivedTitles(page: Page): Promise<string[]> {
  const all = await invoke<{ tasks: TaskListItem[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  const open = new Set((await openTasks(page)).map((task) => task.id))
  return all.tasks.filter((task) => !open.has(task.id)).map((task) => task.title)
}

async function selectScope(page: Page, scope: RegExp, label: string): Promise<void> {
  const trigger = page.getByRole('combobox', { name: 'Task views' })
  await trigger.click()
  await page.getByRole('option', { name: scope }).click()
  await expect(trigger).toContainText(label)
}

/** The task's row in the list view (`task-row.tsx` labels it `Task: <title>`). */
const listRow = (page: Page, title: string): Locator =>
  page.locator(SELECTORS.taskItem).filter({ hasText: title }).first()

test.describe('Tasks archived scope', () => {
  test('archives from the Kanban bulk toolbar and unarchives from the Archived scope, across a restart', async ({
    app,
    page
  }) => {
    const { projects } = await invoke<{ projects: { id: string; isInbox: boolean }[] }>(
      page,
      'tasks_project_list'
    )
    const project = projects.find((candidate) => candidate.isInbox) ?? projects[0]
    if (!project) throw new Error('no default project found')

    const first = { title: uniqueLabel('Archive First'), dueDate: localDate(10), priority: 3 }
    const second = { title: uniqueLabel('Archive Second'), dueDate: localDate(20), priority: 2 }
    const bystander = uniqueLabel('Archive Bystander')
    const firstId = await createTask(page, { projectId: project.id, ...first })
    const secondId = await createTask(page, { projectId: project.id, ...second })
    await createTask(page, { projectId: project.id, title: bystander, priority: 1 })

    await navigateTo(page, 'tasks')
    await showAllTasksScope(page)
    await page.getByRole('radio', { name: 'Kanban view' }).click()
    const board = page.getByLabel('Kanban board')
    await expect(board).toBeVisible()
    const card = (title: string): Locator => board.getByRole('button', { name: title, exact: true })
    for (const title of [first.title, second.title, bystander]) {
      await expect(card(title)).toBeVisible()
    }

    // A Kanban card selects on click only in selection mode, which Cmd/Ctrl+A opens with every
    // open task selected (the window keydown handler in `pages/tasks.tsx`). The keydown is sent to
    // the page, as `shell/keyboard-shortcuts.e2e.ts` does: a native Cmd/Ctrl+A can be taken by the
    // Edit menu's Select All accelerator first. Clicking a selected card then drops it.
    await page.evaluate((mac) => {
      const init = { key: 'a', code: 'KeyA', metaKey: mac, ctrlKey: !mac }
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })
      )
    }, process.platform === 'darwin')
    const toolbar = page.getByRole('toolbar', { name: 'Bulk actions' })
    await expect(toolbar).toBeVisible()
    const selected = await board
      .locator('[role="button"][aria-selected="true"]')
      .evaluateAll((nodes: Element[]) => nodes.map((node) => node.getAttribute('aria-label') ?? ''))
    for (const title of selected) {
      if (title !== first.title && title !== second.title) await card(title).click()
    }
    await expect(card(first.title)).toHaveAttribute('aria-selected', 'true')
    await expect(card(second.title)).toHaveAttribute('aria-selected', 'true')
    await expect(card(bystander)).toHaveAttribute('aria-selected', 'false')
    await expect(toolbar).toContainText('2')

    await toolbar.getByRole('button', { name: 'Archive', exact: true }).click()
    await expect(card(first.title)).toHaveCount(0)
    await expect(card(second.title)).toHaveCount(0)
    await expect(card(bystander)).toBeVisible()
    await expect(toolbar).toHaveCount(0)
    await expect
      .poll(async () => {
        const archived = await archivedTitles(page)
        return [first.title, second.title, bystander].map((title) => archived.includes(title))
      })
      .toEqual([true, true, false])

    // The Archived scope always renders the list view, whatever view the page had.
    await selectScope(page, /^Archived/, 'Archived')
    await expect(board).toHaveCount(0)
    await expect(listRow(page, first.title)).toBeVisible()
    await expect(listRow(page, second.title)).toBeVisible()
    await expect(listRow(page, bystander)).toHaveCount(0)

    // Bulk Unarchive the first task.
    await listRow(page, first.title).click({ modifiers: [MULTI_SELECT_MODIFIER] })
    await expect(toolbar).toBeVisible()
    await expect(toolbar.getByRole('button', { name: 'Archive', exact: true })).toHaveCount(0)
    await toolbar.getByRole('button', { name: 'Unarchive', exact: true }).click()
    await expect(listRow(page, first.title)).toHaveCount(0)
    await expect(toolbar).toHaveCount(0)
    await expect(listRow(page, second.title)).toBeVisible()

    // Unarchive the second task from its drawer.
    await listRow(page, second.title).click()
    const drawer = page.locator('aside[aria-label="Task details"][data-state="open"]')
    await expect(drawer.getByRole('textbox', { name: 'Task name' })).toHaveValue(second.title)
    await drawer.getByRole('button', { name: 'Unarchive task' }).click()
    await expect(listRow(page, second.title)).toHaveCount(0)
    await drawer.getByRole('button', { name: 'Close task details' }).click()
    await expect(drawer).toHaveCount(0)

    // Both are back in All, on the Kanban board the page had before, with their dates and
    // priorities.
    await showAllTasksScope(page)
    await expect(board).toBeVisible()
    for (const title of [first.title, second.title, bystander]) {
      await expect(card(title)).toBeVisible()
    }

    const expectRestored = async (): Promise<void> => {
      const open = await openTasks(page)
      expect(open.find((task) => task.id === firstId)).toMatchObject(first)
      expect(open.find((task) => task.id === secondId)).toMatchObject(second)
      const archived = await archivedTitles(page)
      expect(archived).not.toContain(first.title)
      expect(archived).not.toContain(second.title)
    }
    await expectRestored()

    await restart(app)
    await ready(page)
    await expectRestored()
    await navigateTo(page, 'tasks')
    await showAllTasksScope(page)
    await page.getByRole('radio', { name: 'List view' }).click()
    await expect(listRow(page, first.title)).toBeVisible()
    await expect(listRow(page, second.title)).toBeVisible()
    await selectScope(page, /^Archived/, 'Archived')
    await expect(listRow(page, first.title)).toHaveCount(0)
    await expect(listRow(page, second.title)).toHaveCount(0)
  })
})
