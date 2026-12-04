import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCalendarChangeEvents } from './use-calendar-change-events'
import { calendarRangeKeys } from './use-calendar-range'

type SyncedItems = Array<{ itemId: string; type: string; itemOperation: string }>

const state = vi.hoisted(() => ({
  synced: [] as Array<{
    types: readonly string[] | 'all'
    callback: (items: SyncedItems) => void
  }>
}))

vi.mock('@/services/calendar-service', () => ({
  onCalendarChanged: vi.fn(() => () => {})
}))

vi.mock('@/services/settings-service', () => ({
  onSettingsChanged: vi.fn(() => () => {})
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

function mount(): ReturnType<typeof vi.spyOn> {
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  renderHook(() => useCalendarChangeEvents(), { wrapper })
  invalidate.mockClear()
  return invalidate
}

describe('useCalendarChangeEvents', () => {
  beforeEach(() => {
    state.synced = []
  })

  it.each(['calendar_event', 'calendar_source', 'calendar_binding', 'calendar_external_event'])(
    'invalidates every calendar range when sync pulls a %s',
    (type) => {
      const invalidate = mount()

      act(() => pull([{ itemId: 'item-1', type, itemOperation: 'update' }]))

      expect(invalidate).toHaveBeenCalledWith({ queryKey: calendarRangeKeys.all() })
    }
  )

  it('leaves the calendar ranges cached when a pulled page holds only a task', () => {
    const invalidate = mount()

    act(() => pull([{ itemId: 'task-1', type: 'task', itemOperation: 'update' }]))

    expect(invalidate).not.toHaveBeenCalled()
  })
})
