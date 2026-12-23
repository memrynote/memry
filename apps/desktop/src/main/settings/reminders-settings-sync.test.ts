import { describe, it, expect, beforeEach, vi } from 'vitest'
import { SettingsSyncManager } from '@memry/sync-client/settings-sync'
import type { SyncQueueManager } from '@memry/sync-client/queue'
import { createTestDataDb, type TestDataDb } from '../../test/helpers/test-data-db'
import { getSetting, setSetting } from '../database/queries/settings'
import {
  applyMergedRemindersSettings,
  getReminderSettings,
  seedRemindersSyncedSettings
} from './reminders-settings-sync'

describe('reminders-settings-sync', () => {
  let db: TestDataDb
  let sync: SettingsSyncManager

  beforeEach(() => {
    db = createTestDataDb()
    sync = new SettingsSyncManager({
      db,
      queue: { enqueue: vi.fn() } as unknown as SyncQueueManager,
      getDeviceId: () => 'desktop-a'
    })
  })

  it('returns defaults when no row exists or row is corrupted', () => {
    expect(getReminderSettings(db)).toEqual({
      notificationsEnabled: true,
      repeatIntervalMinutes: null
    })

    setSetting(db, 'reminders', '{not-json')
    expect(getReminderSettings(db)).toEqual({
      notificationsEnabled: true,
      repeatIntervalMinutes: null
    })
  })

  it('sanitizes unsupported repeatIntervalMinutes values back to null on read', () => {
    setSetting(
      db,
      'reminders',
      JSON.stringify({ notificationsEnabled: false, repeatIntervalMinutes: 99 })
    )
    expect(getReminderSettings(db)).toEqual({
      notificationsEnabled: false,
      repeatIntervalMinutes: null
    })
  })

  it('seeds only non-default stored values that no device has synced yet', () => {
    setSetting(
      db,
      'reminders',
      JSON.stringify({ notificationsEnabled: false, repeatIntervalMinutes: 15 })
    )

    expect(seedRemindersSyncedSettings(db, sync)).toBe(2)
    expect(sync.getSettings().reminders).toEqual({
      notificationsEnabled: false,
      repeatIntervalMinutes: 15
    })
    expect(Object.keys(sync.getPayload().fieldClocks).toSorted()).toEqual([
      'reminders.notificationsEnabled',
      'reminders.repeatIntervalMinutes'
    ])
  })

  it('does not overwrite a field another device already clocked', () => {
    sync.mergeRemote({
      settings: { reminders: { notificationsEnabled: true, repeatIntervalMinutes: 30 } },
      fieldClocks: { 'reminders.repeatIntervalMinutes': { 'device-b': 1 } }
    })
    setSetting(
      db,
      'reminders',
      JSON.stringify({ notificationsEnabled: false, repeatIntervalMinutes: 5 })
    )

    expect(seedRemindersSyncedSettings(db, sync)).toBe(1)
    expect(sync.getSettings().reminders).toEqual({
      notificationsEnabled: false,
      repeatIntervalMinutes: 30
    })
  })

  it('applies merged settings and sanitizes invalid repeat intervals', () => {
    setSetting(
      db,
      'reminders',
      JSON.stringify({ notificationsEnabled: true, repeatIntervalMinutes: 10 })
    )

    const patch = applyMergedRemindersSettings(db, {
      notificationsEnabled: false,
      repeatIntervalMinutes: 123
    })

    expect(patch).toEqual({ notificationsEnabled: false, repeatIntervalMinutes: null })
    expect(JSON.parse(getSetting(db, 'reminders') ?? '{}')).toEqual({
      notificationsEnabled: false,
      repeatIntervalMinutes: null
    })
  })
})
