import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultTask, type Task } from '@/data/task-model'
import { useUndoableTaskActions } from '@/hooks/use-undoable-task-actions'
import { taskKeys, useTaskWorkspaceMutations } from './use-task-queries'

// The IPC boundary: `tasks_delete` with `subtasks: null` takes the whole subtree, with
// `'promote'` it keeps the direct subtasks.
const commands = vi.hoisted(() => ({ tasksDelete: vi.fn(), tasksUpdate: vi.fn() }))
vi.mock('../../../../generated/bindings', () => ({ commands, events: {} }))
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
    commands.tasksDelete.mockResolvedValue({ success: true })
  })

  // REVIEW-6748: a second delete of the parent while "Keep subtasks" is in flight sent a plain
  // `tasks_delete`, which takes the whole subtree, and could land first.
  it('sends a later delete of the parent only after its keep-subtasks delete is answered', async () => {
    let answer: (ack: { success: boolean }) => void = () => {}
    commands.tasksDelete.mockImplementationOnce(() => new Promise((done) => (answer = done)))
    const { result, cached } = renderWorkspace(branch())

    act(() => result.current.undoable.deleteTask('parent', 'keep'))
    await waitFor(() => expect(result.current.listed).toEqual(['child-a', 'child-b']))
    expect(cached().map(({ id, parentId }) => [id, parentId])).toEqual([
      ['child-a', null],
      ['child-b', null]
    ])

    // From a surface that deletes by id, and a second "Keep subtasks".
    let again: Promise<boolean> = Promise.resolve(false)
    act(() => {
      again = result.current.mutations.deleteTask('parent')
      void result.current.mutations.deleteTask('parent', 'promote')
    })
    await new Promise((done) => setTimeout(done, 0))
    expect(commands.tasksDelete.mock.calls).toEqual([['parent', 'promote']])

    await act(async () => {
      answer({ success: true })
      expect(await again).toBe(true)
    })
    expect(commands.tasksDelete.mock.calls).toEqual([
      ['parent', 'promote'],
      ['parent', null]
    ])
    expect(cached().map(({ id }) => id)).toEqual(['child-a', 'child-b'])
  })

  it('reports a failed delete, refused or thrown, as false', async () => {
    const { result } = renderWorkspace(branch())
    commands.tasksDelete
      .mockResolvedValueOnce({ success: false, error: 'locked' })
      .mockRejectedValueOnce(new Error('ipc down'))

    await act(async () => {
      expect(await result.current.mutations.deleteTask('child-a')).toBe(false)
      expect(await result.current.mutations.deleteTask('child-b', 'promote')).toBe(false)
    })
  })
})
