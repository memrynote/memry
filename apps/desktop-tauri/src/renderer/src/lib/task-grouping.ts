import type { Task } from '@/data/task-model'
import type { Project, SortField, SortDirection } from '@/data/tasks-data'
import { tasksT } from '@/data/tasks-data'
import type { TaskNoteIndex } from '@/lib/task-note-index'
import {
  groupByCreatedDate as groupByCreatedDateAt,
  groupByDueDate as groupByDueDateAt,
  groupByFolder as groupByFolderAt,
  groupByNote as groupByNoteAt,
  groupByPriority as groupByPriorityAt,
  groupByProject as groupByProjectAt,
  groupByStatus as groupByStatusAt,
  groupTasksForSort as groupTasksForSortAt,
  type TaskGroup as CoreTaskGroup
} from '@memry/domain-tasks/filtering'

// The grouping rules live in `@memry/domain-tasks/filtering`, pinned for the iOS
// core by the `task-filtering` vectors (spec 004 TP015). Groups there carry a
// label key; this module turns keys into the labels desktop has always shown.

// ============================================================================
// TYPES
// ============================================================================

export interface TaskGroup {
  key: string
  label: string
  tasks: Task[]
  color?: string
  variant?: 'overdue' | 'default'
}

const translated =
  (key: string, english: string): (() => string) =>
  () =>
    tasksT()?.(key) ?? english

const FIXED_LABELS: Record<string, () => string> = {
  'dueDate.overdue': translated('filters.dueDate.overdue', 'Overdue'),
  'dueDate.today': translated('filters.dueDate.today', 'Today'),
  'dueDate.tomorrow': translated('filters.dueDate.tomorrow', 'Tomorrow'),
  'dueDate.upcoming': translated('filters.groups.thisWeek', 'This Week'),
  'dueDate.later': translated('filters.groups.later', 'Later'),
  'dueDate.noDueDate': translated('filters.groups.noDueDate', 'No Due Date'),
  'priority.urgent': translated('task.priorityLabels.urgent', 'Urgent'),
  'priority.high': translated('task.priorityLabels.high', 'High'),
  'priority.medium': translated('task.priorityLabels.medium', 'Medium'),
  'priority.low': translated('task.priorityLabels.low', 'Low'),
  'priority.none': translated('task.priorityLabels.none', 'No Priority'),
  'project.none': translated('filters.groups.noProject', 'No Project'),
  'createdAt.today': translated('filters.dueDate.today', 'Today'),
  'createdAt.yesterday': translated('filters.groups.yesterday', 'Yesterday'),
  'createdAt.thisWeek': translated('filters.groups.thisWeek', 'This Week'),
  'createdAt.earlier': translated('filters.groups.earlier', 'Earlier'),
  'status.todo': translated('statusLabels.todo', 'To Do'),
  'status.in_progress': translated('statusLabels.inProgress', 'In Progress'),
  'status.done': translated('statusLabels.done', 'Done'),
  'status.uncategorized': translated('filters.groups.uncategorized', 'Uncategorized'),
  'folder.vaultRoot': translated('filters.groups.vaultRoot', 'Vault root'),
  'note.none': translated('filters.groups.noNote', 'No note')
}

const toGroup = (group: CoreTaskGroup<Task>): TaskGroup => {
  const label = group.labelKey
    ? (FIXED_LABELS[group.labelKey]?.() ?? group.labelKey)
    : (group.name ?? '')
  const result: TaskGroup = { key: group.key, label, tasks: group.tasks }
  if (group.color !== undefined) result.color = group.color
  if (group.variant !== undefined) result.variant = group.variant
  return result
}

export const groupByDueDate = (tasks: Task[], now: Date = new Date()): TaskGroup[] =>
  groupByDueDateAt(tasks, now).map(toGroup)

export const groupByPriority = (tasks: Task[]): TaskGroup[] => groupByPriorityAt(tasks).map(toGroup)

export const groupByProject = (tasks: Task[], projects: Project[]): TaskGroup[] =>
  groupByProjectAt(tasks, projects).map(toGroup)

export const groupByCreatedDate = (tasks: Task[], now: Date = new Date()): TaskGroup[] =>
  groupByCreatedDateAt(tasks, now).map(toGroup)

export const groupByStatus = (tasks: Task[], projects: Project[]): TaskGroup[] =>
  groupByStatusAt(tasks, projects).map(toGroup)

/**
 * One group per vault folder, ordered by path so a parent folder sits next to
 * its subfolders. Vault-root notes come after the named folders; unfiled tasks
 * at the bottom.
 */
export const groupByFolder = (tasks: Task[], noteIndex: TaskNoteIndex): TaskGroup[] =>
  groupByFolderAt(tasks, noteIndex).map(toGroup)

/** One group per source note, ordered by folder path first, then title. */
export const groupByNote = (tasks: Task[], noteIndex: TaskNoteIndex): TaskGroup[] =>
  groupByNoteAt(tasks, noteIndex).map(toGroup)

// ============================================================================
// DISPATCHER
// ============================================================================

export const groupTasksForSort = (
  tasks: Task[],
  sortField: SortField,
  sortDirection: SortDirection,
  projects: Project[],
  /**
   * Required by the `folder` and `note` modes only. While the notes list is
   * still loading it is undefined, and those modes return no groups so the
   * caller renders the flat list instead of parking every task under "No note"
   * for a frame.
   */
  noteIndex?: TaskNoteIndex
): TaskGroup[] =>
  groupTasksForSortAt(tasks, sortField, sortDirection, projects, new Date(), noteIndex).map(toGroup)
