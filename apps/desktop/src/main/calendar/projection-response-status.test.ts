import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTestDataDb,
  createTestIndexDb,
  type TestDatabaseResult,
  type TestDb
} from '@tests/utils/test-db'
import { calendarEvents, type CalendarAttendee } from '@memry/db-schema/schema/calendar-events'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import type { DataDb } from '../../main/database'
import type { GoogleCalendarRemoteEvent } from './types'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn(() => []) }
}))
vi.mock('./google/oauth', () => ({
  hasGoogleCalendarLocalAuth: vi.fn(async () => true),
  hasGoogleCalendarConnection: vi.fn(async () => true),
  hasAnyGoogleCalendarLocalAuth: vi.fn(async () => true),
  resolveDefaultGoogleAccountId: vi.fn(() => 'me@example.com'),
  listGoogleAccountIds: vi.fn(() => ['me@example.com'])
}))
vi.mock('../sync/auth-state', () => ({
  isMemryUserSignedIn: vi.fn(async () => true)
}))

import { syncGoogleCalendarSource } from './google/sync-service'
import { getCalendarRangeProjection } from './projection'

const START = '2026-11-10T08:00:00.000Z'
const END = '2026-11-10T09:00:00.000Z'

const me = (responseStatus: CalendarAttendee['responseStatus']): CalendarAttendee => ({
  email: 'me@example.com',
  responseStatus,
  self: true
})
const colleague: CalendarAttendee = {
  email: 'kaan@example.com',
  responseStatus: 'accepted',
  organizer: true
}

// #7282: Google keeps a declined or unanswered invite on the calendar, so the
// projection carries the user's own reply for the chip to show.
describe('calendar projection response status', () => {
  let dbResult: TestDatabaseResult
  let indexDbResult: TestDatabaseResult
  let db: TestDb

  beforeEach(() => {
    dbResult = createTestDataDb()
    db = dbResult.db
    indexDbResult = createTestIndexDb()
    db.insert(calendarSources)
      .values({
        id: 'source',
        provider: 'google',
        kind: 'calendar',
        accountId: 'me@example.com',
        remoteId: 'primary',
        title: 'Work',
        isSelected: true,
        clock: { 'device-a': 1 }
      })
      .run()
  })

  afterEach(() => {
    dbResult.close()
    indexDbResult.close()
  })

  function insertInvite(id: string, attendees: CalendarAttendee[] | null): void {
    db.insert(calendarExternalEvents)
      .values({
        id,
        sourceId: 'source',
        remoteEventId: `remote-${id}`,
        title: id,
        startAt: START,
        endAt: END,
        isAllDay: false,
        attendees
      })
      .run()
  }

  function responses(): Record<string, unknown> {
    const { items } = getCalendarRangeProjection(
      db as unknown as DataDb,
      indexDbResult.db,
      {
        startAt: '2026-11-10T00:00:00.000Z',
        endAt: '2026-11-11T00:00:00.000Z',
        includeUnselectedSources: false
      },
      []
    )
    return Object.fromEntries(items.map((item) => [item.title, item.responseStatus]))
  }

  it("carries the user's own reply to each invite", () => {
    insertInvite('declined', [colleague, me('declined')])
    insertInvite('unanswered', [colleague, me('needsAction')])
    insertInvite('maybe', [colleague, me('tentative')])
    insertInvite('accepted', [colleague, me('accepted')])
    insertInvite('not-invited', [colleague])
    insertInvite('no-attendees', null)
    insertInvite('organised', [{ ...me('needsAction'), organizer: true }])

    expect(responses()).toEqual({
      declined: 'declined',
      unanswered: 'needsAction',
      maybe: 'tentative',
      accepted: 'accepted',
      'not-invited': null,
      'no-attendees': null,
      organised: null
    })
  })

  it('follows a reply changed in Google on the next sync', async () => {
    const invite = (
      responseStatus: CalendarAttendee['responseStatus'],
      etag: string
    ): GoogleCalendarRemoteEvent => ({
      id: 'remote-invite',
      calendarId: 'primary',
      title: 'Invite',
      description: null,
      location: null,
      startAt: START,
      endAt: END,
      isAllDay: false,
      timezone: 'UTC',
      status: 'confirmed',
      etag,
      updatedAt: START,
      attendees: [colleague, me(responseStatus)],
      reminders: null,
      visibility: null,
      colorId: null,
      conferenceData: null,
      recurringEventId: null,
      originalStartTime: null,
      raw: {}
    })
    const sync = (event: GoogleCalendarRemoteEvent): Promise<void> =>
      syncGoogleCalendarSource(db as unknown as DataDb, 'source', {
        client: { listEvents: vi.fn(async () => ({ events: [event], nextSyncCursor: 'c' })) }
      })

    await sync(invite('needsAction', '"1"'))
    expect(responses()).toEqual({ Invite: 'needsAction' })

    await sync(invite('declined', '"2"'))
    expect(responses()).toEqual({ Invite: 'declined' })
  })

  it('carries the reply on an invite promoted into a memrynote event', () => {
    db.insert(calendarEvents)
      .values({
        id: 'promoted',
        title: 'Promoted',
        startAt: START,
        endAt: END,
        attendees: [colleague, me('declined')]
      })
      .run()

    expect(responses()).toEqual({ Promoted: 'declined' })
  })
})
