// Custom statuses, task moves, bulk actions, saved filters and the Kanban board, ported from
// Electron's `tasks-kanban.e2e.ts` (Step 21, #3538). Electron's `window.api.tasks.*` and
// `window.api.savedFilters.*` calls are the `tasks_*` and `saved_filters_*` commands.
import { navigateTo, showAllTasksScope } from '../../harness/app-helpers'
import type { Page } from '../../harness/pw-compat/page'
import { expect } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'
import { ready, test, uniqueLabel } from './task-specs'

interface Mutation {
  success: boolean
  error?: string | null
  task?: { id: string; title: string } | null
  project?: { id: string } | null
}

interface SavedFilterMutation {
  success: boolean
  error?: string | null
  savedFilter: { id: string; name: string } | null
}

interface SavedFilterList {
  savedFilters: { id: string; name: string }[]
}

function createTask(page: Page, input: Record<string, unknown>): Promise<Mutation> {
  return invoke<Mutation>(page, 'tasks_create', { input })
}

test.describe('Tasks and Kanban E2E', () => {
  test('covers custom statuses, task moves, bulk actions, saved filters, and Kanban rendering', async ({
    page
  }) => {
    await ready(page)

    const projectName = uniqueLabel('Project')
    const activeTaskTitle = uniqueLabel('Kanban Task')
    const movedTaskTitle = uniqueLabel('Moved Task')
    const completedTaskTitle = uniqueLabel('Completed Task')
    const filterName = uniqueLabel('Saved Filter')

    const projectResult = await invoke<Mutation>(page, 'tasks_project_create', {
      input: {
        name: projectName,
        description: 'Advanced E2E project',
        color: '#3b82f6',
        icon: 'FolderKanban',
        statuses: [
          { name: 'Backlog', color: '#6b7280', type: 'todo', order: 0 },
          { name: 'Doing', color: '#f59e0b', type: 'in_progress', order: 1 },
          { name: 'Done', color: '#10b981', type: 'done', order: 2 }
        ]
      }
    })
    if (!projectResult.success || !projectResult.project) {
      throw new Error(projectResult.error ?? 'project create failed')
    }

    const projectId = projectResult.project.id
    const statuses = await invoke<{ id: string; name: string }[]>(page, 'tasks_status_list', {
      projectId
    })
    const backlog = statuses.find((status) => status.name === 'Backlog')
    const doing = statuses.find((status) => status.name === 'Doing')
    if (!backlog || !doing) throw new Error('project statuses missing')

    const base = { projectId, statusId: backlog.id, tags: ['e2e-tasks'] }
    const activeTask = await createTask(page, { ...base, title: activeTaskTitle, priority: 4 })
    const movedTask = await createTask(page, { ...base, title: movedTaskTitle, priority: 3 })
    const completedTask = await createTask(page, {
      ...base,
      title: completedTaskTitle,
      priority: 2
    })
    if (!activeTask.success || !activeTask.task || !movedTask.success || !movedTask.task) {
      throw new Error('task create failed')
    }
    if (!completedTask.success || !completedTask.task) throw new Error('task create failed')

    await invoke(page, 'tasks_move', {
      input: {
        taskId: movedTask.task.id,
        targetProjectId: projectId,
        targetStatusId: doing.id,
        targetParentId: null,
        position: 1
      }
    })
    const moved = await invoke<{ statusId: string | null } | null>(page, 'tasks_get', {
      id: movedTask.task.id
    })
    const bulkComplete = await invoke<{ success: boolean; count: number }>(
      page,
      'tasks_bulk_complete',
      { input: { ids: [movedTask.task.id, completedTask.task.id] } }
    )
    const bulkArchive = await invoke<{ success: boolean; count: number }>(
      page,
      'tasks_bulk_archive',
      { input: { ids: [completedTask.task.id] } }
    )
    const taskList = await invoke<{ tasks: { id: string }[] }>(page, 'tasks_list', {
      input: {
        projectId,
        includeCompleted: true,
        includeArchived: true,
        search: 'E2E',
        limit: 20
      }
    })

    const savedFilter = await invoke<SavedFilterMutation>(page, 'saved_filters_create', {
      input: {
        name: filterName,
        config: {
          filters: {
            search: 'E2E',
            projectIds: [projectId],
            priorities: ['urgent'],
            dueDate: { type: 'any', customStart: null, customEnd: null },
            tags: [],
            statusIds: [doing.id],
            completion: 'all',
            repeatType: 'all',
            hasTime: 'all'
          },
          sort: { field: 'priority', direction: 'desc' },
          starred: true
        }
      }
    })
    if (!savedFilter.success || !savedFilter.savedFilter) {
      throw new Error(savedFilter.error ?? 'saved filter create failed')
    }
    const updatedFilter = await invoke<SavedFilterMutation>(page, 'saved_filters_update', {
      input: { id: savedFilter.savedFilter.id, name: `${filterName} Updated` }
    })
    const filtersAfterUpdate = await invoke<SavedFilterList>(page, 'saved_filters_list')
    await invoke(page, 'saved_filters_delete', { id: savedFilter.savedFilter.id })
    const filtersAfterDelete = await invoke<SavedFilterList>(page, 'saved_filters_list')

    expect(moved?.statusId).toBe(doing.id)
    expect(bulkComplete).toMatchObject({ success: true, count: 2 })
    expect(bulkArchive).toMatchObject({ success: true, count: 1 })
    expect(taskList.tasks.map((task) => task.id)).toContain(activeTask.task.id)
    expect(updatedFilter.savedFilter).toMatchObject({ name: `${filterName} Updated` })
    expect(filtersAfterUpdate.savedFilters.map((filter) => filter.name)).toContain(
      `${filterName} Updated`
    )
    expect(filtersAfterDelete.savedFilters.map((filter) => filter.name)).not.toContain(
      `${filterName} Updated`
    )

    await navigateTo(page, 'tasks')
    await showAllTasksScope(page)
    await page.getByRole('radio', { name: 'Kanban view' }).click()
    await expect(page.getByLabel('Kanban board')).toBeVisible()
    await expect(page.getByRole('button', { name: activeTask.task.title })).toBeVisible()
  })
})
