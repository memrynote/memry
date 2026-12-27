/**
 * One filter per `TaskFilters` dimension. The chip filters chain them in
 * `filters.ts`, and the advanced filter runs them one task at a time per rule
 * (`expression.ts`), so both read a dimension the same way.
 */
import { foldTag } from '@memry/shared/tag-fold'
import {
  addDays,
  addWeeks,
  endOfDay,
  endOfMonth,
  endOfWeek,
  startOfDay,
  startOfWeek
} from '../parsing/dates.ts'
import type { Priority } from '../parsing/types.ts'
import { buildDoneStatusLookup, isTaskDoneInLookup } from '../status-lookup.ts'
import type {
  CompletionFilterType,
  DueDateFilter,
  FilterProject,
  FilterTask,
  HasTimeFilterType,
  RepeatFilterType,
  TaskNoteIndex
} from './types.ts'

// ============================================================================
// ADVANCED FILTER FUNCTIONS
// ============================================================================

export const filterBySearch = <T extends FilterTask>(tasks: T[], query: string): T[] => {
  if (!query.trim()) return tasks

  const lowerQuery = query.toLowerCase().trim()

  return tasks.filter((task) => {
    const titleMatch = task.title.toLowerCase().includes(lowerQuery)
    const descMatch = task.description?.toLowerCase().includes(lowerQuery)
    return titleMatch || descMatch
  })
}

export const filterByProjects = <T extends FilterTask>(tasks: T[], projectIds: string[]): T[] => {
  if (projectIds.length === 0) return tasks
  if (projectIds.length === 1) {
    const projectId = projectIds[0]
    return tasks.filter((task) => task.projectId === projectId)
  }
  if (tasks.length <= 1 || projectIds.length <= 3) {
    return tasks.filter((task) => projectIds.includes(task.projectId))
  }
  const allowed = new Set(projectIds)
  return tasks.filter((task) => allowed.has(task.projectId))
}

export const filterByPriorities = <T extends FilterTask>(
  tasks: T[],
  priorities: Priority[]
): T[] => {
  if (priorities.length === 0) return tasks
  if (priorities.length === 1) {
    const priority = priorities[0]
    return tasks.filter((task) => task.priority === priority)
  }
  if (tasks.length <= 1 || priorities.length <= 3) {
    return tasks.filter((task) => priorities.includes(task.priority))
  }
  const allowed = new Set(priorities)
  return tasks.filter((task) => allowed.has(task.priority))
}

export const filterByTags = <T extends FilterTask>(tasks: T[], tags: string[]): T[] => {
  if (tags.length === 0) return tasks
  const selected = new Set(tags.map(foldTag))
  return tasks.filter((task) => task.tags.some((tag) => selected.has(foldTag(tag))))
}

/**
 * Tasks filed under the selected folders (subfolders included) or notes.
 *
 * A task counts for every note it touches: the one its line lives in and every
 * linked note. "Show tasks" on a note should list the tasks attached to it, not
 * only the ones typed there. A note the index does not know matches nothing,
 * and with no index at all nothing matches: the caller passes one whenever the
 * location filter is set, and an unfiltered list would be the wrong answer.
 */
export const filterByLocation = <T extends FilterTask>(
  tasks: T[],
  folderPaths: readonly string[],
  noteIds: readonly string[],
  noteIndex: TaskNoteIndex | undefined
): T[] => {
  if (folderPaths.length === 0 && noteIds.length === 0) return tasks
  if (!noteIndex) return []

  const selectedNotes = new Set(noteIds)
  const inSelectedFolder = (folderPath: string): boolean =>
    folderPaths.some((path) => folderPath === path || folderPath.startsWith(`${path}/`))

  return tasks.filter((task) => {
    const taskNoteIds = task.sourceNoteId
      ? [task.sourceNoteId, ...task.linkedNoteIds]
      : task.linkedNoteIds
    return taskNoteIds.some((noteId) => {
      if (selectedNotes.has(noteId)) return true
      const info = noteIndex.get(noteId)
      return info !== undefined && inSelectedFolder(info.folderPath)
    })
  })
}

const filterByDueDateWindow = <T extends FilterTask>(
  tasks: T[],
  startMs: number,
  endMs: number
): T[] =>
  tasks.filter((t) => {
    if (!t.dueDate) return false
    const time = t.dueDate.getTime()
    return time >= startMs && time <= endMs
  })

export const filterByDueDateRange = <T extends FilterTask>(
  tasks: T[],
  filter: DueDateFilter,
  now: Date,
  weekStartsOn: 0 | 1
): T[] => {
  switch (filter.type) {
    case 'any':
      return tasks

    case 'none':
      return tasks.filter((t) => !t.dueDate)

    case 'overdue': {
      const todayStartMs = startOfDay(now).getTime()
      return tasks.filter(
        (t) => t.dueDate !== null && t.dueDate.getTime() < todayStartMs && !t.completedAt
      )
    }

    case 'today':
      return filterByDueDateWindow(tasks, startOfDay(now).getTime(), endOfDay(now).getTime())

    case 'tomorrow': {
      const tomorrow = addDays(now, 1)
      return filterByDueDateWindow(
        tasks,
        startOfDay(tomorrow).getTime(),
        endOfDay(tomorrow).getTime()
      )
    }

    case 'this-week':
      return filterByDueDateWindow(
        tasks,
        startOfDay(now).getTime(),
        endOfWeek(now, weekStartsOn).getTime()
      )

    case 'next-week': {
      const nextWeek = addWeeks(now, 1)
      return filterByDueDateWindow(
        tasks,
        startOfWeek(nextWeek, weekStartsOn).getTime(),
        endOfWeek(nextWeek, weekStartsOn).getTime()
      )
    }

    case 'this-month':
      return filterByDueDateWindow(tasks, startOfDay(now).getTime(), endOfMonth(now).getTime())

    case 'custom': {
      if (!filter.customStart || !filter.customEnd) return tasks
      return filterByDueDateWindow(
        tasks,
        startOfDay(filter.customStart).getTime(),
        endOfDay(filter.customEnd).getTime()
      )
    }

    default:
      return tasks
  }
}

export const filterByStatuses = <T extends FilterTask>(tasks: T[], statusIds: string[]): T[] => {
  if (statusIds.length === 0) return tasks
  if (statusIds.length === 1) {
    const statusId = statusIds[0]
    return tasks.filter((t) => t.statusId === statusId)
  }
  if (tasks.length <= 1 || statusIds.length <= 3) {
    return tasks.filter((t) => statusIds.includes(t.statusId))
  }
  const allowed = new Set(statusIds)
  return tasks.filter((t) => allowed.has(t.statusId))
}

export const filterByCompletion = <T extends FilterTask>(
  tasks: T[],
  completion: CompletionFilterType,
  projects: readonly FilterProject[]
): T[] => {
  if (completion === 'archived') {
    return tasks.filter((t) => !!t.archivedAt)
  }

  if (completion !== 'active' && completion !== 'completed') {
    return tasks.filter((t) => !t.archivedAt)
  }

  const doneByProject = buildDoneStatusLookup(projects)
  const wantDone = completion === 'completed'
  return tasks.filter(
    (t) => !t.archivedAt && isTaskDoneInLookup(t.projectId, t.statusId, doneByProject) === wantDone
  )
}

export const filterByRepeatType = <T extends FilterTask>(
  tasks: T[],
  type: RepeatFilterType
): T[] => {
  switch (type) {
    case 'repeating':
      return tasks.filter((t) => t.isRepeating)
    case 'one-time':
      return tasks.filter((t) => !t.isRepeating)
    case 'all':
    default:
      return tasks
  }
}

export const filterByHasTime = <T extends FilterTask>(tasks: T[], type: HasTimeFilterType): T[] => {
  switch (type) {
    case 'with-time':
      return tasks.filter((t) => t.dueTime !== null)
    case 'without-time':
      return tasks.filter((t) => t.dueTime === null)
    case 'all':
    default:
      return tasks
  }
}
