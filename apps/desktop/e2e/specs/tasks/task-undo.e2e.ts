// Undo of task Delete and Complete on the Tasks page (`hooks/use-undoable-task-actions.ts`):
// the toast's Undo action (:136) and Mod+Z (`hooks/use-undo.ts` useUndoKeyboardShortcut) put
// back what the action changed. Electron has no e2e for it; its hook is the same
// (apps/desktop/src/renderer/src/hooks/use-undoable-task-actions.ts:124).
//
// Undoing a delete recreates the deleted rows through `tasks_create`, which takes no id, so they
// come back under new ids (:108 "Recreating gives new ids"; Electron does the same). The specs
// compare every other column of the full `tasks_list` row and follow the parent links by id.
import { SHORTCUTS } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { testOnTasksView as test } from './task-specs'

/** `TaskListItemView` of the generated bindings, as `tasks_list` returns it. */
interface Row extends Record<string, unknown> {
  id: string
  projectId: string
  statusId: string | null
  parentId: string | null
  title: string
  position: number
  completedAt: string | null
}

interface Mutation {
  success: boolean
  error?: string | null
  task?: { id: string } | null
  project?: { id: string } | null
}

interface ProjectList {
  projects: { id: string; isInbox: boolean }[]
}

async function listRows(page: Page): Promise<Row[]> {
  const result = await invoke<{ tasks: Row[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return result.tasks
}

async function rowsTitled(page: Page, titles: string[]): Promise<Row[]> {
  return (await listRows(page)).filter((row) => titles.includes(row.title))
}

async function create(page: Page, input: Record<string, unknown>): Promise<string> {
  const result = await invoke<Mutation>(page, 'tasks_create', { input })
  if (!result.success || !result.task) throw new Error(`tasks_create: ${JSON.stringify(result)}`)
  return result.task.id
}

async function inboxProjectId(page: Page): Promise<string> {
  const { projects } = await invoke<ProjectList>(page, 'tasks_project_list')
  const project = projects.find((candidate) => candidate.isInbox) ?? projects[0]
  if (!project) throw new Error('no project to seed tasks into')
  return project.id
}

interface Branch {
  parent: string
  subtasks: [string, string]
}

/** A top-level parent with two subtasks, seeded through `tasks_create` with `parentId`. */
async function seedBranch(page: Page, label: string): Promise<Branch> {
  const projectId = await inboxProjectId(page)
  const stamp = Date.now()
  const branch: Branch = {
    parent: `Undo ${label} parent ${stamp}`,
    subtasks: [`Undo ${label} first ${stamp}`, `Undo ${label} second ${stamp}`]
  }
  const parentId = await create(page, { projectId, title: branch.parent })
  for (const title of branch.subtasks) await create(page, { projectId, title, parentId })
  return branch
}

const titlesOf = (branch: Branch): string[] => [branch.parent, ...branch.subtasks]

const taskRow = (page: Page, title: string): Locator =>
  page.locator(`[role="button"][aria-label^="Task: ${title}"]`).first()

/** Opens the row's right-click menu (`subtask-tree/task-row-menu.tsx`) and picks an item. */
async function rowMenu(page: Page, title: string, item: 'Delete' | 'Complete'): Promise<void> {
  const row = taskRow(page, title)
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

/** Deletes a parent from its row menu and answers `dialogs/delete-parent-dialog.tsx`. */
async function deleteParent(page: Page, title: string, choice: 'Delete all' | 'Keep subtasks') {
  await rowMenu(page, title, 'Delete')
  await page.getByRole('button', { name: choice, exact: true }).click()
}

/**
 * The delete toast's Undo, held open: the toast lives 10 s (`duration: 10000`), less than a slow
 * runner spends on the checks between the delete and the click, and sonner pauses its timer
 * while the pointer is over the toaster.
 */
async function holdToastUndo(page: Page): Promise<Locator> {
  const undo = page.getByRole('button', { name: 'Undo', exact: true }).first()
  await undo.waitFor({ state: 'visible', timeout: 10_000 })
  await undo.hover()
  return undo
}

/**
 * A row as a recreate is expected to restore it: every column but the ones a new row gets
 * fresh (id, position, timestamps), with the parent link named by the parent's title.
 */
function comparable(row: Row, titleById: Map<string, string>): Record<string, unknown> {
  const { id: _id, position: _position, createdAt: _c, modifiedAt: _m, parentId, ...rest } = row
  return { ...rest, parent: parentId === null ? null : (titleById.get(parentId) ?? parentId) }
}

function snapshot(rows: Row[]): Record<string, Record<string, unknown>> {
  const titleById = new Map(rows.map((row) => [row.id, row.title]))
  return Object.fromEntries(rows.map((row) => [row.title, comparable(row, titleById)]))
}

const subtaskOrder = (rows: Row[], parentId: string): string[] =>
  rows
    .filter((row) => row.parentId === parentId)
    .toSorted((a, b) => a.position - b.position)
    .map((row) => row.title)

/** The deleted branch is back: same columns, subtasks under the recreated parent, same order. */
async function expectBranchRestored(page: Page, branch: Branch, before: Row[]): Promise<void> {
  await expect.poll(async () => (await rowsTitled(page, titlesOf(branch))).length).toBe(3)
  await expect
    .poll(async () => snapshot(await rowsTitled(page, titlesOf(branch))), { timeout: 10_000 })
    .toEqual(snapshot(before))

  const after = await rowsTitled(page, titlesOf(branch))
  const parent = after.find((row) => row.title === branch.parent)
  expect(parent?.parentId).toBeNull()
  for (const title of branch.subtasks) {
    expect(after.find((row) => row.title === title)?.parentId).toBe(parent?.id)
  }
  const beforeParent = before.find((row) => row.title === branch.parent)
  expect(subtaskOrder(after, parent?.id ?? '')).toEqual(
    subtaskOrder(before, beforeParent?.id ?? '')
  )
  await expect(taskRow(page, branch.parent)).toBeVisible({ timeout: 10_000 })
}

test.describe('Task undo', () => {
  test('the toast Undo after deleting a branch brings back the parent and both subtasks', async ({
    page
  }) => {
    const branch = await seedBranch(page, 'toast')
    const before = await rowsTitled(page, titlesOf(branch))
    expect(before).toHaveLength(3)

    await deleteParent(page, branch.parent, 'Delete all')
    const undo = await holdToastUndo(page)
    await expect.poll(async () => (await rowsTitled(page, titlesOf(branch))).length).toBe(0)
    await expect(taskRow(page, branch.parent)).toHaveCount(0)

    await undo.click()
    await expectBranchRestored(page, branch, before)
  })

  test('Mod+Z after deleting a branch brings back the parent and both subtasks', async ({
    page
  }) => {
    const branch = await seedBranch(page, 'shortcut')
    const before = await rowsTitled(page, titlesOf(branch))
    expect(before).toHaveLength(3)

    await deleteParent(page, branch.parent, 'Delete all')
    await expect.poll(async () => (await rowsTitled(page, titlesOf(branch))).length).toBe(0)
    await expect(taskRow(page, branch.parent)).toHaveCount(0)

    await page.keyboard.press(SHORTCUTS.undo)
    await expectBranchRestored(page, branch, before)
  })

  test('undo after "Keep subtasks" puts the kept subtasks back under the parent', async ({
    page
  }) => {
    const branch = await seedBranch(page, 'keep')
    const before = await rowsTitled(page, titlesOf(branch))
    const subtaskIds = before.filter((row) => row.title !== branch.parent).map((row) => row.id)

    await deleteParent(page, branch.parent, 'Keep subtasks')
    const undo = await holdToastUndo(page)
    // The parent is gone and its subtasks stay, moved up to the top level under their own ids.
    await expect
      .poll(async () =>
        (await rowsTitled(page, titlesOf(branch)))
          .map((row) => ({ id: row.id, title: row.title, parentId: row.parentId }))
          .toSorted((a, b) => a.title.localeCompare(b.title))
      )
      .toEqual(
        before
          .filter((row) => row.title !== branch.parent)
          .map((row) => ({ id: row.id, title: row.title, parentId: null }))
          .toSorted((a, b) => a.title.localeCompare(b.title))
      )

    await undo.click()
    await expectBranchRestored(page, branch, before)
    const after = await rowsTitled(page, branch.subtasks)
    expect(after.map((row) => row.id).toSorted()).toEqual(subtaskIds.toSorted())
  })

  test('undo after Complete returns the task to the status it had', async ({ page }) => {
    const project = await invoke<Mutation>(page, 'tasks_project_create', {
      input: {
        name: `Undo complete ${Date.now()}`,
        color: '#3b82f6',
        icon: 'FolderKanban',
        statuses: [
          { name: 'Backlog', color: '#6b7280', type: 'todo', order: 0 },
          { name: 'Doing', color: '#f59e0b', type: 'in_progress', order: 1 },
          { name: 'Done', color: '#10b981', type: 'done', order: 2 }
        ]
      }
    })
    if (!project.success || !project.project) throw new Error(JSON.stringify(project))
    const projectId = project.project.id
    const statuses = await invoke<{ id: string; name: string }[]>(page, 'tasks_status_list', {
      projectId
    })
    const doing = statuses.find((status) => status.name === 'Doing')?.id
    const done = statuses.find((status) => status.name === 'Done')?.id
    if (!doing || !done) throw new Error(`statuses missing: ${JSON.stringify(statuses)}`)

    // Not the project's default todo status: an undo that only reopened would land on Backlog.
    const title = `Undo complete task ${Date.now()}`
    await create(page, { projectId, title, statusId: doing })
    const [before] = await rowsTitled(page, [title])
    expect(before?.statusId).toBe(doing)

    await rowMenu(page, title, 'Complete')
    await expect
      .poll(async () => {
        const [row] = await rowsTitled(page, [title])
        return { statusId: row?.statusId, done: row?.completedAt != null }
      })
      .toEqual({ statusId: done, done: true })

    await page.keyboard.press(SHORTCUTS.undo)
    const { modifiedAt: _modified, ...unchanged } = before
    await expect
      .poll(async () => {
        const [row] = await rowsTitled(page, [title])
        if (!row) return null
        const { modifiedAt: _m, ...rest } = row
        return rest
      })
      .toEqual(unchanged)
  })
})
