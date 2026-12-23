import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTaskWorkspaceData } from './use-task-queries'
import { tasksService } from '@/services/tasks-service'

const mocks = vi.hoisted(() => ({ listeners: {} as Record<string, () => void> }))

vi.mock('@/services/sync-service', () => ({
  onSyncStatusChanged: vi.fn(() => () => {}),
  onSyncedRecords: vi.fn(() => () => {})
}))

vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn(), error: vi.fn() }) }))

vi.mock('@/services/tasks-service', () => ({
  tasksService: { listProjects: vi.fn(), listStatuses: vi.fn(), list: vi.fn() },
  onTaskChange: vi.fn((changes: string[], callback: () => void) => {
    for (const name of changes) mocks.listeners[name] = callback
    return () => {}
  }),
  onProjectChange: vi.fn(() => () => {})
}))

function renderTasks() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => useTaskWorkspaceData({ enabled: true }), { wrapper })
}

function makeTask(id: string, projectId = 'project-1') {
  return {
    id,
    projectId,
    statusId: 'status-1',
    parentId: null,
    title: id,
    description: null,
    priority: 0,
    dueDate: null,
    dueTime: null,
    repeatConfig: null,
    linkedNoteIds: [],
    sourceNoteId: null,
    completedAt: null,
    archivedAt: null,
    createdAt: '2026-05-01T00:00:00.000Z'
  }
}

/** A `tasks_list` page over `all`, computing `hasMore` the way the core does (`list.rs:196`). */
function pageOf(all: ReturnType<typeof makeTask>[], offset = 0, limit = 100) {
  const tasks = all.slice(offset, offset + limit)
  return { tasks, total: all.length, hasMore: offset + tasks.length < all.length } as never
}

const offsets = (): Array<number | undefined> =>
  vi.mocked(tasksService.list).mock.calls.map(([options]) => options?.offset)

describe('useTaskWorkspaceData paged task list', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners = {}
    vi.mocked(tasksService.listProjects).mockResolvedValue({ projects: [] })
  })

  it('reads every page past the 1000-task page cap, so a project spanning pages keeps its count', async () => {
    // 5,000 tasks in position order; every 7th sits in project-2, so that project spans all pages.
    const all = Array.from({ length: 5000 }, (_, index) =>
      makeTask(
        `bulk-${String(index).padStart(4, '0')}`,
        index % 7 === 0 ? 'project-2' : 'project-1'
      )
    )
    vi.mocked(tasksService.list).mockImplementation(async (options) =>
      pageOf(all, options?.offset, options?.limit)
    )

    const { result } = renderTasks()

    await waitFor(() => expect(result.current.tasks).toHaveLength(5000))
    expect(result.current.tasks.map((task) => task.id)).toEqual(all.map((task) => task.id))
    expect(result.current.tasks.filter((task) => task.projectId === 'project-2')).toHaveLength(
      all.filter((task) => task.projectId === 'project-2').length
    )
    expect(offsets()).toEqual([0, 1000, 2000, 3000, 4000])
    expect(
      vi.mocked(tasksService.list).mock.calls.every(([options]) => options?.limit === 1000)
    ).toBe(true)
  })

  it('skips a task a write between two pages pushed into the next page again', async () => {
    const first = [makeTask('a'), makeTask('b')]
    // A task created at position 0 between the reads shifts `b` onto page 2.
    const second = [makeTask('b'), makeTask('c')]
    vi.mocked(tasksService.list).mockImplementation(async (options) =>
      (options?.offset ?? 0) === 0
        ? ({ tasks: first, total: 4, hasMore: true } as never)
        : ({ tasks: second, total: 4, hasMore: false } as never)
    )

    const { result } = renderTasks()

    await waitFor(() => expect(result.current.tasks).toHaveLength(3))
    expect(result.current.tasks.map((task) => task.id)).toEqual(['a', 'b', 'c'])
  })

  it('ends the read on an empty page even when hasMore is still true', async () => {
    // Deletes between two reads can leave the next offset past the end while `hasMore` was true.
    vi.mocked(tasksService.list).mockImplementation(async (options) =>
      (options?.offset ?? 0) === 0
        ? ({ tasks: [makeTask('a')], total: 1001, hasMore: true } as never)
        : { tasks: [], total: 1001, hasMore: true }
    )

    const { result } = renderTasks()

    await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['a']))
    expect(offsets()).toEqual([0, 1000])
  })

  it('stops paging a refetch that a newer task event cancelled', async () => {
    const all = Array.from({ length: 5000 }, (_, index) => makeTask(`t-${index}`))
    let held: { release: () => void } | null = null
    let holdPage2 = false
    vi.mocked(tasksService.list).mockImplementation(async (options) => {
      if (holdPage2 && options?.offset === 1000) {
        holdPage2 = false
        await new Promise<void>((resolve) => {
          held = { release: resolve }
        })
      }
      return pageOf(all, options?.offset, options?.limit)
    })

    const { result } = renderTasks()
    await waitFor(() => expect(result.current.tasks).toHaveLength(5000))
    vi.mocked(tasksService.list).mockClear()

    // Refetch A stalls on page 2; a second event cancels it and starts refetch B.
    holdPage2 = true
    act(() => mocks.listeners.created())
    await waitFor(() => expect(held).not.toBeNull())
    act(() => mocks.listeners.updated())
    await waitFor(() => expect(offsets().filter((offset) => offset === 4000)).toHaveLength(1))

    await act(async () => held?.release())
    await waitFor(() => expect(result.current.tasks).toHaveLength(5000))

    // A read pages 0 and 1000 and stops; B reads all five pages.
    expect(offsets()).toEqual([0, 1000, 0, 1000, 2000, 3000, 4000])
  })

  it('reads the list again when a task event lands during the first load', async () => {
    let tasksInDb = [makeTask('a')]
    let held: { release: () => void } | null = null
    vi.mocked(tasksService.list).mockImplementation(async (options) => {
      const page = pageOf(tasksInDb, options?.offset, options?.limit)
      if (!held) await new Promise<void>((resolve) => (held = { release: resolve }))
      return page
    })

    const { result } = renderTasks()
    await waitFor(() => expect(held).not.toBeNull())

    // A write lands while the first page is in flight; its invalidation joins the running load.
    tasksInDb = [makeTask('a'), makeTask('b')]
    act(() => mocks.listeners.created())
    await act(async () => held?.release())

    await waitFor(() => expect(result.current.tasks.map((task) => task.id)).toEqual(['a', 'b']))
    expect(offsets()).toEqual([0, 0])
  })
})
