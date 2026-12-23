import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import keytar from 'keytar'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import type { CreateCalendarEventInput } from '@memry/contracts/calendar-api'
import { createTestDataDb, createTestIndexDb, type TestDatabaseResult } from '@tests/utils/test-db'
import type { DataDb } from '../../database'
import { createCalendarEvent } from '../calendar-event-writes'
import { deleteEventOccurrence, updateEventOccurrence } from '../event-series'
import { EditThisUnavailableError } from '../event-series-scopes'
import { expandCalendarEvents, parseICalendar } from '../ical/ical-events'
import { pad, utcToWallTime } from '../ical/ical-time'
import { getCalendarRangeProjection } from '../projection'
import type { GoogleCalendarRemoteEvent } from '../types'
import { createGoogleCalendarClient } from './client'
import { mapGoogleEventToExternalEventRecord } from './mappers'
import { storeGoogleCalendarTokens } from './keychain'
import { syncGoogleCalendarSource, syncLocalSourceToGoogleCalendar } from './sync-service'

vi.mock('keytar', () => ({
  default: { setPassword: vi.fn(), getPassword: vi.fn(), deletePassword: vi.fn() }
}))
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))
vi.mock('./oauth', () => ({
  hasGoogleCalendarLocalAuth: vi.fn(async () => true),
  hasGoogleCalendarConnection: vi.fn(async () => true),
  hasAnyGoogleCalendarLocalAuth: vi.fn(async () => true),
  resolveDefaultGoogleAccountId: vi.fn(() => 'me@example.com'),
  listGoogleAccountIds: vi.fn(() => ['me@example.com'])
}))
vi.mock('./local-sync-effects', () => ({ scheduleGoogleCalendarSourceSync: vi.fn() }))
vi.mock('../change-events', () => ({
  emitCalendarChanged: vi.fn(),
  emitCalendarProjectionChanged: vi.fn()
}))
vi.mock('../../sync/local-mutations', () => ({
  enqueueLocalSyncCreate: vi.fn(),
  enqueueLocalSyncUpdate: vi.fn(),
  enqueueLocalSyncDelete: vi.fn()
}))
vi.mock('../../sync/auth-state', () => ({ isMemryUserSignedIn: vi.fn(async () => true) }))
vi.mock('../../telemetry/track', () => ({ trackMainEvent: vi.fn() }))
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }))
vi.mock('../../lib/logger', () => ({ createLogger: () => log }))

const ACCOUNT = 'me@example.com'
const CALENDAR = 'memrynote-calendar'
const WINDOW = { startAt: '2026-10-01T00:00:00.000Z', endAt: '2026-12-01T00:00:00.000Z' }
// Tuesdays in October 2026 at 09:00 Berlin: CEST (UTC+2) until the 25th, CET (UTC+1) after.
const TUE = (day: number, utcHour = day < 25 ? 7 : 8): string =>
  new Date(Date.UTC(2026, 9, day, utcHour)).toISOString()

type GoogleEvent = Record<string, unknown> & {
  id: string
  summary: string
  start: { dateTime?: string; date?: string; timeZone?: string }
  end: { dateTime?: string; date?: string; timeZone?: string }
  recurrence?: string[] | null
}

/**
 * Google Calendar's events endpoints as far as the writer uses them: POST
 * creates, PATCH replaces the fields it is sent (null clears one), DELETE
 * removes. Each request body is what the real client built.
 */
class FakeGoogleCalendar {
  readonly events = new Map<string, GoogleEvent>()
  readonly requests: Array<{ method: string; eventId: string | null; body: GoogleEvent | null }> =
    []
  private next = 0

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const match = /\/calendars\/[^/]+\/events(?:\/([^/]+))?$/.exec(url.pathname)
    if (!match) return new Response('not found', { status: 404 })
    const method = init?.method ?? 'GET'
    if (method === 'POST') this.next += 1
    const eventId =
      method === 'POST' ? `google-${this.next}` : match[1] ? decodeURIComponent(match[1]) : null
    // oxlint-disable-next-line typescript/no-base-to-string -- the client only sends string bodies
    const body = init?.body ? (JSON.parse(String(init.body)) as GoogleEvent) : null
    this.requests.push({ method, eventId, body })

    if (method === 'DELETE' && eventId) {
      this.events.delete(eventId)
      return new Response(null, { status: 204 })
    }
    if (method === 'POST' && body && eventId) return this.store({ ...body, id: eventId })
    const current = eventId ? this.events.get(eventId) : undefined
    if (!current) return new Response('gone', { status: 404 })
    const ifMatch = new Headers(init?.headers).get('If-Match')
    if (method === 'PATCH' && ifMatch && ifMatch !== current.etag) {
      return Response.json(
        { error: { code: 412, message: 'Precondition Failed' } },
        { status: 412 }
      )
    }
    if (method === 'PATCH' && body) {
      const patched: Record<string, unknown> = { ...current, ...body }
      for (const [key, value] of Object.entries(body)) if (value === null) delete patched[key]
      return this.store(patched as GoogleEvent)
    }
    return Response.json(current)
  }

  private store(event: GoogleEvent): Response {
    const stored = { ...event, etag: `"${event.id}-${this.requests.length}"` }
    this.events.set(event.id, stored)
    return Response.json(stored)
  }

  /** The last body the client sent for one event. */
  lastBody(eventId: string): GoogleEvent {
    const request = this.requests.findLast((entry) => entry.body && entry.eventId === eventId)
    if (!request?.body) throw new Error(`Nothing was sent for ${eventId}`)
    return request.body
  }
}

/** A Google event as RFC 5545 reads it: DTSTART in start.timeZone, then its recurrence lines. */
function asICalendar(event: GoogleEvent): string {
  const zone = event.start.timeZone ?? 'UTC'
  const time = (iso: string): string => {
    const wall = utcToWallTime(Date.parse(iso), zone)
    return `${pad(wall.year, 4)}${pad(wall.month)}${pad(wall.day)}T${pad(wall.hour)}${pad(wall.minute)}${pad(wall.second)}`
  }
  const date = (value: string): string => value.replace(/-/g, '')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${event.id}`,
    `SUMMARY:${event.summary}`,
    event.start.date
      ? `DTSTART;VALUE=DATE:${date(event.start.date)}`
      : `DTSTART;TZID=${zone}:${time(event.start.dateTime!)}`,
    event.end.date
      ? `DTEND;VALUE=DATE:${date(event.end.date)}`
      : `DTEND;TZID=${zone}:${time(event.end.dateTime!)}`,
    ...(event.recurrence ?? []),
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')
}

/**
 * A repeating event written to Google Calendar (#7731): every write a scope
 * makes reaches Google in the request the real client builds, and the events
 * Google then holds expand to exactly the occurrences Memry shows.
 */
describe('a repeating event on Google Calendar', () => {
  let dbResult: TestDatabaseResult
  let indexResult: TestDatabaseResult
  let db: DataDb
  let google: FakeGoogleCalendar
  const secrets = new Map<string, string>()
  const originalTz = process.env.TZ

  beforeEach(async () => {
    // The projection names all-day days by local midnight; the readers by UTC midnight.
    process.env.TZ = 'UTC'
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
    await storeGoogleCalendarTokens({
      accountId: ACCOUNT,
      accessToken: 'access-token',
      refreshToken: 'refresh-token'
    })
    google = new FakeGoogleCalendar()
    vi.stubGlobal('fetch', google.fetch)
    dbResult.db
      .insert(calendarSources)
      .values({
        id: 'google-calendar:memrynote',
        provider: 'google',
        kind: 'calendar',
        accountId: ACCOUNT,
        remoteId: CALENDAR,
        title: 'memrynote',
        isSelected: true,
        isMemryManaged: true
      })
      .run()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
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
      ...input
    }).id
  }

  /** Push every Memry event to Google, as the local sync effects do after each write. */
  async function pushAll(): Promise<void> {
    const client = createGoogleCalendarClient({ accountId: ACCOUNT })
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
      await syncLocalSourceToGoogleCalendar(db, { sourceType: 'event', sourceId: id }, { client })
    }
  }

  function googleIdOf(eventId: string): string {
    const binding = dbResult.db
      .select()
      .from(calendarBindings)
      .all()
      .find((row) => row.sourceId === eventId && !row.archivedAt)
    if (!binding) throw new Error(`${eventId} is not on Google`)
    return binding.remoteEventId
  }

  function sent(eventId: string): GoogleEvent {
    return google.lastBody(googleIdOf(eventId))
  }

  function googleOccurrences(): string[] {
    return [...google.events.values()]
      .flatMap((event) => expandCalendarEvents(parseICalendar(asICalendar(event)), WINDOW))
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

    expect(google.requests.map((request) => request.method)).toEqual(['POST'])
    expect(sent(seriesId)).toMatchObject({
      start: { dateTime: TUE(6), timeZone: 'Europe/Berlin' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8']
    })
    expect(googleOccurrences()).toHaveLength(8)
    expect(googleOccurrences()).toEqual(memryOccurrences())
  })

  it('cancels one timed occurrence with an EXDATE in the series zone', async () => {
    const seriesId = createSeries()
    await pushAll()

    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(27), scope: 'this' })
    await pushAll()

    expect(google.requests.at(-1)?.method).toBe('PATCH')
    expect(sent(seriesId).recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8',
      'EXDATE;TZID=Europe/Berlin:20261027T090000'
    ])
    expect(googleOccurrences()).toEqual(memryOccurrences())
    expect(googleOccurrences()).toHaveLength(7)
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

    expect(sent(seriesId)).toMatchObject({
      start: { date: '2026-10-06' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8', 'EXDATE;VALUE=DATE:20261013']
    })
    expect(googleOccurrences()).toEqual(memryOccurrences())
    expect(googleOccurrences()).toHaveLength(7)
  })

  it('splits the series for this and following: the original is cut, a new series is created', async () => {
    const seriesId = createSeries()
    deleteEventOccurrence(db, {
      seriesId,
      originalStartTime: '2026-11-03T08:00:00.000Z',
      scope: 'this'
    })
    await pushAll()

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

    expect(sent(seriesId).recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=2'])
    expect(sent(next.id)).toMatchObject({
      summary: 'Standup (new room)',
      start: { dateTime: '2026-10-21T08:00:00.000Z', timeZone: 'Europe/Berlin' },
      recurrence: [
        'RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=6',
        'EXDATE;TZID=Europe/Berlin:20261104T100000'
      ]
    })
    expect(googleOccurrences()).toEqual(memryOccurrences())
    expect(googleOccurrences()).toHaveLength(7)
  })

  it('ends an open series with UNTIL in UTC', async () => {
    const seriesId = createSeries({ recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TU' } })
    await pushAll()

    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(27), scope: 'following' })
    await pushAll()

    expect(sent(seriesId).recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261027T075959Z'])
    expect(googleOccurrences()).toEqual(memryOccurrences())
    expect(googleOccurrences()).toHaveLength(3)
  })

  it('moves every occurrence for all events: start, weekday and exceptions shift together', async () => {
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

    expect(sent(seriesId)).toMatchObject({
      start: { dateTime: '2026-10-08T12:00:00.000Z', timeZone: 'Europe/Berlin' },
      recurrence: [
        'RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=8',
        'EXDATE;TZID=Europe/Berlin:20261029T140000'
      ]
    })
    expect(googleOccurrences()).toEqual(memryOccurrences())
    expect(googleOccurrences()).toHaveLength(7)
  })

  it('stops repeating for all events: an empty recurrence clears the rule Google holds', async () => {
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

    expect(sent(seriesId).recurrence).toEqual([])
    // The single event that is left is the edited occurrence.
    expect(googleOccurrences()).toEqual([`${TUE(20)} Standup`])
    expect(googleOccurrences()).toEqual(memryOccurrences())

    // Pushed again unchanged, it sends no recurrence at all.
    dbResult.db.update(calendarEvents).set({ title: 'Standup once' }).run()
    await pushAll()
    expect(sent(seriesId)).not.toHaveProperty('recurrence')
  })

  it('deletes the whole series for all events', async () => {
    const seriesId = createSeries()
    await pushAll()

    deleteEventOccurrence(db, { seriesId, originalStartTime: TUE(20), scope: 'all' })
    await pushAll()

    expect(google.requests.at(-1)?.method).toBe('DELETE')
    expect(google.events.size).toBe(0)
  })

  it('refuses an edit of one occurrence, which Google would get as a separate event', async () => {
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

  /** One occurrence as a listing returns it: Google expands every series (singleEvents=true). */
  function occurrence(
    recurringEventId: string,
    originalStart: string,
    changes: Partial<GoogleCalendarRemoteEvent> = {}
  ): GoogleCalendarRemoteEvent {
    const id = `${recurringEventId}_${originalStart.replace(/[-:.]/g, '')}`
    return {
      id,
      calendarId: CALENDAR,
      title: 'Standup',
      description: null,
      location: null,
      startAt: originalStart,
      endAt: new Date(Date.parse(originalStart) + 3_600_000).toISOString(),
      isAllDay: false,
      timezone: 'Europe/Berlin',
      status: 'confirmed',
      etag: '"instance"',
      updatedAt: null,
      attendees: null,
      reminders: null,
      visibility: null,
      colorId: null,
      conferenceData: null,
      recurringEventId,
      originalStartTime: originalStart,
      raw: { id, recurringEventId },
      ...changes
    }
  }

  async function pull(events: GoogleCalendarRemoteEvent[]): Promise<void> {
    await syncGoogleCalendarSource(db, 'google-calendar:memrynote', {
      client: { listEvents: async () => ({ events, nextSyncCursor: 'cursor' }) }
    })
  }

  function seriesRow(id: string) {
    return dbResult.db
      .select()
      .from(calendarEvents)
      .all()
      .find((row) => row.id === id)!
  }

  it('pulls the occurrences of its own series back without mirroring them', async () => {
    const seriesId = createSeries()
    await pushAll()
    const googleId = googleIdOf(seriesId)

    await pull([
      occurrence(googleId, TUE(6)),
      occurrence(googleId, TUE(13)),
      occurrence('someone-elses-series', TUE(14))
    ])

    const mirrored = dbResult.db.select().from(calendarExternalEvents).all()
    expect(mirrored.map((row) => row.remoteEventId)).toEqual([
      occurrence('someone-elses-series', TUE(14)).id
    ])
    expect(memryOccurrences()).toHaveLength(8)
  })

  it('shows an occurrence once when an older build or iOS mirrored it, and archives that copy', async () => {
    const seriesId = createSeries()
    await pushAll()
    const mirroredElsewhere = occurrence(googleIdOf(seriesId), TUE(13))
    // Synced in from a device that mirrors every occurrence Google lists.
    dbResult.db
      .insert(calendarExternalEvents)
      .values(
        mapGoogleEventToExternalEventRecord(
          'google-calendar:memrynote',
          mirroredElsewhere,
          '2026-10-01T00:00:00.000Z'
        )
      )
      .run()
    const shownOn13 = (): string[] =>
      getCalendarRangeProjection(
        db,
        indexResult.db,
        { ...WINDOW, includeUnselectedSources: false },
        []
      )
        .items.filter((item) => item.startAt === TUE(13))
        .map((item) => item.sourceType)

    expect(shownOn13()).toEqual(['event'])

    await pull([mirroredElsewhere])

    expect(dbResult.db.select().from(calendarExternalEvents).get()?.archivedAt).toBeTruthy()
    expect(shownOn13()).toEqual(['event'])
  })

  const changedInGoogle = (): unknown[][] =>
    log.warn.mock.calls.filter(
      ([message]) =>
        message === 'An occurrence changed in Google is not applied to its Memry series'
    )

  it('changes nothing in Memry for an occurrence cancelled or edited in Google, and logs it', async () => {
    const seriesId = createSeries()
    await pushAll()
    const googleId = googleIdOf(seriesId)
    const unchanged = seriesRow(seriesId)
    log.warn.mockClear()

    await pull([
      occurrence(googleId, TUE(13), { startAt: '2026-10-13T13:00:00.000Z' }),
      occurrence(googleId, TUE(20), { status: 'cancelled' }),
      occurrence(googleId, TUE(27))
    ])

    expect(seriesRow(seriesId)).toEqual(unchanged)
    expect(memryOccurrences()).toHaveLength(8)
    expect(changedInGoogle()).toEqual([
      [
        'An occurrence changed in Google is not applied to its Memry series',
        { seriesId, originalStartTime: TUE(13), status: 'confirmed' }
      ],
      [
        'An occurrence changed in Google is not applied to its Memry series',
        { seriesId, originalStartTime: TUE(20), status: 'cancelled' }
      ]
    ])
    expect(dbResult.db.select().from(calendarExternalEvents).all()).toEqual([])
  })

  it('keeps the series across timed and all-day switches and warns about changed instances', async () => {
    const seriesId = createSeries()
    await pushAll()
    const googleId = googleIdOf(seriesId)
    const timed = memryOccurrences().map((entry) => entry.split(' ')[0])

    updateEventOccurrence(db, {
      seriesId,
      originalStartTime: TUE(6),
      scope: 'all',
      startAt: '2026-10-06T00:00:00.000Z',
      endAt: '2026-10-07T00:00:00.000Z',
      isAllDay: true
    })
    await pushAll()
    const allDay = memryOccurrences()
    const unchanged = seriesRow(seriesId)
    expect(unchanged.isAllDay).toBe(true)

    // Google then lists every old timed occurrence as cancelled, and the all-day ones.
    await pull([
      ...timed.map((start) => occurrence(googleId, start, { status: 'cancelled' })),
      ...timed.map((start) => {
        const day = `${start.slice(0, 10)}T00:00:00.000Z`
        return occurrence(googleId, day, { isAllDay: true, endAt: null })
      })
    ])

    expect(seriesRow(seriesId)).toEqual(unchanged)
    expect(memryOccurrences()).toEqual(allDay)
    expect(allDay).toHaveLength(8)
    expect(googleOccurrences()).toEqual(allDay)

    const midnight = '2026-10-06T00:00:00.000Z'
    log.warn.mockClear()
    await pull([occurrence(googleId, midnight, { startAt: TUE(6) })])
    expect(changedInGoogle().map((call) => call[1])).toEqual([
      { seriesId, originalStartTime: midnight, status: 'confirmed' }
    ])
    expect(seriesRow(seriesId)).toEqual(unchanged)

    updateEventOccurrence(db, {
      seriesId,
      originalStartTime: midnight,
      scope: 'all',
      startAt: TUE(6),
      endAt: TUE(6, 8),
      isAllDay: false
    })
    await pushAll()
    const restored = seriesRow(seriesId)
    expect(restored.isAllDay).toBe(false)
    log.warn.mockClear()
    await pull([occurrence(googleId, midnight, { isAllDay: true, status: 'cancelled' })])
    expect(changedInGoogle().map((call) => call[1])).toEqual([
      { seriesId, originalStartTime: midnight, status: 'cancelled' }
    ])
    expect(seriesRow(seriesId)).toEqual(restored)
    expect(googleOccurrences()).toEqual(memryOccurrences())
  })

  it('leaves a series whose rule was changed in Google alone, and logs when its push replaces it', async () => {
    const seriesId = createSeries()
    await pushAll()
    const googleId = googleIdOf(seriesId)
    const tuesdays = memryOccurrences().map((entry) => entry.split(' ')[0])
    const DAY = 86_400_000
    // In Google, every Tuesday becomes a Wednesday: the rule and the start change.
    const before = google.events.get(googleId)!
    google.events.set(googleId, {
      ...before,
      start: {
        dateTime: new Date(Date.parse(TUE(6)) + DAY).toISOString(),
        timeZone: 'Europe/Berlin'
      },
      end: {
        dateTime: new Date(Date.parse(TUE(6)) + DAY + 3_600_000).toISOString(),
        timeZone: 'Europe/Berlin'
      },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=8'],
      etag: '"edited-in-google"'
    })
    const unchanged = seriesRow(seriesId)

    // The listing then cancels every Tuesday and lists the Wednesdays.
    await pull([
      ...tuesdays.map((start) => occurrence(googleId, start, { status: 'cancelled' })),
      ...tuesdays.map((start) =>
        occurrence(googleId, new Date(Date.parse(start) + DAY).toISOString())
      )
    ])

    expect(seriesRow(seriesId)).toEqual(unchanged)
    expect(memryOccurrences()).toHaveLength(8)

    // The next Memry edit meets Google's version (412). Memry keeps its whole
    // series rather than Google's start under its own rule, and says so.
    updateEventOccurrence(db, { seriesId, originalStartTime: TUE(13), scope: 'all', title: 'Sync' })
    await pushAll()

    expect(seriesRow(seriesId).startAt).toBe(TUE(6))
    expect(log.warn).toHaveBeenCalledWith(
      "A provider changed how a Memry series repeats; Memry's series replaces it",
      expect.objectContaining({ eventId: seriesId, remoteRule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=8' })
    )
    expect(sent(seriesId)).toMatchObject({
      start: { dateTime: TUE(6) },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8']
    })
    expect(googleOccurrences()).toEqual(memryOccurrences())
    expect(googleOccurrences()).toHaveLength(8)
  })

  it('keeps its own start when its rule changed locally and the push meets an edit from Google', async () => {
    const seriesId = createSeries()
    await pushAll()
    const googleId = googleIdOf(seriesId)
    google.events.set(googleId, {
      ...google.events.get(googleId)!,
      summary: 'Standup (Google)',
      etag: '"renamed-in-google"'
    })
    log.warn.mockClear()

    // Every occurrence moves to Thursday: the rule and the start change together.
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

    expect(seriesRow(seriesId)).toMatchObject({
      title: 'Standup (Google)',
      startAt: '2026-10-08T07:00:00.000Z',
      recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TH;COUNT=8' }
    })
    expect(sent(seriesId)).toMatchObject({
      start: { dateTime: '2026-10-08T07:00:00.000Z' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=8']
    })
    expect(log.warn).not.toHaveBeenCalledWith(
      "A provider changed how a Memry series repeats; Memry's series replaces it",
      expect.anything()
    )
    expect(googleOccurrences()).toEqual(memryOccurrences())
  })

  it('keeps the edited occurrence date on a 412 after removing repeat locally', async () => {
    const seriesId = createSeries()
    await pushAll()
    const googleId = googleIdOf(seriesId)
    google.events.set(googleId, {
      ...google.events.get(googleId)!,
      summary: 'Standup (Google)',
      etag: '"renamed-in-google"'
    })
    log.warn.mockClear()

    // Stop repeating on Tue 20 Oct via "All events": leaves one single event on Oct 20.
    updateEventOccurrence(db, {
      seriesId,
      originalStartTime: TUE(20),
      scope: 'all',
      recurrenceRule: null
    })
    await pushAll()

    expect(seriesRow(seriesId)).toMatchObject({
      title: 'Standup (Google)',
      startAt: TUE(20),
      recurrenceRule: {}
    })
    expect(sent(seriesId)).toMatchObject({
      start: { dateTime: TUE(20) },
      recurrence: []
    })
    expect(googleOccurrences()).toEqual([`${TUE(20)} Standup (Google)`])
    expect(googleOccurrences()).toEqual(memryOccurrences())
  })

  it('scopes projection duplicate hiding to the bound remote calendar id', async () => {
    const seriesId = createSeries()
    await pushAll()
    const googleId = googleIdOf(seriesId)

    dbResult.db
      .insert(calendarSources)
      .values({
        id: 'google-calendar:other',
        provider: 'google',
        kind: 'calendar',
        accountId: ACCOUNT,
        remoteId: 'other-calendar',
        title: 'Other',
        isSelected: true,
        isMemryManaged: false
      })
      .run()

    const sameSeriesOtherCalendar = occurrence(googleId, TUE(13), {
      calendarId: 'other-calendar',
      title: 'Shared invite'
    })
    dbResult.db
      .insert(calendarExternalEvents)
      .values(
        mapGoogleEventToExternalEventRecord(
          'google-calendar:other',
          sameSeriesOtherCalendar,
          '2026-10-01T00:00:00.000Z'
        )
      )
      .run()

    const items = getCalendarRangeProjection(
      db,
      indexResult.db,
      { ...WINDOW, includeUnselectedSources: false },
      []
    ).items.filter((item) => item.startAt === TUE(13))

    expect(items.map((item) => item.sourceType).toSorted()).toEqual(['event', 'external_event'])
  })
})
