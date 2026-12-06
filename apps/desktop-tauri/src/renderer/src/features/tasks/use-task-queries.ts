import { useCallback, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Project, ProjectWithStats, Status, Task } from '@memry/rpc/tasks'
import { parseRepeatEndDate } from '@memry/domain-tasks/parsing'
import { formatDateKey, parseDueDate } from '@/lib/task-utils'
import type { Task as UiTask, RepeatConfig as UiRepeatConfig } from '@/data/task-model'
import type { Project as UiProject, Status as UiStatus, StatusType } from '@/data/tasks-data'
import {
  deleteTaskKeepingSubtasks,
  onProjectChange,
  onTaskChange,
  tasksService,
  type TaskSubtasks
} from '@/services/tasks-service'
import { createLogger } from '@/lib/logger'
import { onSyncedRecords, onSyncStatusChanged } from '@/services/sync-service'
import { applyTaskUpdate } from '@/contexts/tasks/apply-task-update'
import {
  applyFieldsPatch,
  priorityReverseMap,
  toServiceRepeatConfig,
  toTaskUpdateInput
} from './task-update-input'
import { trackRendererError, trackRendererLog } from '@/lib/telemetry-diagnostics'

const log = createLogger('Tasks:Queries')

// Main's withDb converts domain failures into a RESOLVED { success: false }
// envelope, so `await tasksService.x(...)` alone never rejects on them — the
// failure would vanish untracked while invalidateWorkspace() silently reverts
// the optimistic edit.
/** Logs a failed envelope; returns whether the write succeeded. */
function reportEnvelopeFailure(
  action: string,
  result: { success: boolean; error?: string }
): boolean {
  if (result.success) return true
  const error = new Error(result.error ?? `${action} failed`)
  log.error(`Mutation failed: ${action}`, error)
  trackRendererError(action, error)
  return false
}

/** The cache without `taskId`; with `promote`, its direct subtasks moved up into its place. */
function withoutTask(tasks: UiTask[], taskId: string, promote: boolean): UiTask[] {
  const task = tasks.find((candidate) => candidate.id === taskId)
  const rest = tasks.filter((candidate) => candidate.id !== taskId)
  if (!promote || !task) return rest
  return rest.map((candidate) => {
    if (candidate.parentId === taskId) return { ...candidate, parentId: task.parentId }
    if (candidate.id !== task.parentId) return candidate
    const kept = candidate.subtaskIds.filter((id) => id !== taskId)
    return { ...candidate, subtaskIds: [...kept, ...task.subtaskIds] }
  })
}

/** `tasks_delete`; false when it was refused or failed, each logged. */
async function sendDelete(taskId: string, subtasks: TaskSubtasks): Promise<boolean> {
  try {
    const result =
      subtasks === 'promote'
        ? await deleteTaskKeepingSubtasks(taskId)
        : await tasksService.delete(taskId)
    return reportEnvelopeFailure('task_delete', result)
  } catch (error) {
    log.error('Failed to delete task:', { taskId, subtasks, error })
    trackRendererError('task_delete', error)
    return false
  }
}

/** `tasks_list` refuses a page over 1000, and 1000 is the page the perf_tasks p95 budget covers. */
const TASK_PAGE_SIZE = 1000

/**
 * Every live task, read 1000 at a time until `hasMore` is false. Tauri-only departure: Electron
 * reads one page and stops at 1000 (`apps/desktop/src/renderer/src/features/tasks/use-task-queries.ts:232`).
 * Every consumer (Tasks view groups, tab and sidebar counts, bulk select, a reminder's task) reads
 * this one list, so it holds every task rather than the pages scrolled so far. Ids already read are
 * skipped. A run TanStack cancelled stops before its next page.
 */
async function listEveryTask(signal: AbortSignal): Promise<Task[]> {
  const byId = new Map<string, Task>()
  for (let offset = 0; ; offset += TASK_PAGE_SIZE) {
    signal.throwIfAborted()
    const page = await tasksService.list({
      includeCompleted: true,
      includeArchived: true,
      limit: TASK_PAGE_SIZE,
      offset
    })
    for (const task of page.tasks) if (!byId.has(task.id)) byId.set(task.id, task)
    if (!page.hasMore || page.tasks.length === 0) return [...byId.values()]
  }
}

/**
 * Bumped by every task invalidation. A write between two pages can shift the offsets and drop a live
 * task from the read. On a refetch TanStack cancels the run and starts a new one, but during the
 * first load the invalidation joins the run in flight and is lost, so the read checks this instead.
 */
let taskInvalidations = 0

const EMPTY_TASKS: UiTask[] = []
const EMPTY_PROJECTS: UiProject[] = []

const priorityMap: Record<number, UiTask['priority']> = {
  0: 'none',
  1: 'low',
  2: 'medium',
  3: 'high',
  4: 'urgent'
}

export const taskKeys = {
  all: ['task-workspace'] as const,
  tasks: () => [...taskKeys.all, 'tasks'] as const,
  projects: () => [...taskKeys.all, 'projects'] as const
}

function dbStatusToUiStatus(dbStatus: Status): UiStatus {
  let type: StatusType = 'todo'
  if (dbStatus.isDone) {
    type = 'done'
  } else if (dbStatus.isDefault) {
    type = dbStatus.position === 0 ? 'todo' : 'in_progress'
  } else {
    type = 'in_progress'
  }

  return {
    id: dbStatus.id,
    name: dbStatus.name,
    color: dbStatus.color,
    type,
    order: dbStatus.position
  }
}

/** Persisted repeat config JSON: only frequency and endType are checked, the rest is passed through as stored. */
interface StoredRepeatConfig {
  frequency?: UiRepeatConfig['frequency']
  interval?: number
  daysOfWeek?: number[]
  monthlyType?: UiRepeatConfig['monthlyType']
  dayOfMonth?: number
  weekOfMonth?: number
  dayOfWeekForMonth?: number
  endType?: UiRepeatConfig['endType']
  endDate?: string
  endCount?: number
  completedCount?: number
  createdAt?: string
}

function dbRepeatConfigToUiRepeatConfig(dbConfig: unknown): UiRepeatConfig | null {
  if (!dbConfig || typeof dbConfig !== 'object') return null

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- persisted JSON written by older builds; field types are not validated, only frequency/endType presence
  const config = dbConfig as StoredRepeatConfig
  if (!config.frequency || !config.endType) return null

  return {
    frequency: config.frequency,
    interval: config.interval ?? 1,
    daysOfWeek: config.daysOfWeek,
    monthlyType: config.monthlyType,
    dayOfMonth: config.dayOfMonth,
    weekOfMonth: config.weekOfMonth,
    dayOfWeekForMonth: config.dayOfWeekForMonth,
    endType: config.endType,
    endDate: parseRepeatEndDate(config.endDate),
    endCount: config.endCount,
    completedCount: config.completedCount ?? 0,
    createdAt: config.createdAt ? new Date(config.createdAt) : new Date()
  }
}

export function dbTaskToUiTask(dbTask: Task): UiTask {
  return {
    id: dbTask.id,
    title: dbTask.title,
    description: dbTask.description ?? '',
    projectId: dbTask.projectId,
    statusId: dbTask.statusId ?? '',
    priority: priorityMap[dbTask.priority as number] ?? 'none',
    startDate: dbTask.startDate ? parseDueDate(dbTask.startDate) : null,
    dueDate: dbTask.dueDate ? parseDueDate(dbTask.dueDate) : null,
    dueTime: dbTask.dueTime,
    durationMinutes: dbTask.durationMinutes ?? null,
    isRepeating: !!dbTask.repeatConfig,
    repeatConfig: dbRepeatConfigToUiRepeatConfig(dbTask.repeatConfig),
    repeatFrom: dbTask.repeatFrom ?? null,
    linkedNoteIds: dbTask.linkedNoteIds ?? [],
    linkedCanvasIds: dbTask.linkedCanvasIds ?? [],
    sourceNoteId: dbTask.sourceNoteId ?? null,
    tags: dbTask.tags ?? [],
    fields: dbTask.fields ?? {},
    parentId: dbTask.parentId,
    subtaskIds: [],
    createdAt: new Date(dbTask.createdAt),
    completedAt: dbTask.completedAt ? new Date(dbTask.completedAt) : null,
    archivedAt: dbTask.archivedAt ? new Date(dbTask.archivedAt) : null
  }
}

function attachSubtaskIds(tasks: UiTask[]): UiTask[] {
  const subtasksByParent = new Map<string, UiTask[]>()

  for (const task of tasks) {
    if (!task.parentId) continue
    const existing = subtasksByParent.get(task.parentId) ?? []
    existing.push(task)
    subtasksByParent.set(task.parentId, existing)
  }

  return tasks.map((task) => {
    const subtasks = subtasksByParent.get(task.id)
    if (!subtasks || subtasks.length === 0) return task

    const sortedSubtaskIds = subtasks
      .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .map((subtask) => subtask.id)

    return {
      ...task,
      subtaskIds: sortedSubtaskIds
    }
  })
}

export function dbProjectToUiProject(
  dbProject: Project | ProjectWithStats | (Project & { statuses: Status[] })
): UiProject {
  return {
    id: dbProject.id,
    name: dbProject.name,
    description: dbProject.description ?? '',
    icon: dbProject.icon ?? 'folder',
    color: dbProject.color,
    statuses:
      'statuses' in dbProject && Array.isArray(dbProject.statuses)
        ? dbProject.statuses.map(dbStatusToUiStatus)
        : [],
    isDefault: dbProject.isInbox,
    isArchived: !!dbProject.archivedAt,
    createdAt: new Date(dbProject.createdAt),
    taskCount: 'taskCount' in dbProject ? dbProject.taskCount : 0
  }
}

export function useTaskWorkspaceData({ enabled = true }: { enabled?: boolean }) {
  const queryClient = useQueryClient()

  const projectsQuery = useQuery({
    queryKey: taskKeys.projects(),
    enabled,
    // Opted out of the app-wide `refetchOnWindowFocus: false` default for the
    // same reason as the tasks query below.
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<UiProject[]> => {
      const projectsResponse = await tasksService.listProjects()
      const baseProjects = projectsResponse.projects.map(dbProjectToUiProject)

      // A failed statuses read fails the whole query. Caching the project with no
      // statuses as a success would drop its kanban columns until the next
      // invalidation; an error keeps the last good list on screen and retries.
      return Promise.all(
        baseProjects.map(async (project) => {
          try {
            const statuses = await tasksService.listStatuses(project.id)
            return {
              ...project,
              statuses: statuses.map(dbStatusToUiStatus)
            }
          } catch (error) {
            log.warn(`Failed to load statuses for project ${project.id}:`, error)
            trackRendererLog('warn', 'load_statuses', 'TaskQueries')
            throw error
          }
        })
      )
    }
  })

  const tasksQuery = useQuery({
    queryKey: taskKeys.tasks(),
    enabled,
    // This list is refreshed purely by events, and a pull on a second machine
    // is the only writer the user cannot see. One dropped page of synced
    // records leaves it stale forever, because the app-wide default is
    // `refetchOnWindowFocus: false` and there is no interval. Coming back to
    // the window is the cheapest reconcile point we have; the query reads
    // local SQLite.
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<UiTask[]> => {
      const invalidationsBefore = taskInvalidations
      let tasks = await listEveryTask(signal)
      if (taskInvalidations !== invalidationsBefore) tasks = await listEveryTask(signal)
      return attachSubtaskIds(tasks.map(dbTaskToUiTask))
    }
  })

  useEffect(() => {
    if (!enabled) return undefined

    const invalidateTasks = (): void => {
      taskInvalidations += 1
      void queryClient.invalidateQueries({ queryKey: taskKeys.tasks() })
    }

    const invalidateProjects = (): void => {
      void queryClient.invalidateQueries({ queryKey: taskKeys.projects() })
    }

    const invalidateAll = (): void => {
      invalidateTasks()
      invalidateProjects()
    }

    // A page of synced records sent before the listener went live names nobody, so the lists
    // are read again once it is.
    const unsubscribeSyncedRecords = onSyncedRecords(
      ['task', 'project'],
      (items) => {
        if (items.some((item) => item.type === 'task')) invalidateTasks()
        if (items.some((item) => item.type === 'project')) invalidateProjects()
      },
      invalidateAll
    )

    // A window that never loses focus never reaches the refetchOnWindowFocus
    // reconcile above, so a dropped page of synced records would still strand
    // the list until restart. A sync leaving the `syncing` state is the other
    // reconcile point, and it fires at most once per sync rather than once per
    // page.
    let wasSyncing = false
    const unsubscribeSyncSettled = onSyncStatusChanged((event) => {
      const syncing = event.status === 'syncing'
      if (wasSyncing && !syncing) invalidateAll()
      wasSyncing = syncing
    })

    const unsubscribers = [
      unsubscribeSyncSettled,
      onTaskChange(['created', 'updated', 'deleted', 'completed'], invalidateAll),
      onTaskChange(['reordered'], invalidateTasks),
      onProjectChange(['created', 'updated', 'deleted'], invalidateProjects),
      unsubscribeSyncedRecords
    ]

    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe())
    }
  }, [enabled, queryClient])

  return {
    tasks: tasksQuery.data ?? EMPTY_TASKS,
    projects: projectsQuery.data ?? EMPTY_PROJECTS,
    isLoading: tasksQuery.isLoading || projectsQuery.isLoading,
    error: tasksQuery.error ?? projectsQuery.error ?? null,
    refetch: (): void => {
      void tasksQuery.refetch()
      void projectsQuery.refetch()
    }
  }
}

export function useTaskWorkspaceMutations() {
  const queryClient = useQueryClient()

  const setTasks = useCallback(
    (updater: UiTask[] | ((prev: UiTask[]) => UiTask[])) => {
      queryClient.setQueryData(taskKeys.tasks(), (previous: UiTask[] | undefined) => {
        const current = previous ?? []
        return typeof updater === 'function' ? updater(current) : updater
      })
    },
    [queryClient]
  )

  const setProjects = useCallback(
    (updater: UiProject[] | ((prev: UiProject[]) => UiProject[])) => {
      queryClient.setQueryData(taskKeys.projects(), (previous: UiProject[] | undefined) => {
        const current = previous ?? []
        return typeof updater === 'function' ? updater(current) : updater
      })
    },
    [queryClient]
  )

  const invalidateWorkspace = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: taskKeys.tasks() })
    void queryClient.invalidateQueries({ queryKey: taskKeys.projects() })
  }, [queryClient])

  const addTask = useCallback(
    async (task: UiTask): Promise<string | null> => {
      setTasks((prev) => [...prev, task])

      try {
        const result = await tasksService.create({
          projectId: task.projectId,
          title: task.title,
          description: task.description || null,
          priority: priorityReverseMap[task.priority] ?? 0,
          statusId: task.statusId || null,
          parentId: task.parentId || null,
          startDate: task.startDate ? formatDateKey(task.startDate) : null,
          dueDate: task.dueDate ? formatDateKey(task.dueDate) : null,
          dueTime: task.dueTime || null,
          durationMinutes: task.dueTime ? (task.durationMinutes ?? null) : null,
          isRepeating: task.isRepeating,
          repeatConfig: toServiceRepeatConfig(task.repeatConfig),
          repeatFrom: task.repeatFrom ?? null,
          tags: task.tags,
          linkedNoteIds: task.linkedNoteIds,
          linkedCanvasIds: task.linkedCanvasIds,
          fields: task.fields
        })
        reportEnvelopeFailure('task_create', result)
        invalidateWorkspace()
        // The stored id, which is not the optimistic one: callers that attach
        // records to the new task (reminders) need this one.
        return result.success ? (result.task?.id ?? null) : null
      } catch (error) {
        log.error('Failed to create task:', error)
        trackRendererError('task_create', error)
        return null
      }
    },
    [invalidateWorkspace, setTasks]
  )

  const updateTask = useCallback(
    async (taskId: string, updates: Partial<UiTask>) => {
      // A parent change also moves the id between the parents' `subtaskIds`, so
      // the tree redraws before the refetch lands.
      setTasks((prev) => {
        const current = prev.find((task) => task.id === taskId)
        if (!current) return prev
        const next = { ...current, ...updates }
        if (updates.fields) next.fields = applyFieldsPatch(current.fields, updates.fields)
        return applyTaskUpdate(prev, next, taskId)
      })

      try {
        if ('completedAt' in updates) {
          if (updates.completedAt) {
            reportEnvelopeFailure(
              'task_update',
              await tasksService.complete({
                id: taskId,
                completedAt: updates.completedAt.toISOString()
              })
            )
          } else {
            reportEnvelopeFailure('task_update', await tasksService.uncomplete(taskId))
          }

          const { completedAt: _completedAt, ...otherUpdates } = updates
          void _completedAt

          if (Object.keys(otherUpdates).length > 0) {
            const result = await tasksService.update(toTaskUpdateInput(taskId, otherUpdates))
            reportEnvelopeFailure('task_update', result)
          }

          invalidateWorkspace()
          return
        }

        if ('archivedAt' in updates) {
          if (updates.archivedAt) {
            reportEnvelopeFailure('task_update', await tasksService.archive(taskId))
          } else {
            reportEnvelopeFailure('task_update', await tasksService.unarchive(taskId))
          }

          const { archivedAt: _archivedAt, ...otherUpdates } = updates
          void _archivedAt

          if (Object.keys(otherUpdates).length > 0) {
            const result = await tasksService.update(toTaskUpdateInput(taskId, otherUpdates))
            reportEnvelopeFailure('task_update', result)
          }

          invalidateWorkspace()
          return
        }

        const result = await tasksService.update(toTaskUpdateInput(taskId, updates))
        reportEnvelopeFailure('task_update', result)

        invalidateWorkspace()
      } catch (error) {
        log.error('Failed to update task:', error)
        trackRendererError('task_update', error)
      }
    },
    [invalidateWorkspace, setTasks]
  )

  /**
   * Deletes a task, its subtasks with it or, with `'promote'`, its direct subtasks moved up into
   * its place ("Keep subtasks") in the same write. Resolves false when the write failed; it
   * never rejects. A delete of a task whose promote is in flight waits for it in the service.
   */
  const deleteTask = useCallback(
    async (taskId: string, subtasks: TaskSubtasks = 'delete'): Promise<boolean> => {
      setTasks((prev) => withoutTask(prev, taskId, subtasks === 'promote'))
      const ok = await sendDelete(taskId, subtasks)
      invalidateWorkspace()
      return ok
    },
    [invalidateWorkspace, setTasks]
  )

  const addProject = useCallback(
    async (project: UiProject) => {
      setProjects((prev) => [...prev, project])

      try {
        const result = await tasksService.createProject({
          name: project.name,
          description: project.description || null,
          color: project.color,
          icon: project.icon || null,
          statuses:
            project.statuses.length >= 2
              ? project.statuses.map((status) => ({
                  name: status.name,
                  color: status.color,
                  type: status.type,
                  order: status.order
                }))
              : undefined
        })
        invalidateWorkspace()
        // Rethrow so callers hit their catch (error toast) instead of showing a
        // success toast — and quick-create stops selecting a phantom project id.
        if (!result.success) {
          throw new Error(result.error ?? 'Failed to create project')
        }
      } catch (error) {
        log.error('Failed to create project:', error)
        trackRendererError('project_create', error)
        throw error
      }
    },
    [invalidateWorkspace, setProjects]
  )

  const updateProject = useCallback(
    async (projectId: string, updates: Partial<UiProject>) => {
      setProjects((prev) =>
        prev.map((project) => (project.id === projectId ? { ...project, ...updates } : project))
      )

      try {
        const result = await tasksService.updateProject({
          id: projectId,
          name: updates.name,
          description: updates.description ?? undefined,
          color: updates.color,
          icon: updates.icon ?? undefined,
          statuses: updates.statuses?.map((status) => ({
            id: status.id,
            name: status.name,
            color: status.color,
            type: status.type,
            order: status.order
          }))
        })
        invalidateWorkspace()
        if (!result.success) {
          throw new Error(result.error ?? 'Failed to update project')
        }
      } catch (error) {
        log.error('Failed to update project:', error)
        trackRendererError('project_update', error)
        throw error
      }
    },
    [invalidateWorkspace, setProjects]
  )

  const deleteProject = useCallback(
    async (projectId: string) => {
      setProjects((prev) => prev.filter((project) => project.id !== projectId))

      try {
        const result = await tasksService.deleteProject(projectId)
        invalidateWorkspace()
        if (!result.success) {
          throw new Error(result.error ?? 'Failed to delete project')
        }
      } catch (error) {
        log.error('Failed to delete project:', error)
        trackRendererError('project_delete', error)
        throw error
      }
    },
    [invalidateWorkspace, setProjects]
  )

  return {
    setTasks,
    setProjects,
    addTask,
    updateTask,
    deleteTask,
    addProject,
    updateProject,
    deleteProject
  }
}
