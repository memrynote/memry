import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  doesTaskEventAffectCalendar,
  TASK_FOCUS_RECONCILE_INTERVAL_MS,
  taskKeys,
  useTaskWorkspaceData,
  useTaskWorkspaceMutations
} from './use-task-queries'
import { APP_QUERY_DEFAULT_OPTIONS } from '@/lib/query-client-options'
import { replaceOptimisticTaskInCache } from './task-cache-patch'
import { tasksService } from '@/services/tasks-service'

const mocks = vi.hoisted(() => ({
  log: {
    warn: vi.fn(),
    error: vi.fn()
  },
  listeners: {} as Record<string, (change?: string, id?: string) => void>,
  syncStatusListener: null as ((event: { status: string }) => void) | null,
  synced: null as {
    types: readonly string[] | 'all'
    callback: (items: Array<{ itemId: string; type: string; itemOperation: string }>) => void
    onListening?: () => void
  } | null,
  syncedSubscribeCount: 0,
  unsubscribe: vi.fn()
}))

vi.mock('@/services/sync-service', () => ({
  onSyncStatusChanged: vi.fn((callback) => {
    mocks.syncStatusListener = callback as (event: { status: string }) => void
    return mocks.unsubscribe
  }),
  onSyncedRecords: vi.fn((types, callback, onListening) => {
    mocks.syncedSubscribeCount += 1
    mocks.synced = { types, callback, onListening }
    return mocks.unsubscribe
  })
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => mocks.log
}))

vi.mock('@/services/tasks-service', () => {
  const change = (kind: string) =>
    vi.fn((changes: string[], callback: (change?: string, id?: string) => void) => {
      for (const name of changes) {
        mocks.listeners[`${kind}${name[0].toUpperCase()}${name.slice(1)}`] = callback
      }
      return mocks.unsubscribe
    })

  return {
    tasksService: {
      listProjects: vi.fn(),
      listStatuses: vi.fn(),
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      complete: vi.fn(),
      uncomplete: vi.fn(),
      archive: vi.fn(),
      unarchive: vi.fn(),
      delete: vi.fn(),
      createProject: vi.fn(),
      updateProject: vi.fn(),
      deleteProject: vi.fn()
    },
    onTaskChange: change('task'),
    onProjectChange: change('project')
  }
})

function createWrapper(
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

function makeTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    projectId: 'project-1',
    statusId: 'status-1',
    parentId: null,
    title: 'Task one',
    description: null,
    priority: 3,
    dueDate: '2026-05-10',
    dueTime: '09:30',
    repeatConfig: null,
    linkedNoteIds: ['note-1'],
    sourceNoteId: 'source-note',
    completedAt: null,
    archivedAt: null,
    createdAt: '2026-05-01T00:00:00.000Z',
    ...overrides
  }
}

describe('useTaskWorkspaceData', () => {
  // focusManager is module-global. Leaving it explicitly focused would follow
  // this file out and change refetch behaviour for whatever runs next.
  afterEach(() => {
    focusManager.setFocused(undefined)
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners = {}
    mocks.syncStatusListener = null
    mocks.syncedSubscribeCount = 0
    focusManager.setFocused(undefined)
    mocks.synced = null
    vi.mocked(tasksService.listProjects).mockResolvedValue({
      projects: [
        {
          id: 'project-1',
          name: 'Inbox',
          description: null,
          icon: null,
          color: '#6366f1',
          isInbox: true,
          archivedAt: null,
          createdAt: '2026-05-01T00:00:00.000Z',
          taskCount: 2
        }
      ]
    })
    vi.mocked(tasksService.listStatuses).mockResolvedValue([
      { id: 'todo', name: 'Todo', color: '#aaa', position: 0, isDefault: true, isDone: false },
      { id: 'doing', name: 'Doing', color: '#bbb', position: 1, isDefault: true, isDone: false },
      { id: 'done', name: 'Done', color: '#ccc', position: 2, isDefault: false, isDone: true }
    ] as never)
    vi.mocked(tasksService.list).mockResolvedValue({
      tasks: [
        makeTask({
          id: 'task-1',
          title: 'Parent',
          repeatConfig: {
            frequency: 'weekly',
            endType: 'date',
            interval: 2,
            daysOfWeek: [1, 3],
            endDate: '2026-06-01',
            completedCount: 1,
            createdAt: '2026-05-01T00:00:00.000Z'
          }
        }),
        makeTask({
          id: 'child-late',
          parentId: 'task-1',
          title: 'Child late',
          createdAt: '2026-05-03T00:00:00.000Z'
        }),
        makeTask({
          id: 'child-early',
          parentId: 'task-1',
          title: 'Child early',
          createdAt: '2026-05-02T00:00:00.000Z'
        })
      ]
    })
  })

  it('loads tasks/projects, maps DB shapes, attaches sorted subtasks, and registers invalidators', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const { result, unmount } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))

    expect(result.current.projects[0]).toMatchObject({
      id: 'project-1',
      name: 'Inbox',
      icon: 'folder',
      isDefault: true,
      taskCount: 2
    })
    expect(result.current.projects[0].statuses.map((status) => status.type)).toEqual([
      'todo',
      'in_progress',
      'done'
    ])
    expect(result.current.tasks[0]).toMatchObject({
      id: 'task-1',
      priority: 'high',
      linkedNoteIds: ['note-1'],
      subtaskIds: ['child-early', 'child-late']
    })
    expect(result.current.tasks[0].repeatConfig).toMatchObject({
      frequency: 'weekly',
      interval: 2,
      completedCount: 1
    })

    act(() => mocks.listeners.taskCreated())
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.tasks() })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: taskKeys.projects() })

    invalidate.mockClear()
    act(() => mocks.listeners.projectUpdated())
    expect(invalidate.mock.calls).toEqual([[{ queryKey: taskKeys.projects() }]])

    expect(mocks.synced?.types).toEqual(['task', 'project'])
    invalidate.mockClear()
    act(() =>
      mocks.synced?.callback([{ itemId: 'project-1', type: 'project', itemOperation: 'update' }])
    )
    expect(invalidate.mock.calls).toEqual([[{ queryKey: taskKeys.projects() }]])
    invalidate.mockClear()
    act(() =>
      mocks.synced?.callback([
        { itemId: 'task-1', type: 'task', itemOperation: 'create' },
        { itemId: 'task-2', type: 'task', itemOperation: 'delete' }
      ])
    )
    expect(invalidate.mock.calls).toEqual([[{ queryKey: taskKeys.tasks() }]])

    unmount()
    expect(mocks.unsubscribe).toHaveBeenCalled()
  })

  // Tauri's listener goes live only when main answers `listen`, and a page of synced records sent
  // before then reaches nobody. The subscriber cannot tell which records it missed, so the
  // workspace is read again once the listener is live.
  it('reads the workspace again once the synced-records listener is live', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    expect(mocks.synced?.onListening).toBeTypeOf('function')
    act(() => mocks.synced?.onListening?.())

    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.tasks() })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.projects() })
  })

  // A pull on the other machine emits one synced-records event per committed
  // page. If that event is dropped, nothing else refreshes this list: the
  // app-wide default is refetchOnWindowFocus: false and there is no interval,
  // so the user has to restart the app to see the other machine's tasks.
  // Settling out of `syncing` is the reconcile point that does not depend on
  // the window losing focus.
  it('reconciles the workspace when a sync settles', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    // Entering `syncing` is not a completion — reconciling here would refetch
    // against rows the pull has not written yet.
    act(() => mocks.syncStatusListener?.({ status: 'syncing' }))
    expect(invalidate).not.toHaveBeenCalled()

    act(() => mocks.syncStatusListener?.({ status: 'idle' }))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.tasks() })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.projects() })
  })

  it('does not reconcile on status events that never entered a sync', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    // Status churn without a sync (offline flapping, pause/resume) must not
    // refetch a 1000-row list on every event.
    act(() => mocks.syncStatusListener?.({ status: 'offline' }))
    act(() => mocks.syncStatusListener?.({ status: 'idle' }))
    act(() => mocks.syncStatusListener?.({ status: 'error' }))
    expect(invalidate).not.toHaveBeenCalled()
  })

  // The client here mirrors main.tsx's app-wide `refetchOnWindowFocus: false`.
  // Without the per-query override this list never refetches on focus, which is
  // how a second machine stayed stale until the app was restarted.
  it('refetches on window focus despite the app-wide refetchOnWindowFocus: false', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } }
    })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    const callsAfterLoad = vi.mocked(tasksService.list).mock.calls.length

    act(() => focusManager.setFocused(false))
    act(() => focusManager.setFocused(true))

    await waitFor(() =>
      expect(vi.mocked(tasksService.list).mock.calls.length).toBeGreaterThan(callsAfterLoad)
    )
  })

  it('avoids doubling cold-boot task and project reads when synced-records listener goes live mid-initial-fetch', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tasksDeferred = Promise.withResolvers<{
      tasks: ReturnType<typeof makeTask>[]
      hasMore: boolean
    }>()
    const projectsDeferred = Promise.withResolvers<{ projects: unknown[] }>()
    vi.mocked(tasksService.list).mockReturnValueOnce(tasksDeferred.promise as never)
    vi.mocked(tasksService.listProjects).mockReturnValueOnce(projectsDeferred.promise as never)

    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    // Listener goes live while cold-boot queries are still in flight (no data settled yet).
    expect(tasksService.list).toHaveBeenCalledTimes(1)
    expect(tasksService.listProjects).toHaveBeenCalledTimes(1)
    act(() => mocks.synced?.onListening?.())

    await act(async () => {
      tasksDeferred.resolve({ tasks: [makeTask()], hasMore: false })
      projectsDeferred.resolve({ projects: [] })
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(1))
    // Neither query restarted or ran a second full scan.
    expect(tasksService.list).toHaveBeenCalledTimes(1)
    expect(tasksService.listProjects).toHaveBeenCalledTimes(1)
  })

  it('throttles window-focus refetches on production staleTime to prevent Alt-Tab IPC storms', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        ...APP_QUERY_DEFAULT_OPTIONS,
        queries: { ...APP_QUERY_DEFAULT_OPTIONS.queries, retry: false }
      }
    })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    const listCallsAfterLoad = vi.mocked(tasksService.list).mock.calls.length
    const statusCallsAfterLoad = vi.mocked(tasksService.listStatuses).mock.calls.length

    // Immediate Alt-Tab within TASK_FOCUS_RECONCILE_INTERVAL_MS triggers zero refetches.
    act(() => focusManager.setFocused(false))
    act(() => focusManager.setFocused(true))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(tasksService.list).toHaveBeenCalledTimes(listCallsAfterLoad)
    expect(tasksService.listStatuses).toHaveBeenCalledTimes(statusCallsAfterLoad)

    // After TASK_FOCUS_RECONCILE_INTERVAL_MS elapses, window focus performs the safety-net reconcile.
    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + TASK_FOCUS_RECONCILE_INTERVAL_MS + 1000)
    try {
      act(() => focusManager.setFocused(false))
      act(() => focusManager.setFocused(true))
      await waitFor(() =>
        expect(vi.mocked(tasksService.list).mock.calls.length).toBeGreaterThan(listCallsAfterLoad)
      )
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('reads the task list again after a reorder', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    act(() => mocks.listeners.taskReordered())

    expect(invalidate.mock.calls).toEqual([[{ queryKey: taskKeys.tasks() }]])
  })

  it('refreshes project statuses when a status mutation emits projectUpdated', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.projects[0]?.statuses).toHaveLength(3))

    vi.mocked(tasksService.listStatuses).mockResolvedValueOnce([
      { id: 'todo', name: 'Todo', color: '#aaa', position: 0, isDefault: true, isDone: false },
      { id: 'doing', name: 'Doing', color: '#bbb', position: 1, isDefault: true, isDone: false },
      {
        id: 'review',
        name: 'Review',
        color: '#f59e0b',
        position: 2,
        isDefault: false,
        isDone: false
      },
      { id: 'done', name: 'Done', color: '#ccc', position: 3, isDefault: false, isDone: true }
    ] as never)

    act(() => mocks.listeners.projectUpdated('updated', 'project-1'))

    await waitFor(() =>
      expect(result.current.projects[0]?.statuses.map((status) => status.name)).toEqual([
        'Todo',
        'Doing',
        'Review',
        'Done'
      ])
    )
  })

  it('fails the projects query when a project statuses read fails, and recovers on refetch', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    vi.mocked(tasksService.listStatuses).mockRejectedValueOnce(new Error('read pool exhausted'))
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error))
    expect(queryClient.getQueryState(taskKeys.projects())?.status).toBe('error')
    expect(result.current.projects).toEqual([])
    expect(mocks.log.warn).toHaveBeenCalledWith(
      'Failed to load statuses for project project-1:',
      expect.any(Error)
    )

    act(() => result.current.refetch())

    await waitFor(() => expect(result.current.projects[0]?.statuses).toHaveLength(3))
    expect(result.current.error).toBeNull()
  })

  it('does not load or subscribe when disabled', () => {
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: false }), {
      wrapper: createWrapper()
    })

    expect(result.current.tasks).toEqual([])
    expect(result.current.projects).toEqual([])
    expect(tasksService.list).not.toHaveBeenCalled()
    expect(Object.keys(mocks.listeners)).toEqual([])
  })

  it('deduplicates subscriptions per QueryClient and isolates separate vaults', async () => {
    const vaultAClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const vaultBClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const first = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(vaultAClient)
    })
    await waitFor(() => expect(first.result.current.tasks).toHaveLength(3))
    expect(mocks.syncedSubscribeCount).toBe(1)

    const second = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(vaultAClient)
    })
    expect(mocks.syncedSubscribeCount).toBe(1)

    const vaultB = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(vaultBClient)
    })
    await waitFor(() => expect(vaultB.result.current.tasks).toHaveLength(3))
    expect(mocks.syncedSubscribeCount).toBe(2)

    second.unmount()
    expect(mocks.unsubscribe).not.toHaveBeenCalled()

    first.unmount()
    expect(mocks.unsubscribe).toHaveBeenCalled()
    vaultB.unmount()
  })

  it('patches a single external task event with tasksService.get without refetching tasks_list or projects', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    vi.mocked(tasksService.list).mockClear()
    vi.mocked(tasksService.listProjects).mockClear()
    vi.mocked(tasksService.listStatuses).mockClear()
    vi.mocked(tasksService.get).mockResolvedValueOnce(
      makeTask({
        id: 'task-1',
        title: 'Externally completed',
        statusId: 'done',
        completedAt: '2026-05-12T10:00:00.000Z'
      })
    )

    act(() => mocks.listeners.taskCompleted('completed', 'task-1'))

    await waitFor(() =>
      expect(
        result.current.tasks.find((candidate) => candidate.id === 'task-1')?.completedAt
      ).toBeInstanceOf(Date)
    )
    expect(tasksService.get).toHaveBeenCalledTimes(1)
    expect(tasksService.get).toHaveBeenCalledWith('task-1')
    expect(tasksService.list).not.toHaveBeenCalled()
    expect(tasksService.listProjects).not.toHaveBeenCalled()
    expect(tasksService.listStatuses).not.toHaveBeenCalled()
  })

  it('patches single-task mutations in-place, suppresses echoing events, and inserts repeating successors', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = createWrapper(queryClient)
    const { result } = renderHook(
      () => ({
        data: useTaskWorkspaceData({ enabled: true }),
        mutations: useTaskWorkspaceMutations()
      }),
      { wrapper }
    )

    await waitFor(() => expect(result.current.data.tasks).toHaveLength(3))
    vi.mocked(tasksService.list).mockClear()
    vi.mocked(tasksService.listProjects).mockClear()
    vi.mocked(tasksService.listStatuses).mockClear()
    vi.mocked(tasksService.get).mockClear()

    const completedDbTask = makeTask({
      id: 'task-1',
      title: 'Parent',
      statusId: 'done',
      completedAt: '2026-05-10T12:00:00.000Z'
    })
    const nextOccurrenceDbTask = makeTask({
      id: 'task-1-next',
      title: 'Parent',
      statusId: 'todo',
      dueDate: '2026-05-17',
      completedAt: null
    })
    vi.mocked(tasksService.complete).mockResolvedValueOnce({
      success: true,
      task: completedDbTask,
      nextOccurrence: { id: 'task-1-next', dueDate: '2026-05-17' },
      nextOccurrenceTask: nextOccurrenceDbTask
    })

    await act(async () => {
      await result.current.mutations.updateTask('task-1', {
        statusId: 'done',
        completedAt: new Date('2026-05-10T12:00:00.000Z')
      })
    })

    // Status already matched `complete`'s returned task, so no redundant `update` IPC was fired.
    expect(tasksService.complete).toHaveBeenCalledTimes(1)
    expect(tasksService.update).not.toHaveBeenCalled()

    // Echoing Tauri events for the completed task and spawned successor are suppressed.
    act(() => {
      mocks.listeners.taskCompleted('completed', 'task-1')
      mocks.listeners.taskCreated('created', 'task-1-next')
    })

    await waitFor(() =>
      expect(result.current.data.tasks.some((t) => t.id === 'task-1-next')).toBe(true)
    )
    expect(result.current.data.tasks.find((t) => t.id === 'task-1')?.completedAt).toBeInstanceOf(
      Date
    )
    expect(tasksService.get).not.toHaveBeenCalled()
    expect(tasksService.list).not.toHaveBeenCalled()
    expect(tasksService.listProjects).not.toHaveBeenCalled()
    expect(tasksService.listStatuses).not.toHaveBeenCalled()
  })

  it('handles Tauri events emitted BEFORE the IPC promise resolves without eating later writes or masking dueDate edits', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const undatedDb = makeTask({
      id: 'undated-1',
      title: 'Undated',
      dueDate: null,
      dueTime: null,
      startDate: null
    })
    vi.mocked(tasksService.list).mockResolvedValueOnce({
      tasks: [undatedDb],
      total: 1,
      hasMore: false
    })

    const wrapper = createWrapper(queryClient)
    const { result } = renderHook(
      () => ({
        data: useTaskWorkspaceData({ enabled: true }),
        mutations: useTaskWorkspaceMutations()
      }),
      { wrapper }
    )

    await waitFor(() => expect(result.current.data.tasks).toHaveLength(1))
    vi.mocked(tasksService.get).mockClear()

    // 1) Title edit on undated task: Tauri broadcasts `taskUpdated` BEFORE `tasksService.update` resolves.
    const titleDeferred = Promise.withResolvers<{ success: boolean; task: typeof undatedDb }>()
    vi.mocked(tasksService.update).mockReturnValueOnce(titleDeferred.promise as never)

    let titleCalendarImpact: boolean | undefined
    const titlePromise = act(async () => {
      const p = result.current.mutations.updateTask('undated-1', { title: 'Renamed' })
      // Simulate Rust `announce` firing while the IPC promise is still pending:
      titleCalendarImpact = doesTaskEventAffectCalendar(queryClient, 'updated', 'undated-1')
      mocks.listeners.taskUpdated('updated', 'undated-1')
      titleDeferred.resolve({ success: true, task: { ...undatedDb, title: 'Renamed' } })
      await p
    })
    await titlePromise
    expect(titleCalendarImpact).toBe(false)
    expect(tasksService.get).not.toHaveBeenCalled()

    // 2) Immediately add a dueDate: must NOT be masked by the earlier title edit's `false` impact!
    const dueDeferred = Promise.withResolvers<{ success: boolean; task: typeof undatedDb }>()
    vi.mocked(tasksService.update).mockReturnValueOnce(dueDeferred.promise as never)
    let dueCalendarImpact: boolean | undefined
    await act(async () => {
      const p = result.current.mutations.updateTask('undated-1', {
        dueDate: new Date('2026-06-15T00:00:00.000Z')
      })
      dueCalendarImpact = doesTaskEventAffectCalendar(queryClient, 'updated', 'undated-1')
      mocks.listeners.taskUpdated('updated', 'undated-1')
      dueDeferred.resolve({
        success: true,
        task: { ...undatedDb, title: 'Renamed', dueDate: '2026-06-15' }
      })
      await p
    })
    expect(dueCalendarImpact).toBe(true)

    // 3) Immediate external write (e.g. MCP/CLI) must NOT be swallowed by a sticky suppression token.
    await Promise.resolve()
    vi.mocked(tasksService.get).mockResolvedValueOnce({
      ...undatedDb,
      title: 'External edit',
      dueDate: '2026-06-15'
    })
    act(() => mocks.listeners.taskUpdated('updated', 'undated-1'))

    await waitFor(() => expect(result.current.data.tasks[0]?.title).toBe('External edit'))
    expect(tasksService.get).toHaveBeenCalledTimes(1)
  })

  it('deduplicates parent subtaskIds when TaskCreatedEvent arrives before tasksService.create resolves', () => {
    const parent = {
      id: 'parent-1',
      title: 'Parent',
      description: '',
      projectId: 'project-1',
      statusId: 'todo',
      priority: 'none' as const,
      dueDate: null,
      dueTime: null,
      isRepeating: false,
      repeatConfig: null,
      repeatFrom: null,
      linkedNoteIds: [],
      sourceNoteId: null,
      tags: [],
      parentId: null,
      subtaskIds: ['opt-1', 'real-1'],
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
      completedAt: null,
      archivedAt: null
    }
    const optimisticChild = { ...parent, id: 'opt-1', parentId: 'parent-1', subtaskIds: [] }
    const persistedChild = { ...parent, id: 'real-1', parentId: 'parent-1', subtaskIds: [] }

    const next = replaceOptimisticTaskInCache(
      [parent, optimisticChild, persistedChild],
      'opt-1',
      persistedChild
    )
    expect(next.find((t) => t.id === 'parent-1')?.subtaskIds).toEqual(['real-1'])
    expect(next.filter((t) => t.id === 'real-1')).toHaveLength(1)
  })

  it('invalidates tasks when an external event moves a parent with subtasks to another project', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceData({ enabled: true }), {
      wrapper: createWrapper(queryClient)
    })
    await waitFor(() => expect(result.current.tasks).toHaveLength(3))

    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    vi.mocked(tasksService.get).mockResolvedValueOnce(
      makeTask({ id: 'task-1', projectId: 'project-2', title: 'Parent' })
    )

    act(() => mocks.listeners.taskUpdated('updated', 'task-1'))

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: taskKeys.tasks() }))
  })

  it('bumps task invalidations when a mutation lands during an in-flight paginated listEveryTask', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const page2 = Promise.withResolvers<{
      tasks: ReturnType<typeof makeTask>[]
      hasMore: boolean
    }>()

    vi.mocked(tasksService.list)
      .mockResolvedValueOnce({
        tasks: [makeTask({ id: 'task-1', title: 'Stale page 1' })],
        hasMore: true
      })
      .mockReturnValueOnce(page2.promise as never)
      .mockResolvedValueOnce({
        tasks: [makeTask({ id: 'task-1', title: 'Fresh after mutation' })],
        hasMore: false
      })
    vi.mocked(tasksService.update).mockResolvedValueOnce({
      success: true,
      task: makeTask({ id: 'task-1', title: 'Fresh after mutation' })
    })

    const wrapper = createWrapper(queryClient)
    const { result } = renderHook(
      () => ({
        data: useTaskWorkspaceData({ enabled: true }),
        mutations: useTaskWorkspaceMutations()
      }),
      { wrapper }
    )

    // Wait until page 1 finished and page 2 is in flight
    await waitFor(() => expect(tasksService.list).toHaveBeenCalledTimes(2))

    // Mutate while page 2 is still pending -> bumps invalidation counter
    await act(async () => {
      await result.current.mutations.updateTask('task-1', { title: 'Fresh after mutation' })
    })

    // Resolve stale page 2 -> listEveryTask detects the bumped counter and re-reads cleanly
    await act(async () => {
      page2.resolve({ tasks: [], hasMore: false })
    })

    await waitFor(() => expect(result.current.data.tasks[0]?.title).toBe('Fresh after mutation'))
    expect(tasksService.list).toHaveBeenCalledTimes(3)
  })
})

describe('useTaskWorkspaceMutations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(tasksService.create).mockResolvedValue({ success: true })
    vi.mocked(tasksService.update).mockResolvedValue({ success: true })
    vi.mocked(tasksService.complete).mockResolvedValue({ success: true })
    vi.mocked(tasksService.uncomplete).mockResolvedValue({ success: true })
    vi.mocked(tasksService.archive).mockResolvedValue({ success: true })
    vi.mocked(tasksService.unarchive).mockResolvedValue({ success: true })
    vi.mocked(tasksService.delete).mockResolvedValue({ success: true })
    vi.mocked(tasksService.createProject).mockResolvedValue({ success: true })
    vi.mocked(tasksService.updateProject).mockResolvedValue({ success: true })
    vi.mocked(tasksService.deleteProject).mockResolvedValue({ success: true })
  })

  it('optimistically mutates tasks and forwards service payloads', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(taskKeys.tasks(), [])
    const { result } = renderHook(() => useTaskWorkspaceMutations(), {
      wrapper: createWrapper(queryClient)
    })

    const task = {
      id: 'local-task',
      title: 'Local task',
      description: '',
      projectId: 'project-1',
      statusId: 'status-1',
      priority: 'urgent' as const,
      dueDate: new Date('2026-05-10T00:00:00.000Z'),
      dueTime: '10:00',
      durationMinutes: 90,
      isRepeating: true,
      repeatConfig: {
        frequency: 'daily' as const,
        interval: 1,
        endType: 'count' as const,
        endCount: 3,
        completedCount: 0,
        createdAt: new Date('2026-05-01T00:00:00.000Z')
      },
      linkedNoteIds: ['note-1'],
      sourceNoteId: null,
      fields: { 'Waiting on': ['memry://note/n1'] },
      parentId: null,
      subtaskIds: [],
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
      completedAt: null,
      archivedAt: null
    }

    await act(async () => {
      await result.current.addTask(task)
    })

    expect(queryClient.getQueryData(taskKeys.tasks())).toEqual([task])
    expect(tasksService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Local task',
        description: null,
        priority: 4,
        dueDate: '2026-05-10',
        dueTime: '10:00',
        durationMinutes: 90,
        linkedNoteIds: ['note-1'],
        fields: { 'Waiting on': ['memry://note/n1'] },
        repeatConfig: expect.objectContaining({
          frequency: 'daily',
          createdAt: '2026-05-01T00:00:00.000Z'
        })
      })
    )

    await act(async () => {
      await result.current.updateTask('local-task', {
        completedAt: new Date('2026-05-11T00:00:00.000Z'),
        title: 'Completed title'
      })
    })
    expect(tasksService.complete).toHaveBeenCalledWith({
      id: 'local-task',
      completedAt: '2026-05-11T00:00:00.000Z'
    })
    expect(tasksService.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'local-task', title: 'Completed title' })
    )

    await act(async () => {
      await result.current.updateTask('local-task', {
        archivedAt: new Date('2026-05-12T00:00:00.000Z')
      })
    })
    expect(tasksService.archive).toHaveBeenCalledWith('local-task')

    await act(async () => {
      await result.current.updateTask('local-task', {
        priority: 'low',
        dueDate: null,
        repeatConfig: null,
        linkedNoteIds: []
      })
    })
    expect(tasksService.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'local-task',
        priority: 1,
        dueDate: null,
        repeatConfig: null,
        linkedNoteIds: []
      })
    )

    await act(async () => {
      await result.current.deleteTask('local-task')
    })
    expect(tasksService.delete).toHaveBeenCalledWith('local-task')
    expect(queryClient.getQueryData(taskKeys.tasks())).toEqual([])
  })

  it('optimistically mutates projects and forwards service payloads', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(taskKeys.projects(), [])
    const { result } = renderHook(() => useTaskWorkspaceMutations(), {
      wrapper: createWrapper(queryClient)
    })

    const project = {
      id: 'project-1',
      name: 'Project',
      description: '',
      icon: 'folder',
      color: '#6366f1',
      isDefault: false,
      isArchived: false,
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
      taskCount: 0,
      statuses: [
        { id: 'todo', name: 'Todo', color: '#aaa', type: 'todo' as const, order: 0 },
        { id: 'done', name: 'Done', color: '#bbb', type: 'done' as const, order: 1 }
      ]
    }

    await act(async () => {
      await result.current.addProject(project)
    })
    expect(queryClient.getQueryData(taskKeys.projects())).toEqual([project])
    expect(tasksService.createProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Project',
        description: null,
        statuses: [
          { name: 'Todo', color: '#aaa', type: 'todo', order: 0 },
          { name: 'Done', color: '#bbb', type: 'done', order: 1 }
        ]
      })
    )

    await act(async () => {
      await result.current.updateProject('project-1', {
        name: 'Renamed',
        statuses: [{ id: 'todo', name: 'Next', color: '#ccc', type: 'in_progress', order: 0 }]
      })
    })
    expect(tasksService.updateProject).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'project-1',
        name: 'Renamed',
        statuses: [{ id: 'todo', name: 'Next', color: '#ccc', type: 'in_progress', order: 0 }]
      })
    )

    await act(async () => {
      await result.current.deleteProject('project-1')
    })
    expect(tasksService.deleteProject).toHaveBeenCalledWith('project-1')
    expect(queryClient.getQueryData(taskKeys.projects())).toEqual([])
  })

  it('logs service failures after optimistic task and project updates', async () => {
    vi.mocked(tasksService.create).mockRejectedValueOnce(new Error('task failed'))
    vi.mocked(tasksService.createProject).mockRejectedValueOnce(new Error('project failed'))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useTaskWorkspaceMutations(), {
      wrapper: createWrapper(queryClient)
    })

    await act(async () => {
      await result.current.addTask({
        id: 'bad-task',
        title: 'Bad',
        description: '',
        projectId: 'project-1',
        statusId: '',
        priority: 'none',
        dueDate: null,
        dueTime: null,
        isRepeating: false,
        repeatConfig: null,
        linkedNoteIds: [],
        sourceNoteId: null,
        parentId: null,
        subtaskIds: [],
        createdAt: new Date('2026-05-01T00:00:00.000Z'),
        completedAt: null,
        archivedAt: null
      })
      // Project mutations rethrow so callers can skip their success toast.
      await expect(
        result.current.addProject({
          id: 'bad-project',
          name: 'Bad',
          description: '',
          icon: 'folder',
          color: '#6366f1',
          isDefault: false,
          isArchived: false,
          createdAt: new Date('2026-05-01T00:00:00.000Z'),
          taskCount: 0,
          statuses: []
        })
      ).rejects.toThrow('project failed')
    })

    expect(mocks.log.error).toHaveBeenCalledWith('Failed to create task:', expect.any(Error))
    expect(mocks.log.error).toHaveBeenCalledWith('Failed to create project:', expect.any(Error))
  })

  // Regression: editing a task's description (or any field that does not carry a
  // dueDate) must NOT clear the due date. The renderer payload builder used to
  // emit `dueDate: null` whenever the update lacked a dueDate, silently wiping it.
  describe('updateTask preserves dueDate on partial updates', () => {
    function lastUpdatePayload() {
      const calls = vi.mocked(tasksService.update).mock.calls
      return calls[calls.length - 1][0] as Record<string, unknown>
    }

    function renderMutations() {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      queryClient.setQueryData(taskKeys.tasks(), [])
      return renderHook(() => useTaskWorkspaceMutations(), {
        wrapper: createWrapper(queryClient)
      })
    }

    it('persists and clears start dates without changing the due date', async () => {
      const { result } = renderMutations()
      await act(async () => {
        await result.current.updateTask('task-1', { startDate: new Date(2026, 8, 7) })
      })
      expect(lastUpdatePayload().startDate).toBe('2026-09-07')
      expect(lastUpdatePayload().dueDate).toBeUndefined()
      await act(async () => {
        await result.current.updateTask('task-1', { startDate: null })
      })
      expect(lastUpdatePayload().startDate).toBeNull()
      await act(async () => {
        await result.current.updateTask('task-1', { description: 'unchanged dates' })
      })
      expect(lastUpdatePayload().startDate).toBeUndefined()
    })

    it('omits dueDate (does not null it) when updating only the description', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', { description: 'a new description' })
      })

      const payload = lastUpdatePayload()
      expect(payload).toMatchObject({ id: 'task-1', description: 'a new description' })
      // undefined = Drizzle skips the column = existing due date preserved.
      expect(payload.dueDate).toBeUndefined()
    })

    it('still clears dueDate when the update explicitly sets it to null', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', { dueDate: null })
      })

      expect(lastUpdatePayload().dueDate).toBeNull()
    })

    it('formats and sends dueDate when the update provides a date', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', {
          dueDate: new Date('2026-05-10T12:00:00.000Z')
        })
      })

      expect(lastUpdatePayload().dueDate).toBe('2026-05-10')
    })

    it('preserves dueDate when completing a task with other field edits', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', {
          completedAt: new Date('2026-05-11T00:00:00.000Z'),
          description: 'done note'
        })
      })

      // The "other updates" branch must also omit dueDate.
      expect(lastUpdatePayload().dueDate).toBeUndefined()
    })

    it('preserves dueDate when archiving a task with other field edits', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', {
          archivedAt: new Date('2026-05-12T00:00:00.000Z'),
          description: 'archive note'
        })
      })

      expect(lastUpdatePayload().dueDate).toBeUndefined()
    })
  })

  // Regression: dragging a timed task onto an all-day calendar cell calls
  // updateTask(id, { dueDate, dueTime: null }) to clear the time. The payload
  // builder used to map `dueTime: updates.dueTime ?? undefined`, so
  // `null ?? undefined` produced `undefined` and the service silently
  // dropped the field, leaving the old due_time in place.
  describe('updateTask preserves dueTime on partial updates', () => {
    function lastUpdatePayload() {
      const calls = vi.mocked(tasksService.update).mock.calls
      return calls[calls.length - 1][0] as Record<string, unknown>
    }

    function renderMutations() {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      queryClient.setQueryData(taskKeys.tasks(), [])
      return renderHook(() => useTaskWorkspaceMutations(), {
        wrapper: createWrapper(queryClient)
      })
    }

    it('clears dueTime (sends null, not undefined) when dropped on an all-day cell', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', {
          dueDate: new Date('2026-05-10T00:00:00.000Z'),
          dueTime: null
        })
      })

      const payload = lastUpdatePayload()
      expect(payload.dueTime).toBeNull()
      expect(payload.dueDate).toBe('2026-05-10')
    })

    it('omits dueTime (does not clear it) when updating only the description', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', { description: 'a new description' })
      })

      // undefined = Drizzle skips the column = existing due time preserved.
      expect(lastUpdatePayload().dueTime).toBeUndefined()
    })
  })

  // Regression coverage for the tags payload-builder branches: updateTask must
  // forward tag edits, but an update that doesn't touch tags must leave them
  // undefined (not []), or every unrelated task edit would silently wipe tags.
  describe('updateTask forwards tags without clobbering untouched tags', () => {
    function lastUpdatePayload() {
      const calls = vi.mocked(tasksService.update).mock.calls
      return calls[calls.length - 1][0] as Record<string, unknown>
    }

    function renderMutations() {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      queryClient.setQueryData(taskKeys.tasks(), [])
      return renderHook(() => useTaskWorkspaceMutations(), {
        wrapper: createWrapper(queryClient)
      })
    }

    it('forwards the tags array when the update includes tags', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', { tags: ['work', 'urgent'] })
      })

      expect(lastUpdatePayload().tags).toEqual(['work', 'urgent'])
    })

    it('omits tags (does not clobber to []) when updating a field that does not touch tags', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', { description: 'a new description' })
      })

      expect(lastUpdatePayload().tags).toBeUndefined()
    })

    it('preserves tags when completing a task with other field edits', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', {
          completedAt: new Date('2026-05-11T00:00:00.000Z'),
          description: 'done note'
        })
      })

      expect(lastUpdatePayload().tags).toBeUndefined()
    })

    it('preserves tags when archiving a task with other field edits', async () => {
      const { result } = renderMutations()

      await act(async () => {
        await result.current.updateTask('task-1', {
          archivedAt: new Date('2026-05-12T00:00:00.000Z'),
          description: 'archive note'
        })
      })

      expect(lastUpdatePayload().tags).toBeUndefined()
    })
  })
})
