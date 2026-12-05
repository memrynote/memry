// Archiving a project from its hub, as Electron's hub does it
// (apps/desktop/src/renderer/src/pages/project/index.tsx:221): the "Archive project" item in the
// hub's actions menu calls the dedicated `tasks_project_archive` command and confirms with a toast.
//
// The generic `tasks_project_update` path has no archived field, so an archive routed through it
// answers success and changes nothing. This spec is what catches that regression: the toast alone
// would still show, so it also proves the project leaves the sidebar and `tasks_project_list`,
// that its task is kept, and that all of it holds after a restart.
import type { Locator } from '../../harness/pw-compat/locator'
import type { Page } from '../../harness/pw-compat/page'
import { restart } from '../../harness/tauri-lifecycle'
import { test, expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { listTasks, ready, uniqueLabel } from '../tasks/task-specs'

interface ProjectMutation {
  success: boolean
  error?: string | null
  project?: { id: string } | null
}

async function listedProjectIds(page: Page): Promise<string[]> {
  const { projects } = await invoke<{ projects: { id: string }[] }>(page, 'tasks_project_list')
  return projects.map((project) => project.id)
}

async function archivedAt(page: Page, projectId: string): Promise<string | null> {
  const project = await invoke<{ archivedAt: string | null } | null>(page, 'tasks_project_get', {
    id: projectId
  })
  return project?.archivedAt ?? null
}

/**
 * The project's row in the sidebar's Projects list, expanded first: a fresh profile starts with
 * the section collapsed. The row is the dnd-kit sortable `menu-item`, which itself carries
 * `role="button"` and the project name, so a role query matches it and its inner button twice.
 */
async function sidebarProjectRow(page: Page, projectName: string): Promise<Locator> {
  const header = page.locator('button[aria-label^="Projects section, "]')
  await header.waitFor({ state: 'visible', timeout: 10_000 })
  if (((await header.getAttribute('aria-label')) ?? '').includes('collapsed')) {
    await header.click()
    await page
      .locator('button[aria-label^="Projects section, expanded"]')
      .waitFor({ state: 'visible', timeout: 5_000 })
  }
  return page
    .locator('#section-content-projects [data-sidebar="menu-item"]')
    .filter({ hasText: projectName })
}

test.describe('Archiving a project', () => {
  test('the hub archives the project, keeps its task, and the archive survives a restart', async ({
    app,
    page
  }) => {
    test.slow()
    await ready(page)

    const projectName = uniqueLabel('Archive Project')
    const taskTitle = uniqueLabel('Archive Task')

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

    const task = await invoke<{ success: boolean; task: { id: string } | null }>(
      page,
      'tasks_create',
      { input: { projectId, statusId: todo.id, title: taskTitle } }
    )
    if (!task.success || !task.task) throw new Error('task create failed')
    const taskId = task.task.id

    // Open the hub from the sidebar, the way a user reaches it.
    const projectRow = await sidebarProjectRow(page, projectName)
    await projectRow.locator('[data-sidebar="menu-button"]').click()
    await expect(page.getByRole('tab', { name: /^all\b/i })).toHaveAttribute(
      'aria-selected',
      'true'
    )

    await page.getByRole('button', { name: 'Project actions' }).click()
    await page.getByRole('menuitem', { name: 'Archive project' }).click()

    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: 'Project archived' })
    ).toBeVisible()
    await expect(projectRow).toHaveCount(0)

    await expect.poll(() => listedProjectIds(page)).not.toContain(projectId)
    expect(await archivedAt(page, projectId)).toBeTruthy()
    expect((await listTasks(page)).map((row) => row.id)).toContain(taskId)

    await restart(app)
    await ready(page)

    expect(await listedProjectIds(page)).not.toContain(projectId)
    expect(await archivedAt(page, projectId)).toBeTruthy()
    expect((await listTasks(page)).map((row) => row.id)).toContain(taskId)
    await expect(await sidebarProjectRow(page, projectName)).toHaveCount(0)
  })
})
