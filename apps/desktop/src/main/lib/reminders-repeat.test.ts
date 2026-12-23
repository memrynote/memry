import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { reminders } from '@memry/db-schema/schema/reminders'
import { inboxItems } from '@memry/db-schema/schema/inbox'
import { reminderStatus } from '@memry/contracts/reminders-api'
import { ReminderChannels } from '@memry/contracts/ipc-channels'
import {
  createTestDatabase,
  createTestIndexDb,
  cleanupTestDatabase,
  type TestDatabaseResult
} from '@tests/utils/test-db'
import { MockBrowserWindow } from '@tests/utils/mock-electron'
import type { DataDb } from '../database/types'
import { setSetting } from '../database/queries/settings'
import type * as RemindersModule from './reminders'

const { emitCalendarProjectionChanged, scheduleGoogleCalendarSourceSync } = vi.hoisted(() => ({
  emitCalendarProjectionChanged: vi.fn(),
  scheduleGoogleCalendarSourceSync: vi.fn()
}))

vi.mock('../calendar/change-events', () => ({
  emitCalendarProjectionChanged
}))

vi.mock('../calendar/google/local-sync-effects', () => ({
  scheduleGoogleCalendarSourceSync
}))

vi.mock('../sync/local-mutations', () => ({
  enqueueLocalSyncCreate: vi.fn(),
  enqueueLocalSyncUpdate: vi.fn(),
  enqueueLocalSyncDelete: vi.fn()
}))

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

  removeAllListeners(): this {
    this.handlers = {}
    return this
  }
}

let testDb: TestDatabaseResult
let testIndexDb: TestDatabaseResult
let mockWindow: MockBrowserWindow
let remindersService: typeof RemindersModule

const mockBroadcast = vi.fn()

vi.mock('electron', () => ({
  app: { setBadgeCount: vi.fn() },
  Notification: MockNotification,
  BrowserWindow: {
    getAllWindows: () => (mockWindow ? [mockWindow] : [])
  }
}))

vi.mock('../database', () => ({
  getDatabase: () => testDb.db,
  getIndexDatabase: () => testIndexDb.db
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

vi.mock('./window-broadcast', () => ({
  broadcastToAllWindows: (...args: unknown[]) => mockBroadcast(...args)
}))

vi.mock('../projections', () => ({
  publishProjectionEvent: vi.fn()
}))

const dataDb = (): DataDb => testDb.db as unknown as DataDb

function insertDueReminder(id: string, remindAt: string): void {
  testDb.db
    .insert(reminders)
    .values({
      id,
      targetType: 'journal',
      targetId: '2026-06-01',
      remindAt,
      title: 'Check quarterly goals',
      status: reminderStatus.PENDING,
      createdAt: remindAt,
      modifiedAt: remindAt
    })
    .run()
}

describe('reminders notification settings & repeat engine', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T10:00:00.000Z'))
    vi.clearAllMocks()
    notificationInstances.length = 0
    testDb = createTestDatabase()
    testIndexDb = createTestIndexDb()
    mockWindow = new MockBrowserWindow()
    remindersService = await import('./reminders')
    remindersService.stopReminderScheduler()
    remindersService.clearReminderRepeatState()
  })

  afterEach(() => {
    remindersService.stopReminderScheduler()
    remindersService.clearReminderRepeatState()
    vi.useRealTimers()
    cleanupTestDatabase(testDb)
    cleanupTestDatabase(testIndexDb)
  })

  it('suppresses OS notification when notificationsEnabled is false while still creating inbox item and emitting DUE', () => {
    setSetting(
      dataDb(),
      'reminders',
      JSON.stringify({ notificationsEnabled: false, repeatIntervalMinutes: null })
    )
    insertDueReminder('rem-muted', '2026-06-01T09:59:00.000Z')

    remindersService.startReminderScheduler()

    expect(notificationInstances).toHaveLength(0)
    const inboxRows = testDb.db.select().from(inboxItems).all()
    expect(inboxRows).toHaveLength(1)
    expect(mockBroadcast).toHaveBeenCalledWith(
      ReminderChannels.events.DUE,
      expect.objectContaining({ count: 1 })
    )
  })

  it('repeats triggered reminder on configured cadence without duplicating inbox items', () => {
    setSetting(
      dataDb(),
      'reminders',
      JSON.stringify({ notificationsEnabled: true, repeatIntervalMinutes: 5 })
    )
    insertDueReminder('rem-repeat', '2026-06-01T09:59:00.000Z')

    remindersService.startReminderScheduler()
    expect(notificationInstances).toHaveLength(1)
    expect(testDb.db.select().from(inboxItems).all()).toHaveLength(1)

    // Advance 4 minutes — should not repeat yet
    vi.advanceTimersByTime(4 * 60_000)
    expect(notificationInstances).toHaveLength(1)

    // Advance 1 more minute (total 5m) — repeats once, replaces old banner, no duplicate inbox item
    vi.advanceTimersByTime(60_000)
    expect(notificationInstances).toHaveLength(2)
    expect(notificationInstances[0].close).toHaveBeenCalledTimes(1)
    expect(testDb.db.select().from(inboxItems).all()).toHaveLength(1)
    expect(mockBroadcast).toHaveBeenCalledWith(
      ReminderChannels.events.DUE,
      expect.objectContaining({ count: 1, isRepeat: true })
    )
  })

  it('stops repeating once reminder is dismissed or snoozed', () => {
    setSetting(
      dataDb(),
      'reminders',
      JSON.stringify({ notificationsEnabled: true, repeatIntervalMinutes: 5 })
    )
    insertDueReminder('rem-dismiss', '2026-06-01T09:59:00.000Z')
    insertDueReminder('rem-snooze', '2026-06-01T09:59:00.000Z')

    remindersService.startReminderScheduler()
    expect(notificationInstances).toHaveLength(2)

    remindersService.dismissReminder('rem-dismiss')
    remindersService.snoozeReminder({
      id: 'rem-snooze',
      snoozeUntil: '2026-06-01T12:00:00.000Z'
    })

    vi.advanceTimersByTime(10 * 60_000)
    expect(notificationInstances).toHaveLength(2)
  })

  it('stops repeating and dismisses triggered reminder when its Inbox item is archived/filed', () => {
    setSetting(
      dataDb(),
      'reminders',
      JSON.stringify({ notificationsEnabled: true, repeatIntervalMinutes: 5 })
    )
    insertDueReminder('rem-inbox-archive', '2026-06-01T09:59:00.000Z')

    remindersService.startReminderScheduler()
    expect(notificationInstances).toHaveLength(1)

    // Simulate inbox archive hook
    const inboxRow = testDb.db.select().from(inboxItems).all()[0]
    testDb.db
      .update(inboxItems)
      .set({ archivedAt: new Date().toISOString() })
      .where(eq(inboxItems.id, inboxRow.id))
      .run()
    remindersService.onReminderInboxItemResolved('rem-inbox-archive')

    const updated = testDb.db
      .select()
      .from(reminders)
      .where(eq(reminders.id, 'rem-inbox-archive'))
      .get()
    expect(updated?.status).toBe(reminderStatus.DISMISSED)

    vi.advanceTimersByTime(10 * 60_000)
    expect(notificationInstances).toHaveLength(1)
  })

  it('stops repeating when its Inbox item is snoozed', () => {
    setSetting(
      dataDb(),
      'reminders',
      JSON.stringify({ notificationsEnabled: true, repeatIntervalMinutes: 5 })
    )
    insertDueReminder('rem-inbox-snooze', '2026-06-01T09:59:00.000Z')

    remindersService.startReminderScheduler()
    expect(notificationInstances).toHaveLength(1)

    const inboxRow = testDb.db.select().from(inboxItems).all()[0]
    testDb.db
      .update(inboxItems)
      .set({ snoozedUntil: '2026-06-01T15:00:00.000Z' })
      .where(eq(inboxItems.id, inboxRow.id))
      .run()
    remindersService.onReminderInboxItemSnoozed('rem-inbox-snooze')

    vi.advanceTimersByTime(15 * 60_000)
    expect(notificationInstances).toHaveLength(1)
  })

  it('stops repeating after the 24-hour cap', () => {
    setSetting(
      dataDb(),
      'reminders',
      JSON.stringify({ notificationsEnabled: true, repeatIntervalMinutes: 60 })
    )
    // Already triggered 24h and 1m ago
    const triggeredAt = new Date('2026-05-31T09:59:00.000Z').toISOString()
    testDb.db
      .insert(reminders)
      .values({
        id: 'rem-expired',
        targetType: 'journal',
        targetId: '2026-05-31',
        remindAt: triggeredAt,
        triggeredAt,
        title: 'Old reminder',
        status: reminderStatus.TRIGGERED,
        createdAt: triggeredAt,
        modifiedAt: triggeredAt
      })
      .run()

    remindersService.startReminderScheduler()
    vi.advanceTimersByTime(60 * 60_000)

    expect(notificationInstances).toHaveLength(0)
  })
})
