import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarChangedEvent } from '@/services/calendar-service'
import { useCalendarChangeEvents } from './use-calendar-change-events'
import { calendarRangeKeys } from './use-calendar-range'
import {
  beginLocalTaskMutation,
  doesTaskEventAffectCalendar,
  syncDatedTaskIndex
} from '@/features/tasks/task-cache-patch'
import type { Task as UiTask } from '@/data/task-model'

type SyncedItems = Array<{ itemId: string; type: string; itemOperation: string }>

const state = vi.hoisted(() => ({
  synced: [] as Array<{
    types: readonly string[] | 'all'
    callback: (items: SyncedItems) => void
  }>,
  noteDeleted: null as null | (() => void),
  taskChange: null as null | ((change?: string, id?: string) => void),
  calendarChange: null as null | ((event: CalendarChangedEvent) => void)
}))

vi.mock('@/services/calendar-service', () => ({
  onCalendarChanged: vi.fn((callback: (event: CalendarChangedEvent) => void) => {
    state.calendarChange = callback
    return () => {
      state.calendarChange = null
    }
  })
}))

vi.mock('@/services/settings-service', () => ({
  onSettingsChanged: vi.fn(() => () => {})
}))

vi.mock('@/services/notes-service', () => ({
  onNoteUpdated: vi.fn(() => () => {}),
  onNoteDeleted: (callback: () => void) => {
    state.noteDeleted = callback
    return () => {
      state.noteDeleted = null
    }
  }
}))

vi.mock('@/services/tasks-service', () => ({
  onProjectChange: vi.fn(() => () => {}),
  onTaskChange: vi.fn((_changes, callback: (change?: string, id?: string) => void) => {
    state.taskChange = callback
    return () => {}
  })
}))

vi.mock('@/services/sync-service', () => ({
  onSyncedRecords: vi.fn((types, callback) => {
    state.synced.push({ types, callback })
    return () => {}
  })
}))

function pull(items: SyncedItems): void {
  for (const { types, callback } of state.synced) {
    const matching = items.filter((item) => types === 'all' || types.includes(item.type))
    if (matching.length > 0) callback(matching)
  }
}

function mount() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } }
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  renderHook(() => useCalendarChangeEvents(), { wrapper })
  return { queryClient, wrapper }
}

const rangeKey = calendarRangeKeys.range({
  startAt: '2026-04-12T00:00:00.000Z',
  endAt: '2026-04-19T00:00:00.000Z'
})

function sourceChanged(): void {
  state.calendarChange?.({ entityType: 'calendar_source', id: 'feed-1' })
}

describe('useCalendarChangeEvents', () => {
  beforeEach(() => {
    state.synced = []
  })

  it.each([
    { name: 'source list', queryKey: ['calendar', 'sources'] },
    { name: 'range', queryKey: rangeKey }
  ])('keeps the latest $name result when older cold reads finish last', async ({ queryKey }) => {
    const { queryClient, wrapper } = mount()
    const first = Promise.withResolvers<string[]>()
    const second = Promise.withResolvers<string[]>()
    const queryFn = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue(['latest'])
    const { result } = renderHook(() => useQuery<string[]>({ queryKey, queryFn }), { wrapper })
    expect(queryFn).toHaveBeenCalledTimes(1)

    act(() => {
      sourceChanged()
      sourceChanged()
    })

    await waitFor(() => expect(result.current.data).toEqual(['latest']))
    await act(async () => {
      second.resolve(['older'])
      first.resolve(['oldest'])
    })
    expect(result.current.data).toEqual(['latest'])
    expect(queryClient.getQueryData(queryKey)).toEqual(['latest'])
  })

  it('leaves an inactive range idle and fetches fresh data when its tab reopens', async () => {
    const { queryClient, wrapper } = mount()
    const first = Promise.withResolvers<string[]>()
    const queryFn = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(['latest'])
    const useRange = () => useQuery<string[]>({ queryKey: rangeKey, queryFn })
    const tab = renderHook(useRange, { wrapper })
    expect(queryFn).toHaveBeenCalledTimes(1)
    tab.unmount()

    act(sourceChanged)
    await act(async () => {
      first.resolve(['old'])
    })
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(queryClient.getQueryData(rangeKey)).toBeUndefined()

    const reopened = renderHook(useRange, { wrapper })
    await waitFor(() => expect(reopened.result.current.data).toEqual(['latest']))
  })

  it.each([
    'calendar_event',
    'calendar_source',
    'calendar_binding',
    'calendar_external_event',
    'project',
    'note',
    'task'
  ])('invalidates every calendar range when sync pulls a %s', (type) => {
    const { queryClient } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    act(() => pull([{ itemId: 'item-1', type, itemOperation: 'update' }]))

    expect(invalidate).toHaveBeenCalledWith({ queryKey: calendarRangeKeys.all() })
  })

  it('expires projected notes on local deletion', () => {
    const { queryClient } = mount()
    queryClient.setQueryData(rangeKey, ['dated note'])
    act(() => state.noteDeleted?.())
    expect(queryClient.getQueryState(rangeKey)?.isInvalidated).toBe(true)
  })

  it.each(['move', 'pull'])('expires day panel tasks on a %s', async (event) => {
    const { queryClient } = mount()
    const key = ['journal-day-panel', 'tasks', '2026-04-12']
    queryClient.setQueryData(key, ['Review homepage'])
    await act(async () => {
      if (event === 'move') state.taskChange?.('moved', 'task-1')
      else pull([{ itemId: 'task-1', type: 'task', itemOperation: 'update' }])
    })
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
  })

  it('invalidates every calendar range when a local task write lands', () => {
    const { queryClient } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    act(() => state.taskChange?.())

    expect(invalidate).toHaveBeenCalledWith({ queryKey: calendarRangeKeys.all() })
  })

  it('leaves the calendar ranges cached when a pulled page holds only a tag definition', () => {
    const { queryClient } = mount()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    act(() => pull([{ itemId: 'tag-1', type: 'tag_definition', itemOperation: 'update' }]))

    expect(invalidate).not.toHaveBeenCalled()
  })

  it('skips calendar range invalidation when an undated task completes or updates, and invalidates for dated tasks', async () => {
    const { queryClient } = mount()
    const datedTask = {
      id: 'dated-1',
      dueDate: new Date('2026-05-10T00:00:00.000Z'),
      startDate: null
    } as UiTask
    const undatedTask = {
      id: 'undated-1',
      dueDate: null,
      startDate: null
    } as UiTask
    syncDatedTaskIndex(queryClient, [datedTask, undatedTask])

    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    const undatedHandle = beginLocalTaskMutation(queryClient, 'completed', 'undated-1', false)
    act(() => state.taskChange?.('completed', 'undated-1'))
    undatedHandle.finish(false)
    await Promise.resolve()
    expect(invalidate).not.toHaveBeenCalled()

    const datedHandle = beginLocalTaskMutation(queryClient, 'completed', 'dated-1', true)
    act(() => state.taskChange?.('completed', 'dated-1'))
    datedHandle.finish(true)
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: calendarRangeKeys.all() })
    )
  })

  it('keeps doesTaskEventAffectCalendar pure so multiple subscribers see a dated task deletion', () => {
    const { queryClient } = mount()
    const datedTask = {
      id: 'dated-delete',
      dueDate: new Date('2026-05-10T00:00:00.000Z'),
      startDate: null
    } as UiTask
    syncDatedTaskIndex(queryClient, [datedTask])

    // Both useCalendarChangeEvents and JournalDayPanel read this synchronously on TaskDeletedEvent.
    expect(doesTaskEventAffectCalendar(queryClient, 'deleted', 'dated-delete')).toBe(true)
    expect(doesTaskEventAffectCalendar(queryClient, 'deleted', 'dated-delete')).toBe(true)
  })
})
