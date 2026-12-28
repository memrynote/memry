import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DndContext } from '@dnd-kit/core'
import { CalendarMonthView, buildMonthGridModel } from './calendar-month-view'
import {
  getMonthGridDays,
  isMultiDaySpan,
  spanEndDateKey,
  spanStartDateKey,
  toLocalDateKey
} from './date-utils'
import type { CalendarProjectionItem } from '@/services/calendar-service'

// SAFETY: fixture carries every field the month grid reads (id, dates, visual
// type, editability); the cast only skips unused projection metadata.
const taskItem = {
  projectionId: 'task:task-1',
  sourceType: 'task',
  sourceId: 'task-1',
  title: 'Write the spec',
  startAt: '2026-07-15T09:00:00.000Z',
  endAt: null,
  isAllDay: true,
  visualType: 'task',
  editability: { canMove: true, canResize: false, canEditText: true, canDelete: true }
} as CalendarProjectionItem

// Local instants: the projection stores local midnights, and the month grid
// reads them back as local days.
function localIso(year: number, month: number, day: number): string {
  return new Date(year, month - 1, day, 0, 0, 0, 0).toISOString()
}

// SAFETY: same fixture shape as taskItem, with a multi-day all-day range.
const multiDayItem = {
  projectionId: 'event:trip',
  sourceType: 'event',
  sourceId: 'trip',
  title: 'Offsite',
  startAt: localIso(2026, 7, 14),
  endAt: localIso(2026, 7, 17),
  isAllDay: true,
  visualType: 'event',
  editability: { canMove: true, canResize: true, canEditText: true, canDelete: true }
} as CalendarProjectionItem

describe('CalendarMonthView multi-day spans', () => {
  it('renders one bar covering every day of the span instead of a chip on the start day', () => {
    render(
      <DndContext>
        <CalendarMonthView anchorDate="2026-07-15" items={[multiDayItem]} selectedItemId={null} />
      </DndContext>
    )

    const bars = screen.getAllByTestId('calendar-span-bar')
    expect(bars).toHaveLength(1)
    // July 14-16 inclusive: the exclusive July 17 midnight end is not a 4th day.
    expect(bars[0]).toHaveAttribute('data-span-columns', '3')
    expect(screen.queryByTestId('draggable-task-chip')).toBeNull()
  })

  it('splits a span that crosses a week boundary into one bar per week row', () => {
    // SAFETY: spread of the checked multiDayItem fixture, dates only.
    const crossingWeeks = {
      ...multiDayItem,
      startAt: localIso(2026, 7, 17),
      endAt: localIso(2026, 7, 21)
    } as CalendarProjectionItem

    render(
      <DndContext>
        <CalendarMonthView anchorDate="2026-07-15" items={[crossingWeeks]} selectedItemId={null} />
      </DndContext>
    )

    const bars = screen.getAllByTestId('calendar-span-bar')
    expect(bars).toHaveLength(2)
    const columns = bars.map((bar) => bar.getAttribute('data-span-columns'))
    expect(columns.map(Number).reduce((a, b) => a + b, 0)).toBe(4)
  })
})

describe('CalendarMonthView drag targets', () => {
  it('renders a droppable day cell for each day and makes task chips draggable', () => {
    render(
      <DndContext>
        <CalendarMonthView anchorDate="2026-07-15" items={[taskItem]} selectedItemId={null} />
      </DndContext>
    )

    const cell = document.querySelector('[data-date="2026-07-15"]')
    expect(cell).not.toBeNull()
    expect(screen.getByTestId('draggable-task-chip')).toHaveAttribute('data-task-id', 'task-1')
  })
})

/** Reference naive 42xN implementation matching pre-optimization CalendarMonthView semantics. */
function referenceMonthGridModel(
  items: readonly CalendarProjectionItem[],
  gridDays: readonly string[]
) {
  const rows: string[][] = []
  for (let i = 0; i < gridDays.length; i += 7) rows.push(gridDays.slice(i, i + 7))

  const weeks = rows.map((weekDays) => {
    const rowStart = weekDays[0]
    const rowEnd = weekDays[weekDays.length - 1]
    const segments = items.flatMap((item) => {
      if (!isMultiDaySpan(item)) return []
      const start = spanStartDateKey(item)
      const end = spanEndDateKey(item)
      if (end < rowStart || start > rowEnd) return []
      const clippedStart = start < rowStart ? rowStart : start
      const clippedEnd = end > rowEnd ? rowEnd : end
      return [
        {
          item,
          columnStart: weekDays.indexOf(clippedStart),
          columnEnd: weekDays.indexOf(clippedEnd),
          continuesBefore: start < rowStart,
          continuesAfter: end > rowEnd
        }
      ]
    })
    segments.sort((a, b) => a.columnStart - b.columnStart || b.columnEnd - a.columnEnd)
    const laneEndColumn: number[] = []
    const bars = segments.map((segment) => {
      let lane = laneEndColumn.findIndex((end) => end < segment.columnStart)
      if (lane === -1) lane = laneEndColumn.length
      laneEndColumn[lane] = segment.columnEnd
      return { ...segment, lane }
    })
    return { weekDays, bars, laneCount: laneEndColumn.length }
  })

  const singleDayByDate = new Map<string, CalendarProjectionItem[]>()
  for (const day of gridDays) {
    const dayItems = items.filter(
      (item) => !isMultiDaySpan(item) && toLocalDateKey(item.startAt) === day
    )
    if (dayItems.length > 0) singleDayByDate.set(day, dayItems)
  }

  return { weeks, singleDayByDate }
}

function makeProjectionItem(
  overrides: Partial<CalendarProjectionItem> & {
    projectionId: string
    startAt: string
  }
): CalendarProjectionItem {
  // SAFETY: test fixture carries every field month bucketing & rendering read.
  return {
    sourceType: 'event',
    sourceId: overrides.projectionId,
    title: overrides.projectionId,
    endAt: null,
    isAllDay: false,
    visualType: 'event',
    editability: { canMove: true, canResize: true, canEditText: true, canDelete: true },
    ...overrides
  } as CalendarProjectionItem
}

describe('buildMonthGridModel bucketing & differential parity', () => {
  it('parses each item once O(N) instead of 42xN per grid build and memoizes across re-renders', () => {
    const gridDays = getMonthGridDays('2026-07-15', 1)
    let startAtReads = 0
    const trackedItems = Array.from({ length: 120 }, (_, i) => {
      const day = 1 + (i % 28)
      const iso = localIso(2026, 7, day)
      const base = makeProjectionItem({
        projectionId: `event:item-${i}`,
        startAt: iso,
        endAt: i % 10 === 0 ? localIso(2026, 7, day + 3) : localIso(2026, 7, day + 1),
        isAllDay: true
      })
      Object.defineProperty(base, 'startAt', {
        get() {
          startAtReads++
          return iso
        },
        enumerable: true,
        configurable: true
      })
      return base
    })

    const model = buildMonthGridModel(trackedItems, gridDays)
    // Exactly 1 startAt read per item (old 42xN + 6xN loop read startAt >10,000 times for 120 items).
    expect(startAtReads).toBe(trackedItems.length)
    expect(model.weeks.length).toBeGreaterThanOrEqual(5)

    // Rendering and re-rendering with only selectedItemId changing must not re-scan items.
    startAtReads = 0
    const { rerender } = render(
      <DndContext>
        <CalendarMonthView anchorDate="2026-07-15" items={trackedItems} selectedItemId={null} />
      </DndContext>
    )
    const readsAfterMount = startAtReads
    expect(readsAfterMount).toBeLessThan(trackedItems.length * 4)

    rerender(
      <DndContext>
        <CalendarMonthView
          anchorDate="2026-07-15"
          items={trackedItems}
          selectedItemId="event:item-0"
        />
      </DndContext>
    )
    const readsOnSelectionRerender = startAtReads - readsAfterMount
    // Visible chips may read startAt on re-render, but the 120 items are never re-scanned 42x.
    expect(readsOnSelectionRerender).toBeLessThan(trackedItems.length * 2)
  })

  it('matches the reference 42xN implementation identically across edge cases and mixed entity types', () => {
    const cases: {
      label: string
      anchor: string
      weekStartsOn: 0 | 1
      items: CalendarProjectionItem[]
    }[] = [
      { label: 'empty month', anchor: '2026-07-15', weekStartsOn: 1, items: [] },
      {
        label: 'leap day month (Feb 2024)',
        anchor: '2024-02-15',
        weekStartsOn: 1,
        items: [
          makeProjectionItem({
            projectionId: 'event:leap-single',
            startAt: localIso(2024, 2, 29),
            endAt: localIso(2024, 3, 1),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:leap-span',
            startAt: localIso(2024, 2, 27),
            endAt: localIso(2024, 3, 3),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:before-grid-into-month',
            startAt: localIso(2024, 1, 20),
            endAt: localIso(2024, 2, 4),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:spanning-entire-grid',
            startAt: localIso(2024, 1, 1),
            endAt: localIso(2024, 4, 1),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:outside-before',
            startAt: localIso(2024, 1, 1),
            endAt: localIso(2024, 1, 10),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:outside-after',
            startAt: localIso(2024, 3, 20),
            endAt: localIso(2024, 3, 25),
            isAllDay: true
          })
        ]
      },
      {
        label: 'DST spring-forward (Mar 2026) and mixed visual types',
        anchor: '2026-03-15',
        weekStartsOn: 0,
        items: [
          makeProjectionItem({
            projectionId: 'event:dst-timed-single',
            startAt: new Date(2026, 2, 8, 9, 30).toISOString(),
            endAt: new Date(2026, 2, 8, 11, 0).toISOString(),
            isAllDay: false
          }),
          makeProjectionItem({
            projectionId: 'event:dst-midnight-end',
            startAt: new Date(2026, 2, 8, 22, 0).toISOString(),
            endAt: new Date(2026, 2, 9, 0, 0).toISOString(),
            isAllDay: false
          }),
          makeProjectionItem({
            projectionId: 'event:dst-timed-multiday',
            startAt: new Date(2026, 2, 7, 22, 0).toISOString(),
            endAt: new Date(2026, 2, 9, 8, 0).toISOString(),
            isAllDay: false
          }),
          makeProjectionItem({
            projectionId: 'task:dst-task',
            sourceType: 'task',
            visualType: 'task',
            startAt: localIso(2026, 3, 8),
            endAt: null,
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'reminder:dst-rem',
            sourceType: 'reminder',
            visualType: 'reminder',
            startAt: new Date(2026, 2, 8, 14, 0).toISOString(),
            endAt: null,
            isAllDay: false
          }),
          makeProjectionItem({
            projectionId: 'note:journal-entry',
            sourceType: 'note',
            visualType: 'note_date',
            startAt: localIso(2026, 3, 8),
            endAt: localIso(2026, 3, 9),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:inverted-end',
            startAt: localIso(2026, 3, 15),
            endAt: localIso(2026, 3, 10),
            isAllDay: false
          })
        ]
      },
      {
        label: 'DST fall-back (Nov 2026) with dense overlapping spans',
        anchor: '2026-11-15',
        weekStartsOn: 1,
        items: [
          makeProjectionItem({
            projectionId: 'event:fall-allday',
            startAt: localIso(2026, 11, 1),
            endAt: localIso(2026, 11, 2),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:fall-span-a',
            startAt: localIso(2026, 10, 30),
            endAt: localIso(2026, 11, 4),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:fall-span-b',
            startAt: localIso(2026, 11, 1),
            endAt: localIso(2026, 11, 5),
            isAllDay: true
          }),
          makeProjectionItem({
            projectionId: 'event:fall-span-c',
            startAt: localIso(2026, 11, 4),
            endAt: localIso(2026, 11, 8),
            isAllDay: true
          })
        ]
      }
    ]

    for (const { anchor, weekStartsOn, items } of cases) {
      const gridDays = getMonthGridDays(anchor, weekStartsOn)
      const actual = buildMonthGridModel(items, gridDays)
      const expected = referenceMonthGridModel(items, gridDays)
      expect(actual.weeks).toEqual(expected.weeks)
      expect(actual.singleDayByDate).toEqual(expected.singleDayByDate)
    }
  })

  it('matches the reference implementation on 500 seeded pseudo-random items', () => {
    let seed = 42
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 4294967296
    }

    const gridDays = getMonthGridDays('2026-07-15', 1)
    const items: CalendarProjectionItem[] = []
    for (let i = 0; i < 500; i++) {
      const offset = Math.floor(next() * 70) - 14
      const start = new Date(
        2026,
        6,
        1 + offset,
        Math.floor(next() * 24),
        Math.floor(next() * 4) * 15
      )
      const isAllDay = next() < 0.35
      const spanDays = next() < 0.18 ? 1 + Math.floor(next() * 7) : 0
      const end =
        next() < 0.1
          ? null
          : isAllDay
            ? new Date(
                start.getFullYear(),
                start.getMonth(),
                start.getDate() + Math.max(1, spanDays)
              )
            : new Date(start.getTime() + (spanDays * 24 * 60 + 45) * 60_000)
      items.push(
        makeProjectionItem({
          projectionId: `rand:${i}`,
          startAt: isAllDay
            ? new Date(start.getFullYear(), start.getMonth(), start.getDate()).toISOString()
            : start.toISOString(),
          endAt: end ? end.toISOString() : null,
          isAllDay
        })
      )
    }

    const actual = buildMonthGridModel(items, gridDays)
    const expected = referenceMonthGridModel(items, gridDays)
    expect(actual.weeks).toEqual(expected.weeks)
    expect(actual.singleDayByDate).toEqual(expected.singleDayByDate)
  })
})
