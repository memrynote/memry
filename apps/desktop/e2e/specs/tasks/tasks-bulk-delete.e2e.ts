// Multi-select delete on the Tasks page: Mod+click and Shift+click select a range of list rows,
// the bulk toolbar's Delete opens `BulkDeleteDialog`, and its confirm runs
// `useBulkActions.bulkDelete` (`hooks/use-bulk-actions.ts:510`) over `tasks_bulk_delete` (#3517).
// Electron has the same hook (apps/desktop/src/renderer/src/hooks/use-bulk-actions.ts) and no
// e2e for it.
//
// The success toast carries no Undo action. The delete registers an undo entry
// (`registerUndo`, `hooks/use-undo.ts`), which Mod+Z runs within 10 s; it recreates the rows
// through `tasks_create`, so they come back under new ids.
import { navigateTo, SELECTORS, SHORTCUTS, showAllTasksScope } from '../../harness/app-helpers'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, test, uniqueLabel } from './task-specs'

const MULTI_SELECT_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control'

interface Mutation {
  success: boolean
  error?: string | null
  task?: { id: string } | null
  project?: { id: string } | null
}

interface Row {
  id: string
  projectId: string
  title: string
}

interface Seeded {
  projectId: string
  projectName: string
  titles: string[]
}

/** A fresh project with four tasks, so the project scope lists these rows and nothing else. */
async function seedProject(page: Page, label: string): Promise<Seeded> {
  const projectName = uniqueLabel(`Bulk delete ${label}`)
  const project = await invoke<Mutation>(page, 'tasks_project_create', {
    input: { name: projectName, color: '#3b82f6', icon: 'FolderKanban' }
  })
  if (!project.success || !project.project) throw new Error(JSON.stringify(project))
  const projectId = project.project.id
  const titles: string[] = []
  for (const n of [1, 2, 3, 4]) {
    const title = uniqueLabel(`Bulk ${label} task ${n}`)
    const created = await invoke<Mutation>(page, 'tasks_create', {
      input: { projectId, title, priority: 0 }
    })
    if (!created.success || !created.task) throw new Error(JSON.stringify(created))
    titles.push(title)
  }
  return { projectId, projectName, titles }
}

/** The open tasks of `projectId`, as `tasks_list` returns them. */
async function projectRows(page: Page, projectId: string): Promise<Row[]> {
  const result = await invoke<{ tasks: Row[] }>(page, 'tasks_list', {
    input: { includeCompleted: true, includeArchived: true }
  })
  return result.tasks.filter((row) => row.projectId === projectId)
}

async function projectTitles(page: Page, projectId: string): Promise<string[]> {
  return (await projectRows(page, projectId)).map((row) => row.title).toSorted()
}

const listRow = (page: Page, title: string): Locator =>
  page.locator(SELECTORS.taskItem).filter({ hasText: title }).first()

/** The Tasks list view scoped to the seeded project, its four rows in screen order. */
async function openProjectList(page: Page, seeded: Seeded): Promise<string[]> {
  await navigateTo(page, 'tasks')
  await showAllTasksScope(page)
  await page.getByRole('radio', { name: 'List view' }).click()
  await page.getByRole('combobox', { name: 'Select project' }).click()
  await page.getByRole('option', { name: seeded.projectName }).click()
  for (const title of seeded.titles) await expect(listRow(page, title)).toBeVisible()
  const order = await page
    .locator(SELECTORS.taskItem)
    .evaluateAll((nodes: Element[]) =>
      nodes.map((node) => (node.getAttribute('aria-label') ?? '').replace(/^Task: /, ''))
    )
  expect(order.toSorted()).toEqual(seeded.titles.toSorted())
  return order
}

/** Mod+click the first row, then Shift+click the third: the first three rows on screen. */
async function selectFirstThree(page: Page, order: string[]): Promise<Locator> {
  const [first, , third] = order
  await listRow(page, first).click({ modifiers: [MULTI_SELECT_MODIFIER] })
  const toolbar = page.getByRole('toolbar', { name: 'Bulk actions' })
  await expect(toolbar).toBeVisible()
  await listRow(page, third).click({ modifiers: ['Shift'] })
  for (const title of order.slice(0, 3)) {
    await expect(page.getByRole('checkbox', { name: `Select ${title}` })).toBeChecked()
  }
  await expect(page.getByRole('checkbox', { name: `Select ${order[3]}` })).not.toBeChecked()
  await expect(toolbar).toContainText('3')
  return toolbar
}

/** The toolbar's Delete, and the confirm dialog it opens with the three titles in it. */
async function openDeleteDialog(toolbar: Locator, page: Page, doomed: string[]): Promise<Locator> {
  await toolbar.getByRole('button', { name: 'Delete', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Delete 3 tasks?')
  for (const title of doomed) await expect(dialog).toContainText(title)
  return dialog
}

test.describe('Tasks bulk delete', () => {
  test('Cancel deletes nothing; Delete removes the three selected tasks, across a restart', async ({
    app,
    page
  }) => {
    const seeded = await seedProject(page, 'confirm')
    const order = await openProjectList(page, seeded)
    const doomed = order.slice(0, 3)
    const keeper = order[3]

    // Cancel closes the dialog, deletes nothing, and keeps the selection.
    let toolbar = await selectFirstThree(page, order)
    let dialog = await openDeleteDialog(toolbar, page, doomed)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    for (const title of order) await expect(listRow(page, title)).toBeVisible()
    await expect(toolbar).toContainText('3')
    expect(await projectTitles(page, seeded.projectId)).toEqual(seeded.titles.toSorted())

    // Delete removes exactly the three, from the list and from `tasks_list`.
    toolbar = page.getByRole('toolbar', { name: 'Bulk actions' })
    dialog = await openDeleteDialog(toolbar, page, doomed)
    await dialog.getByRole('button', { name: 'Delete 3 tasks', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    for (const title of doomed) await expect(listRow(page, title)).toHaveCount(0)
    await expect(listRow(page, keeper)).toBeVisible()
    await expect(toolbar).toHaveCount(0)
    await expect.poll(() => projectTitles(page, seeded.projectId)).toEqual([keeper])

    await restart(app)
    await ready(page)
    expect(await projectTitles(page, seeded.projectId)).toEqual([keeper])
    await openProjectList(page, { ...seeded, titles: [keeper] })
    for (const title of doomed) await expect(listRow(page, title)).toHaveCount(0)
  })

  test('Mod+Z after a bulk delete brings all three tasks back into their project', async ({
    page
  }) => {
    const seeded = await seedProject(page, 'undo')
    const order = await openProjectList(page, seeded)
    const doomed = order.slice(0, 3)

    const toolbar = await selectFirstThree(page, order)
    const dialog = await openDeleteDialog(toolbar, page, doomed)
    await dialog.getByRole('button', { name: 'Delete 3 tasks', exact: true }).click()
    await expect.poll(() => projectTitles(page, seeded.projectId)).toEqual([order[3]])
    for (const title of doomed) await expect(listRow(page, title)).toHaveCount(0)

    // The undo entry lives 10 s (`UNDO_EXPIRY_MS`), so the shortcut follows the delete at once.
    await page.keyboard.press(SHORTCUTS.undo)
    await expect.poll(() => projectTitles(page, seeded.projectId)).toEqual(seeded.titles.toSorted())
    for (const title of order) await expect(listRow(page, title)).toBeVisible()
  })
})
