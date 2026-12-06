import { useCallback } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { getDefaultTodoStatus, getDefaultDoneStatus, formatDateShort } from '@/lib/task-utils'
import { buildTaskTree } from '@memry/domain-tasks/tree'
import { parseDateKey } from '@memry/domain-tasks/parsing'
import { completeTask, restoreTasks, undoCompletion } from '@/services/tasks-service'
import { createLogger } from '@/lib/logger'

const log = createLogger('Hook:UndoableTaskActions')

export const UNDOABLE_FIELDS = new Set([
  'parentId',
  'priority',
  'statusId',
  'dueDate',
  'dueTime',
  'projectId',
  'archivedAt'
])

export interface UseUndoableTaskActionsOptions {
  tasks: Task[]
  projects: Project[]
  /** May resolve with the stored task id; `createTask` passes it through. */
  addTask: (task: Task) => void | Promise<string | null>
  updateTask: (taskId: string, updates: Partial<Task>) => void
  /**
   * `'promote'` moves the direct subtasks up into the task's place in the same write. Resolves
   * false when the delete failed.
   */
  deleteTask: (taskId: string, subtasks?: 'promote') => void | Promise<boolean>
  registerUndo: (description: string, undoFn: () => void) => string
  removeUndoEntry: (id: string) => void
}

export interface UseUndoableTaskActionsReturn {
  /** Resolves with the stored task id when `addTask` reports one, else null. */
  createTask: (task: Task) => Promise<string | null>
  /** `subtasks`: what happens to the task's subtasks (default: deleted with it). */
  deleteTask: (taskId: string, subtasks?: 'keep' | 'delete') => void
  completeTask: (taskId: string) => void
  uncompleteTask: (taskId: string) => void
  archiveTask: (taskId: string) => void
  updateTaskWithUndo: (taskId: string, updates: Partial<Task>) => void
}

export const useUndoableTaskActions = ({
  tasks,
  projects,
  addTask,
  updateTask,
  deleteTask,
  registerUndo,
  removeUndoEntry
}: UseUndoableTaskActionsOptions): UseUndoableTaskActionsReturn => {
  const { t } = useT('tasks')
  const { t: tCommon } = useT('common')

  const findTask = useCallback(
    (taskId: string): Task | undefined => tasks.find((candidate) => candidate.id === taskId),
    [tasks]
  )

  const findProject = useCallback(
    (projectId: string): Project | undefined => projects.find((p) => p.id === projectId),
    [projects]
  )

  // ========== CREATE ==========

  const createTaskWithUndo = useCallback(
    (task: Task): Promise<string | null> => {
      const created = addTask(task)
      registerUndo(`Create "${task.title}"`, () => {
        void deleteTask(task.id)
      })
      return created instanceof Promise ? created : Promise.resolve(null)
    },
    [addTask, deleteTask, registerUndo]
  )

  // ========== DELETE ==========

  const deleteTaskWithUndo = useCallback(
    (taskId: string, subtasks: 'keep' | 'delete' = 'delete'): void => {
      const task = findTask(taskId)
      if (!task) return

      const tree = buildTaskTree(tasks)
      const children = tree.childrenOf(taskId)
      // Parent before child, so an undo can recreate them top-down.
      const branch =
        subtasks === 'delete'
          ? tree
              .descendantIds(taskId)
              .map((id) => findTask(id))
              .filter((found): found is Task => found !== undefined)
          : []

      const branchRemoved = Promise.all(
        [...branch].toReversed().map((descendant) => Promise.resolve(deleteTask(descendant.id)))
      )
      // "Keep subtasks" is one write: the direct subtasks take the task's place, one level up,
      // in the delete's own transaction, so no delete can take them (#6763).
      const removed = Promise.resolve(
        subtasks === 'keep' ? deleteTask(taskId, 'promote') : deleteTask(taskId)
      ).then((ok) => ok !== false)

      // The same tasks come back under their own ids, subtasks included (#3538). Tauri-only:
      // Electron re-created the snapshots under new ids, unawaited.
      let undone = false
      const undo = async (): Promise<void> => {
        // The toast and Mod+Z both hold this undo; a second run would revive a later delete.
        if (undone) return
        undone = true
        // A task still on disk, or whose delete is still in flight, is not restored.
        if (!(await removed)) return
        await branchRemoved
        const restored = await restoreTasks([taskId, ...branch.map(({ id }) => id)]).catch(
          (error: unknown) => {
            log.error('Task delete undo failed', { taskId, subtasks }, error)
            return null
          }
        )
        if (!restored?.success) {
          if (restored) log.error('Task delete undo refused', { taskId, error: restored.error })
          toast.error(tCommon('toast.undoFailed'))
          return
        }
        // The promote moved the direct subtasks up; they go back under the restored task.
        if (subtasks === 'keep') {
          for (const child of children) updateTask(child.id, { parentId: taskId })
        }
      }

      const undoId = registerUndo(`Delete "${task.title}"`, () => void undo())

      const toastId = toast.success(
        children.length === 0
          ? t('toasts.deleted')
          : subtasks === 'keep'
            ? t('toasts.deletedKeepSubtasks', { title: task.title })
            : t('toasts.deletedBranch', { title: task.title, count: branch.length }),
        {
          description: children.length === 0 ? `"${task.title}" has been deleted.` : undefined,
          duration: 10000,
          action: {
            label: tCommon('action.undo'),
            onClick: () => {
              removeUndoEntry(undoId)
              void undo()
            }
          }
        }
      )

      void removed.then((ok) => {
        if (ok) return
        // The task is still there: nothing to undo, and an undo would duplicate it.
        log.error('Task delete failed', { taskId, subtasks })
        removeUndoEntry(undoId)
        toast.dismiss(toastId)
        toast.error(t('toasts.deleteFailed'))
      })
    },
    [findTask, tasks, deleteTask, updateTask, registerUndo, removeUndoEntry, t, tCommon]
  )

  // ========== COMPLETE ==========

  /** `pickedStatusId`: the done status the user chose, kept over the default. */
  const closeTask = useCallback(
    (taskId: string, pickedStatusId?: string): void => {
      const task = findTask(taskId)
      if (!task) return

      const project = findProject(task.projectId)
      if (!project) return

      const currentStatus = project.statuses.find((s) => s.id === task.statusId)
      // A task whose status is gone (`status_id` is ON DELETE SET NULL) is still
      // completable; `completedAt` says whether it already is.
      if (currentStatus?.type === 'done' || task.completedAt) {
        return
      }

      const doneStatus = getDefaultDoneStatus(project)
      const completedAt = new Date()

      // The whole branch, at any depth: a done row never hides open work.
      const byId = new Map(tasks.map((candidate) => [candidate.id, candidate]))
      const incompleteSubtasks = buildTaskTree(tasks)
        .descendantIds(taskId)
        .map((id) => byId.get(id))
        .filter((s): s is Task => s !== undefined && !s.completedAt)

      const subtaskSnapshots = incompleteSubtasks.map((s) => ({
        id: s.id,
        statusId: s.statusId,
        completedAt: s.completedAt
      }))

      if (task.isRepeating && task.repeatConfig && task.dueDate) {
        // Main closes this occurrence and creates the next one in the same
        // write, as it does for every other completion path; the workspace
        // refetches on the events it publishes.
        const completion = completeTask({ id: taskId, completedAt: completedAt.toISOString() })
          .then((result) => {
            if (!result.success) throw new Error(result.error ?? 'complete failed')
            // After the roll, so the status write cannot roll the series again.
            if (pickedStatusId && result.task?.statusId !== pickedStatusId) {
              updateTask(taskId, { statusId: pickedStatusId })
            }
            const next = result.nextOccurrence ?? null
            if (next) {
              toast.success(t('toasts.completed'), {
                description: `Next occurrence: ${formatDateShort(parseDateKey(next.dueDate))}`
              })
            } else {
              toast.success(t('toasts.deletedSeries'), {
                description: 'This was the final occurrence.'
              })
            }
            return result.undo
          })
          .catch((error: unknown) => {
            log.error('Failed to complete repeating task', { taskId, error })
            toast.error(t('toasts.completeFailed'))
            return null
          })

        incompleteSubtasks.forEach((subtask) => {
          updateTask(subtask.id, {
            statusId: doneStatus?.id || subtask.statusId,
            completedAt
          })
        })

        registerUndo(`Complete "${task.title}"`, () => {
          void completion.then(async (undo) => {
            subtaskSnapshots.forEach((snap) => {
              updateTask(snap.id, { statusId: snap.statusId, completedAt: snap.completedAt })
            })
            // A refused completion wrote nothing to revert.
            if (!undo) return
            // The occurrence, its series and the next occurrence come back in one write.
            const undone = await undoCompletion(undo).catch((error: unknown) => ({
              success: false,
              error: String(error)
            }))
            if (!undone.success) {
              log.error('Failed to undo completion', { taskId, error: undone.error })
              toast.error(tCommon('toast.undoFailed'))
            }
          })
        })
      } else {
        updateTask(taskId, {
          statusId: pickedStatusId ?? (doneStatus?.id || task.statusId),
          completedAt
        })

        incompleteSubtasks.forEach((subtask) => {
          updateTask(subtask.id, {
            statusId: doneStatus?.id || subtask.statusId,
            completedAt
          })
        })

        const undo = (): void => {
          updateTask(taskId, {
            statusId: task.statusId,
            completedAt: null
          })
          subtaskSnapshots.forEach((snap) => {
            updateTask(snap.id, { statusId: snap.statusId, completedAt: snap.completedAt })
          })
        }
        const undoId = registerUndo(`Complete "${task.title}"`, undo)

        if (incompleteSubtasks.length > 0) {
          toast.success(
            t('toasts.completedBranch', { title: task.title, count: incompleteSubtasks.length }),
            {
              duration: 10000,
              action: {
                label: tCommon('action.undo'),
                onClick: () => {
                  removeUndoEntry(undoId)
                  undo()
                }
              }
            }
          )
        }
      }
    },
    [findTask, findProject, tasks, updateTask, registerUndo, removeUndoEntry, t, tCommon]
  )

  const completeTaskWithUndo = useCallback((taskId: string): void => closeTask(taskId), [closeTask])

  // ========== UNCOMPLETE ==========

  /** `pickedStatusId`: the open status the user chose, kept over the default. */
  const reopenTask = useCallback(
    (taskId: string, pickedStatusId?: string): void => {
      const task = findTask(taskId)
      if (!task) return

      const project = findProject(task.projectId)
      if (!project) return

      const prevStatusId = task.statusId
      const prevCompletedAt = task.completedAt

      const todoStatus = getDefaultTodoStatus(project)
      updateTask(taskId, {
        statusId: pickedStatusId ?? (todoStatus?.id || task.statusId),
        completedAt: null
      })

      // Reopening work under a done task reopens that task too, all the way up.
      const reopenedAncestors = buildTaskTree(tasks)
        .ancestorIds(taskId)
        .map((id) => findTask(id))
        .filter((ancestor): ancestor is Task => ancestor !== undefined && !!ancestor.completedAt)
      for (const ancestor of reopenedAncestors) {
        updateTask(ancestor.id, {
          statusId: todoStatus?.id || ancestor.statusId,
          completedAt: null
        })
      }

      registerUndo(`Uncomplete "${task.title}"`, () => {
        updateTask(taskId, {
          statusId: prevStatusId,
          completedAt: prevCompletedAt
        })
        for (const ancestor of reopenedAncestors) {
          updateTask(ancestor.id, {
            statusId: ancestor.statusId,
            completedAt: ancestor.completedAt
          })
        }
      })
    },
    [findTask, findProject, tasks, updateTask, registerUndo]
  )

  const uncompleteTaskWithUndo = useCallback(
    (taskId: string): void => reopenTask(taskId),
    [reopenTask]
  )

  // ========== ARCHIVE ==========

  const archiveTaskWithUndo = useCallback(
    (taskId: string): void => {
      const task = findTask(taskId)
      if (!task) return

      updateTask(taskId, { archivedAt: new Date() })

      registerUndo(`Archive "${task.title}"`, () => {
        updateTask(taskId, { archivedAt: null })
      })
    },
    [findTask, updateTask, registerUndo]
  )

  // ========== UPDATE (discrete fields only) ==========

  const updateTaskWithUndo = useCallback(
    (taskId: string, updates: Partial<Task>): void => {
      const task = findTask(taskId)

      // A status pick (status menus, drawer picker) that crosses done is one
      // completion or one reopen, which keeps the picked status: a repeating
      // occurrence reports its next one, subtasks and ancestors follow, and
      // undo reverses all of it.
      if (task && updates.statusId && Object.keys(updates).length === 1) {
        const statuses = findProject(task.projectId)?.statuses ?? []
        const pickedDone = statuses.find((s) => s.id === updates.statusId)?.type === 'done'
        const closed =
          !!task.completedAt || statuses.find((s) => s.id === task.statusId)?.type === 'done'
        if (pickedDone && !closed) {
          closeTask(taskId, updates.statusId)
          return
        }
        if (!pickedDone && closed) {
          reopenTask(taskId, updates.statusId)
          return
        }
      }

      updateTask(taskId, updates)

      if (!task) return

      const undoableKeys = Object.keys(updates).filter((k) => UNDOABLE_FIELDS.has(k))
      if (undoableKeys.length === 0) return

      const currentFields = new Map<string, unknown>(Object.entries(task))
      const previousValues: Partial<Task> = Object.fromEntries(
        undoableKeys.map((key) => [key, currentFields.get(key)])
      )

      const fieldLabel =
        undoableKeys[0] === 'parentId'
          ? 'Moved'
          : undoableKeys[0] === 'priority'
            ? `Priority → ${updates.priority ?? ''}`
            : undoableKeys[0] === 'statusId'
              ? 'Status changed'
              : undoableKeys[0] === 'dueDate'
                ? 'Due date changed'
                : undoableKeys[0] === 'projectId'
                  ? 'Moved to project'
                  : 'Task updated'

      registerUndo(fieldLabel, () => {
        updateTask(taskId, previousValues)
      })
    },
    [findTask, findProject, closeTask, reopenTask, updateTask, registerUndo]
  )

  return {
    createTask: createTaskWithUndo,
    deleteTask: deleteTaskWithUndo,
    completeTask: completeTaskWithUndo,
    uncompleteTask: uncompleteTaskWithUndo,
    archiveTask: archiveTaskWithUndo,
    updateTaskWithUndo
  }
}
