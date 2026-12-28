import { useEffect } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { Task as UiTask } from '@/data/task-model'
import type { Project as UiProject } from '@/data/tasks-data'
import {
  onProjectChange,
  onTaskChange,
  tasksService,
  type Task,
  type TaskChange
} from '@/services/tasks-service'
import { createLogger } from '@/lib/logger'
import { onSyncedRecords, onSyncStatusChanged } from '@/services/sync-service'
import {
  bumpTaskInvalidations,
  consumeSuppressedTaskEvent,
  dbProjectToUiProject,
  dbStatusToUiStatus,
  dbTaskToUiTask,
  doesTaskEventAffectCalendar,
  getTaskInvalidations,
  hasDueOrStartDate,
  removeTaskFromCache,
  syncDatedTaskIndex,
  taskKeys,
  updateDatedTaskIndexForTask,
  upsertTaskInCache
} from './task-cache-patch'
import { trackRendererLog } from '@/lib/telemetry-diagnostics'

export { dbProjectToUiProject, dbTaskToUiTask, doesTaskEventAffectCalendar, taskKeys }
export { useTaskWorkspaceMutations } from './use-task-mutations'

const log = createLogger('Tasks:Queries')

/** Batch ceiling above which external task events fall back to a full workspace refetch. */
const INCREMENTAL_EVENT_BATCH_LIMIT = 10
/** Coalesce window for Tauri events arriving across separate macrotasks (e.g. bulk writes). */
const INCREMENTAL_EVENT_COALESCE_MS = 16
/**
 * Minimum age before window focus triggers a full background reconcile of all task pages and
 * project statuses. Local mutations and live Tauri/sync events keep the cache current in real
 * time; focus reconcile is only a safety net for dropped remote sync pages, so Alt-Tabbing
 * within this window avoids re-fetching 5+ task pages and 30+ status lists every focus.
 */
export const TASK_FOCUS_RECONCILE_INTERVAL_MS = 5 * 60 * 1000

function shouldReconcileOnWindowFocus(
  queryClient: QueryClient,
  query: { state: { dataUpdatedAt: number; isInvalidated: boolean } }
): boolean {
  if (query.state.isInvalidated || query.state.dataUpdatedAt === 0) return true
  const defaultStaleTime = queryClient.getDefaultOptions().queries?.staleTime
  // Zero/unset staleTime (e.g. test QueryClients) reconciles immediately on focus.
  if (typeof defaultStaleTime !== 'number' || defaultStaleTime <= 0) return true
  return Date.now() - query.state.dataUpdatedAt >= TASK_FOCUS_RECONCILE_INTERVAL_MS
}

interface WorkspaceSubscription {
  refCount: number
  cleanup: () => void
}

/**
 * One active task/project event subscription per vault QueryClient.
 * Keeps multiple callers of `useTaskWorkspaceData` on the same vault from registering duplicate
 * listeners or firing `onSyncedRecords`'s `onListening` invalidation on every page/widget mount.
 */
const subscriptionsByClient = new WeakMap<QueryClient, WorkspaceSubscription>()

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

const EMPTY_TASKS: UiTask[] = []
const EMPTY_PROJECTS: UiProject[] = []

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

export function useTaskWorkspaceData({ enabled = true }: { enabled?: boolean }) {
  const queryClient = useQueryClient()

  const projectsQuery = useQuery<UiProject[]>({
    queryKey: taskKeys.projects(),
    enabled,
    // Reconcile on window focus only after the safety-net interval (or if invalidated),
    // instead of firing N+1 status IPCs on every Alt-Tab.
    refetchOnWindowFocus: (query) => shouldReconcileOnWindowFocus(queryClient, query),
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

  const tasksQuery = useQuery<UiTask[]>({
    queryKey: taskKeys.tasks(),
    enabled,
    // Live task events and sync-settled reconcile keep this list current. Reconcile on
    // window focus only as a throttled safety net for dropped sync pages, not every focus.
    refetchOnWindowFocus: (query) => shouldReconcileOnWindowFocus(queryClient, query),
    queryFn: async ({ signal }): Promise<UiTask[]> => {
      const invalidationsBefore = getTaskInvalidations()
      let tasks = await listEveryTask(signal)
      if (getTaskInvalidations() !== invalidationsBefore) tasks = await listEveryTask(signal)
      const uiTasks = attachSubtaskIds(tasks.map(dbTaskToUiTask))
      syncDatedTaskIndex(queryClient, uiTasks)
      return uiTasks
    }
  })

  useEffect(() => {
    if (!enabled) return undefined

    const existing = subscriptionsByClient.get(queryClient)
    if (existing) {
      existing.refCount += 1
      return () => {
        existing.refCount -= 1
        if (existing.refCount <= 0) {
          subscriptionsByClient.delete(queryClient)
          existing.cleanup()
        }
      }
    }

    const invalidateTasks = (): void => {
      bumpTaskInvalidations()
      void queryClient.invalidateQueries({ queryKey: taskKeys.tasks() })
    }

    const invalidateProjects = (): void => {
      void queryClient.invalidateQueries({ queryKey: taskKeys.projects() })
    }

    const invalidateAll = (): void => {
      invalidateTasks()
      invalidateProjects()
    }

    let disposed = false
    let pendingFetchIds = new Set<string>()
    let flushTimer: ReturnType<typeof setTimeout> | null = null

    const flushPendingFetches = async (): Promise<void> => {
      flushTimer = null
      if (disposed) return
      const ids = [...pendingFetchIds]
      pendingFetchIds = new Set()
      if (ids.length === 0) return

      if (ids.length > INCREMENTAL_EVENT_BATCH_LIMIT || typeof tasksService.get !== 'function') {
        invalidateTasks()
        return
      }

      try {
        const fetched = await Promise.all(ids.map((id) => tasksService.get(id)))
        if (disposed) return
        bumpTaskInvalidations()
        let needsSubtreeRefresh = false
        queryClient.setQueryData(taskKeys.tasks(), (previous: UiTask[] | undefined) => {
          if (!previous) return previous
          let next = previous
          for (let i = 0; i < ids.length; i++) {
            const dbTask = fetched[i]
            if (dbTask) {
              const prior = next.find((candidate) => candidate.id === dbTask.id)
              if (prior && prior.projectId !== dbTask.projectId && prior.subtaskIds.length > 0) {
                // `bulk_move` updates subtasks in SQLite while announcing only the selected
                // parent id, so refresh the workspace to update its descendants too.
                needsSubtreeRefresh = true
              }
              const uiTask = dbTaskToUiTask(dbTask)
              next = upsertTaskInCache(next, uiTask)
              updateDatedTaskIndexForTask(queryClient, uiTask.id, hasDueOrStartDate(uiTask))
            } else {
              next = removeTaskFromCache(next, ids[i], false)
              updateDatedTaskIndexForTask(queryClient, ids[i], false)
            }
          }
          return next
        })
        if (needsSubtreeRefresh) {
          invalidateTasks()
        }
      } catch (error) {
        log.warn('Incremental task fetch failed, falling back to full refresh:', error)
        invalidateTasks()
      }
    }

    const handleTaskChange = (change?: TaskChange, id?: string): void => {
      if (!change || !id || change === 'reordered') {
        invalidateTasks()
        return
      }

      if (consumeSuppressedTaskEvent(queryClient, change, id)) {
        return
      }

      if (change === 'deleted') {
        bumpTaskInvalidations()
        queryClient.setQueryData(taskKeys.tasks(), (previous: UiTask[] | undefined) =>
          previous ? removeTaskFromCache(previous, id, false) : previous
        )
        // Defer pruning until all synchronous `onTaskDeleted` subscribers (calendar, day panel)
        // have observed whether the deleted task had a date.
        queueMicrotask(() => updateDatedTaskIndexForTask(queryClient, id, false))
        return
      }

      const cached = queryClient.getQueryData<UiTask[]>(taskKeys.tasks())
      if (!cached) {
        invalidateTasks()
        return
      }

      pendingFetchIds.add(id)
      if (flushTimer === null) {
        flushTimer = setTimeout(() => {
          void flushPendingFetches()
        }, INCREMENTAL_EVENT_COALESCE_MS)
      }
    }

    // A page of synced records sent before the listener went live names nobody, so the lists
    // are read again once it is — unless the initial cold-mount fetch is still in flight
    // with no settled data yet, in which case cancelling/doubling that initial 5-page +
    // N-project-status scan would fire every boot IPC twice.
    const reconcileOnSyncedListening = (): void => {
      const tasksState = queryClient.getQueryState(taskKeys.tasks())
      const projectsState = queryClient.getQueryState(taskKeys.projects())
      const tasksColdInFlight =
        (tasksState?.dataUpdateCount ?? 0) === 0 && tasksState?.fetchStatus === 'fetching'
      const projectsColdInFlight =
        (projectsState?.dataUpdateCount ?? 0) === 0 && projectsState?.fetchStatus === 'fetching'
      if (!tasksColdInFlight) invalidateTasks()
      if (!projectsColdInFlight) invalidateProjects()
    }
    const unsubscribeSyncedRecords = onSyncedRecords(
      ['task', 'project'],
      (items) => {
        if (items.some((item) => item.type === 'task')) invalidateTasks()
        if (items.some((item) => item.type === 'project')) invalidateProjects()
      },
      reconcileOnSyncedListening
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
      onTaskChange(['created', 'updated', 'deleted', 'completed', 'moved'], handleTaskChange),
      onTaskChange(['reordered'], invalidateTasks),
      onProjectChange(['created', 'updated', 'deleted'], invalidateProjects),
      unsubscribeSyncedRecords
    ]

    const subscription: WorkspaceSubscription = {
      refCount: 1,
      cleanup: () => {
        disposed = true
        if (flushTimer !== null) {
          clearTimeout(flushTimer)
          flushTimer = null
        }
        pendingFetchIds.clear()
        unsubscribers.forEach((unsubscribe) => unsubscribe())
      }
    }
    subscriptionsByClient.set(queryClient, subscription)

    return () => {
      subscription.refCount -= 1
      if (subscription.refCount <= 0) {
        subscriptionsByClient.delete(queryClient)
        subscription.cleanup()
      }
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
