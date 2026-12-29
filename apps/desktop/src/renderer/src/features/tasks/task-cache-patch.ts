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
    position: dbTask.position,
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

/**
 * Short grace window when a Tauri event arrives *after* the IPC promise resolves
 * (e.g. async mocks or queued IPC frames). If the event already arrived while in flight
 * (the normal Tauri path where `announce` runs before the command returns), the token is
 * removed immediately on resolve so nothing sticky lingers for later writes.
 */
const POST_RESOLVE_GRACE_MS = 500

interface LocalMutationTokenRecord {
  change: TaskChange
  taskId: string
  affectsCalendar: boolean
  inFlight: boolean
  eventConsumed: boolean
  expiresAt: number
}

export interface LocalMutationHandle {
  /** Call when the IPC write succeeded; removes the token immediately if its event already landed. */
  finish: (affectsCalendar?: boolean) => void
  /** Call on refusal or error so rollback and subsequent events are never suppressed. */
  abort: () => void
}

const localMutationsByClient = new WeakMap<QueryClient, Map<string, LocalMutationTokenRecord[]>>()
const datedTaskIdsByClient = new WeakMap<QueryClient, Set<string>>()

function isDatedTask(task: Pick<UiTask, 'dueDate' | 'startDate'>): boolean {
  return task.dueDate !== null || task.startDate !== null
}

function eventKey(change: TaskChange, taskId: string): string {
  return `${change}\u0000${taskId}`
}

function getClientMutations(queryClient: QueryClient): Map<string, LocalMutationTokenRecord[]> {
  let map = localMutationsByClient.get(queryClient)
  if (!map) {
    map = new Map()
    localMutationsByClient.set(queryClient, map)
  }
  return map
}

function pruneExpired(
  entries: LocalMutationTokenRecord[],
  now: number
): LocalMutationTokenRecord[] {
  return entries.filter((entry) => entry.inFlight || entry.expiresAt > now)
}

function removeToken(
  clientMap: Map<string, LocalMutationTokenRecord[]>,
  key: string,
  record: LocalMutationTokenRecord
): void {
  const entries = clientMap.get(key)
  if (!entries) return
  const remaining = entries.filter((entry) => entry !== record)
  if (remaining.length === 0) clientMap.delete(key)
  else clientMap.set(key, remaining)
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

/**
 * Registers an in-flight local mutation *before* awaiting IPC.
 * Tauri broadcasts `announce(app, &written)` before the JS command Promise resolves, so
 * pre-flight registration lets event subscribers match the mutation accurately without
 * leaving stale post-write suppression windows behind.
 */
export function beginLocalTaskMutation(
  queryClient: QueryClient,
  change: TaskChange,
  taskId: string,
  affectsCalendar: boolean
): LocalMutationHandle {
  const clientMap = getClientMutations(queryClient)
  const key = eventKey(change, taskId)
  const now = Date.now()
  const live = pruneExpired(clientMap.get(key) ?? [], now)

  // A follow-up edit that affects the calendar (e.g. adding a dueDate right after a title edit)
  // must never be masked by a prior settled `affectsCalendar: false` grace entry.
  if (affectsCalendar) {
    for (const entry of live) {
      if (!entry.inFlight && !entry.affectsCalendar) {
        entry.affectsCalendar = true
      }
    }
  }

  const record: LocalMutationTokenRecord = {
    change,
    taskId,
    affectsCalendar,
    inFlight: true,
    eventConsumed: false,
    expiresAt: Number.POSITIVE_INFINITY
  }
  live.push(record)
  clientMap.set(key, live)

  let settled = false
  return {
    finish(finalAffectsCalendar?: boolean) {
      if (settled) return
      settled = true
      if (finalAffectsCalendar !== undefined) {
        record.affectsCalendar = record.affectsCalendar || finalAffectsCalendar
      }
      record.inFlight = false
      if (record.eventConsumed) {
        // The matching event already ran while in flight; remove after the current microtask
        // so any sibling synchronous listener in the same event turn has finished reading it.
        queueMicrotask(() => removeToken(clientMap, key, record))
      } else {
        record.expiresAt = Date.now() + POST_RESOLVE_GRACE_MS
      }
    },
    abort() {
      if (settled) return
      settled = true
      record.inFlight = false
      removeToken(clientMap, key, record)
    }
  }
}

/**
 * Registers a short post-resolve suppression only for ids that were not known before IPC
 * (e.g. a newly created task id or repeating successor id) and whose event has not already arrived.
 */
export function suppressPostResolveTaskEvent(
  queryClient: QueryClient,
  change: TaskChange,
  taskId: string,
  affectsCalendar: boolean
): void {
  const handle = beginLocalTaskMutation(queryClient, change, taskId, affectsCalendar)
  handle.finish(affectsCalendar)
}

/**
 * Matches an incoming Tauri task event against a live local mutation for `(change, taskId)`.
 * Consumes at most one unconsumed token so rapid back-to-back mutations stay paired 1:1.
 */
export function consumeSuppressedTaskEvent(
  queryClient: QueryClient,
  change: TaskChange,
  taskId: string
): boolean {
  const clientMap = localMutationsByClient.get(queryClient)
  if (!clientMap) return false
  const key = eventKey(change, taskId)
  const existing = clientMap.get(key)
  if (!existing || existing.length === 0) return false

  const now = Date.now()
  const live = pruneExpired(existing, now)
  if (live.length === 0) {
    clientMap.delete(key)
    return false
  }
  clientMap.set(key, live)

  const match = live.find((entry) => !entry.eventConsumed)
  if (!match) return false

  match.eventConsumed = true
  if (!match.inFlight) {
    // Keep the record alive only for synchronous sibling listeners (calendar / day panel)
    // in this same event dispatch, then remove it on the next microtask.
    queueMicrotask(() => removeToken(clientMap, key, match))
  }
  return true
}

/**
 * Pure, side-effect-free predicate deciding whether a task event can change any calendar
 * projection. Safe to call from multiple subscribers (`useCalendarChangeEvents`,
 * `JournalDayPanel`) in any order during the same event turn.
 */
export function doesTaskEventAffectCalendar(
  queryClient: QueryClient,
  change: TaskChange | undefined,
  taskId: string | undefined
): boolean {
  if (!change || !taskId) return true

  const clientMap = localMutationsByClient.get(queryClient)
  const key = eventKey(change, taskId)
  const entries = clientMap?.get(key)
  if (entries && entries.length > 0) {
    const now = Date.now()
    const live = entries.filter((entry) => entry.inFlight || entry.expiresAt > now)
    if (live.length > 0) {
      return live.some((entry) => entry.affectsCalendar)
    }
  }

  const dated = datedTaskIdsByClient.get(queryClient)
  if (!dated) return true

  if (change === 'deleted' || change === 'completed') {
    return dated.has(taskId)
  }

  // External create/update/move may have added or removed a date before the task cache catches up.
  return true
}

/** Deduplicates a subtask id list while preserving first-seen order. */
function dedupeIds(ids: readonly string[]): string[] {
  if (ids.length <= 1) return [...ids]
  return [...new Set(ids)]
}

export function compareSubtasks(left: UiTask, right: UiTask): number {
  return (
    (left.position ?? Infinity) - (right.position ?? Infinity) ||
    left.createdAt.getTime() - right.createdAt.getTime()
  )
}

/** Inserts or updates one task in the workspace cache while keeping parent `subtaskIds` consistent. */
export function upsertTaskInCache(prev: UiTask[], incoming: UiTask): UiTask[] {
  const existing = prev.find((candidate) => candidate.id === incoming.id)
  if (existing) {
    return applyTaskUpdate(prev, incoming, incoming.id)
  }

  const existingChildren = prev
    .filter((candidate) => candidate.parentId === incoming.id)
    .toSorted(compareSubtasks)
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

/**
 * Replaces an optimistic task entry with its persisted server record, updating and deduplicating
 * parent `subtaskIds` (even if `TaskCreatedEvent(persisted.id)` arrived before `create` resolved).
 */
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

  const existingPersisted = prev.find((candidate) => candidate.id === persisted.id)
  const mergedSubtaskIds = dedupeIds([
    ...optimistic.subtaskIds,
    ...(existingPersisted?.subtaskIds ?? [])
  ])

  const withoutDuplicate = prev.filter((candidate) => candidate.id !== persisted.id)
  const replaced = withoutDuplicate.map((candidate) => {
    if (candidate.id === optimisticId) {
      return { ...persisted, subtaskIds: mergedSubtaskIds }
    }
    if (candidate.parentId === optimisticId) {
      return { ...candidate, parentId: persisted.id }
    }
    if (candidate.subtaskIds.includes(optimisticId)) {
      return {
        ...candidate,
        subtaskIds: dedupeIds(
          candidate.subtaskIds.map((id) => (id === optimisticId ? persisted.id : id))
        )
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
    return { ...candidate, subtaskIds: dedupeIds([...kept, ...task.subtaskIds]) }
  })
}
