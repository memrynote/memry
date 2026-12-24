import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarWeekView } from './calendar-week-view'
import { dayIndexFromDate } from './date-utils'

// The real `useWeekInfiniteScroll` runs; only the virtualizer's layout is stubbed, since jsdom
// lays nothing out. `data-visible-day-start` is the first column the scroller shows.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: () => ({
    options: { count: 0 },
    measure: vi.fn(),
    getVirtualItems: () => [],
    getTotalSize: () => 0
  })
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({ settings: { clockFormat: '24h' } })
}))

vi.mock('@/contexts/drag-context', () => ({
  useOptionalDragContext: () => null
}))

vi.mock('./use-scroll-to-current-time', () => ({
  useScrollToCurrentTime: vi.fn()
}))

class ResizeObserverStub {
  observe = vi.fn()
  disconnect = vi.fn()
}

// 2026-05-13 is a Wednesday: its week starts Sunday 2026-05-10 or Monday 2026-05-11.
const WEDNESDAY = '2026-05-13'

const firstColumn = (): number =>
  Number(screen.getByTestId('calendar-view').getAttribute('data-visible-day-start'))

describe('CalendarWeekView week start', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 4, 13, 12))
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: unknown) {
      // A smooth scroll reports its landing through the scroll event, as the browser's does.
      this.scrollLeft = Number((options as ScrollToOptions).left)
      this.dispatchEvent(new Event('scroll'))
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens on the configured week start of the anchor week', () => {
    const { unmount } = render(
      <CalendarWeekView anchorDate={WEDNESDAY} weekStartsOn={1} items={[]} selectedItemId={null} />
    )
    expect(firstColumn()).toBe(dayIndexFromDate('2026-05-11'))
    unmount()

    render(
      <CalendarWeekView anchorDate={WEDNESDAY} weekStartsOn={0} items={[]} selectedItemId={null} />
    )
    expect(firstColumn()).toBe(dayIndexFromDate('2026-05-10'))
  })

  it('moves the first column when Week Starts On changes', () => {
    const { rerender } = render(
      <CalendarWeekView anchorDate={WEDNESDAY} weekStartsOn={1} items={[]} selectedItemId={null} />
    )
    expect(firstColumn()).toBe(dayIndexFromDate('2026-05-11'))

    rerender(
      <CalendarWeekView anchorDate={WEDNESDAY} weekStartsOn={0} items={[]} selectedItemId={null} />
    )
    expect(firstColumn()).toBe(dayIndexFromDate('2026-05-10'))
  })

  it('lands Next, Previous and Today on whole weeks', () => {
    const { rerender } = render(
      <CalendarWeekView anchorDate={WEDNESDAY} weekStartsOn={1} items={[]} selectedItemId={null} />
    )
    // The page steps the anchor by 7 days; a mid-week anchor still shows a whole week.
    rerender(
      <CalendarWeekView anchorDate="2026-05-20" weekStartsOn={1} items={[]} selectedItemId={null} />
    )
    expect(firstColumn()).toBe(dayIndexFromDate('2026-05-18'))

    rerender(
      <CalendarWeekView anchorDate="2026-05-06" weekStartsOn={1} items={[]} selectedItemId={null} />
    )
    expect(firstColumn()).toBe(dayIndexFromDate('2026-05-04'))

    rerender(
      <CalendarWeekView
        anchorDate={WEDNESDAY}
        weekStartsOn={1}
        todayRequestKey={1}
        items={[]}
        selectedItemId={null}
      />
    )
    expect(firstColumn()).toBe(dayIndexFromDate('2026-05-11'))
  })
})
