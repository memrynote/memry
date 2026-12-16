import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import keytar from 'keytar'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import type { CreateCalendarEventInput } from '@memry/contracts/calendar-api'
import { createTestDataDb, createTestIndexDb, type TestDatabaseResult } from '@tests/utils/test-db'
import { FakeCaldavServer } from '@tests/utils/fake-caldav-server'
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
    expect(remoteOccurrences()).toEqual([`${TUE(6)} Standup`])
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
})
