import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultTask, type Task } from '@/data/task-model'
import { useUndoableTaskActions } from '@/hooks/use-undoable-task-actions'
import { deleteTaskKeepingSubtasks, tasksService } from '@/services/tasks-service'
import { taskKeys, useTaskWorkspaceMutations } from './use-task-queries'

// The IPC boundary: `tasksService.delete` is `tasks_delete` without `subtasks` (the whole
// subtree), `deleteTaskKeepingSubtasks` is `tasks_delete` with `promote`.
vi.mock('@/services/tasks-service', () => ({
  tasksService: { delete: vi.fn(), update: vi.fn(), create: vi.fn() },
  deleteTaskKeepingSubtasks: vi.fn()
}))
vi.mock('@/services/sync-service', () => ({ onSyncedRecords: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(() => 'toast-1'), error: vi.fn(), dismiss: vi.fn() }
}))

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
  ...createDefaultTask('project-1', 'status-1', id),
  id,
  ...overrides
})

const branch = (): Task[] => [
  task('parent', { subtaskIds: ['child-a', 'child-b'] }),
  task('child-a', { parentId: 'parent' }),
  task('child-b', { parentId: 'parent' })
]

/** The undo hook over the real workspace mutations, its tasks read from the query cache. */
function renderWorkspace(tasks: Task[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(taskKeys.tasks(), tasks)
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(
    () => {
      const mutations = useTaskWorkspaceMutations()
      const { data = [] } = useQuery<Task[]>({
        queryKey: taskKeys.tasks(),
        queryFn: () => [],
        enabled: false
      })
      const undoable = useUndoableTaskActions({
        tasks: data,
        projects: [],
        addTask: mutations.addTask,
        updateTask: (...args) => void mutations.updateTask(...args),
        deleteTask: mutations.deleteTask,
        registerUndo: () => 'undo-1',
        removeUndoEntry: vi.fn()
      })
      return { mutations, undoable, listed: data.map(({ id }) => id) }
    },
    { wrapper }
  )
  const cached = () => queryClient.getQueryData<Task[]>(taskKeys.tasks()) ?? []
  return { result, cached }
}

describe('keep-subtasks delete', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(tasksService.delete).mockResolvedValue({ success: true })
  })

  // REVIEW-6748: a second delete of the parent while "Keep subtasks" is in flight sent a plain
  // `tasks_delete`, which takes the whole subtree, and could land first.
  it('sends no subtree delete of the parent while its keep-subtasks delete is in flight', async () => {
    let answer: (result: { success: boolean }) => void = () => {}
    vi.mocked(deleteTaskKeepingSubtasks).mockImplementation(
      () => new Promise((done) => (answer = done))
    )
    const { result, cached } = renderWorkspace(branch())

    act(() => result.current.undoable.deleteTask('parent', 'keep'))
    await waitFor(() => expect(result.current.listed).toEqual(['child-a', 'child-b']))
    expect(cached().map(({ id, parentId }) => [id, parentId])).toEqual([
      ['child-a', null],
      ['child-b', null]
    ])

    // Again from the list (the parent is gone from it) and from a surface that deletes by id.
    act(() => result.current.undoable.deleteTask('parent'))
    let second: Promise<boolean> = Promise.resolve(false)
    act(() => {
      second = result.current.mutations.deleteTask('parent')
    })

    await act(async () => {
      answer({ success: true })
      expect(await second).toBe(true)
    })
    expect(deleteTaskKeepingSubtasks).toHaveBeenCalledTimes(1)
    expect(deleteTaskKeepingSubtasks).toHaveBeenCalledWith('parent')
    expect(tasksService.delete).not.toHaveBeenCalled()
    expect(cached().map(({ id }) => id)).toEqual(['child-a', 'child-b'])
  })

  it('reports a failed delete, refused or thrown, as false', async () => {
    const { result } = renderWorkspace(branch())
    vi.mocked(tasksService.delete).mockResolvedValueOnce({ success: false, error: 'locked' })
    vi.mocked(deleteTaskKeepingSubtasks).mockRejectedValueOnce(new Error('ipc down'))

    await act(async () => {
      expect(await result.current.mutations.deleteTask('child-a')).toBe(false)
      expect(await result.current.mutations.deleteTask('parent', 'promote')).toBe(false)
    })
  })
})
