// The week grid scrolls day by day, and its first visible day is the page's anchor. Scrolling
// across the Week Starts On day moves the anchor into another week, and with it the projection
// range the page fetches. The grid has to stay mounted while that range loads: a remount lands
// on the start of the anchor's week, so the scroll the user just made jumps back (on Thursday
// 2026-12-10 the e2e `calendar-overlap` week case measured its two chips across that jump).
import { commands } from '../../../../generated/bindings'
import { DndContext } from '@dnd-kit/core'
import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@tests/utils/render'
import { CalendarPage } from '@/pages/calendar'
import { dayIndexFromDate } from './date-utils'

const { mockGetRange, mockUseActiveTab } = vi.hoisted(() => ({
  mockGetRange: vi.fn(),
  mockUseActiveTab: vi.fn()
}))

vi.mock('@/contexts/tabs', () => ({
  useActiveTab: mockUseActiveTab,
  useTabActions: () => ({ openTab: vi.fn() }),
  useTabActionsOptional: () => null
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: {
    getRange: mockGetRange,
    listSources: vi.fn(async () => ({ sources: [] })),
    getEvent: vi.fn(async () => null),
    getExternalEvent: vi.fn(async () => ({ event: null }))
  },
  onCalendarChanged: vi.fn(() => () => {}),
  listGoogleCalendars: vi.fn(async () => ({
    calendars: [],
    primary: null,
    currentDefaultId: null
  })),
  promoteExternalCalendarEvent: vi.fn(),
  setDefaultGoogleCalendar: vi.fn(async () => ({ success: true }))
}))

/** jsdom lays nothing out, so every column is the scroller's minimum width. */
const COLUMN_WIDTH = 48

const visibleDayStart = (): number =>
  Number(screen.getByTestId('calendar-view').getAttribute('data-visible-day-start'))

let holdRanges = false

describe('CalendarPage week view across a week boundary', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('calendar-view', 'week')
    mockUseActiveTab.mockReturnValue(null)
    // Ranges asked for once the test holds them stay in flight, as a slow fetch would.
    holdRanges = false
    mockGetRange.mockReset()
    mockGetRange.mockImplementation(() =>
      holdRanges ? new Promise(() => {}) : Promise.resolve({ items: [] })
    )
    HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: unknown) {
      this.scrollLeft = Number((options as ScrollToOptions).left)
      this.dispatchEvent(new Event('scroll'))
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    { today: '2026-12-10', weekStartDay: 'monday', weekStart: '2026-12-07' },
    { today: '2026-12-13', weekStartDay: 'sunday', weekStart: '2026-12-13' },
    { today: '2026-12-12', weekStartDay: 'monday', weekStart: '2026-12-07' },
    { today: '2026-12-12', weekStartDay: 'sunday', weekStart: '2026-12-06' },
    { today: '2026-12-01', weekStartDay: 'monday', weekStart: '2026-11-30' },
    { today: '2027-01-01', weekStartDay: 'monday', weekStart: '2026-12-28' },
    { today: '2027-01-02', weekStartDay: 'sunday', weekStart: '2026-12-27' }
  ])(
    'keeps the grid where the user scrolled, on $today with weeks from $weekStartDay',
    async ({ today, weekStartDay, weekStart }) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(`${today}T00:30:00`))
      vi.mocked(commands.settingsGetGroup).mockImplementation(async (group) =>
        group === 'calendar'
          ? {
              dayCellClickBehavior: 'journal',
              calendarPageClickOverride: 'calendar',
              weekStartDay
            }
          : null
      )

      renderWithProviders(
        <DndContext sensors={[]}>
          <CalendarPage />
        </DndContext>
      )
      const firstDay = dayIndexFromDate(weekStart)
      await waitFor(() => expect(visibleDayStart()).toBe(firstDay))
      const scroller = screen.getByTestId('calendar-week-scroll')
      const settledCalls = mockGetRange.mock.calls.length
      holdRanges = true

      // A quarter column back puts the day before the week start first.
      const scrolledTo = firstDay * COLUMN_WIDTH - COLUMN_WIDTH / 4
      act(() => {
        scroller.scrollLeft = scrolledTo
        scroller.dispatchEvent(new Event('scroll'))
      })

      await waitFor(() => expect(mockGetRange).toHaveBeenCalledTimes(settledCalls + 1))
      expect(screen.getByTestId('calendar-week-scroll')).toBe(scroller)
      expect(scroller.scrollLeft).toBe(scrolledTo)
      expect(visibleDayStart()).toBe(firstDay - 1)
    }
  )
})
