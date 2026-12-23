import { commands } from '../../../generated/bindings'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useTask } from './use-task'
import {
  createTestQueryClient,
  createMockTask,
  setupHookTestEnvironment,
  cleanupHookTestEnvironment
} from '@tests/utils/hook-test-wrapper'

function taskView(overrides: Parameters<typeof createMockTask>[0]) {
  return {
    ...createMockTask(overrides),
    parentId: null,
    dueTime: null,
    durationMinutes: null,
    startDate: null,
    isRepeating: false,
    repeatConfig: null,
    repeatFrom: null,
    sourceNoteId: null,
    createdAt: '2026-04-28T00:00:00Z',
    modifiedAt: '2026-04-28T00:00:00Z',
    tags: [],
    linkedNoteIds: [],
    linkedCanvasIds: [],
    fields: {},
    hasSubtasks: false,
    subtaskCount: 0,
    completedSubtaskCount: 0
  }
}

describe('useTask', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('fetches a task by id', async () => {
    const task = taskView({ id: 't1', title: 'Hello', projectId: 'p1' })
    vi.mocked(commands.tasksGet).mockResolvedValue(task)

    const { result } = renderHook(() => useTask('t1'), { wrapper })

    await waitFor(() => expect(result.current.data?.title).toBe('Hello'))
    expect(commands.tasksGet).toHaveBeenCalledWith('t1')
  })

  it('does not fetch when id is null', () => {
    const { result } = renderHook(() => useTask(null), { wrapper })
    expect(commands.tasksGet).not.toHaveBeenCalled()
    expect(result.current.data).toBeUndefined()
  })
})
