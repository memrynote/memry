// Deleting a project from its sidebar menu (#3517). Electron's sidebar deletes through the
// project modal (`apps/desktop/src/renderer/src/components/app-sidebar.tsx:390-394`), and its
// `tasks:project-delete` handler (`electron-final:src/main/ipc/tasks-handlers.ts:220-227`) is the
// `tasks_project_delete` command here.
//
// The confirm dialog makes a promise about data: "Tasks in this project are deleted. Your notes,
// events, and files stay in your vault." So the spec seeds a project with two tasks and a linked
// note, checks the dialog counts both tasks, checks Cancel changes nothing, then confirms and
// checks the tasks are gone while the note's file keeps its body. A restart reads all of it back
// from disk, since the renderer's caches could otherwise answer for the database.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { navigateTo, SELECTORS, showAllTasksScope } from '../../harness/app-helpers'
import { createNote, getNote } from '../../harness/notes'
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { createTaskInDb, listTasks, noteFile, ready, uniqueLabel } from '../tasks/task-specs'

interface ProjectMutation {
  success: boolean
  error?: string | null
  project?: { id: string } | null
}

interface TaskMutation {
  success: boolean
  error?: string | null
  task: { id: string } | null
}

interface Seeded {
  projectId: string
  taskTitles: string[]
  /** An Inbox task: its row proves the Tasks view has rendered when the deleted rows are absent. */
  sentinelTitle: string
  noteId: string
  notePath: string
  noteBody: string
  bodyLine: string
}

async function seed(page: Page, vaultPath: string, projectName: string): Promise<Seeded> {
  const created = await invoke<ProjectMutation>(page, 'tasks_project_create', {
    input: {
      name: projectName,
      color: '#6366f1',
      statuses: [
        { name: 'To Do', color: '#6b7280', type: 'todo', order: 0 },
        { name: 'Done', color: '#10b981', type: 'done', order: 1 }
      ]
    }
  })
  if (!created.success || !created.project) {
    throw new Error(created.error ?? 'project create failed')
  }
  const projectId = created.project.id

  const statuses = await invoke<{ id: string; name: string }[]>(page, 'tasks_status_list', {
    projectId
  })
  const todo = statuses.find((status) => status.name === 'To Do')
  if (!todo) throw new Error('todo status missing')

  const taskTitles = [uniqueLabel('Delete Task One'), uniqueLabel('Delete Task Two')]
  for (const title of taskTitles) {
    const task = await invoke<TaskMutation>(page, 'tasks_create', {
      input: { projectId, statusId: todo.id, title }
    })
    if (!task.success || !task.task) throw new Error(task.error ?? 'task create failed')
  }

  const sentinelTitle = uniqueLabel('Delete Sentinel')
  await createTaskInDb(page, sentinelTitle)

  const bodyLine = uniqueLabel('Body that outlives the project')
  const note = await createNote(page, { title: uniqueLabel('Delete Note'), content: bodyLine })
  if (!note.id) throw new Error('note create failed')
  const linked = await invoke<ProjectMutation>(page, 'tasks_project_link_item', {
    input: { projectId, itemType: 'note', itemId: note.id }
  })
  if (!linked.success) throw new Error(linked.error ?? 'link failed')

  // The body is read once the link has landed in the note's file, so the comparison after the
  // delete is against the note as the project left it, not as it was created.
  await expect.poll(() => noteFile(vaultPath, note.path)).toContain(projectName)
  const stored = await getNote(page, note.id)
  if (!stored?.path) throw new Error('note path missing')

  return {
    projectId,
    taskTitles,
    sentinelTitle,
    noteId: note.id,
    notePath: stored.path,
    noteBody: stored.content,
    bodyLine
  }
}

const projectIds = async (page: Page): Promise<string[]> =>
  (await invoke<{ projects: { id: string }[] }>(page, 'tasks_project_list')).projects.map(
    (project) => project.id
  )

const liveTaskTitles = async (page: Page, titles: string[]): Promise<string[]> =>
  (await listTasks(page)).map((task) => task.title).filter((title) => titles.includes(title))

/** The project's row in the sidebar's Projects section, expanded first when it starts collapsed. */
async function sidebarRow(page: Page, projectName: string): Promise<Locator> {
  const section = page.locator('button[aria-label^="Projects section, "]')
  await section.waitFor({ state: 'visible', timeout: 10000 })
  if (((await section.getAttribute('aria-label')) ?? '').includes('collapsed')) {
    await section.click()
    await page
      .locator('button[aria-label^="Projects section, expanded"]')
      .waitFor({ state: 'visible', timeout: 5000 })
  }
  return page.locator('[data-sidebar="menu-item"]').filter({ hasText: projectName })
}

/** Opens the project's settings from its sidebar menu and starts Delete Project there. */
async function openDeleteDialog(page: Page, row: Locator): Promise<Locator> {
  await row.locator('[data-sidebar="menu-button"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  const modal = page.getByRole('dialog').filter({ hasText: 'Delete Project' })
  await expect(modal).toBeVisible()
  await modal.getByRole('button', { name: 'Delete Project', exact: true }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toBeVisible()
  return confirm
}

async function taskRows(page: Page, titles: string[]): Promise<number> {
  let count = 0
  for (const title of titles) {
    count += await page.locator(SELECTORS.taskItem).filter({ hasText: title }).count()
  }
  return count
}

/** Both tasks gone from the store and the Tasks view; the note's file and body still there. */
async function expectDeleted(page: Page, vaultPath: string, seeded: Seeded): Promise<void> {
  await expect.poll(() => projectIds(page)).not.toContain(seeded.projectId)
  await expect.poll(() => liveTaskTitles(page, seeded.taskTitles)).toEqual([])

  await navigateTo(page, 'tasks')
  await page.getByRole('combobox', { name: 'Task views' }).waitFor({ state: 'visible' })
  await showAllTasksScope(page)
  await expect(
    page.locator(SELECTORS.taskItem).filter({ hasText: seeded.sentinelTitle }).first()
  ).toBeVisible()
  expect(await taskRows(page, seeded.taskTitles)).toBe(0)
  expect(await liveTaskTitles(page, [seeded.sentinelTitle])).toEqual([seeded.sentinelTitle])

  const file = join(vaultPath, seeded.notePath)
  expect(existsSync(file)).toBe(true)
  expect(readFileSync(file, 'utf8')).toContain(seeded.bodyLine)
  expect((await getNote(page, seeded.noteId))?.content).toBe(seeded.noteBody)
}

test.describe('Deleting a project', () => {
  test('Delete Project removes the project and its tasks and leaves the linked note', async ({
    app,
    page,
    testVaultPath
  }) => {
    await ready(page)

    const projectName = uniqueLabel('Delete Project')
    const seeded = await seed(page, testVaultPath, projectName)

    // The Tasks view shows both tasks first, so their absence later is the delete's doing.
    await navigateTo(page, 'tasks')
    await page.getByRole('combobox', { name: 'Task views' }).waitFor({ state: 'visible' })
    await showAllTasksScope(page)
    await expect.poll(() => taskRows(page, seeded.taskTitles)).toBe(2)

    const row = await sidebarRow(page, projectName)
    await expect(row).toHaveCount(1)
    // The dialog counts from the sidebar's project, so wait for the badge to carry both tasks.
    await expect(row.locator('[data-sidebar="menu-badge"]')).toHaveText('2')

    // Cancel: nothing changes.
    const cancelled = await openDeleteDialog(page, row)
    await expect(cancelled).toContainText('This project has 2 tasks.')
    await expect(cancelled).toContainText(
      'Tasks in this project are deleted. Your notes, events, and files stay in your vault.'
    )
    await cancelled.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    const modal = page.getByRole('dialog').filter({ hasText: 'Delete Project' })
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(modal).toHaveCount(0)

    expect(await projectIds(page)).toContain(seeded.projectId)
    expect((await liveTaskTitles(page, seeded.taskTitles)).toSorted()).toEqual(
      seeded.taskTitles.toSorted()
    )
    await expect(row).toHaveCount(1)
    expect(await taskRows(page, seeded.taskTitles)).toBe(2)
    expect(noteFile(testVaultPath, seeded.notePath)).toContain(projectName)

    // Confirm: the project leaves the sidebar, its tasks leave Tasks, the note stays.
    const confirm = await openDeleteDialog(page, row)
    await confirm.getByRole('button', { name: 'Delete Project', exact: true }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(page.getByRole('dialog').filter({ hasText: 'Delete Project' })).toHaveCount(0)
    await expect(row).toHaveCount(0)
    await expectDeleted(page, testVaultPath, seeded)

    await restart(app)
    await ready(page)
    await expect(await sidebarRow(page, projectName)).toHaveCount(0)
    await expectDeleted(page, testVaultPath, seeded)
  })
})
