import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import type { Task } from '@/data/task-model'
import type { Project } from '@/data/tasks-data'
import { getDefaultTodoStatus, getDefaultDoneStatus, formatDateShort } from '@/lib/task-utils'
import { buildTaskTree } from '@memry/domain-tasks/tree'
import { parseDateKey } from '@memry/domain-tasks/parsing'
import { tasksService } from '@/services/tasks-service'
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
  deleteTask: (taskId: string) => void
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
        deleteTask(task.id)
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

      const snapshot = { ...task }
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

      if (subtasks === 'keep') {
        // The direct subtasks take the deleted task's place, one level up.
        for (const child of children) updateTask(child.id, { parentId: task.parentId })
      } else {
        for (const descendant of [...branch].toReversed()) deleteTask(descendant.id)
      }
      deleteTask(taskId)

      // Recreating gives new ids, so children are re-pointed at the new parent.
      const undo = async (): Promise<void> => {
        const newId = await addTask(snapshot)
        if (!newId) return
        if (subtasks === 'keep') {
          for (const child of children) updateTask(child.id, { parentId: newId })
          return
        }
        const ids = new Map([[taskId, newId]])
        for (const descendant of branch) {
          const parentId = descendant.parentId ? (ids.get(descendant.parentId) ?? null) : null
          const recreated = await addTask({ ...descendant, parentId, subtaskIds: [] })
          if (recreated) ids.set(descendant.id, recreated)
        }
      }

      const undoId = registerUndo(`Delete "${task.title}"`, () => void undo())

      toast.success(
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
    },
    [findTask, tasks, deleteTask, addTask, updateTask, registerUndo, removeUndoEntry, t, tCommon]
  )

  // ========== COMPLETE ==========

  // Occurrences a picked done status closed against the current `tasks`
  // snapshot. The status menu writes the status and asks for the completion in
  // one click (inline-status-popover.tsx:45-49), before `tasks` shows either.
  const closedByStatusRef = useRef({ tasks, ids: new Set<string>() })

  /** `pickedStatusId`: the done status the user chose, kept over main's default. */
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

      if (closedByStatusRef.current.tasks !== tasks) {
        closedByStatusRef.current = { tasks, ids: new Set() }
      }
      if (closedByStatusRef.current.ids.has(taskId)) return
      if (pickedStatusId) closedByStatusRef.current.ids.add(taskId)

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
        const completion = tasksService
          .complete({ id: taskId, completedAt: completedAt.toISOString() })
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
            return next?.id ?? null
          })
          .catch((error: unknown) => {
            // A retry in the same snapshot must reach main again.
            closedByStatusRef.current.ids.delete(taskId)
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

        const originalSnapshot = {
          statusId: task.statusId,
          completedAt: task.completedAt,
          isRepeating: task.isRepeating,
          repeatConfig: task.repeatConfig
        }

        registerUndo(`Complete "${task.title}"`, () => {
          void completion.then((nextOccurrenceId) => {
            updateTask(taskId, originalSnapshot)
            subtaskSnapshots.forEach((snap) => {
              updateTask(snap.id, { statusId: snap.statusId, completedAt: snap.completedAt })
            })
            if (nextOccurrenceId) deleteTask(nextOccurrenceId)
          })
        })
      } else {
        updateTask(taskId, {
          statusId: doneStatus?.id || task.statusId,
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
    [
      findTask,
      findProject,
      tasks,
      updateTask,
      deleteTask,
      registerUndo,
      removeUndoEntry,
      t,
      tCommon
    ]
  )

  const completeTaskWithUndo = useCallback((taskId: string): void => closeTask(taskId), [closeTask])

  // ========== UNCOMPLETE ==========

  const uncompleteTaskWithUndo = useCallback(
    (taskId: string): void => {
      const task = findTask(taskId)
      if (!task) return

      const project = findProject(task.projectId)
      if (!project) return

      const prevStatusId = task.statusId
      const prevCompletedAt = task.completedAt

      const todoStatus = getDefaultTodoStatus(project)
      updateTask(taskId, {
        statusId: todoStatus?.id || task.statusId,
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

      // A done status closes an open occurrence and main rolls the series in
      // that write, so the completion that follows from the status menu would
      // report no next occurrence. The completion path closes it instead: it
      // reports the next occurrence and its undo removes it.
      const statuses = (task && findProject(task.projectId)?.statuses) ?? []
      const picked = statuses.find((s) => s.id === updates.statusId)
      const open =
        !task?.completedAt && statuses.find((s) => s.id === task?.statusId)?.type !== 'done'
      if (
        task?.isRepeating &&
        task.repeatConfig &&
        task.dueDate &&
        open &&
        picked?.type === 'done' &&
        Object.keys(updates).length === 1
      ) {
        closeTask(taskId, picked.id)
        return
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
    [findTask, findProject, closeTask, updateTask, registerUndo]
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
