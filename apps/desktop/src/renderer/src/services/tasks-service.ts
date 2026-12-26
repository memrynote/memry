import type {
  Project,
  ProjectCreateInput,
  ProjectCreatedEvent,
  ProjectDeletedEvent,
  ProjectItemType,
  ProjectLink,
  ProjectLinkItemInput,
  ProjectListResponse,
  ProjectRef,
  ProjectUpdateInput,
  ProjectUpdatedEvent,
  ProjectWithStats,
  ProjectWithStatuses,
  RepeatConfig,
  Status,
  StatusCreateInput,
  Task,
  TaskCompletedEvent,
  TaskCreateInput,
  TaskCreateResponse,
  TaskCreatedEvent,
  TaskDeletedEvent,
  TaskListItem,
  TaskListOptions,
  TaskListResponse,
  TaskMovedEvent,
  TaskMoveInput,
  TaskStats,
  TasksClientAPI,
  TaskUpdatedEvent,
  TaskUpdateInput
} from '@/lib/task-client'
import {
  commands,
  events,
  type BulkMutation,
  type ProjectMutation,
  type ProjectWithStatusesView,
  type StatusMutation,
  type TaskAck,
  type TaskCompleteInput,
  type TaskCompletionUndo,
  type TaskListItemView,
  type TaskMutation,
  type TaskSubtasks,
  type TaskView
} from '../../../generated/bindings'
import { subscribeToEvent } from './tauri-event'
import { createLogger } from '@/lib/logger'

export const tasksServiceLogger = createLogger('Tasks:Service')

export type {
  Project,
  ProjectCreateInput,
  ProjectItemType,
  ProjectLink,
  ProjectLinkItemInput,
  ProjectListResponse,
  ProjectRef,
  ProjectUpdateInput,
  ProjectWithStats,
  ProjectWithStatuses,
  RepeatConfig,
  Status,
  StatusCreateInput,
  Task,
  TaskCompletedEvent,
  TaskCreateInput,
  TaskCreateResponse,
  TaskCreatedEvent,
  TaskDeletedEvent,
  TaskListItem,
  TaskListOptions,
  TaskListResponse,
  TaskMovedEvent,
  TaskMoveInput,
  TaskStats,
  TasksClientAPI,
  TaskUpdatedEvent,
  TaskUpdateInput
}
type TaskRow = Task & NonNullable<TaskCreateResponse['task']>

function toTask(view: TaskView | TaskListItemView): TaskRow {
  return {
    ...view,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- carried verbatim from the row; its writers constrain it to the union
    priority: view.priority as TaskRow['priority'],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- carried verbatim from the row; its writers store a RepeatConfig
    repeatConfig: view.repeatConfig as TaskRow['repeatConfig'],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- carried verbatim from the row; its writers constrain it to the union
    repeatFrom: view.repeatFrom as TaskRow['repeatFrom'],
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- carried verbatim from the row; its writers store no null field value
    fields: view.fields as TaskRow['fields']
  }
}

function toProject(view: ProjectWithStatusesView): ProjectWithStatuses {
  return view
}

/** An envelope's `error`, dropped when the command sent none. */
function refusal(error: string | null | undefined): { error?: string } {
  return error ? { error } : {}
}

async function taskWrite(write: Promise<TaskMutation>): Promise<TaskCreateResponse> {
  const result = await write
  return {
    success: result.success,
    task: result.task ? toTask(result.task) : null,
    ...refusal(result.error)
  }
}

async function acknowledged(
  write: Promise<TaskAck | ProjectMutation | StatusMutation>
): Promise<{ success: boolean; error?: string }> {
  const result = await write
  return { success: result.success, ...refusal(result.error) }
}

async function projectWrite(
  write: Promise<ProjectMutation>
): Promise<{ success: boolean; project: Project | null; error?: string }> {
  const result = await write
  return {
    success: result.success,
    project: result.project ? toProject(result.project) : null,
    ...refusal(result.error)
  }
}

async function bulk(
  write: Promise<BulkMutation>
): Promise<{ success: boolean; count: number; error?: string }> {
  const result = await write
  return { success: result.success, count: result.count, ...refusal(result.error) }
}

/** Electron's `{ tasks, total, hasMore }` of the dated views, which answer every match. */
function envelope(views: TaskListItemView[]): TaskListResponse {
  const tasks = views.map(toTask)
  return { tasks, total: tasks.length, hasMore: false }
}

/**
 * The keep-subtasks deletes in flight, by task id. Commands are not ordered, so a subtree delete
 * naming the task could commit first and take the kept subtasks with it (#6763); every subtree
 * delete here waits for them. Once a promote commits the task is a tombstone, and the subtree
 * delete skips it.
 */
const pendingPromotes = new Map<string, Promise<{ success: boolean; error?: string }>>()

/** Settles once no promote of any of `ids` is in flight, whatever its outcome. */
async function afterPromotes(ids: readonly string[]): Promise<void> {
  for (;;) {
    const pending = ids
      .map((id) => pendingPromotes.get(id))
      .filter((promote) => promote !== undefined)
    if (pending.length === 0) return
    await Promise.allSettled(pending)
  }
}

/**
 * `tasks:complete`, plus what the completion wrote for `undoCompletion` (null when it was
 * refused).
 */
export async function completeTask(input: TaskCompleteInput): Promise<
  Awaited<ReturnType<TasksClientAPI['complete']>> & {
    undo: TaskCompletionUndo | null
    nextOccurrenceTask: Task | null
  }
> {
  const result = await commands.tasksComplete(input)
  const next = result.nextOccurrence
  return {
    success: result.success,
    task: result.task ? toTask(result.task) : null,
    nextOccurrence: next?.dueDate ? { id: next.id, dueDate: next.dueDate } : null,
    nextOccurrenceTask: next ? toTask(next) : null,
    undo: result.undo ?? null,
    ...refusal(result.error)
  }
}

/**
 * Tauri-only: reverts a completion in one write, the next occurrence it created included.
 * Electron's renderer reverted it with `updateTask` and `deleteTask` calls.
 */
export function undoCompletion(
  undo: TaskCompletionUndo
): Promise<{ success: boolean; error?: string }> {
  return acknowledged(commands.tasksUndoCompletion(undo))
}

/**
 * `tasks:bulk-delete`, plus every id the delete took (subtasks included) for `restoreTasks`.
 * Tauri-only: Electron's renderer undo re-created the tasks from snapshots under new ids.
 */
export async function bulkDeleteTasks(
  ids: string[]
): Promise<{ success: boolean; count: number; error?: string; deletedIds: string[] }> {
  await afterPromotes(ids)
  const result = await commands.tasksBulkDelete({ ids })
  return {
    success: result.success,
    count: result.count,
    ...refusal(result.error),
    deletedIds: result.deletedIds
  }
}

/** Tauri-only: the undo of a task delete (single or bulk), the same tasks back under the same ids. */
export function restoreTasks(
  ids: string[]
): Promise<{ success: boolean; count: number; error?: string }> {
  return bulk(commands.tasksRestore({ ids }))
}

/**
 * The task commands of Step 21e (`commands/tasks.rs`, `task_writes`, `task_projects`) in the
 * shapes of Electron's `tasks:*` channels. A refusal answers in the `{ success, error }` envelope;
 * a failed bound or storage failure rejects, as each command does.
 */
export const tasksService: TasksClientAPI = {
  create: (input) => taskWrite(commands.tasksCreate(input)),
  get: async (id) => {
    const view = await commands.tasksGet(id)
    return view ? toTask(view) : null
  },
  update: (input) => taskWrite(commands.tasksUpdate(input)),
  delete: async (id) => {
    await afterPromotes([id])
    return acknowledged(commands.tasksDelete(id, null))
  },
  list: async (options) => {
    const page = await commands.tasksList(options ?? {})
    return { tasks: page.tasks.map(toTask), total: page.total, hasMore: page.hasMore }
  },
  complete: completeTask,
  uncomplete: (id) => taskWrite(commands.tasksUncomplete(id)),
  archive: (id) => acknowledged(commands.tasksArchive(id)),
  unarchive: (id) => acknowledged(commands.tasksUnarchive(id)),
  move: (input) => taskWrite(commands.tasksMove(input)),
  reorder: (taskIds, positions) => acknowledged(commands.tasksReorder({ taskIds, positions })),
  duplicate: (id) => taskWrite(commands.tasksDuplicate(id)),
  getSubtasks: async (parentId) => (await commands.tasksGetSubtasks(parentId)).map(toTask),
  convertToSubtask: (taskId, parentId) =>
    taskWrite(commands.tasksConvertToSubtask({ taskId, parentId })),
  convertToTask: (taskId) => taskWrite(commands.tasksConvertToTask(taskId)),
  createProject: (input) => projectWrite(commands.tasksProjectCreate(input)),
  getProject: async (id) => {
    const view = await commands.tasksProjectGet(id)
    return view ? toProject(view) : null
  },
  updateProject: (input) => projectWrite(commands.tasksProjectUpdate(input)),
  deleteProject: (id) => acknowledged(commands.tasksProjectDelete(id)),
  listProjects: () => commands.tasksProjectList(),
  archiveProject: (id) => acknowledged(commands.tasksProjectArchive(id)),
  reorderProjects: (projectIds, positions) =>
    acknowledged(commands.tasksProjectReorder({ projectIds, positions })),
  linkProjectItem: (input) => acknowledged(commands.tasksProjectLinkItem(input)),
  unlinkProjectItem: (input) => acknowledged(commands.tasksProjectUnlinkItem(input)),
  listProjectLinks: (projectId) => commands.tasksProjectListLinks(projectId),
  listProjectContents: (projectId) => commands.tasksProjectListContents(projectId),
  captureUrlToProject: async (input) => {
    const result = await commands.tasksProjectCaptureUrl(input)
    return {
      success: result.success,
      ...(result.noteId ? { noteId: result.noteId } : {}),
      ...refusal(result.error)
    }
  },
  importFilesToProject: (input) => commands.tasksProjectImportFiles(input),
  setProjectLinkPinned: (input) => projectWrite(commands.tasksProjectSetLinkPinned(input)),
  setProjectHomeNote: (input) => projectWrite(commands.tasksProjectSetHomeNote(input)),
  listForItem: (itemType, itemId) => commands.tasksProjectListForItem({ itemType, itemId }),
  createStatus: async (input) => {
    const result = await commands.tasksStatusCreate(input)
    return { success: result.success, status: result.status ?? null, ...refusal(result.error) }
  },
  updateStatus: (id, updates) => acknowledged(commands.tasksStatusUpdate({ ...updates, id })),
  deleteStatus: (id) => acknowledged(commands.tasksStatusDelete(id)),
  reorderStatuses: (statusIds, positions) =>
    acknowledged(commands.tasksStatusReorder({ statusIds, positions })),
  listStatuses: (projectId) => commands.tasksStatusList(projectId),
  getTags: () => commands.tasksGetTags(),
  bulkComplete: (ids) => bulk(commands.tasksBulkComplete({ ids })),
  bulkDelete: bulkDeleteTasks,
  bulkMove: (ids, projectId) => bulk(commands.tasksBulkMove({ ids, projectId })),
  bulkArchive: (ids) => bulk(commands.tasksBulkArchive({ ids })),
  getStats: () => commands.tasksGetStats(),
  getToday: async () => envelope(await commands.tasksGetToday()),
  getUpcoming: async (days) => envelope(await commands.tasksGetUpcoming(days ?? 7)),
  getOverdue: async () => envelope(await commands.tasksGetOverdue()),
  getLinkedTasks: async (noteId) => (await commands.tasksGetLinkedTasks(noteId)).map(toTask),
  getActivity: (input) => commands.tasksGetActivity(input)
}

export type { TaskSubtasks }

/**
 * The delete dialog's "Keep subtasks" as one write: the direct subtasks move up into the task's
 * place and only the task is deleted (#6763). Tauri-only: `tasksService.delete` is Electron's
 * `tasks:delete`, which takes the whole subtree. A second call while one is in flight joins it.
 */
export function deleteTaskKeepingSubtasks(
  id: string
): Promise<{ success: boolean; error?: string }> {
  const pending = pendingPromotes.get(id)
  if (pending) return pending
  const promote = acknowledged(commands.tasksDelete(id, 'promote'))
  pendingPromotes.set(id, promote)
  const forget = (): void => {
    if (pendingPromotes.get(id) === promote) pendingPromotes.delete(id)
  }
  void promote.then(forget, forget)
  return promote
}

export function queueTaskReorder(ids: string[], positions: number[]): void {
  void tasksService.reorder(ids, positions).then(
    (result) => {
      if (!result.success) tasksServiceLogger.error('Failed to reorder tasks:', result.error)
    },
    (error: unknown) => {
      tasksServiceLogger.error('Failed to reorder tasks:', error)
    }
  )
}

type IdEvent = {
  listen: (handler: (event: { payload: { id: string } }) => void) => Promise<() => void>
}

/** Calls one subscriber; a subscriber that throws is logged and does not stop the others. */
function notify(call: () => void): void {
  try {
    call()
  } catch (error) {
    tasksServiceLogger.error('a task or project event subscriber failed', error)
  }
}

/** One record-kind event: `subscribe` takes Electron's payload, `watch` only hears of it. */
type RecordEvent<P> = {
  subscribe: (callback: (payload: P) => void) => () => void
  watch: (callback: (id: string) => void) => () => void
}

/**
 * The events of one record kind with Electron's payloads: the Rust events carry the id, and the
 * record is read back by it. Each event has one listener for the page, so an event costs one
 * read however many subscribers it has, and none when every subscriber only watches. A watcher
 * is called at once and never waits on the read. A subscriber gets the record only when the
 * read finds it and no later state of the record has been delivered or deleted since: reads of
 * one id are numbered across every event of the kind, and a read issued before the last one
 * delivered, or before the record's delete, would show a stale or deleted record.
 */
function recordEvents<R>(read: (id: string) => Promise<R | null>, deleted: () => IdEvent) {
  let issued = 0
  /** Per id with reads in flight: their count, and the number a read must exceed to deliver. */
  const reads = new Map<string, { inFlight: number; floor: number }>()
  let listening = 0
  let stopDeleted: (() => void) | undefined
  const retain = (): void => {
    if (listening++ > 0) return
    stopDeleted = subscribeToEvent(deleted(), ({ id }) => {
      const state = reads.get(id)
      if (state) state.floor = ++issued
    })
  }
  const release = (): void => {
    if (--listening > 0) return
    stopDeleted?.()
    reads.clear()
  }
  /** The record of `id` if no later state of it was delivered or deleted while it was read. */
  const readLatest = async (id: string): Promise<R | null> => {
    const sequence = ++issued
    const state = reads.get(id) ?? { inFlight: 0, floor: 0 }
    reads.set(id, state)
    state.inFlight += 1
    let record: R | null = null
    try {
      record = await read(id)
    } catch (error) {
      tasksServiceLogger.warn('could not read back the record of an event', error)
    }
    if (reads.get(id) !== state) return null
    state.inFlight -= 1
    if (state.inFlight === 0) reads.delete(id)
    if (!record || sequence <= state.floor) return null
    state.floor = sequence
    return record
  }

  return <P>(event: () => IdEvent, payload: (id: string, record: R) => P): RecordEvent<P> => {
    const readers = new Set<(payload: P) => void>()
    const watchers = new Set<(id: string) => void>()
    let stop: (() => void) | undefined

    const deliver = async (id: string): Promise<void> => {
      for (const watcher of watchers) notify(() => watcher(id))
      if (readers.size === 0) return
      const record = await readLatest(id)
      if (!record) return
      const delivered = payload(id, record)
      for (const reader of readers) notify(() => reader(delivered))
    }

    const join = <T>(set: Set<T>, entry: T): (() => void) => {
      if (readers.size + watchers.size === 0) {
        retain()
        stop = subscribeToEvent(event(), ({ id }) => void deliver(id))
      }
      set.add(entry)
      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        set.delete(entry)
        if (readers.size + watchers.size > 0) return
        stop?.()
        release()
      }
    }

    return {
      subscribe: (callback) => join(readers, (delivered: P) => callback(delivered)),
      watch: (callback) => join(watchers, (id: string) => callback(id))
    }
  }
}

const taskEvent = recordEvents(
  (id) => tasksService.get(id),
  () => events.taskDeletedEvent
)
const projectEvent = recordEvents(
  (id) => tasksService.getProject(id),
  () => events.projectDeletedEvent
)

const taskEvents = {
  created: taskEvent(
    () => events.taskCreatedEvent,
    (_id, task): TaskCreatedEvent => ({ task })
  ),
  /** `changes` is empty: the Rust event names the task, and `task` holds every new value. */
  updated: taskEvent(
    () => events.taskUpdatedEvent,
    (id, task): TaskUpdatedEvent => ({ id, task, changes: {} })
  ),
  completed: taskEvent(
    () => events.taskCompletedEvent,
    (id, task): TaskCompletedEvent => ({ id, task })
  ),
  moved: taskEvent(
    () => events.taskMovedEvent,
    (id, task): TaskMovedEvent => ({ id, task })
  )
}
const projectEvents = {
  created: projectEvent(
    () => events.projectCreatedEvent,
    (_id, project): ProjectCreatedEvent => ({ project })
  ),
  updated: projectEvent(
    () => events.projectUpdatedEvent,
    (id, project): ProjectUpdatedEvent => ({ id, project })
  )
}

export const onTaskCreated = taskEvents.created.subscribe
export const onTaskUpdated = taskEvents.updated.subscribe
export const onTaskCompleted = taskEvents.completed.subscribe
export const onTaskMoved = taskEvents.moved.subscribe
export const onProjectCreated = projectEvents.created.subscribe
export const onProjectUpdated = projectEvents.updated.subscribe

export function onTaskDeleted(callback: (event: TaskDeletedEvent) => void): () => void {
  return subscribeToEvent(events.taskDeletedEvent, ({ id }) => callback({ id }))
}

export function onTaskActivityCreated(callback: (event: { taskId: string }) => void): () => void {
  return subscribeToEvent(events.taskActivityCreatedEvent, ({ taskId }) => callback({ taskId }))
}

export function onProjectDeleted(callback: (event: ProjectDeletedEvent) => void): () => void {
  return subscribeToEvent(events.projectDeletedEvent, ({ id }) => callback({ id }))
}

export type TaskChange = keyof typeof taskEvents | 'deleted' | 'reordered'
export type ProjectChange = keyof typeof projectEvents | 'deleted'

/**
 * `callback` on each of `changes`, for a subscriber that rereads or incrementally patches
 * what it shows: it reads no full record payload, so it never waits on a read-back and hears
 * of an event whose record is gone. Receives `(change, id)` when the event names one task.
 */
export function onTaskChange(
  changes: readonly TaskChange[],
  callback: (change?: TaskChange, id?: string) => void
): () => void {
  const stops = changes.map((change) => {
    if (change === 'deleted') return onTaskDeleted(({ id }) => callback('deleted', id))
    if (change === 'reordered') {
      return subscribeToEvent(events.taskReorderedEvent, () => callback('reordered'))
    }
    return taskEvents[change].watch((id) => callback(change, id))
  })
  return () => stops.forEach((stop) => stop())
}

/** `onTaskChange` for projects. */
export function onProjectChange(
  changes: readonly ProjectChange[],
  callback: (change?: ProjectChange, id?: string) => void
): () => void {
  const stops = changes.map((change) =>
    change === 'deleted'
      ? onProjectDeleted(({ id }) => callback('deleted', id))
      : projectEvents[change].watch((id) => callback(change, id))
  )
  return () => stops.forEach((stop) => stop())
}
