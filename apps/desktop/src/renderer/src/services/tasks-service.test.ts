import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  deleteTaskKeepingSubtasks,
  tasksService,
  tasksServiceLogger,
  queueTaskReorder,
  onTaskCreated,
  onTaskUpdated,
  onTaskDeleted,
  onTaskCompleted,
  onProjectUpdated,
  onProjectDeleted,
  onTaskChange,
  onProjectChange
} from './tasks-service'

const commands = vi.hoisted(() => ({
  tasksCreate: vi.fn(),
  tasksGet: vi.fn(),
  tasksUpdate: vi.fn(),
  tasksDelete: vi.fn(),
  tasksBulkDelete: vi.fn(),
  tasksComplete: vi.fn(),
  tasksReorder: vi.fn(),
  tasksConvertToSubtask: vi.fn(),
  tasksBulkMove: vi.fn(),
  tasksStatusUpdate: vi.fn(),
  tasksGetToday: vi.fn(),
  tasksGetUpcoming: vi.fn(),
  tasksProjectGet: vi.fn(),
  tasksProjectListForItem: vi.fn()
}))
type Handler = (event: { payload: unknown }) => void
const handlers = vi.hoisted(() => new Map<string, Set<Handler>>())
const events = vi.hoisted(() => {
  const event = (name: string) => ({
    listen: vi.fn((handler: Handler) => {
      const listening = handlers.get(name) ?? new Set<Handler>()
      handlers.set(name, listening)
      listening.add(handler)
      return Promise.resolve(() => listening.delete(handler))
    })
  })
  return {
    taskCreatedEvent: event('taskCreated'),
    taskUpdatedEvent: event('taskUpdated'),
    taskDeletedEvent: event('taskDeleted'),
    taskCompletedEvent: event('taskCompleted'),
    taskMovedEvent: event('taskMoved'),
    taskReorderedEvent: event('taskReordered'),
    taskActivityCreatedEvent: event('taskActivityCreated'),
    projectCreatedEvent: event('projectCreated'),
    projectUpdatedEvent: event('projectUpdated'),
    projectDeletedEvent: event('projectDeleted')
  }
})

vi.mock('../../../generated/bindings', () => ({ commands, events }))

const view = {
  id: 'task-1',
  projectId: 'inbox',
  statusId: null,
  parentId: null,
  title: 'Write',
  description: null,
  priority: 2,
  position: 0,
  dueDate: '2026-05-10',
  dueTime: null,
  durationMinutes: null,
  startDate: null,
  isRepeating: false,
  repeatConfig: null,
  repeatFrom: null,
  sourceNoteId: null,
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-05-01T00:00:00.000Z',
  modifiedAt: '2026-05-01T00:00:00.000Z',
  tags: [],
  linkedNoteIds: [],
  linkedCanvasIds: [],
  fields: {},
  hasSubtasks: false,
  subtaskCount: 0,
  completedSubtaskCount: 0
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const emit = (name: string, id: string) => {
  for (const handler of handlers.get(name) ?? []) handler({ payload: { id } })
}
/** A read-back the test answers by hand. */
const pendingRead = () => {
  let answer: (value: unknown) => void = () => undefined
  const read = new Promise((resolve) => (answer = resolve))
  return { read, answer: (value: unknown) => answer(value) }
}

describe('tasks-service', () => {
  const subscriptions: Array<() => void> = []
  const subscribe = (off: () => void) => subscriptions.push(off)

  beforeEach(() => {
    for (const command of Object.values(commands)) command.mockReset()
  })

  afterEach(async () => {
    subscriptions.splice(0).forEach((off) => off())
    await flush()
  })

  it('answers a write in its envelope and passes a rejected command on', async () => {
    commands.tasksCreate.mockResolvedValue({ success: true, task: view })
    await expect(tasksService.create({ projectId: 'inbox', title: 'Write' })).resolves.toEqual({
      success: true,
      task: view
    })

    commands.tasksUpdate.mockRejectedValue({ code: 'storage', message: 'disk full' })
    await expect(tasksService.update({ id: 'task-1', title: 'x' })).rejects.toEqual({
      code: 'storage',
      message: 'disk full'
    })
  })

  // REVIEW-6748B: a subtree delete naming a task whose "Keep subtasks" promote is in flight could
  // commit first, since commands are not ordered, and take the kept subtasks (#6763).
  it.each([
    ['delete', () => tasksService.delete('parent'), commands.tasksDelete, 2],
    ['bulkDelete', () => tasksService.bulkDelete(['other', 'parent']), commands.tasksBulkDelete, 1]
  ] as const)(
    'sends a %s of a task only after its in-flight promote is answered',
    async (_name, remove, command, calls) => {
      let answer: (ack: { success: boolean }) => void = () => {}
      commands.tasksDelete.mockImplementationOnce(() => new Promise((done) => (answer = done)))
      commands.tasksDelete.mockResolvedValue({ success: true })
      commands.tasksBulkDelete.mockResolvedValue({ success: true, count: 1 })

      const promote = deleteTaskKeepingSubtasks('parent')
      const removal = remove()
      await new Promise((done) => setTimeout(done, 0))
      expect(commands.tasksDelete.mock.calls).toEqual([['parent', 'promote']])
      expect(commands.tasksBulkDelete).not.toHaveBeenCalled()

      answer({ success: true })
      await expect(promote).resolves.toEqual({ success: true })
      await expect(removal).resolves.toMatchObject({ success: true })
      expect(command).toHaveBeenCalledTimes(calls)
    }
  )

  it('joins a second promote of the same task instead of sending it', async () => {
    commands.tasksDelete.mockResolvedValue({ success: true })

    const first = deleteTaskKeepingSubtasks('solo')
    expect(deleteTaskKeepingSubtasks('solo')).toBe(first)
    await first
    expect(commands.tasksDelete).toHaveBeenCalledTimes(1)
  })

  it('exposes the complete tasks client without a preload bridge', async () => {
    commands.tasksCreate.mockResolvedValue({ success: true, task: view })
    await expect(tasksService.create({ projectId: 'inbox', title: 'Write' })).resolves.toEqual({
      success: true,
      task: view
    })
    expect(Object.keys(tasksService).toSorted()).toEqual([
      'archive',
      'archiveProject',
      'bulkArchive',
      'bulkComplete',
      'bulkDelete',
      'bulkMove',
      'captureUrlToProject',
      'complete',
      'convertToSubtask',
      'convertToTask',
      'create',
      'createProject',
      'createStatus',
      'delete',
      'deleteProject',
      'deleteStatus',
      'duplicate',
      'get',
      'getActivity',
      'getLinkedTasks',
      'getOverdue',
      'getProject',
      'getStats',
      'getSubtasks',
      'getTags',
      'getToday',
      'getUpcoming',
      'importFilesToProject',
      'linkProjectItem',
      'list',
      'listForItem',
      'listProjectContents',
      'listProjectLinks',
      'listProjects',
      'listStatuses',
      'move',
      'reorder',
      'reorderProjects',
      'reorderStatuses',
      'setProjectHomeNote',
      'setProjectLinkPinned',
      'unarchive',
      'uncomplete',
      'unlinkProjectItem',
      'update',
      'updateProject',
      'updateStatus'
    ])
  })

  it('names the next occurrence of a repeating completion by id and due date', async () => {
    commands.tasksComplete.mockResolvedValue({
      success: true,
      task: view,
      nextOccurrence: { ...view, id: 'task-2', dueDate: '2026-05-11' }
    })
    const result = await tasksService.complete({ id: 'task-1' })
    expect(result.nextOccurrence).toEqual({ id: 'task-2', dueDate: '2026-05-11' })
  })

  it('sends the positional arguments as the command inputs', async () => {
    commands.tasksReorder.mockResolvedValue({ success: true })
    commands.tasksConvertToSubtask.mockResolvedValue({ success: true, task: view })
    commands.tasksBulkMove.mockResolvedValue({ success: true, count: 2 })
    commands.tasksStatusUpdate.mockResolvedValue({ success: true })
    commands.tasksProjectListForItem.mockResolvedValue([])

    await tasksService.reorder(['t1', 't2'], [0, 1])
    await tasksService.convertToSubtask('t1', 'p1')
    await expect(tasksService.bulkMove(['t1', 't2'], 'proj-2')).resolves.toEqual({
      success: true,
      count: 2
    })
    await tasksService.updateStatus('s1', { name: 'Doing' })
    await tasksService.listForItem('note', 'n1')

    expect(commands.tasksReorder).toHaveBeenCalledWith({
      taskIds: ['t1', 't2'],
      positions: [0, 1]
    })
    expect(commands.tasksConvertToSubtask).toHaveBeenCalledWith({ taskId: 't1', parentId: 'p1' })
    expect(commands.tasksBulkMove).toHaveBeenCalledWith({ ids: ['t1', 't2'], projectId: 'proj-2' })
    expect(commands.tasksStatusUpdate).toHaveBeenCalledWith({ id: 's1', name: 'Doing' })
    expect(commands.tasksProjectListForItem).toHaveBeenCalledWith({
      itemType: 'note',
      itemId: 'n1'
    })
  })

  it('answers the dated views in the list envelope, upcoming over 7 days by default', async () => {
    commands.tasksGetToday.mockResolvedValue([view])
    commands.tasksGetUpcoming.mockResolvedValue([])
    await expect(tasksService.getToday()).resolves.toEqual({
      tasks: [view],
      total: 1,
      hasMore: false
    })
    await tasksService.getUpcoming()
    expect(commands.tasksGetUpcoming).toHaveBeenCalledWith(7)
  })

  it('logs a reorder that fails or is refused in fire-and-forget flows', async () => {
    const error = new Error('reorder failed')
    commands.tasksReorder.mockRejectedValueOnce(error)
    queueTaskReorder(['t1'], [0])
    await flush()
    expect(tasksServiceLogger.error).toHaveBeenCalledWith('Failed to reorder tasks:', error)

    commands.tasksReorder.mockResolvedValueOnce({ success: false, error: 'not found' })
    queueTaskReorder(['t1'], [0])
    await flush()
    expect(tasksServiceLogger.error).toHaveBeenCalledWith('Failed to reorder tasks:', 'not found')
  })

  it('delivers Electron payloads, reading the record back by the event id', async () => {
    commands.tasksGet.mockResolvedValue(view)
    commands.tasksProjectGet.mockResolvedValue({ id: 'p1', name: 'P', statuses: [] })
    const received: unknown[] = []
    subscribe(onTaskCreated((event) => received.push(event)))
    subscribe(onTaskUpdated((event) => received.push(event)))
    subscribe(onTaskDeleted((event) => received.push(event)))
    subscribe(onProjectUpdated((event) => received.push(event)))
    subscribe(onProjectDeleted((event) => received.push(event)))
    await flush()

    emit('taskCreated', 'task-1')
    emit('taskUpdated', 'task-1')
    emit('taskDeleted', 'task-9')
    emit('projectUpdated', 'p1')
    emit('projectDeleted', 'p9')
    await flush()

    expect(commands.tasksGet).toHaveBeenCalledWith('task-1')
    expect(received).toEqual([
      { id: 'task-9' },
      { id: 'p9' },
      { task: view },
      { id: 'task-1', task: view, changes: {} },
      { id: 'p1', project: { id: 'p1', name: 'P', statuses: [] } }
    ])
  })

  it('reads the record back once per event, however many listeners it has', async () => {
    commands.tasksGet.mockResolvedValue(view)
    const received: unknown[] = []
    for (let block = 0; block < 30; block += 1) {
      subscribe(onTaskUpdated((event) => received.push(event)))
      subscribe(onTaskCompleted((event) => received.push(event)))
    }
    await flush()

    emit('taskUpdated', 'task-1')
    await flush()

    expect(commands.tasksGet).toHaveBeenCalledTimes(1)
    expect(received).toHaveLength(30)
  })

  it('tells change watchers of every event, even when the read-back fails or finds nothing', async () => {
    let invalidations = 0
    let projectInvalidations = 0
    const received: unknown[] = []
    subscribe(onTaskChange(['updated', 'deleted'], () => (invalidations += 1)))
    subscribe(onProjectChange(['updated', 'deleted'], () => (projectInvalidations += 1)))
    subscribe(onTaskUpdated((event) => received.push(event)))
    await flush()

    const failure = new Error('storage')
    commands.tasksGet.mockRejectedValueOnce(failure)
    emit('taskUpdated', 'task-1')
    await flush()
    commands.tasksGet.mockResolvedValueOnce(null)
    emit('taskUpdated', 'gone')
    await flush()

    emit('taskDeleted', 'task-1')
    emit('projectDeleted', 'p1')
    await flush()

    expect(invalidations).toBe(3)
    expect(projectInvalidations).toBe(1)
    expect(commands.tasksProjectGet).not.toHaveBeenCalled()
    expect(received).toEqual([])
    expect(tasksServiceLogger.warn).toHaveBeenCalledWith(
      'could not read back the record of an event',
      failure
    )
  })

  it('tells change watchers of a reorder once per reorder, without reading any task back', async () => {
    let invalidations = 0
    subscribe(onTaskChange(['reordered'], () => (invalidations += 1)))
    await flush()

    for (const handler of handlers.get('taskReordered') ?? []) {
      handler({ payload: { taskIds: ['task-1', 'task-2'] } })
    }
    await flush()

    expect(invalidations).toBe(1)
    expect(commands.tasksGet).not.toHaveBeenCalled()
  })

  it('drops a read-back that a delete or a newer event of the same record overtook', async () => {
    const received: unknown[] = []
    subscribe(onTaskUpdated((event) => received.push(event)))
    subscribe(onProjectUpdated((event) => received.push(event)))
    await flush()

    const beforeDelete = pendingRead()
    commands.tasksGet.mockReturnValueOnce(beforeDelete.read)
    emit('taskUpdated', 'task-1')
    emit('taskDeleted', 'task-1')
    beforeDelete.answer(view)
    await flush()

    const projectBeforeDelete = pendingRead()
    commands.tasksProjectGet.mockReturnValueOnce(projectBeforeDelete.read)
    emit('projectUpdated', 'p1')
    emit('projectDeleted', 'p1')
    projectBeforeDelete.answer({ id: 'p1', name: 'P', statuses: [] })
    await flush()
    expect(received).toEqual([])

    const older = pendingRead()
    const newer = pendingRead()
    commands.tasksGet.mockReturnValueOnce(older.read).mockReturnValueOnce(newer.read)
    emit('taskUpdated', 'task-1')
    emit('taskUpdated', 'task-1')
    newer.answer({ ...view, title: 'New' })
    await flush()
    older.answer({ ...view, title: 'Old' })
    await flush()
    expect(received).toEqual([{ id: 'task-1', task: { ...view, title: 'New' }, changes: {} }])
  })

  it('keeps an older read-back of another event from overwriting a newer one', async () => {
    const created: unknown[] = []
    const updated: unknown[] = []
    subscribe(onTaskCreated((event) => created.push(event)))
    subscribe(onTaskUpdated((event) => updated.push(event)))
    await flush()

    const older = pendingRead()
    const newer = pendingRead()
    commands.tasksGet.mockReturnValueOnce(older.read).mockReturnValueOnce(newer.read)
    emit('taskCreated', 'task-1')
    emit('taskUpdated', 'task-1')
    newer.answer({ ...view, title: 'New' })
    await flush()
    older.answer({ ...view, title: 'Old' })
    await flush()

    expect(updated).toEqual([{ id: 'task-1', task: { ...view, title: 'New' }, changes: {} }])
    expect(created).toEqual([])
  })

  it('keeps calling the other subscribers when one throws, and logs it', async () => {
    vi.mocked(tasksServiceLogger.error).mockClear()
    commands.tasksGet.mockResolvedValue(view)
    const failure = new Error('subscriber')
    const received: unknown[] = []
    let invalidations = 0
    subscribe(
      onTaskChange(['updated'], () => {
        throw failure
      })
    )
    subscribe(onTaskChange(['updated'], () => (invalidations += 1)))
    subscribe(
      onTaskUpdated(() => {
        throw failure
      })
    )
    subscribe(onTaskUpdated((event) => received.push(event)))
    await flush()

    emit('taskUpdated', 'task-1')
    await flush()

    expect(invalidations).toBe(1)
    expect(received).toEqual([{ id: 'task-1', task: view, changes: {} }])
    expect(tasksServiceLogger.error).toHaveBeenCalledWith(
      'a task or project event subscriber failed',
      failure
    )
    expect(tasksServiceLogger.error).toHaveBeenCalledTimes(2)
  })

  it('skips a task gone before its read-back, and a listener unsubscribed meanwhile', async () => {
    const received: unknown[] = []
    const unsubscribe = onTaskUpdated((event) => received.push(event))
    await flush()

    commands.tasksGet.mockResolvedValueOnce(null)
    emit('taskUpdated', 'gone')
    await flush()
    expect(received).toEqual([])

    const pending = pendingRead()
    commands.tasksGet.mockReturnValueOnce(pending.read)
    emit('taskUpdated', 'task-1')
    unsubscribe()
    pending.answer(view)
    await flush()
    expect(received).toEqual([])
  })
})
