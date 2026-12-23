import { describe, expect, it } from 'vitest'
import {
  isTaskOccurrence,
  isTaskOccurrenceResizable,
  occurrencePatchFromDrop,
  occurrencePatchFromGrid,
  previousOccurrenceSchedule
} from './task-occurrence-schedule'
import { isEventMovable, isEventResizable } from './use-event-drag'
import type { CalendarProjectionItem } from '@/services/calendar-service'

const local = (hours: number, minutes = 0, day = 16): string =>
  new Date(2026, 6, day, hours, minutes).toISOString()

const READ_ONLY = { canMove: false, canResize: false, canEditText: false, canDelete: false }

const occurrence = (overrides: Partial<CalendarProjectionItem> = {}): CalendarProjectionItem =>
  ({
    projectionId: 'task:series-1:2026-07-16',
    sourceType: 'task',
    sourceId: 'series-1',
    title: 'Water plants',
    startAt: local(9),
    endAt: local(10),
    isAllDay: false,
    isOccurrence: true,
    visualType: 'task',
    editability: READ_ONLY,
    ...overrides
  }) as CalendarProjectionItem

const allDayOccurrence = (): CalendarProjectionItem =>
  occurrence({ startAt: local(0), endAt: null, isAllDay: true })

const slotDrop = (offsetY: number, durationIfUntimed?: number) => ({
  data: {
    type: 'date',
    timeBehavior: 'slot',
    hourHeight: 48,
    getSlotOffsetY: () => offsetY,
    ...(durationIfUntimed ? { durationIfUntimed } : {})
  },
  event: { active: {}, over: null } as unknown as Parameters<typeof occurrencePatchFromDrop>[2]
})

describe('task occurrence editability', () => {
  it('moves a timed occurrence even though the core marks it read-only', () => {
    expect(isTaskOccurrence(occurrence())).toBe(true)
    expect(isEventMovable(occurrence())).toBe(true)
  })

  it('resizes only a timed occurrence with a duration', () => {
    expect(isTaskOccurrenceResizable(occurrence())).toBe(true)
    expect(isEventResizable(occurrence())).toBe(true)
    expect(isEventResizable(occurrence({ endAt: null }))).toBe(false)
    expect(isEventMovable(allDayOccurrence())).toBe(false)
  })

  it('leaves other read-only items and events alone', () => {
    expect(isEventMovable(occurrence({ isOccurrence: false }))).toBe(false)
    expect(isEventMovable(occurrence({ sourceType: 'event' }))).toBe(false)
  })
})

describe('occurrencePatchFromGrid', () => {
  it('sets the series time from where the chip landed and ignores the day', () => {
    const patch = occurrencePatchFromGrid(occurrence(), local(14, 30, 20), local(15, 30, 20))
    expect(patch).toEqual({ dueTime: '14:30', durationMinutes: 60 })
    expect(patch).not.toHaveProperty('dueDate')
  })

  it('writes the new duration when the end edge is resized', () => {
    expect(occurrencePatchFromGrid(occurrence(), local(9), local(11, 30))).toEqual({
      dueTime: '09:00',
      durationMinutes: 150
    })
  })

  it('writes the new duration when the start edge is resized', () => {
    expect(occurrencePatchFromGrid(occurrence(), local(8, 30), local(10))).toEqual({
      dueTime: '08:30',
      durationMinutes: 90
    })
  })

  it('does not turn the grid default end into a duration for a series without one', () => {
    expect(occurrencePatchFromGrid(occurrence({ endAt: null }), local(11), local(12))).toEqual({
      dueTime: '11:00'
    })
  })
})

describe('occurrencePatchFromDrop', () => {
  it('sets the series time from a timed slot and gives an untimed series its default duration', () => {
    const { data, event } = slotDrop(48 * 9 + 24, 60)
    expect(occurrencePatchFromDrop(allDayOccurrence(), data, event)).toEqual({
      dueTime: '09:30',
      durationMinutes: 60
    })
  })

  it('keeps the duration of a series that already has a time', () => {
    const { data, event } = slotDrop(48 * 13, 60)
    expect(occurrencePatchFromDrop(occurrence(), data, event)).toEqual({ dueTime: '13:00' })
  })

  it('clears the time on the all-day row', () => {
    const { event } = slotDrop(0)
    expect(occurrencePatchFromDrop(occurrence(), { type: 'date', dueTime: null }, event)).toEqual({
      dueTime: null
    })
  })

  it('writes nothing when the drop changes nothing', () => {
    const { data, event } = slotDrop(48 * 9)
    expect(occurrencePatchFromDrop(occurrence(), data, event)).toBeNull()
    expect(
      occurrencePatchFromDrop(allDayOccurrence(), { type: 'date', dueTime: null }, event)
    ).toBeNull()
  })

  it('ignores a month cell, which has no time of its own', () => {
    const { event } = slotDrop(0)
    expect(occurrencePatchFromDrop(allDayOccurrence(), { type: 'date' }, event)).toBeNull()
  })
})

describe('previousOccurrenceSchedule', () => {
  it('restores the time and duration a timed occurrence had', () => {
    expect(previousOccurrenceSchedule(occurrence())).toEqual({
      dueTime: '09:00',
      durationMinutes: 60
    })
  })

  it('restores all-day', () => {
    expect(previousOccurrenceSchedule(allDayOccurrence())).toEqual({ dueTime: null })
  })
})
