import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDataDb, createTestIndexDb, type TestDatabaseResult } from '@tests/utils/test-db'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import type { DataDb } from '../database'
import {
  createCalendarEvent,
  deleteCalendarEvent,
  updateCalendarEvent
} from './calendar-event-writes'
import { seriesRrule } from './event-recurrence'
import { calendarEventHandler } from '../sync/item-handlers/calendar-event-handler'
import type { DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { deleteEventOccurrence, updateEventOccurrence } from './event-series'
import { EditThisUnavailableError, getEventSeriesScopes } from './event-series-scopes'
import { getCalendarRangeProjection } from './projection'
import { syncCalendarEventCreate, syncCalendarEventDelete } from './runtime-effects'

vi.mock('./runtime-effects', () => ({
  syncCalendarEventCreate: vi.fn(),
  syncCalendarEventUpdate: vi.fn(),
  syncCalendarEventDelete: vi.fn()
}))
vi.mock('./change-events', () => ({ emitCalendarChanged: vi.fn() }))

// A weekly Tuesday 09:00-10:00 (UTC) series from Tue 5 May 2026.
const TUE = (day: number, hour = 9): string => new Date(Date.UTC(2026, 4, day, hour)).toISOString()

describe('repeating event scopes, through the event owner and SQLite', () => {
  let dbResult: TestDatabaseResult
  let indexResult: TestDatabaseResult
  let db: DataDb
  let seriesId: string
  const originalTz = process.env.TZ

  beforeEach(() => {
    process.env.TZ = 'UTC'
    dbResult = createTestDataDb()
    indexResult = createTestIndexDb()
    db = dbResult.db as unknown as DataDb
    seriesId = createCalendarEvent(db, {
      title: 'Standup',
      startAt: TUE(5),
      endAt: TUE(5, 10),
      timezone: 'UTC',
      isAllDay: false,
      recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TU' }
    }).id
  })

  afterEach(() => {
    dbResult.close()
    indexResult.close()
    process.env.TZ = originalTz
    vi.clearAllMocks()
  })

  /** What the calendar shows for May 2026: day, start hour and title of each event. */
  function shown(): string[] {
    return getCalendarRangeProjection(
      db,
      indexResult.db,
      {
        startAt: '2026-05-01T00:00:00.000Z',
        endAt: '2026-06-01T00:00:00.000Z',
        includeUnselectedSources: false
      },
      []
    )
      .items.filter((item) => item.sourceType === 'event')
      .map((item) => `${item.startAt.slice(5, 13)} ${item.title}`)
  }

  function rows() {
    return dbResult.db.select().from(calendarEvents).all()
  }

  it('projects every occurrence with the series id and its original start', () => {
    const items = getCalendarRangeProjection(
      db,
      indexResult.db,
      { startAt: TUE(12, 0), endAt: TUE(13, 0), includeUnselectedSources: false },
      []
    ).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      projectionId: `event:${seriesId}:${TUE(12)}`,
      sourceId: seriesId,
      recurrence: { seriesId, originalStartTime: TUE(12), rrule: 'FREQ=WEEKLY;BYDAY=TU' }
    })
  })

  describe('this event', () => {
    it('moves and renames one occurrence through an override row, edited in place the second time', () => {
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(12),
        scope: 'this',
        title: 'Moved standup',
        startAt: TUE(12, 11),
        endAt: TUE(12, 12)
      })
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(12),
        scope: 'this',
        title: 'Moved again'
      })

      expect(shown()).toEqual([
        '05-05T09 Standup',
        '05-12T11 Moved again',
        '05-19T09 Standup',
        '05-26T09 Standup'
      ])
      const override = rows().find((row) => row.parentEventId === seriesId)
      expect(override).toMatchObject({ originalStartTime: TUE(12), recurrenceRule: null })
      expect(rows()).toHaveLength(2)
      expect(syncCalendarEventCreate).toHaveBeenCalledWith(override!.id)
    })

    it('cancels one occurrence, and takes its override with it', () => {
      updateEventOccurrence(db, { seriesId, originalStartTime: TUE(19), scope: 'this', title: 'x' })
      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(19), scope: 'this' })

      expect(shown()).toEqual(['05-05T09 Standup', '05-12T09 Standup', '05-26T09 Standup'])
      expect(rows()).toHaveLength(1)
      expect(rows()[0].recurrenceExceptions).toEqual([TUE(19)])
    })

    it('keeps an edited occurrence cancelled when the override itself is deleted', () => {
      const override = updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(12),
        scope: 'this',
        title: 'One-off'
      })!
      deleteCalendarEvent(db, override.id)

      expect(shown()).toEqual(['05-05T09 Standup', '05-19T09 Standup', '05-26T09 Standup'])
      expect(syncCalendarEventDelete).toHaveBeenCalledWith(override.id, expect.any(String))
    })
  })

  describe('this and following events', () => {
    it('ends the series before the occurrence and starts a new one with the edit', () => {
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(26),
        scope: 'this',
        title: 'late'
      })
      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(26), scope: 'this' })
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(19),
        scope: 'following',
        title: 'Planning',
        // Wednesday 20 May, 10:00
        startAt: TUE(20, 10),
        endAt: TUE(20, 11)
      })

      // Tuesday 26 May was cancelled; it stays cancelled in the new series as Wednesday 27.
      expect(shown()).toEqual(['05-05T09 Standup', '05-12T09 Standup', '05-20T10 Planning'])
      const original = rows().find((row) => row.id === seriesId)!
      expect(original.recurrenceRule).toEqual({
        rrule: 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20260519T085959Z'
      })
      expect(original.recurrenceExceptions).toEqual([])
      const next = rows().find((row) => row.title === 'Planning')!
      expect(next.recurrenceRule).toEqual({ rrule: 'FREQ=WEEKLY;BYDAY=WE' })
      expect(next.recurrenceExceptions).toEqual([TUE(27, 10)])
      expect(rows().some((row) => row.parentEventId === seriesId)).toBe(false)
    })

    it('stops repeating from the occurrence: the single event left carries no cancellations', () => {
      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(26), scope: 'this' })
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(19),
        scope: 'following',
        title: 'Once',
        recurrenceRule: null
      })

      expect(shown()).toEqual(['05-05T09 Standup', '05-12T09 Standup', '05-19T09 Once'])
      const once = rows().find((row) => row.title === 'Once')!
      expect(once.recurrenceRule).toBeNull()
      expect(once.recurrenceExceptions).toBeNull()
    })

    it('splits a counted series so both halves add up to the original count', () => {
      dbResult.db
        .update(calendarEvents)
        .set({ recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=4' } })
        .where(eq(calendarEvents.id, seriesId))
        .run()
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(19),
        scope: 'following',
        title: 'Renamed'
      })

      expect(shown()).toEqual([
        '05-05T09 Standup',
        '05-12T09 Standup',
        '05-19T09 Renamed',
        '05-26T09 Renamed'
      ])
      expect(rows().map((row) => row.recurrenceRule?.rrule)).toEqual([
        'FREQ=WEEKLY;BYDAY=TU;COUNT=2',
        'FREQ=WEEKLY;BYDAY=TU;COUNT=2'
      ])
    })

    it('edits the whole series when the occurrence is the first one', () => {
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(5),
        scope: 'following',
        title: 'All'
      })

      expect(rows()).toHaveLength(1)
      expect(shown().every((line) => line.endsWith('All'))).toBe(true)
    })

    it('deletes the occurrence and every later one, with their overrides', () => {
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(26),
        scope: 'this',
        title: 'late'
      })
      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(19), scope: 'following' })

      expect(shown()).toEqual(['05-05T09 Standup', '05-12T09 Standup'])
      expect(rows()).toHaveLength(1)
    })
  })

  describe('all events', () => {
    it('moves every occurrence like the dragged one and keeps overrides and cancellations attached', () => {
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(19),
        scope: 'this',
        title: 'Kept'
      })
      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(26), scope: 'this' })

      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(12),
        scope: 'all',
        startAt: TUE(12, 14),
        endAt: TUE(12, 15)
      })

      expect(shown()).toEqual(['05-05T14 Standup', '05-12T14 Standup', '05-19T09 Kept'])
      const override = rows().find((row) => row.parentEventId === seriesId)!
      expect(override.originalStartTime).toBe(TUE(19, 14))
    })

    it('renames the series without moving it', () => {
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(12),
        scope: 'all',
        title: 'Sync'
      })

      expect(shown()).toEqual(['05-05T09 Sync', '05-12T09 Sync', '05-19T09 Sync', '05-26T09 Sync'])
    })

    it('stops repeating: the edited occurrence is left, without the edits and cancellations', () => {
      updateEventOccurrence(db, { seriesId, originalStartTime: TUE(19), scope: 'this', title: 'x' })
      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(26), scope: 'this' })

      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(12),
        scope: 'all',
        recurrenceRule: null
      })

      expect(shown()).toEqual(['05-12T09 Standup'])
      expect(rows()).toHaveLength(1)
      // Explicit empties, not null: sync applies both fields with `??` (§13.7.17).
      expect(rows()[0]).toMatchObject({ recurrenceRule: {}, recurrenceExceptions: [] })
    })

    it('stops repeating at the times the edit gave the occurrence', () => {
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(12),
        scope: 'all',
        recurrenceRule: null,
        startAt: TUE(14, 15),
        endAt: TUE(14, 16)
      })

      expect(shown()).toEqual(['05-14T15 Standup'])
    })

    it('stops repeating on every device: the clear survives the sync apply rule', () => {
      const peer = createTestDataDb()
      const ctx = { db: peer.db as unknown as DrizzleDb, emit: vi.fn() }
      const send = (clock: Record<string, number>): void => {
        const payload = calendarEventHandler.schema.parse(
          JSON.parse(
            calendarEventHandler.buildPushPayload(dbResult.db as unknown as DrizzleDb, seriesId)!
          )
        )
        calendarEventHandler.applyUpsert(ctx, seriesId, payload, clock)
      }
      try {
        deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(26), scope: 'this' })
        send({ a: 1 })
        expect(peer.db.select().from(calendarEvents).get()).toMatchObject({
          recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TU' },
          recurrenceExceptions: [TUE(26)]
        })

        updateCalendarEvent(db, { id: seriesId, recurrenceRule: null })
        send({ a: 2 })

        const onPeer = peer.db.select().from(calendarEvents).get()!
        expect(seriesRrule(onPeer)).toBeNull()
        expect(onPeer.recurrenceExceptions).toEqual([])
      } finally {
        peer.close()
      }
    })

    it('deletes the series and its overrides', () => {
      updateEventOccurrence(db, { seriesId, originalStartTime: TUE(19), scope: 'this', title: 'x' })
      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(12), scope: 'all' })

      expect(shown()).toEqual([])
      expect(rows()).toHaveLength(0)
    })
  })

  describe('scopes a series allows', () => {
    function connectGoogle(): void {
      dbResult.db
        .insert(calendarSources)
        .values({
          id: 'google-account',
          provider: 'google',
          kind: 'account',
          remoteId: 'me@example.com',
          title: 'me@example.com'
        })
        .run()
    }

    it('allows every scope while no connected provider pushes the series', () => {
      expect(getEventSeriesScopes(db, { seriesId })).toEqual({ editThisBlockedBy: null })
      expect(
        updateEventOccurrence(db, {
          seriesId,
          originalStartTime: TUE(12),
          scope: 'this',
          title: 'x'
        })
      ).not.toBeNull()
    })

    it('refuses an edit of one occurrence when Google gets the series, and keeps the rest', () => {
      connectGoogle()
      expect(getEventSeriesScopes(db, { seriesId })).toEqual({ editThisBlockedBy: 'google' })

      expect(() =>
        updateEventOccurrence(db, {
          seriesId,
          originalStartTime: TUE(12),
          scope: 'this',
          title: 'x'
        })
      ).toThrow(EditThisUnavailableError)
      expect(rows()).toHaveLength(1)

      deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(12), scope: 'this' })
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(26),
        scope: 'following',
        title: 'Later'
      })
      updateEventOccurrence(db, { seriesId, originalStartTime: TUE(5), scope: 'all', title: 'All' })

      expect(shown()).toEqual(['05-05T09 All', '05-19T09 All', '05-26T09 Later'])
    })

    it('blocks one-occurrence edits on a series bound for a CalDAV calendar', () => {
      dbResult.db
        .insert(calendarSources)
        .values({
          id: 'caldav-work',
          provider: 'caldav',
          kind: 'calendar',
          remoteId: 'https://dav.example.com/work/',
          title: 'Work'
        })
        .run()
      dbResult.db
        .update(calendarEvents)
        .set({ targetCalendarId: 'https://dav.example.com/work/' })
        .where(eq(calendarEvents.id, seriesId))
        .run()
      expect(getEventSeriesScopes(db, { seriesId })).toEqual({ editThisBlockedBy: 'caldav' })
    })
  })
})
