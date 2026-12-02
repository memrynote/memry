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
} from '@memry/rpc/tasks'
import {
  commands,
  events,
  type BulkMutation,
  type ProjectMutation,
  type ProjectWithStatusesView,
  type StatusMutation,
  type TaskAck,
  type TaskListItemView,
  type TaskMutation,
  type TaskView
} from '../../../generated/bindings'
import { createWindowApiForwarder } from './window-api-forwarder'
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
/** Electron's `Task` (rpc's, and domain-tasks' of the write envelopes): the row's columns. */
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
 * The task commands of Step 21e (`commands/tasks.rs`, `task_writes`, `task_projects`) in the
 * shapes of Electron's `tasks:*` channels. A refusal answers in the `{ success, error }` envelope;
 * a failed bound or storage failure rejects, as each command does.
 */
const ported: TasksClientAPI = {
  create: (input) => taskWrite(commands.tasksCreate(input)),
  get: async (id) => {
    const view = await commands.tasksGet(id)
    return view ? toTask(view) : null
  },
  update: (input) => taskWrite(commands.tasksUpdate(input)),
  delete: (id) => acknowledged(commands.tasksDelete(id)),
  list: async (options) => {
    const page = await commands.tasksList(options ?? {})
    return { tasks: page.tasks.map(toTask), total: page.total, hasMore: page.hasMore }
  },
  complete: async (input) => {
    const result = await commands.tasksComplete(input)
    const next = result.nextOccurrence
    return {
      success: result.success,
      task: result.task ? toTask(result.task) : null,
      nextOccurrence: next?.dueDate ? { id: next.id, dueDate: next.dueDate } : null,
      ...refusal(result.error)
    }
  },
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
  bulkDelete: (ids) => bulk(commands.tasksBulkDelete({ ids })),
  bulkMove: (ids, projectId) => bulk(commands.tasksBulkMove({ ids, projectId })),
  bulkArchive: (ids) => bulk(commands.tasksBulkArchive({ ids })),
  getStats: () => commands.tasksGetStats(),
  getToday: async () => envelope(await commands.tasksGetToday()),
  getUpcoming: async (days) => envelope(await commands.tasksGetUpcoming(days ?? 7)),
  getOverdue: async () => envelope(await commands.tasksGetOverdue()),
  getLinkedTasks: async (noteId) => (await commands.tasksGetLinkedTasks(noteId)).map(toTask),
  getActivity: (input) => commands.tasksGetActivity(input)
}

export const tasksService: TasksClientAPI = createWindowApiForwarder<
  TasksClientAPI,
  keyof typeof ported
>(() => window.api.tasks, ported)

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

/**
 * The events of one record kind with Electron's payloads: the Rust events carry the id, and the
 * record is read back by it. Each event has one listener for the page, so an event costs one
 * read however many subscribers it has. A subscriber that declares no parameter reads no
 * payload: it is called at once and never waits on the read. The others get the record only
 * when the read finds it, and only while no newer event for the same id or the record's delete
 * has arrived since: a late read would show a stale or deleted record.
 */
function recordEvents<R>(read: (id: string) => Promise<R | null>, deleted: () => IdEvent) {
  /** The read in flight per record id and event; a newer one replaces it, a delete drops all. */
  const latest = new Map<string, Map<object, object>>()
  let listening = 0
  let stopDeleted: (() => void) | undefined
  const retain = (): void => {
    if (listening++ === 0) stopDeleted = subscribeToEvent(deleted(), ({ id }) => latest.delete(id))
  }
  const release = (): void => {
    if (--listening > 0) return
    stopDeleted?.()
    latest.clear()
  }

  return <P>(event: () => IdEvent, payload: (id: string, record: R) => P) => {
    const key = {}
    const readers = new Set<(payload: P) => void>()
    const invalidators = new Set<() => void>()
    let stop: (() => void) | undefined

    const deliver = async (id: string): Promise<void> => {
      for (const invalidate of invalidators) invalidate()
      if (readers.size === 0) return
      const token = {}
      const pending = latest.get(id) ?? new Map<object, object>()
      latest.set(id, pending)
      pending.set(key, token)
      let record: R | null = null
      try {
        record = await read(id)
      } catch (error) {
        tasksServiceLogger.warn('could not read back the record of an event', error)
      }
      if (latest.get(id)?.get(key) !== token) return
      pending.delete(key)
      if (pending.size === 0) latest.delete(id)
      if (!record) return
      const delivered = payload(id, record)
      for (const reader of readers) reader(delivered)
    }

    return (callback: (payload: P) => void): (() => void) => {
      if (readers.size + invalidators.size === 0) {
        retain()
        stop = subscribeToEvent(event(), ({ id }) => void deliver(id))
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- it declares no parameter, so it reads no payload
      const invalidate = callback.length === 0 ? () => (callback as () => void)() : null
      const reader = (delivered: P): void => callback(delivered)
      if (invalidate) invalidators.add(invalidate)
      else readers.add(reader)
      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        if (invalidate) invalidators.delete(invalidate)
        else readers.delete(reader)
        if (readers.size + invalidators.size > 0) return
        stop?.()
        release()
      }
    }
  }
}

const taskEvent = recordEvents(
  (id) => ported.get(id),
  () => events.taskDeletedEvent
)
const projectEvent = recordEvents(
  (id) => ported.getProject(id),
  () => events.projectDeletedEvent
)

export const onTaskCreated = taskEvent(
  () => events.taskCreatedEvent,
  (_id, task): TaskCreatedEvent => ({ task })
)
/** `changes` is empty: the Rust event names the task, and `task` holds every new value. */
export const onTaskUpdated = taskEvent(
  () => events.taskUpdatedEvent,
  (id, task): TaskUpdatedEvent => ({ id, task, changes: {} })
)
export const onTaskCompleted = taskEvent(
  () => events.taskCompletedEvent,
  (id, task): TaskCompletedEvent => ({ id, task })
)
export const onTaskMoved = taskEvent(
  () => events.taskMovedEvent,
  (id, task): TaskMovedEvent => ({ id, task })
)
export const onProjectCreated = projectEvent(
  () => events.projectCreatedEvent,
  (_id, project): ProjectCreatedEvent => ({ project })
)
export const onProjectUpdated = projectEvent(
  () => events.projectUpdatedEvent,
  (id, project): ProjectUpdatedEvent => ({ id, project })
)

export function onTaskDeleted(callback: (event: TaskDeletedEvent) => void): () => void {
  return subscribeToEvent(events.taskDeletedEvent, ({ id }) => callback({ id }))
}

export function onTaskActivityCreated(callback: (event: { taskId: string }) => void): () => void {
  return subscribeToEvent(events.taskActivityCreatedEvent, ({ taskId }) => callback({ taskId }))
}

export function onProjectDeleted(callback: (event: ProjectDeletedEvent) => void): () => void {
  return subscribeToEvent(events.projectDeletedEvent, ({ id }) => callback({ id }))
}
