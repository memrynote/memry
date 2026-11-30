// What the task specs of Step 21 (#3538) share: the Electron specs' `window.api.tasks.*` calls
// over the `tasks_*` commands, and the note editor they seed task blocks into.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { dismissFirstRunOnboarding, navigateTo } from '../../harness/app-helpers'
import { appReady } from '../../harness/app-ready'
import { NOTE_EDITOR } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { test as base, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

export const TASK_BLOCK = '[data-content-type="taskBlock"]'

/** Electron's `ready` (`desktop-test-helpers.ts`): the vault is open and the tour is gone. */
export async function ready(page: Page): Promise<void> {
  await appReady(page)
  await dismissFirstRunOnboarding(page)
}

/** Each case starts on a ready app, as Electron's `beforeEach` did. */
export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await ready(page)
    await use(page)
  }
})

/** Each case starts on the Tasks view of a ready app, as the `beforeEach` of Electron's `tasks.e2e.ts` did. */
export const testOnTasksView = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await ready(page)
    await navigateTo(page, 'tasks')
    await page.getByRole('combobox', { name: 'Task views' }).waitFor({ state: 'visible' })
    await use(page)
  }
})

export const uniqueLabel = (label: string): string => `E2E ${label} ${Date.now()}`

export interface TaskRow {
  id: string
  parentId: string | null
  title: string
}

/** Every task, completed and archived included, as Electron's `tasks.list` call. */
export async function listTasks(page: Page): Promise<TaskRow[]> {
  const result = await invoke<{ tasks: TaskRow[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return result.tasks
}

export async function findTasksByTitles(page: Page, titles: string[]): Promise<TaskRow[]> {
  return (await listTasks(page)).filter((task) => titles.includes(task.title))
}

interface TaskMutation {
  success: boolean
  error?: string | null
  task: { id: string } | null
}

/** A task in the Inbox project, as Electron's `createTaskInDb` makes it. */
export async function createTaskInDb(page: Page, title: string): Promise<string> {
  const { projects } = await invoke<{ projects: { id: string; isInbox: boolean }[] }>(
    page,
    'tasks_project_list'
  )
  const project = projects.find((candidate) => candidate.isInbox) ?? projects[0]
  if (!project) throw new Error('no default project found')
  const created = await invoke<TaskMutation>(page, 'tasks_create', {
    input: { projectId: project.id, title, priority: 0 }
  })
  if (!created.success || !created.task) {
    throw new Error(`tasks_create failed: ${JSON.stringify(created)}`)
  }
  return created.task.id
}

export async function setTaskParent(page: Page, id: string, parentId: string): Promise<void> {
  const result = await invoke<TaskMutation>(page, 'tasks_update', { input: { id, parentId } })
  if (!result.success) throw new Error(`tasks_update failed: ${JSON.stringify(result)}`)
}

/** Clicks into the open note's editor once it shows. */
export async function focusEditor(page: Page): Promise<void> {
  const editor = page.locator(NOTE_EDITOR).first()
  await editor.waitFor({ state: 'visible', timeout: 8000 })
  await editor.click()
}

export async function waitForTaskBlockCount(
  page: Page,
  expected: number,
  timeout = 8000
): Promise<void> {
  await expect.poll(() => page.locator(TASK_BLOCK).count(), { timeout }).toBe(expected)
}

/** The note's file as it is on disk now. */
export function noteFile(vaultPath: string, notePath: string): string {
  try {
    return readFileSync(join(vaultPath, notePath), 'utf8')
  } catch {
    return ''
  }
}
