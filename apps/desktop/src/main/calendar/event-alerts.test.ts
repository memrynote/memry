import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { CalendarChannels } from '@memry/contracts/ipc-channels'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import { inboxItems } from '@memry/db-schema/schema/inbox'
import {
  createTestDatabase,
  cleanupTestDatabase,
  type TestDatabaseResult
} from '@tests/utils/test-db'
import { MockBrowserWindow } from '@tests/utils/mock-electron'
import type { DataDb } from '../database/types'
import { setSetting } from '../database/queries/settings'
import type * as EventAlertsModule from './event-alerts'

const notificationInstances: MockNotification[] = []

class MockNotification {
  static isSupported = vi.fn(() => true)
  static remove = vi.fn()
  options: Record<string, unknown>
  handlers: Record<string, (...args: unknown[]) => void> = {}
  show = vi.fn()
  close = vi.fn()

  constructor(options: Record<string, unknown>) {
    this.options = options
    notificationInstances.push(this)
  }

  on(event: string, handler: (...args: unknown[]) => void): this {
    this.handlers[event] = handler
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    this.handlers[event]?.(...args)
  }

  removeAllListeners(): this {
    this.handlers = {}
    return this
  }
}

let testDb: TestDatabaseResult
let mockWindow: MockBrowserWindow
let eventAlerts: typeof EventAlertsModule
const mockBroadcast = vi.fn()
const dataDb = (): DataDb => testDb.db as unknown as DataDb

vi.mock('electron', () => ({
  Notification: MockNotification
}))

vi.mock('../database', () => ({
  getDatabase: () => testDb.db
}))

vi.mock('../vault', () => ({
  getStatus: () => ({
    isOpen: true,
    path: '/test-vault',
    isIndexing: false,
    indexProgress: 0,
    error: null
  })
}))

vi.mock('../main-window', () => ({
  getMainWindow: () => mockWindow
}))

vi.mock('../lib/window-broadcast', () => ({
  broadcastToAllWindows: (...args: unknown[]) => mockBroadcast(...args)
}))

describe('calendar event alerts scheduler', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T09:45:00.000Z'))
    vi.clearAllMocks()
    notificationInstances.length = 0
    testDb = createTestDatabase()
    mockWindow = new MockBrowserWindow()
    eventAlerts = await import('./event-alerts')
    eventAlerts.stopCalendarEventAlertScheduler()
    eventAlerts.resetCalendarEventAlertsState()
  })

  afterEach(() => {
    eventAlerts.stopCalendarEventAlertScheduler()
    eventAlerts.resetCalendarEventAlertsState()
    vi.useRealTimers()
    cleanupTestDatabase(testDb)
  })

  it('fires Memry event alert at startAt - minutes, emits IPC, shows OS banner, and never creates an Inbox item', () => {
    testDb.db
      .insert(calendarEvents)
      .values({
        id: 'evt-1',
        title: 'Design review',
        location: 'Room A',
        startAt: '2026-06-01T10:00:00.000Z',
        endAt: '2026-06-01T10:30:00.000Z',
        timezone: 'UTC',
        isAllDay: false,
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }
      })
      .run()

    const alerts = eventAlerts.processDueCalendarEventAlerts()

    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      sourceType: 'event',
      eventId: 'evt-1',
      title: 'Design review',
      location: 'Room A',
      minutesBefore: 15
    })
    expect(notificationInstances).toHaveLength(1)
    expect(mockBroadcast).toHaveBeenCalledWith(CalendarChannels.events.EVENT_ALERT_DUE, {
      alerts,
      count: 1
    })
    expect(testDb.db.select().from(inboxItems).all()).toHaveLength(0)

    // Clicking the OS notification focuses the window and sends EVENT_ALERT_CLICKED
    notificationInstances[0].emit('click')
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      CalendarChannels.events.EVENT_ALERT_CLICKED,
      { alert: alerts[0] }
    )
  })

  it('skips events that have already ended', () => {
    testDb.db
      .insert(calendarEvents)
      .values({
        id: 'evt-ended',
        title: 'Past standup',
        startAt: '2026-06-01T09:00:00.000Z',
        endAt: '2026-06-01T09:30:00.000Z',
        timezone: 'UTC',
        isAllDay: false,
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] }
      })
      .run()

    expect(eventAlerts.processDueCalendarEventAlerts()).toHaveLength(0)
    expect(notificationInstances).toHaveLength(0)
  })

  it('respects notifyExternalEvents setting (off by default, fires when enabled)', () => {
    testDb.db
      .insert(calendarSources)
      .values({
        id: 'src-google',
        provider: 'google',
        kind: 'calendar',
        remoteId: 'primary',
        title: 'Work',
        isSelected: true
      })
      .run()

    testDb.db
      .insert(calendarExternalEvents)
      .values({
        id: 'ext-1',
        sourceId: 'src-google',
        remoteEventId: 'remote-1',
        title: 'External sync',
        startAt: '2026-06-01T10:00:00.000Z',
        endAt: '2026-06-01T10:30:00.000Z',
        isAllDay: false,
        status: 'confirmed',
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }
      })
      .run()

    // Default notifyExternalEvents = false
    expect(eventAlerts.processDueCalendarEventAlerts()).toHaveLength(0)

    // Enable notifyExternalEvents = true
    setSetting(dataDb(), 'calendar', JSON.stringify({ notifyExternalEvents: true }))
    const alerts = eventAlerts.processDueCalendarEventAlerts()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ sourceType: 'external_event', eventId: 'ext-1' })
  })

  it('repeats until dismissed, snoozed, or event ends', () => {
    setSetting(
      dataDb(),
      'reminders',
      JSON.stringify({ notificationsEnabled: true, repeatIntervalMinutes: 5 })
    )
    testDb.db
      .insert(calendarEvents)
      .values({
        id: 'evt-repeat',
        title: '1:1',
        startAt: '2026-06-01T10:00:00.000Z',
        endAt: '2026-06-01T10:30:00.000Z',
        timezone: 'UTC',
        isAllDay: false,
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }
      })
      .run()

    const first = eventAlerts.processDueCalendarEventAlerts(Date.parse('2026-06-01T09:45:00.000Z'))
    expect(first).toHaveLength(1)
    expect(first[0].isRepeat).toBeUndefined()

    // 4 min later: no repeat yet
    expect(
      eventAlerts.processDueCalendarEventAlerts(Date.parse('2026-06-01T09:49:00.000Z'))
    ).toHaveLength(0)

    // 5 min later: repeats
    const repeated = eventAlerts.processDueCalendarEventAlerts(
      Date.parse('2026-06-01T09:50:00.000Z')
    )
    expect(repeated).toHaveLength(1)
    expect(repeated[0].isRepeat).toBe(true)

    // Snooze until 09:57
    vi.setSystemTime(new Date('2026-06-01T09:50:00.000Z'))
    eventAlerts.snoozeCalendarEventAlert(first[0].alertKey, '2026-06-01T09:57:00.000Z')
    expect(
      eventAlerts.processDueCalendarEventAlerts(Date.parse('2026-06-01T09:56:00.000Z'))
    ).toHaveLength(0)

    // Fires at snooze time
    const unsnoozed = eventAlerts.processDueCalendarEventAlerts(
      Date.parse('2026-06-01T09:57:00.000Z')
    )
    expect(unsnoozed).toHaveLength(1)

    // Dismiss stops all further repeats
    eventAlerts.dismissCalendarEventAlert(first[0].alertKey)
    expect(
      eventAlerts.processDueCalendarEventAlerts(Date.parse('2026-06-01T10:05:00.000Z'))
    ).toHaveLength(0)
  })

  it('invalidates tracked alerts and closes OS banner on event edit/delete', () => {
    testDb.db
      .insert(calendarEvents)
      .values({
        id: 'evt-edit',
        title: 'Sprint demo',
        startAt: '2026-06-01T10:00:00.000Z',
        endAt: '2026-06-01T10:30:00.000Z',
        timezone: 'UTC',
        isAllDay: false,
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }
      })
      .run()

    const first = eventAlerts.processDueCalendarEventAlerts()
    expect(first).toHaveLength(1)
    expect(notificationInstances).toHaveLength(1)

    // Dismissed alert would normally stay suppressed, but invalidation clears it
    eventAlerts.dismissCalendarEventAlert(first[0].alertKey)
    eventAlerts.invalidateCalendarEventAlerts('evt-edit')
    expect(notificationInstances[0].close).toHaveBeenCalled()

    // Fires fresh after invalidation
    const refired = eventAlerts.processDueCalendarEventAlerts()
    expect(refired).toHaveLength(1)
  })

  it('expands recurring Memry events and fires alerts for upcoming occurrences', () => {
    testDb.db
      .insert(calendarEvents)
      .values({
        id: 'evt-series',
        title: 'Daily standup',
        startAt: '2026-05-25T10:00:00.000Z',
        endAt: '2026-05-25T10:15:00.000Z',
        timezone: 'UTC',
        isAllDay: false,
        recurrenceRule: { rrule: 'FREQ=DAILY' },
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] }
      })
      .run()

    const alerts = eventAlerts.processDueCalendarEventAlerts(Date.parse('2026-06-01T09:45:00.000Z'))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      eventId: 'evt-series',
      title: 'Daily standup',
      startAt: '2026-06-01T10:00:00.000Z',
      minutesBefore: 15
    })
  })
})
