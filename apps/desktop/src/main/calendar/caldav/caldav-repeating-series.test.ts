import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import keytar from 'keytar'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import type { CreateCalendarEventInput } from '@memry/contracts/calendar-api'
import { createTestDataDb, createTestIndexDb, type TestDatabaseResult } from '@tests/utils/test-db'
import { FakeCaldavServer } from '@tests/utils/fake-caldav-server'
import { enqueueLocalSyncUpdate } from '../../sync/local-mutations'
import type { DataDb } from '../../database'
import { createCalendarEvent } from '../calendar-event-writes'
import { deleteEventOccurrence, updateEventOccurrence } from '../event-series'
import { EditThisUnavailableError } from '../event-series-scopes'
import { expandCalendarEvents, parseICalendar } from '../ical/ical-events'
import { getCalendarRangeProjection } from '../projection'
import { registerBuiltinCalendarProviders } from '../provider/builtin-providers'
import { resolveWriteRoute } from '../provider/write-routing'
import { caldavCalendarSourceId } from './caldav-accounts'
import { connectCaldavAccount } from './caldav-connect'
import { syncCaldavCalendarSource } from './caldav-sync'
import { syncLocalSourceToCaldav } from './caldav-write'

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }))
vi.mock('../../lib/logger', () => ({ createLogger: () => log }))
vi.mock('keytar', () => ({
  default: { setPassword: vi.fn(), getPassword: vi.fn(), deletePassword: vi.fn() }
}))
vi.mock('../change-events', () => ({
  emitCalendarChanged: vi.fn(),
  emitCalendarProjectionChanged: vi.fn()
}))
vi.mock('../google/local-sync-effects', () => ({ scheduleGoogleCalendarSourceSync: vi.fn() }))
vi.mock('../../sync/local-mutations', () => ({
  enqueueLocalSyncCreate: vi.fn(),
  enqueueLocalSyncUpdate: vi.fn(),
  enqueueLocalSyncDelete: vi.fn()
}))
vi.mock('../../telemetry/track', () => ({ trackMainEvent: vi.fn() }))

const WORK = '/me/calendars/work/'
const WINDOW = { startAt: '2026-10-01T00:00:00.000Z', endAt: '2026-12-01T00:00:00.000Z' }
// Tuesdays in October 2026 at 09:00 Berlin: CEST (UTC+2) until the 25th, CET (UTC+1) after.
const TUE = (day: number, utcHour = day < 25 ? 7 : 8): string =>
  new Date(Date.UTC(2026, 9, day, utcHour)).toISOString()

/**
 * A repeating event written to CalDAV (#7731): every write a scope makes lands
 * in the stored iCalendar object, and a client expanding that object sees
 * exactly the occurrences Memry shows.
 */
describe('a repeating event on CalDAV', () => {
  let dbResult: TestDatabaseResult
  let indexResult: TestDatabaseResult
  let db: DataDb
  let server: FakeCaldavServer
  let collection: string
  const secrets = new Map<string, string>()
  const originalTz = process.env.TZ

  beforeEach(async () => {
    // The projection names all-day days by local midnight; the readers by UTC midnight.
    process.env.TZ = 'UTC'
    registerBuiltinCalendarProviders()
    dbResult = createTestDataDb()
    indexResult = createTestIndexDb()
    db = dbResult.db as unknown as DataDb
    secrets.clear()
    vi.mocked(keytar.setPassword).mockImplementation(async (service, account, value) => {
      secrets.set(`${service}:${account}`, value)
    })
    vi.mocked(keytar.getPassword).mockImplementation(
      async (service, account) => secrets.get(`${service}:${account}`) ?? null
    )
    server = new FakeCaldavServer({
      host: 'dav.example.org',
      username: 'me',
      password: 'app-password',
      calendars: [{ path: WORK, displayName: 'Work' }]
    })
    await connectCaldavAccount(
      db,
      { serverUrl: 'https://dav.example.org/', username: 'me', password: 'app-password' },
      { fetchImpl: server.fetch }
    )
    collection = server.collectionUrl(WORK)
  })

  afterEach(() => {
    dbResult.close()
    indexResult.close()
    process.env.TZ = originalTz
  })

  function createSeries(input: Partial<CreateCalendarEventInput> = {}): string {
    return createCalendarEvent(db, {
      title: 'Standup',
      startAt: TUE(6),
      endAt: new Date(Date.parse(TUE(6)) + 3_600_000).toISOString(),
      timezone: 'Europe/Berlin',
      isAllDay: false,
      recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=8' },
      targetCalendarId: collection,
      ...input
    }).id
  }

  /** Push every Memry event to CalDAV, as the local sync effects do after each write. */
  async function pushAll(): Promise<void> {
    const ids = [
      ...dbResult.db
        .select({ id: calendarEvents.id })
        .from(calendarEvents)
        .all()
        .map((row) => row.id),
      ...dbResult.db
        .select({ id: calendarBindings.sourceId })
        .from(calendarBindings)
        .all()
        .map((row) => row.id)
    ]
    for (const id of new Set(ids)) {
      const target = { sourceType: 'event' as const, sourceId: id }
      await syncLocalSourceToCaldav(db, target, resolveWriteRoute(db, target), {
        fetchImpl: server.fetch
      })
    }
  }

  /** The VEVENT lines of the object bound to a Memry event, unfolded. */
  function stored(eventId: string): string[] {
    const binding = dbResult.db
      .select()
      .from(calendarBindings)
      .all()
      .find((row) => row.sourceId === eventId && !row.archivedAt)
    if (!binding) throw new Error(`${eventId} is not on CalDAV`)
    const data = server.getObject(WORK, binding.remoteEventId.slice(collection.length))!.data
    return data.replace(/\r\n[ \t]/g, '').split('\r\n')
  }

  /** What a CalDAV client sees: every stored object expanded over the window. */
  function remoteOccurrences(): string[] {
    return server
      .listObjectNames(WORK)
      .flatMap((name) =>
        expandCalendarEvents(parseICalendar(server.getObject(WORK, name)!.data), WINDOW)
      )
      .map((instance) => `${instance.startAt} ${instance.title}`)
      .toSorted()
  }

  function memryOccurrences(): string[] {
    return getCalendarRangeProjection(
      db,
      indexResult.db,
      { ...WINDOW, includeUnselectedSources: false },
      []
    )
      .items.filter((item) => item.sourceType === 'event')
      .map((item) => `${item.startAt} ${item.title}`)
      .toSorted()
  }

  it('creates the series with its rule, on the wall clock of its zone', async () => {
    const seriesId = createSeries()
    await pushAll()

    expect(stored(seriesId)).toEqual(
      expect.arrayContaining([
        'DTSTART;TZID=Europe/Berlin:20261006T090000',
        'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8'
      ])
    )
    expect(remoteOccurrences()).toHaveLength(8)
    expect(remoteOccurrences()).toEqual(memryOccurrences())
  })

  it('cancels one timed occurrence with an EXDATE in the series zone', async () => {
    const seriesId = createSeries()
    await pushAll()

    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(27), scope: 'this' })
    await pushAll()

    expect(stored(seriesId)).toContain('EXDATE;TZID=Europe/Berlin:20261027T090000')
    expect(remoteOccurrences()).not.toContain(`${TUE(27)} Standup`)
    expect(remoteOccurrences()).toEqual(memryOccurrences())
  })

  it('cancels one all-day occurrence with an EXDATE date', async () => {
    const seriesId = createSeries({
      startAt: '2026-10-06T00:00:00.000Z',
      endAt: '2026-10-07T00:00:00.000Z',
      isAllDay: true
    })
    await pushAll()

    deleteEventOccurrence(db, {
      seriesId,
      originalStartTime: '2026-10-13T00:00:00.000Z',
      scope: 'this'
    })
    await pushAll()

    expect(stored(seriesId)).toEqual(
      expect.arrayContaining(['DTSTART;VALUE=DATE:20261006', 'EXDATE;VALUE=DATE:20261013'])
    )
    expect(remoteOccurrences()).toHaveLength(7)
    expect(remoteOccurrences()).toEqual(memryOccurrences())
  })

  it('splits the series for this and following: UNTIL on the original, a new series after', async () => {
    const seriesId = createSeries()
    await pushAll()
    deleteEventOccurrence(db, {
      seriesId,
      originalStartTime: '2026-11-03T08:00:00.000Z',
      scope: 'this'
    })

    // Tue 20 Oct moves to Wed 21 Oct, 10:00, and is renamed, with everything after it.
    const next = updateEventOccurrence(db, {
      seriesId,
      originalStartTime: TUE(20),
      scope: 'following',
      title: 'Standup (new room)',
      startAt: new Date(Date.UTC(2026, 9, 21, 8)).toISOString(),
      endAt: new Date(Date.UTC(2026, 9, 21, 9)).toISOString()
    })!
    await pushAll()

    expect(stored(seriesId)).toContain('RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=2')
    expect(stored(seriesId).some((line) => line.startsWith('EXDATE'))).toBe(false)
    expect(stored(next.id)).toEqual(
      expect.arrayContaining([
        'SUMMARY:Standup (new room)',
        'DTSTART;TZID=Europe/Berlin:20261021T100000',
        'RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=6',
        'EXDATE;TZID=Europe/Berlin:20261104T100000'
      ])
    )
    expect(remoteOccurrences()).toEqual(memryOccurrences())
    expect(remoteOccurrences()).toHaveLength(7)
  })

  it('ends an open series with UNTIL in UTC', async () => {
    const seriesId = createSeries({ recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TU' } })
    await pushAll()

    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(27), scope: 'following' })
    await pushAll()

    expect(stored(seriesId)).toContain('RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261027T075959Z')
    expect(remoteOccurrences()).toEqual(memryOccurrences())
    expect(remoteOccurrences()).toHaveLength(3)
  })

  it('moves every occurrence for all events: DTSTART, weekday and exceptions shift together', async () => {
    const seriesId = createSeries()
    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(27), scope: 'this' })
    await pushAll()

    // Drag Tue 13 Oct 09:00 to Thu 15 Oct 14:00.
    updateEventOccurrence(db, {
      seriesId,
      originalStartTime: TUE(13),
      scope: 'all',
      startAt: new Date(Date.UTC(2026, 9, 15, 12)).toISOString(),
      endAt: new Date(Date.UTC(2026, 9, 15, 13)).toISOString(),
      timezone: 'Europe/Berlin',
      isAllDay: false
    })
    await pushAll()

    expect(stored(seriesId)).toEqual(
      expect.arrayContaining([
        'DTSTART;TZID=Europe/Berlin:20261008T140000',
        'RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=8',
        'EXDATE;TZID=Europe/Berlin:20261029T140000'
      ])
    )
    expect(remoteOccurrences()).toEqual(memryOccurrences())
    expect(remoteOccurrences()).toHaveLength(7)
  })

  it('stops repeating for all events: the rule and its exceptions leave the object', async () => {
    const seriesId = createSeries()
    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(13), scope: 'this' })
    await pushAll()

    updateEventOccurrence(db, {
      seriesId,
      originalStartTime: TUE(20),
      scope: 'all',
      recurrenceRule: null
    })
    await pushAll()

    expect(stored(seriesId).filter((line) => /^(RRULE|EXDATE)/.test(line))).toEqual([])
    expect(remoteOccurrences()).toEqual([`${TUE(20)} Standup`])
  })

  it('deletes the whole series object for all events', async () => {
    const seriesId = createSeries()
    await pushAll()

    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(20), scope: 'all' })
    await pushAll()

    expect(server.listObjectNames(WORK)).toEqual([])
  })

  it('refuses an edit of one occurrence, which the object could not carry', async () => {
    const seriesId = createSeries()
    await pushAll()

    expect(() =>
      updateEventOccurrence(db, {
        seriesId,
        originalStartTime: TUE(20),
        scope: 'this',
        title: 'Just this one'
      })
    ).toThrow(EditThisUnavailableError)
  })

  /** Another client rewrites the stored object of a Memry event. */
  function editRemotely(eventId: string, edit: (data: string) => string): void {
    const binding = dbResult.db
      .select()
      .from(calendarBindings)
      .all()
      .find((row) => row.sourceId === eventId && !row.archivedAt)!
    const name = binding.remoteEventId.slice(collection.length)
    server.putObject(WORK, name, edit(server.getObject(WORK, name)!.data))
  }

  async function pull(): Promise<void> {
    await syncCaldavCalendarSource(db, caldavCalendarSourceId(collection), {
      fetchImpl: server.fetch,
      now: () => new Date('2026-10-01T08:00:00.000Z')
    })
  }

  function seriesRow(id: string) {
    return dbResult.db
      .select()
      .from(calendarEvents)
      .all()
      .find((row) => row.id === id)!
  }

  it('keeps an occurrence deleted in another client deleted through the next push', async () => {
    const seriesId = createSeries()
    await pushAll()
    editRemotely(seriesId, (data) =>
      data.replace(
        'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8',
        'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8\r\nEXDATE;TZID=Europe/Berlin:20261027T090000'
      )
    )
    vi.mocked(enqueueLocalSyncUpdate).mockClear()

    await pull()

    expect(seriesRow(seriesId).recurrenceExceptions).toEqual([TUE(27)])
    expect(enqueueLocalSyncUpdate).toHaveBeenCalledWith(
      'calendar_event',
      seriesId,
      expect.arrayContaining(['recurrenceExceptions'])
    )
    expect(memryOccurrences()).not.toContain(`${TUE(27)} Standup`)

    updateEventOccurrence(db, { seriesId, originalStartTime: TUE(6), scope: 'all', title: 'Sync' })
    await pushAll()

    expect(stored(seriesId)).toContain('EXDATE;TZID=Europe/Berlin:20261027T090000')
    expect(remoteOccurrences()).toEqual(memryOccurrences())
    expect(remoteOccurrences()).toHaveLength(7)
  })

  it('keeps an occurrence deleted in another client when a local edit races it', async () => {
    const seriesId = createSeries()
    await pushAll()
    editRemotely(seriesId, (data) =>
      data.replace(
        'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8',
        'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8\r\nEXDATE;TZID=Europe/Berlin:20261027T090000'
      )
    )

    // No pull in between: the push meets a changed ETag and merges first.
    updateEventOccurrence(db, { seriesId, originalStartTime: TUE(6), scope: 'all', title: 'Sync' })
    await pushAll()

    expect(stored(seriesId)).toContain('EXDATE;TZID=Europe/Berlin:20261027T090000')
    expect(stored(seriesId)).toContain('SUMMARY:Sync')
    expect(remoteOccurrences()).toEqual(memryOccurrences())
  })

  it('does not bring back an old-time cancellation when a local move races a remote edit', async () => {
    const seriesId = createSeries()
    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(27), scope: 'this' })
    await pushAll()
    editRemotely(seriesId, (data) => data.replace('SUMMARY:Standup', 'SUMMARY:Standup (room 2)'))

    // Every occurrence moves to Thursday; the cancelled Tue 27 Oct becomes Thu 29 Oct.
    updateEventOccurrence(db, {
      seriesId,
      originalStartTime: TUE(13),
      scope: 'all',
      startAt: new Date(Date.UTC(2026, 9, 15, 7)).toISOString(),
      endAt: new Date(Date.UTC(2026, 9, 15, 8)).toISOString(),
      timezone: 'Europe/Berlin',
      isAllDay: false
    })
    await pushAll()

    expect(seriesRow(seriesId).recurrenceExceptions).toEqual(['2026-10-29T08:00:00.000Z'])
    expect(stored(seriesId)).toContain('SUMMARY:Standup (room 2)')
    expect(stored(seriesId).filter((line) => line.startsWith('EXDATE'))).toEqual([
      'EXDATE;TZID=Europe/Berlin:20261029T090000'
    ])
    expect(remoteOccurrences()).toEqual(memryOccurrences())
  })

  it('takes a rule changed in another client', async () => {
    const seriesId = createSeries()
    await pushAll()
    editRemotely(seriesId, (data) => data.replace('COUNT=8', 'COUNT=3'))

    await pull()

    expect(seriesRow(seriesId).recurrenceRule).toEqual({ rrule: 'FREQ=WEEKLY;BYDAY=TU;COUNT=3' })
    expect(memryOccurrences()).toHaveLength(3)
  })

  it('drops an occurrence edited elsewhere once an all-events move leaves it nowhere to go', async () => {
    const seriesId = createSeries()
    await pushAll()
    // Apple Calendar moves Tue 20 Oct to 15:00: an override component.
    editRemotely(seriesId, (data) => {
      const uid = /UID:(.+)\r\n/.exec(data)![1]
      const override = [
        'BEGIN:VEVENT',
        `UID:${uid}`,
        'RECURRENCE-ID;TZID=Europe/Berlin:20261020T090000',
        'DTSTART;TZID=Europe/Berlin:20261020T150000',
        'DTEND;TZID=Europe/Berlin:20261020T160000',
        'SUMMARY:Standup (late)',
        'DTSTAMP:20261001T000000Z',
        'END:VEVENT'
      ].join('\r\n')
      return data.replace('END:VCALENDAR', `${override}\r\nEND:VCALENDAR`)
    })
    log.info.mockClear()
    await pull()
    expect(log.info).toHaveBeenCalledWith(
      'Edits to single occurrences of a repeating event are not applied',
      { eventId: seriesId, recurrenceIds: ['2026-10-20T09:00:00'] }
    )

    // A rename leaves every occurrence where it was: the override stays.
    updateEventOccurrence(db, { seriesId, originalStartTime: TUE(6), scope: 'all', title: 'Sync' })
    await pushAll()
    expect(stored(seriesId)).toContain('RECURRENCE-ID;TZID=Europe/Berlin:20261020T090000')

    // Moving every occurrence to Thursday leaves no Tue 20 Oct to replace.
    updateEventOccurrence(db, {
      seriesId,
      originalStartTime: TUE(13),
      scope: 'all',
      startAt: new Date(Date.UTC(2026, 9, 15, 7)).toISOString(),
      endAt: new Date(Date.UTC(2026, 9, 15, 8)).toISOString(),
      timezone: 'Europe/Berlin',
      isAllDay: false
    })
    await pushAll()

    expect(stored(seriesId).some((line) => line.startsWith('RECURRENCE-ID'))).toBe(false)
    expect(log.info).toHaveBeenCalledWith('Dropped an edited occurrence the series no longer has', {
      uid: expect.any(String),
      recurrenceId: TUE(20)
    })
    expect(remoteOccurrences()).toEqual(memryOccurrences())
  })

  it('pulls its own series back without mirroring its occurrences', async () => {
    const seriesId = createSeries()
    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(13), scope: 'this' })
    await pushAll()

    await syncCaldavCalendarSource(db, caldavCalendarSourceId(collection), {
      fetchImpl: server.fetch,
      now: () => new Date('2026-10-01T08:00:00.000Z')
    })

    expect(dbResult.db.select().from(calendarExternalEvents).all()).toEqual([])
    expect(memryOccurrences()).toHaveLength(7)
  })

  it('keeps a remote EXDATE at the new time when a 412 merges a remote time move', async () => {
    const seriesId = createSeries()
    await pushAll()
    // Another client moves the series from 09:00 to 11:00 Berlin and cancels Tue 27 Oct at 11:00.
    editRemotely(seriesId, (data) =>
      data
        .replace(
          'DTSTART;TZID=Europe/Berlin:20261006T090000',
          'DTSTART;TZID=Europe/Berlin:20261006T110000'
        )
        .replace(
          'DTEND;TZID=Europe/Berlin:20261006T100000',
          'DTEND;TZID=Europe/Berlin:20261006T120000'
        )
        .replace(
          'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8',
          'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8\r\nEXDATE;TZID=Europe/Berlin:20261027T110000'
        )
    )

    // Memry only renames the series, triggering a 412 on push.
    updateEventOccurrence(db, { seriesId, originalStartTime: TUE(6), scope: 'all', title: 'Sync' })
    await pushAll()

    expect(stored(seriesId)).toContain('DTSTART;TZID=Europe/Berlin:20261006T110000')
    expect(stored(seriesId)).toContain('EXDATE;TZID=Europe/Berlin:20261027T110000')
    expect(stored(seriesId)).toContain('SUMMARY:Sync')
    expect(remoteOccurrences()).toEqual(memryOccurrences())
    expect(remoteOccurrences()).toHaveLength(7)
  })
})
