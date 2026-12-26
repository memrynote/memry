import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { formatDateKey } from '@/lib/task-utils'
import type { Task as UiTask } from '@/data/task-model'
import type { Project as UiProject } from '@/data/tasks-data'
import {
  deleteTaskKeepingSubtasks,
  tasksService,
  type TaskSubtasks
} from '@/services/tasks-service'
import { createLogger } from '@/lib/logger'
import { applyTaskUpdate } from '@/contexts/tasks/apply-task-update'
import {
  bumpTaskInvalidations,
  dbTaskToUiTask,
  hasDueOrStartDate,
  removeTaskFromCache,
  replaceOptimisticTaskInCache,
  suppressTaskEvent,
  taskKeys,
  updateDatedTaskIndexForTask,
  upsertTaskInCache
} from './task-cache-patch'
import {
  applyFieldsPatch,
  priorityReverseMap,
  toServiceRepeatConfig,
  toTaskUpdateInput
} from './task-update-input'
import { trackRendererError } from '@/lib/telemetry-diagnostics'

const log = createLogger('Tasks:Queries')

// Main's withDb converts domain failures into a RESOLVED { success: false }
// envelope, so `await tasksService.x(...)` alone never rejects on them — the
// failure would vanish untracked while a fallback refetch silently reverts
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

  const invalidateTasks = useCallback(() => {
    bumpTaskInvalidations()
    void queryClient.invalidateQueries({ queryKey: taskKeys.tasks() })
  }, [queryClient])

  const invalidateProjects = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: taskKeys.projects() })
  }, [queryClient])

  const invalidateWorkspace = useCallback(() => {
    invalidateTasks()
    invalidateProjects()
  }, [invalidateProjects, invalidateTasks])

  const addTask = useCallback(
    async (task: UiTask): Promise<string | null> => {
      setTasks((prev) => upsertTaskInCache(prev, task))
      const dated = hasDueOrStartDate(task)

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
        if (!reportEnvelopeFailure('task_create', result)) {
          invalidateTasks()
          return null
        }
        if (result.task) {
          const persisted = dbTaskToUiTask(result.task)
          const persistedDated = hasDueOrStartDate(persisted)
          suppressTaskEvent(queryClient, 'created', persisted.id, dated || persistedDated)
          updateDatedTaskIndexForTask(queryClient, persisted.id, persistedDated)
          setTasks((prev) => replaceOptimisticTaskInCache(prev, task.id, persisted))
          return persisted.id
        }
        return null
      } catch (error) {
        log.error('Failed to create task:', error)
        trackRendererError('task_create', error)
        invalidateTasks()
        return null
      }
    },
    [invalidateTasks, queryClient, setTasks]
  )

  const updateTask = useCallback(
    async (taskId: string, updates: Partial<UiTask>) => {
      const previousTask = queryClient
        .getQueryData<UiTask[]>(taskKeys.tasks())
        ?.find((candidate) => candidate.id === taskId)
      const wasDated = hasDueOrStartDate(previousTask)

      // A parent change also moves the id between the parents' `subtaskIds`, so
      // the tree redraws before the write settles.
      setTasks((prev) => {
        const current = prev.find((task) => task.id === taskId)
        if (!current) return prev
        const next = { ...current, ...updates }
        if (updates.fields) next.fields = applyFieldsPatch(current.fields, updates.fields)
        return applyTaskUpdate(prev, next, taskId)
      })

      try {
        if ('completedAt' in updates) {
          const { completedAt, ...otherUpdates } = updates
          let remainingUpdates: Partial<UiTask> = otherUpdates

          if (completedAt) {
            const completeResult = await tasksService.complete({
              id: taskId,
              completedAt: completedAt.toISOString()
            })
            if (!reportEnvelopeFailure('task_update', completeResult)) {
              invalidateTasks()
              return
            }

            const persistedTask = completeResult.task ? dbTaskToUiTask(completeResult.task) : null
            const nextOccurrenceDb = completeResult.nextOccurrenceTask ?? null
            const nextOccurrenceUi = nextOccurrenceDb ? dbTaskToUiTask(nextOccurrenceDb) : null
            const isDatedNow = persistedTask ? hasDueOrStartDate(persistedTask) : wasDated

            suppressTaskEvent(queryClient, 'completed', taskId, wasDated || isDatedNow)
            updateDatedTaskIndexForTask(queryClient, taskId, isDatedNow)

            if (persistedTask || nextOccurrenceUi) {
              setTasks((prev) => {
                let next = persistedTask ? upsertTaskInCache(prev, persistedTask) : prev
                if (nextOccurrenceUi) {
                  next = upsertTaskInCache(next, nextOccurrenceUi)
                }
                return next
              })
            }

            if (nextOccurrenceUi) {
              const nextDated = hasDueOrStartDate(nextOccurrenceUi)
              suppressTaskEvent(queryClient, 'created', nextOccurrenceUi.id, nextDated)
              updateDatedTaskIndexForTask(queryClient, nextOccurrenceUi.id, nextDated)
            } else if (
              completeResult.nextOccurrence?.id ||
              ((previousTask?.isRepeating || previousTask?.repeatConfig != null) && !persistedTask)
            ) {
              invalidateTasks()
            }

            if (
              persistedTask &&
              'statusId' in remainingUpdates &&
              remainingUpdates.statusId === persistedTask.statusId
            ) {
              const { statusId: _statusId, ...rest } = remainingUpdates
              void _statusId
              remainingUpdates = rest
            }
          } else {
            const uncompleteResult = await tasksService.uncomplete(taskId)
            if (!reportEnvelopeFailure('task_update', uncompleteResult)) {
              invalidateTasks()
              return
            }

            const persistedTask = uncompleteResult.task
              ? dbTaskToUiTask(uncompleteResult.task)
              : null
            const isDatedNow = persistedTask ? hasDueOrStartDate(persistedTask) : wasDated

            suppressTaskEvent(queryClient, 'updated', taskId, wasDated || isDatedNow)
            updateDatedTaskIndexForTask(queryClient, taskId, isDatedNow)

            if (persistedTask) {
              setTasks((prev) => upsertTaskInCache(prev, persistedTask))
              if (
                'statusId' in remainingUpdates &&
                remainingUpdates.statusId === persistedTask.statusId
              ) {
                const { statusId: _statusId, ...rest } = remainingUpdates
                void _statusId
                remainingUpdates = rest
              }
            }
          }

          if (Object.keys(remainingUpdates).length > 0) {
            const result = await tasksService.update(toTaskUpdateInput(taskId, remainingUpdates))
            if (!reportEnvelopeFailure('task_update', result)) {
              invalidateTasks()
              return
            }
            if (result.task) {
              const persisted = dbTaskToUiTask(result.task)
              const isDatedNow = hasDueOrStartDate(persisted)
              suppressTaskEvent(queryClient, 'updated', taskId, wasDated || isDatedNow)
              updateDatedTaskIndexForTask(queryClient, taskId, isDatedNow)
              setTasks((prev) => upsertTaskInCache(prev, persisted))
            }
          }

          return
        }

        if ('archivedAt' in updates) {
          const ack = updates.archivedAt
            ? await tasksService.archive(taskId)
            : await tasksService.unarchive(taskId)
          if (!reportEnvelopeFailure('task_update', ack)) {
            invalidateTasks()
            return
          }
          suppressTaskEvent(queryClient, 'updated', taskId, wasDated)

          const { archivedAt: _archivedAt, ...otherUpdates } = updates
          void _archivedAt

          if (Object.keys(otherUpdates).length > 0) {
            const result = await tasksService.update(toTaskUpdateInput(taskId, otherUpdates))
            if (!reportEnvelopeFailure('task_update', result)) {
              invalidateTasks()
              return
            }
            if (result.task) {
              const persisted = dbTaskToUiTask(result.task)
              const isDatedNow = hasDueOrStartDate(persisted)
              suppressTaskEvent(queryClient, 'updated', taskId, wasDated || isDatedNow)
              updateDatedTaskIndexForTask(queryClient, taskId, isDatedNow)
              setTasks((prev) => upsertTaskInCache(prev, persisted))
            }
          }

          return
        }

        const result = await tasksService.update(toTaskUpdateInput(taskId, updates))
        if (!reportEnvelopeFailure('task_update', result)) {
          invalidateTasks()
          return
        }

        if (result.task) {
          const persisted = dbTaskToUiTask(result.task)
          const isDatedNow = hasDueOrStartDate(persisted)
          suppressTaskEvent(queryClient, 'updated', taskId, wasDated || isDatedNow)
          updateDatedTaskIndexForTask(queryClient, taskId, isDatedNow)
          setTasks((prev) => upsertTaskInCache(prev, persisted))
        }
      } catch (error) {
        log.error('Failed to update task:', error)
        trackRendererError('task_update', error)
        invalidateTasks()
      }
    },
    [invalidateTasks, queryClient, setTasks]
  )

  /**
   * Deletes a task, its subtasks with it or, with `'promote'`, its direct subtasks moved up into
   * its place ("Keep subtasks") in the same write. Resolves false when the write failed; it
   * never rejects. A delete of a task whose promote is in flight waits for it in the service.
   */
  const deleteTask = useCallback(
    async (taskId: string, subtasks: TaskSubtasks = 'delete'): Promise<boolean> => {
      const previousTask = queryClient
        .getQueryData<UiTask[]>(taskKeys.tasks())
        ?.find((candidate) => candidate.id === taskId)
      const wasDated = hasDueOrStartDate(previousTask)

      setTasks((prev) => removeTaskFromCache(prev, taskId, subtasks === 'promote'))
      const ok = await sendDelete(taskId, subtasks)
      if (!ok) {
        invalidateTasks()
        return false
      }
      suppressTaskEvent(queryClient, 'deleted', taskId, wasDated)
      updateDatedTaskIndexForTask(queryClient, taskId, false)
      return true
    },
    [invalidateTasks, queryClient, setTasks]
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
        invalidateProjects()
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
    [invalidateProjects, setProjects]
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
        invalidateProjects()
        if (!result.success) {
          throw new Error(result.error ?? 'Failed to update project')
        }
      } catch (error) {
        log.error('Failed to update project:', error)
        trackRendererError('project_update', error)
        throw error
      }
    },
    [invalidateProjects, setProjects]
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
