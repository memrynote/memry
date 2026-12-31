import { useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createWrapper } from '@tests/utils/render'
import { useCalendarChangeEvents } from './use-calendar-change-events'
import { calendarRangeKeys, useCalendarRange } from './use-calendar-range'

const { mockGetRange, mockOnCalendarChanged, state } = vi.hoisted(() => ({
  mockGetRange: vi.fn(),
  mockOnCalendarChanged: vi.fn(),
  state: {
    calendarChangedHandler: null as ((event: { entityType: string; id: string }) => void) | null
  }
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: {
    getRange: mockGetRange
  },
  onCalendarChanged: mockOnCalendarChanged
}))

describe('useCalendarRange', () => {
  beforeEach(() => {
    state.calendarChangedHandler = null
    mockGetRange.mockReset()
    mockOnCalendarChanged.mockReset()
    mockOnCalendarChanged.mockImplementation((callback) => {
      state.calendarChangedHandler = callback
      return () => {}
    })
  })

  it.each([
    {
      name: 'calendar',
      queryKey: calendarRangeKeys.range({
        startAt: '2026-04-12T00:00:00.000Z',
        endAt: '2026-04-19T00:00:00.000Z'
      })
    },
    { name: 'day panel', queryKey: ['journal-day-panel', 'tasks', '2026-04-12'] }
  ])('replaces a $name read started before the sync listener was ready', async ({ queryKey }) => {
    const initial = Promise.withResolvers<string[]>()
    const queryFn = vi.fn().mockReturnValueOnce(initial.promise).mockResolvedValue(['after sync'])
    const { result } = renderHook(
      () => {
        useCalendarChangeEvents()
        return useQuery({ queryKey, queryFn })
      },
      { wrapper: createWrapper() }
    )

    await act(async () => initial.resolve(['before sync']))
    await waitFor(() => expect(result.current.data).toEqual(['after sync']))
  })

  it('refetches the range when calendar data changes', async () => {
    mockGetRange.mockResolvedValue({ items: [] })

    const wrapper = createWrapper()
    await act(async () => {
      renderHook(useCalendarChangeEvents, { wrapper })
    })
    const { result } = renderHook(
      () =>
        useCalendarRange({
          startAt: '2026-04-12T00:00:00.000Z',
          endAt: '2026-04-19T00:00:00.000Z',
          includeUnselectedSources: true
        }),
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.items).toEqual([])
    })

    expect(mockGetRange).toHaveBeenCalledTimes(1)

    act(() => {
      state.calendarChangedHandler?.({ entityType: 'projection', id: 'projection:1' })
    })

    await waitFor(() => {
      expect(mockGetRange).toHaveBeenCalledTimes(2)
    })
  })
})
