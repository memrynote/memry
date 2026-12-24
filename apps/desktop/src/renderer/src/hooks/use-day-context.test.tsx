import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDayContext } from './use-day-context'

type Listener = (event: { id?: string; task: { id: string; dueDate: string | null } }) => void

const mocks = vi.hoisted(() => ({
  getDayContext: vi.fn(),
  listeners: {} as Record<string, Listener>
}))

vi.mock('@/services/journal-service', () => ({
  journalService: { getDayContext: mocks.getDayContext }
}))

vi.mock('@/services/tasks-service', () => {
  const subscribe = (name: string) => (callback: Listener) => {
    mocks.listeners[name] = callback
    return () => undefined
  }
  return {
    onTaskCreated: subscribe('created'),
    onTaskUpdated: subscribe('updated'),
    onTaskDeleted: subscribe('deleted'),
    onTaskCompleted: subscribe('completed')
  }
})

const DAY = '2026-05-10'

async function renderDay() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const hook = renderHook(() => useDayContext(DAY), { wrapper })
  await waitFor(() => expect(hook.result.current.tasks).toHaveLength(1))
  expect(mocks.getDayContext).toHaveBeenCalledTimes(1)
  return hook
}

describe('useDayContext task events', () => {
  beforeEach(() => {
    mocks.getDayContext.mockReset()
    mocks.getDayContext.mockResolvedValue({
      date: DAY,
      tasks: [{ id: 'listed', title: 'Listed', completed: false, isOverdue: false }],
      events: [],
      overdueCount: 1
    })
  })

  it('refetches when a listed task moves to another day', async () => {
    await renderDay()
    // Tauri sends `changes: {}` and the new task, so the new due date is the only date known.
    act(() =>
      mocks.listeners.updated({ id: 'listed', task: { id: 'listed', dueDate: '2026-05-12' } })
    )
    await waitFor(() => expect(mocks.getDayContext).toHaveBeenCalledTimes(2))
  })

  it('refetches when a listed task loses its due date', async () => {
    await renderDay()
    act(() => mocks.listeners.updated({ id: 'listed', task: { id: 'listed', dueDate: null } }))
    await waitFor(() => expect(mocks.getDayContext).toHaveBeenCalledTimes(2))
  })

  it('refetches when an overdue task is edited, completed or created', async () => {
    await renderDay()
    act(() => mocks.listeners.updated({ id: 'late', task: { id: 'late', dueDate: '2026-05-01' } }))
    await waitFor(() => expect(mocks.getDayContext).toHaveBeenCalledTimes(2))
    act(() =>
      mocks.listeners.completed({ id: 'late', task: { id: 'late', dueDate: '2026-05-01' } })
    )
    await waitFor(() => expect(mocks.getDayContext).toHaveBeenCalledTimes(3))
    act(() => mocks.listeners.created({ task: { id: 'new', dueDate: '2026-05-02' } }))
    await waitFor(() => expect(mocks.getDayContext).toHaveBeenCalledTimes(4))
  })

  it('leaves the day alone for a task that is neither listed, due that day nor overdue', async () => {
    await renderDay()
    act(() => {
      mocks.listeners.updated({ id: 'later', task: { id: 'later', dueDate: '2026-05-20' } })
      mocks.listeners.completed({ id: 'later', task: { id: 'later', dueDate: null } })
      mocks.listeners.created({ task: { id: 'other', dueDate: '2026-06-01' } })
    })
    // Prove the listeners ran by following with an event that does refetch.
    act(() => mocks.listeners.updated({ id: 'x', task: { id: 'x', dueDate: DAY } }))
    await waitFor(() => expect(mocks.getDayContext).toHaveBeenCalledTimes(2))
  })
})
