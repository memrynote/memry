import { commands } from '../../../generated/bindings'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useSubtasks } from './use-subtasks'
import {
  createTestQueryClient,
  createMockTask,
  setupHookTestEnvironment,
  cleanupHookTestEnvironment
} from '@tests/utils/hook-test-wrapper'

function taskView(overrides: Parameters<typeof createMockTask>[0]) {
  return {
    ...createMockTask(overrides),
    parentId: 't1',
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

describe('useSubtasks', () => {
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

  it('fetches subtasks by parent id', async () => {
    const subs = [
      taskView({ id: 's1', title: 'Sub 1' }),
      taskView({
        id: 's2',
        title: 'Sub 2',
        completedAt: '2026-04-28T10:00:00Z'
      })
    ]
    vi.mocked(commands.tasksGetSubtasks).mockResolvedValue(subs)

    const { result } = renderHook(() => useSubtasks('t1'), { wrapper })
    await waitFor(() => expect(result.current.data?.length).toBe(2))
    expect(commands.tasksGetSubtasks).toHaveBeenCalledWith('t1')
  })

  it('does not fetch when parentId is null', () => {
    const { result } = renderHook(() => useSubtasks(null), { wrapper })
    expect(commands.tasksGetSubtasks).not.toHaveBeenCalled()
    expect(result.current.data).toBeUndefined()
  })
})
