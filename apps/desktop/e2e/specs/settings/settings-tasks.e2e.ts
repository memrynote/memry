// Settings > Tasks (`pages/settings/tasks-section.tsx`) changes what the Tasks page does: the
// scope a fresh Tasks tab opens on (`pages/tasks.tsx:232`), the project a captured task lands in
// (`lib/default-project-resolution.ts` resolveQuickAddProject) and whether a subtask can take
// subtasks (`lib/subtask-utils.ts` canHaveSubtasks, through the page's subtask tree). Each value
// is written through the Settings UI and read back with `settings_get_group`. Electron has no
// e2e for these; its wiring is the same (apps/desktop/src/renderer/src/pages/settings/tasks-section.tsx:51,
// pages/tasks.tsx:232, components/tasks/hosted-task-detail-drawer.tsx:30).
import { createTask, navigateTo, showAllTasksScope } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { createTaskProject } from '../../harness/tasks'
import { restart } from '../../harness/tauri-lifecycle'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, test } from '../tasks/task-specs'

interface TaskSettings {
  defaultProjectId: string | null
  defaultView: string
  nestedSubtasks: boolean
}

interface Row {
  id: string
  projectId: string
  parentId: string | null
  title: string
}

const tasksGroup = (page: Page) =>
  invoke<TaskSettings>(page, 'settings_get_group', { group: 'tasks' })

async function listRows(page: Page): Promise<Row[]> {
  const result = await invoke<{ tasks: Row[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return result.tasks
}

/** A row of the Settings page (`components/settings/settings-primitives.tsx` SettingRow). */
const settingRow = (page: Page, label: string): Locator =>
  page.locator(`[data-settings-label="${label}"]`)

/** Settings > Modules > Configure Tasks: Tasks is a drill-in of Modules (`settings-navigation.ts`). */
async function openTasksSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .locator('[data-testid="settings-nav"]')
    .getByRole('button', { name: 'Modules', exact: true })
    .click()
  await page.getByRole('button', { name: 'Configure Tasks', exact: true }).click()
  await page.getByRole('radio', { name: 'Today', exact: true }).waitFor({ state: 'visible' })
}

async function openTasksPage(page: Page): Promise<Locator> {
  await navigateTo(page, 'tasks')
  const scope = page.getByRole('combobox', { name: 'Task views' })
  await scope.waitFor({ state: 'visible', timeout: 15_000 })
  return scope
}

/** The drawer of `title`, opened from its row on the Tasks page. */
async function openDrawer(page: Page, title: string): Promise<Locator> {
  const row = page.locator(`[role="button"][aria-label^="Task: ${title}"]`).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click()
  const drawer = page.locator('aside[aria-label="Task details"][data-state="open"]')
  await expect(drawer.locator(`textarea, input`).first()).toBeVisible({ timeout: 10_000 })
  return drawer
}

/** Opens the subtask's drawer through its row in the parent's drawer (`onOpenSubtask`). */
async function openSubtaskDrawer(page: Page, parent: string, subtask: string): Promise<Locator> {
  const drawer = await openDrawer(page, parent)
  await drawer
    .locator('[data-testid="drawer-subtask-row"]')
    .filter({ hasText: subtask })
    .getByRole('button', { name: subtask, exact: true })
    .click()
  await expect(drawer.getByLabel('Task name').first()).toHaveValue(subtask, { timeout: 10_000 })
  return drawer
}

test.describe('Settings > Tasks', () => {
  test('Default view: a fresh Tasks tab opens on it, after a restart too', async ({
    app,
    page
  }) => {
    await openTasksSettings(page)
    const today = page.getByRole('radio', { name: 'Today', exact: true })
    await today.click()
    await expect(today).toHaveAttribute('aria-checked', 'true')
    await expect.poll(async () => (await tasksGroup(page)).defaultView).toBe('today')

    const scope = await openTasksPage(page)
    await expect(scope).toContainText('Today')

    await restart(app)
    await ready(page)
    expect((await tasksGroup(page)).defaultView).toBe('today')
    const scopeAfterRestart = await openTasksPage(page)
    await expect(scopeAfterRestart).toContainText('Today')

    // The preference stays live while the tab has no view of its own...
    await invoke(page, 'settings_set_group', { group: 'tasks', patch: { defaultView: 'tomorrow' } })
    await expect(scopeAfterRestart).toContainText('Tomorrow')
    // ...and a view picked in the tab wins over it.
    await showAllTasksScope(page)
    await invoke(page, 'settings_set_group', { group: 'tasks', patch: { defaultView: 'next7' } })
    await expect.poll(async () => (await tasksGroup(page)).defaultView).toBe('next7')
    await page.waitForTimeout(1000)
    await expect(scopeAfterRestart).toContainText('All')
  })

  test('Default project: a task captured on the Tasks page lands in it', async ({ page }) => {
    const projectName = `Default target ${Date.now()}`
    const projectId = await createTaskProject(page, projectName)

    await openTasksSettings(page)
    await settingRow(page, 'Default Project').getByRole('combobox').click()
    await page.getByRole('option', { name: projectName }).click()
    await expect.poll(async () => (await tasksGroup(page)).defaultProjectId).toBe(projectId)

    await openTasksPage(page)
    // Letters only, none spelling a weekday or month: the capture bar parses dates, `#`, `@` and `!`.
    const suffix = String(Date.now()).replace(/\d/g, (digit) => 'vwxyzkqjgh'[Number(digit)] ?? 'v')
    const title = `Captured default ${suffix}`
    await createTask(page, title)
    await expect
      .poll(async () => (await listRows(page)).find((row) => row.title === title)?.projectId, {
        timeout: 10_000
      })
      .toBe(projectId)
  })

  test('Nested subtasks: off, a subtask offers no "Add sub-issue"; on, it takes one', async ({
    page
  }) => {
    const { projects } = await invoke<{ projects: { id: string; isInbox: boolean }[] }>(
      page,
      'tasks_project_list'
    )
    const projectId = (projects.find((candidate) => candidate.isInbox) ?? projects[0])?.id
    const stamp = Date.now()
    const parent = `Nested parent ${stamp}`
    const subtask = `Nested child ${stamp}`
    const grandchild = `Nested grandchild ${stamp}`
    const created = await invoke<{ task: { id: string } | null }>(page, 'tasks_create', {
      input: { projectId, title: parent }
    })
    const parentId = created.task?.id
    const child = await invoke<{ task: { id: string } | null }>(page, 'tasks_create', {
      input: { projectId, title: subtask, parentId }
    })
    const subtaskId = child.task?.id
    expect(subtaskId).toBeTruthy()

    // Off: neither the setting nor the drawer lets the subtask take a subtask.
    await openTasksSettings(page)
    const nested = settingRow(page, 'Subtasks inside subtasks').getByRole('switch')
    await expect(nested).toHaveAttribute('aria-checked', 'true')
    await nested.click()
    await expect(nested).toHaveAttribute('aria-checked', 'false')
    await expect.poll(async () => (await tasksGroup(page)).nestedSubtasks).toBe(false)

    await openTasksPage(page)
    const offDrawer = await openSubtaskDrawer(page, parent, subtask)
    await expect(offDrawer.getByRole('button', { name: 'Add sub-issue' })).toHaveCount(0)
    expect((await listRows(page)).filter((row) => row.parentId === subtaskId)).toHaveLength(0)
    await page.keyboard.press('Escape')

    // On: the same drawer offers it, and the new row is a grandchild of the parent.
    await openTasksSettings(page)
    const nestedAgain = settingRow(page, 'Subtasks inside subtasks').getByRole('switch')
    await nestedAgain.click()
    await expect(nestedAgain).toHaveAttribute('aria-checked', 'true')
    await expect.poll(async () => (await tasksGroup(page)).nestedSubtasks).toBe(true)

    await openTasksPage(page)
    const onDrawer = await openSubtaskDrawer(page, parent, subtask)
    await onDrawer.getByRole('button', { name: 'Add sub-issue' }).click()
    const input = onDrawer.getByLabel('Add sub-issue…')
    await input.fill(grandchild)
    await input.press('Enter')
    await expect
      .poll(async () =>
        (await listRows(page)).filter((row) => row.parentId === subtaskId).map((row) => row.title)
      )
      .toEqual([grandchild])
  })
})
