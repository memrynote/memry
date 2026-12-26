import type { QueryClient } from '@tanstack/react-query'
import { parseRepeatEndDate } from '@memry/domain-tasks/parsing'
import { parseDueDate } from '@/lib/task-utils'
import type { Task as UiTask, RepeatConfig as UiRepeatConfig } from '@/data/task-model'
import type { Project as UiProject, Status as UiStatus, StatusType } from '@/data/tasks-data'
import type { Project, ProjectWithStats, Status, Task, TaskChange } from '@/services/tasks-service'
import { applyTaskUpdate } from '@/contexts/tasks/apply-task-update'

export const taskKeys = {
  all: ['task-workspace'] as const,
  tasks: () => [...taskKeys.all, 'tasks'] as const,
  projects: () => [...taskKeys.all, 'projects'] as const
}

let taskInvalidations = 0

export function getTaskInvalidations(): number {
  return taskInvalidations
}

export function bumpTaskInvalidations(): void {
  taskInvalidations += 1
}

const priorityMap: Record<number, UiTask['priority']> = {
  0: 'none',
  1: 'low',
  2: 'medium',
  3: 'high',
  4: 'urgent'
}

export function dbStatusToUiStatus(dbStatus: Status): UiStatus {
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

export function hasDueOrStartDate(
  task: Pick<UiTask, 'dueDate' | 'startDate'> | undefined
): boolean {
  return task !== undefined && (task.dueDate !== null || task.startDate !== null)
}

const SUPPRESSION_TTL_MS = 5000

interface SuppressionEntry {
  expiresAt: number
}

interface CalendarImpactEntry {
  affectsCalendar: boolean
  expiresAt: number
}

const suppressedEventsByClient = new WeakMap<QueryClient, Map<string, SuppressionEntry[]>>()
const calendarImpactByClient = new WeakMap<QueryClient, Map<string, CalendarImpactEntry>>()
const datedTaskIdsByClient = new WeakMap<QueryClient, Set<string>>()

function isDatedTask(task: Pick<UiTask, 'dueDate' | 'startDate'>): boolean {
  return task.dueDate !== null || task.startDate !== null
}

function eventKey(change: TaskChange, taskId: string): string {
  return `${change}\u0000${taskId}`
}

/** Records the set of tasks that currently project onto the calendar for one vault QueryClient. */
export function syncDatedTaskIndex(queryClient: QueryClient, tasks: readonly UiTask[]): void {
  const dated = new Set<string>()
  for (const task of tasks) {
    if (isDatedTask(task)) dated.add(task.id)
  }
  datedTaskIdsByClient.set(queryClient, dated)
}

/** Updates one task's membership in the vault's dated-task index. */
export function updateDatedTaskIndexForTask(
  queryClient: QueryClient,
  taskId: string,
  hasDate: boolean
): void {
  const dated = datedTaskIdsByClient.get(queryClient)
  if (!dated) return
  if (hasDate) dated.add(taskId)
  else dated.delete(taskId)
}

/** Records that a local mutation already patched the cache for `(change, taskId)`. */
export function suppressTaskEvent(
  queryClient: QueryClient,
  change: TaskChange,
  taskId: string,
  affectsCalendar?: boolean
): void {
  const now = Date.now()
  const key = eventKey(change, taskId)

  let clientMap = suppressedEventsByClient.get(queryClient)
  if (!clientMap) {
    clientMap = new Map()
    suppressedEventsByClient.set(queryClient, clientMap)
  }
  const existing = (clientMap.get(key) ?? []).filter((entry) => entry.expiresAt > now)
  existing.push({ expiresAt: now + SUPPRESSION_TTL_MS })
  clientMap.set(key, existing)

  if (affectsCalendar !== undefined) {
    let calMap = calendarImpactByClient.get(queryClient)
    if (!calMap) {
      calMap = new Map()
      calendarImpactByClient.set(queryClient, calMap)
    }
    calMap.set(key, { affectsCalendar, expiresAt: now + SUPPRESSION_TTL_MS })
  }
}

/** Consumes one pending suppression entry for `(change, taskId)`, returning true when matched. */
export function consumeSuppressedTaskEvent(
  queryClient: QueryClient,
  change: TaskChange,
  taskId: string
): boolean {
  const clientMap = suppressedEventsByClient.get(queryClient)
  if (!clientMap) return false
  const key = eventKey(change, taskId)
  const entries = clientMap.get(key)
  if (!entries || entries.length === 0) return false

  const now = Date.now()
  const live = entries.filter((entry) => entry.expiresAt > now)
  if (live.length === 0) {
    clientMap.delete(key)
    return false
  }
  live.shift()
  if (live.length === 0) clientMap.delete(key)
  else clientMap.set(key, live)
  return true
}

/**
 * Decides whether a task event can change any calendar projection.
 * Conservative on unknown/external events: skips invalidation only when the task is known
 * to have no due/start date before and after the change.
 */
export function doesTaskEventAffectCalendar(
  queryClient: QueryClient,
  change: TaskChange | undefined,
  taskId: string | undefined
): boolean {
  if (!change || !taskId) return true

  const calMap = calendarImpactByClient.get(queryClient)
  const key = eventKey(change, taskId)
  const calEntry = calMap?.get(key)
  if (calMap && calEntry) {
    if (calEntry.expiresAt > Date.now()) {
      return calEntry.affectsCalendar
    }
    calMap.delete(key)
  }

  const dated = datedTaskIdsByClient.get(queryClient)
  if (!dated) return true

  if (change === 'deleted') {
    const wasDated = dated.has(taskId)
    dated.delete(taskId)
    return wasDated
  }

  if (change === 'completed') {
    // Completing an undated task never adds a dueDate/startDate (repeating tasks always have dueDate).
    return dated.has(taskId)
  }

  // External create/update/move may have added or removed a date before the task cache catches up.
  return true
}

/** Inserts or updates one task in the workspace cache while keeping parent `subtaskIds` consistent. */
export function upsertTaskInCache(prev: UiTask[], incoming: UiTask): UiTask[] {
  const existing = prev.find((candidate) => candidate.id === incoming.id)
  if (existing) {
    return applyTaskUpdate(prev, incoming, incoming.id)
  }

  const existingChildren = prev
    .filter((candidate) => candidate.parentId === incoming.id)
    .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    .map((child) => child.id)

  const inserted: UiTask =
    existingChildren.length > 0 ? { ...incoming, subtaskIds: existingChildren } : incoming

  const next = [...prev, inserted]
  if (!inserted.parentId) return next

  return next.map((candidate) => {
    if (candidate.id !== inserted.parentId) return candidate
    if (candidate.subtaskIds.includes(inserted.id)) return candidate
    return { ...candidate, subtaskIds: [...candidate.subtaskIds, inserted.id] }
  })
}

/** Replaces an optimistic task entry with its persisted server record, updating parent `subtaskIds`. */
export function replaceOptimisticTaskInCache(
  prev: UiTask[],
  optimisticId: string,
  persisted: UiTask
): UiTask[] {
  if (optimisticId === persisted.id) {
    return upsertTaskInCache(prev, persisted)
  }

  const optimistic = prev.find((candidate) => candidate.id === optimisticId)
  if (!optimistic) {
    return upsertTaskInCache(prev, persisted)
  }

  const withoutDuplicate = prev.filter((candidate) => candidate.id !== persisted.id)
  const replaced = withoutDuplicate.map((candidate) => {
    if (candidate.id === optimisticId) {
      return { ...persisted, subtaskIds: optimistic.subtaskIds }
    }
    if (candidate.parentId === optimisticId) {
      return { ...candidate, parentId: persisted.id }
    }
    if (candidate.subtaskIds.includes(optimisticId)) {
      return {
        ...candidate,
        subtaskIds: candidate.subtaskIds.map((id) => (id === optimisticId ? persisted.id : id))
      }
    }
    return candidate
  })

  if (!persisted.parentId) return replaced

  return replaced.map((candidate) => {
    if (candidate.id !== persisted.parentId) return candidate
    if (candidate.subtaskIds.includes(persisted.id)) return candidate
    return { ...candidate, subtaskIds: [...candidate.subtaskIds, persisted.id] }
  })
}

/** Removes `taskId` from the cache, promoting direct subtasks or pruning its id from its parent. */
export function removeTaskFromCache(prev: UiTask[], taskId: string, promote: boolean): UiTask[] {
  const task = prev.find((candidate) => candidate.id === taskId)
  if (!task) return prev

  const rest = prev.filter((candidate) => candidate.id !== taskId)
  if (!promote) {
    if (!task.parentId) return rest
    return rest.map((candidate) => {
      if (candidate.id !== task.parentId) return candidate
      if (!candidate.subtaskIds.includes(taskId)) return candidate
      return {
        ...candidate,
        subtaskIds: candidate.subtaskIds.filter((id) => id !== taskId)
      }
    })
  }

  return rest.map((candidate) => {
    if (candidate.parentId === taskId) return { ...candidate, parentId: task.parentId }
    if (candidate.id !== task.parentId) return candidate
    const kept = candidate.subtaskIds.filter((id) => id !== taskId)
    return { ...candidate, subtaskIds: [...kept, ...task.subtaskIds] }
  })
}
