/**
 * Task view membership: the Tasks page's All / Today / Tomorrow / Next 7 days /
 * Archived scopes and their tab counts (spec 004 D4).
 *
 * Moved from the renderer's `task-view-helpers.ts`. Generic over the task and
 * project shapes, so the renderer's own `Task` flows through unchanged. `now`
 * is the caller's clock.
 *
 * Rules pinned by the `task-parsing` vectors:
 * - completion is the task's **status** type within its own project; an
 *   unresolvable status is incomplete;
 * - overdue work leads Today and Next 7, never Tomorrow;
 * - a started task (start date not after today) is in Today whatever its due
 *   date says, unless it is overdue (then it leads as overdue);
 * - date views show the task, not the tree: a dated task at any depth is its
 *   own row, provided it is placed in the tree (a root, or below one). The tree
 *   is built over non-archived tasks, so a task under an archived or missing
 *   parent is shown nowhere. Undated subtasks of a dated parent are not rows.
 */

import { addDays, endOfDay, endOfWeek, isSameDay, isWithinInterval, startOfDay } from './dates.ts'
import type { ViewProject, ViewTask } from './types.ts'
import { buildDoneStatusLookup, isTaskDoneInLookup } from '../status-lookup.ts'
import { buildTaskTree, type TaskTree } from '../tree.ts'

const hasStartedAt = (task: ViewTask, todayEndMs: number): boolean =>
  !!task.startDate && !(task.startDate.getTime() > todayEndMs)

export const isTaskCompleted = (task: ViewTask, projects: readonly ViewProject[]): boolean => {
  const project = projects.find((p) => p.id === task.projectId)
  if (!project) return false

  const status = project.statuses.find((s) => s.id === task.statusId)
  return status?.type === 'done'
}

const collectSubtreeIds = <T extends ViewTask>(
  tree: TaskTree<T>,
  id: string,
  out: Set<string>
): void => {
  if (out.has(id)) return
  const stack: string[] = [id]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (out.has(current)) continue
    out.add(current)
    for (const child of tree.childrenOf(current)) {
      if (!out.has(child.id)) stack.push(child.id)
    }
  }
}

const placedIdSet = <T extends ViewTask>(tree: TaskTree<T>): Set<string> => {
  const placed = new Set<string>()
  for (const root of tree.roots) {
    collectSubtreeIds(tree, root.id, placed)
  }
  return placed
}

/**
 * Non-archived tasks the tree places: roots and everything below them. A task
 * under a missing or archived parent is neither, so no view shows it.
 */
const placedTasks = <T extends ViewTask>(tasks: readonly T[]): T[] => {
  const live = tasks.filter((t) => !t.archivedAt)
  if (live.length === 0) return []
  const placed = placedIdSet(buildTaskTree(live))
  return live.filter((t) => placed.has(t.id))
}

const includeSubtasksFromTree = <T extends ViewTask>(
  matching: readonly T[],
  allTasks: readonly T[],
  tree: TaskTree<T>
): T[] => {
  if (matching.length === 0) return []
  const included = new Set<string>()
  for (const task of matching) {
    collectSubtreeIds(tree, task.id, included)
  }

  return allTasks.filter((t) => included.has(t.id))
}

const hasArchivedLiveCycle = <T extends ViewTask>(
  tasks: readonly T[],
  liveTree: TaskTree<T>
): boolean => {
  const archivedById = new Map<string, T>()
  for (const task of tasks) {
    if (task.archivedAt) archivedById.set(task.id, task)
  }
  for (const task of archivedById.values()) {
    const first = task.parentId
    if (first === null || first === task.id) continue
    const firstLive = liveTree.get(first)
    const firstArch = firstLive ? undefined : archivedById.get(first)
    const firstNode = firstLive ?? firstArch
    if (!firstNode || firstNode.parentId === null || firstNode.parentId === first) continue

    const seen = new Set<string>([task.id])
    let sawLive = false
    let current: string | null = first
    while (current !== null) {
      if (seen.has(current)) {
        if (sawLive) return true
        break
      }
      seen.add(current)
      const live = liveTree.get(current)
      if (live) {
        sawLive = true
        current = live.parentId === current ? null : live.parentId
      } else {
        const arch = archivedById.get(current)
        if (!arch) break
        current = arch.parentId === current ? null : arch.parentId
      }
    }
  }
  return false
}

const resolveAllTree = <T extends ViewTask>(
  tasks: readonly T[],
  liveTree: TaskTree<T>,
  hasArchivedWithParent: boolean
): TaskTree<T> =>
  hasArchivedWithParent && hasArchivedLiveCycle(tasks, liveTree) ? buildTaskTree(tasks) : liveTree

const partitionLiveTasks = <T extends ViewTask>(
  tasks: readonly T[]
): { nonArchivedTasks: T[]; hasArchivedWithParent: boolean } => {
  const nonArchivedTasks: T[] = []
  let hasArchivedWithParent = false
  for (const task of tasks) {
    if (task.archivedAt) {
      if (task.parentId !== null && task.parentId !== task.id) {
        hasArchivedWithParent = true
      }
    } else {
      nonArchivedTasks.push(task)
    }
  }
  return { nonArchivedTasks, hasArchivedWithParent }
}

/**
 * The renderer's sidebar/tasks-page selection: a view id (`all`, `today`,
 * `upcoming`, `tomorrow`, `week`, `completed`) or a project id.
 */
export const getFilteredTasks = <T extends ViewTask>(
  tasks: readonly T[],
  selectedId: string,
  selectedType: 'view' | 'project',
  projects: readonly ViewProject[],
  now: Date
): T[] => {
  if (selectedType === 'project') {
    return tasks.filter((task) => !task.archivedAt && task.projectId === selectedId)
  }

  const { nonArchivedTasks, hasArchivedWithParent } = partitionLiveTasks(tasks)
  if (nonArchivedTasks.length === 0) return []

  const doneByProject = buildDoneStatusLookup(projects)
  const liveTree = buildTaskTree(nonArchivedTasks)

  if (selectedType === 'view') {
    if (
      selectedId === 'today' ||
      selectedId === 'upcoming' ||
      selectedId === 'tomorrow' ||
      selectedId === 'week'
    ) {
      const today = startOfDay(now)
      const todayStartMs = today.getTime()
      const todayEndMs = endOfDay(today).getTime()
      const placed = placedIdSet(liveTree)
      const matching: T[] = []

      switch (selectedId) {
        case 'today': {
          for (const task of nonArchivedTasks) {
            if (!placed.has(task.id)) continue
            if (isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)) continue
            if (hasStartedAt(task, todayEndMs)) {
              matching.push(task)
              continue
            }
            if (task.dueDate && task.dueDate.getTime() <= todayEndMs) {
              matching.push(task)
            }
          }
          return includeSubtasksFromTree(matching, nonArchivedTasks, liveTree)
        }

        case 'upcoming': {
          const tomorrowStartMs = addDays(today, 1).getTime()
          const weekFromNowEndMs = endOfDay(addDays(today, 7)).getTime()
          for (const task of nonArchivedTasks) {
            if (!placed.has(task.id)) continue
            if (isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)) continue
            if (!task.dueDate) continue
            const dueMs = task.dueDate.getTime()
            if (dueMs >= tomorrowStartMs && dueMs <= weekFromNowEndMs) {
              matching.push(task)
            }
          }
          return includeSubtasksFromTree(matching, nonArchivedTasks, liveTree)
        }

        case 'tomorrow': {
          const tomorrow = addDays(today, 1)
          const tomorrowStartMs = tomorrow.getTime()
          const tomorrowEndMs = endOfDay(tomorrow).getTime()
          for (const task of nonArchivedTasks) {
            if (!placed.has(task.id)) continue
            if (isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)) continue
            if (!task.dueDate) continue
            const dueMs = task.dueDate.getTime()
            if (dueMs >= tomorrowStartMs && dueMs <= tomorrowEndMs) {
              matching.push(task)
            }
          }
          return includeSubtasksFromTree(matching, nonArchivedTasks, liveTree)
        }

        case 'week': {
          const weekEndMs = endOfDay(endOfWeek(today)).getTime()
          for (const task of nonArchivedTasks) {
            if (!placed.has(task.id)) continue
            if (isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)) continue
            if (!task.dueDate) continue
            const dueMs = task.dueDate.getTime()
            if (!(dueMs < todayStartMs) && !(dueMs > weekEndMs)) {
              matching.push(task)
            }
          }
          return includeSubtasksFromTree(matching, nonArchivedTasks, liveTree)
        }
      }
    }

    if (selectedId === 'completed') {
      const allTree = resolveAllTree(tasks, liveTree, hasArchivedWithParent)
      const included = new Set<string>()
      for (const task of nonArchivedTasks) {
        if (
          allTree.parentOf(task.id) === null &&
          isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)
        ) {
          collectSubtreeIds(liveTree, task.id, included)
        }
      }
      return nonArchivedTasks.filter((t) => included.has(t.id))
    }
  }

  const allTree = resolveAllTree(tasks, liveTree, hasArchivedWithParent)
  const included = new Set<string>()
  for (const task of nonArchivedTasks) {
    if (
      allTree.parentOf(task.id) === null &&
      !isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)
    ) {
      collectSubtreeIds(liveTree, task.id, included)
    }
  }
  return nonArchivedTasks.filter((t) => included.has(t.id))
}

/**
 * The due-date windows the Tasks page can be scoped to. `all` is deliberately
 * not one of these: it is "no window at all", not a range.
 */
export type TaskDueWindow = 'today' | 'tomorrow' | 'next7'

/** Inclusive day offsets from today, as [first day, last day]. */
const DUE_WINDOW_DAYS: Record<TaskDueWindow, [number, number]> = {
  today: [0, 0],
  tomorrow: [1, 1],
  next7: [0, 6]
}

/**
 * Flat, ordered task rows for one due-date window, overdue work first. Each
 * row is a placed task at any depth matched on its own dates; no descendants
 * ride along.
 *
 * `today` and `next7` lead with overdue tasks — that work is still owed inside
 * the window, and `today` has always shown it. `tomorrow` is a preview of a
 * single day, so it stays strictly that day and carries no overdue backlog.
 */
export const getTasksInDueWindow = <T extends ViewTask>(
  tasks: readonly T[],
  projects: readonly ViewProject[],
  window: TaskDueWindow,
  now: Date
): T[] => {
  const placed = placedTasks(tasks)
  if (placed.length === 0) return []

  const todayStart = startOfDay(now)
  const todayStartMs = todayStart.getTime()
  const todayEndMs = endOfDay(todayStart).getTime()
  const [firstDay, lastDay] = DUE_WINDOW_DAYS[window]
  const windowStartMs = addDays(todayStart, firstDay).getTime()
  const windowEndMs = endOfDay(addDays(todayStart, lastDay)).getTime()
  const includeOverdue = window !== 'tomorrow'
  const doneByProject = buildDoneStatusLookup(projects)

  const overdue: T[] = []
  const inWindow: T[] = []

  for (const task of placed) {
    if (isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)) continue
    const dueMs = task.dueDate ? task.dueDate.getTime() : null
    if (
      window === 'today' &&
      hasStartedAt(task, todayEndMs) &&
      (dueMs === null || !(dueMs < todayStartMs))
    ) {
      inWindow.push(task)
      continue
    }
    if (dueMs === null) continue

    if (dueMs < todayStartMs) {
      if (includeOverdue) overdue.push(task)
    } else if (dueMs >= windowStartMs && dueMs <= windowEndMs) {
      inWindow.push(task)
    }
  }

  return [...overdue, ...inWindow]
}

/**
 * Done tasks to show under a due-date window.
 *
 * Scoped by due date, not by completion date — "what in this window is already
 * finished". `today` is the exception and keeps its own completed-today rule
 * (see `getCompletedTodayTasks`), which is what the day's progress celebrates.
 */
export const getCompletedTasksInDueWindow = <T extends ViewTask>(
  tasks: readonly T[],
  window: TaskDueWindow,
  now: Date
): T[] => {
  const todayStart = startOfDay(now)
  const [firstDay, lastDay] = DUE_WINDOW_DAYS[window]
  const windowStart = addDays(todayStart, firstDay)
  const windowEnd = endOfDay(addDays(todayStart, lastDay))

  return placedTasks(tasks).filter(
    (task) =>
      task.completedAt !== null &&
      task.dueDate !== null &&
      isWithinInterval(task.dueDate, { start: windowStart, end: windowEnd })
  )
}

/** Every completed, non-archived top-level task (the "All" Done section). */
export const getCompletedTasks = <T extends ViewTask>(tasks: readonly T[]): T[] =>
  tasks.filter(
    (task) => task.completedAt !== null && task.archivedAt === null && task.parentId === null
  )

/** Placed tasks at any depth completed on `now`'s calendar day (Today's Done section). */
export const getCompletedTodayTasks = <T extends ViewTask>(tasks: readonly T[], now: Date): T[] =>
  placedTasks(tasks).filter((task) => task.completedAt !== null && isSameDay(task.completedAt, now))

/** Narrows to one project; `null` keeps every project. */
export const scopeTasksByProject = <T extends ViewTask>(
  tasks: readonly T[],
  projectId: string | null
): T[] => {
  if (!projectId) return [...tasks]
  return tasks.filter((task) => task.projectId === projectId)
}

export interface TaskTabCounts {
  all: number
  archived: number
  today: number
  tomorrow: number
  next7: number
}

/**
 * The Tasks page tab badges, scoped by the project picker. A date tab counts
 * the rows it draws: its window over the `all` list, as the page builds it.
 */
export const getTaskTabCounts = (
  tasks: readonly ViewTask[],
  projects: readonly ViewProject[],
  scopeProjectId: string | null,
  now: Date
): TaskTabCounts => {
  const scopedTasks: ViewTask[] = []
  const nonArchived: ViewTask[] = []
  let archived = 0
  let hasArchivedWithParent = false

  for (const task of tasks) {
    if (scopeProjectId !== null && task.projectId !== scopeProjectId) continue
    scopedTasks.push(task)
    if (task.archivedAt) {
      if (task.parentId === null) archived++
      else if (task.parentId !== task.id) hasArchivedWithParent = true
    } else {
      nonArchived.push(task)
    }
  }

  if (nonArchived.length === 0) {
    return { all: 0, archived, today: 0, tomorrow: 0, next7: 0 }
  }

  const doneByProject = buildDoneStatusLookup(projects)
  const liveTree = buildTaskTree(nonArchived)
  const allTree = resolveAllTree(scopedTasks, liveTree, hasArchivedWithParent)

  const todayStart = startOfDay(now)
  const todayStartMs = todayStart.getTime()
  const todayEndMs = endOfDay(todayStart).getTime()
  const tomorrowStart = addDays(todayStart, 1)
  const tomorrowStartMs = tomorrowStart.getTime()
  const tomorrowEndMs = endOfDay(tomorrowStart).getTime()
  const next7EndMs = endOfDay(addDays(todayStart, 6)).getTime()

  let all = 0
  let today = 0
  let tomorrow = 0
  let next7 = 0

  const stack: ViewTask[] = []
  for (const root of nonArchived) {
    if (allTree.parentOf(root.id) !== null) continue
    if (isTaskDoneInLookup(root.projectId, root.statusId, doneByProject)) continue

    // A task under an archived-cycle root sits in `all` (top-level in `allTree`)
    // but has a dangling parent once archived tasks leave, so `placedTasks(open)`
    // drops it from the date windows.
    const placedInOpen = liveTree.parentOf(root.id) === null
    stack.push(root)
    while (stack.length > 0) {
      const task = stack.pop()!
      all++

      if (placedInOpen && !isTaskDoneInLookup(task.projectId, task.statusId, doneByProject)) {
        const dueMs = task.dueDate ? task.dueDate.getTime() : null
        const overdue = dueMs !== null && dueMs < todayStartMs
        if (overdue) {
          today++
          next7++
        } else {
          if (hasStartedAt(task, todayEndMs)) {
            today++
          } else if (dueMs !== null && dueMs >= todayStartMs && dueMs <= todayEndMs) {
            today++
          }
          if (dueMs !== null) {
            if (dueMs >= tomorrowStartMs && dueMs <= tomorrowEndMs) tomorrow++
            if (dueMs >= todayStartMs && dueMs <= next7EndMs) next7++
          }
        }
      }

      for (const child of liveTree.childrenOf(task.id)) {
        stack.push(child)
      }
    }
  }

  return { all, archived, today, tomorrow, next7 }
}
