import {
  REMINDER_REPEAT_INTERVAL_OPTIONS,
  REMINDER_SETTINGS_DEFAULTS,
  REMINDERS_SYNCABLE_FIELDS,
  type ReminderRepeatIntervalMinutes,
  type ReminderSettings
} from '@memry/contracts/settings-schemas'
import type { SyncedSettings } from '@memry/contracts/settings-sync'
import type { SettingsSyncManager } from '@memry/sync-client/settings-sync'
import { getSetting, setSetting } from '../database/queries/settings'
import type { DataDb } from '../database/types'
import { createLogger } from '../lib/logger'

const log = createLogger('RemindersSettingsSync')

export { REMINDERS_SYNCABLE_FIELDS }

const ALLOWED_REPEAT_INTERVALS = new Set<number>(REMINDER_REPEAT_INTERVAL_OPTIONS)

export function sanitizeRepeatIntervalMinutes(
  value: unknown
): ReminderRepeatIntervalMinutes | null {
  if (typeof value === 'number' && ALLOWED_REPEAT_INTERVALS.has(value)) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- validated against REMINDER_REPEAT_INTERVAL_OPTIONS membership
    return value as ReminderRepeatIntervalMinutes
  }
  return null
}

function parseStoredObject(raw: string): Record<string, unknown> | null {
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  return { ...parsed }
}

/** Read the local `reminders` settings row merged with defaults and sanitized. */
export function getReminderSettings(db: DataDb): ReminderSettings {
  const raw = getSetting(db, 'reminders')
  if (raw === null) return { ...REMINDER_SETTINGS_DEFAULTS }

  try {
    const record = parseStoredObject(raw)
    if (!record) return { ...REMINDER_SETTINGS_DEFAULTS }
    return {
      notificationsEnabled:
        typeof record.notificationsEnabled === 'boolean'
          ? record.notificationsEnabled
          : REMINDER_SETTINGS_DEFAULTS.notificationsEnabled,
      repeatIntervalMinutes:
        'repeatIntervalMinutes' in record
          ? sanitizeRepeatIntervalMinutes(record.repeatIntervalMinutes)
          : REMINDER_SETTINGS_DEFAULTS.repeatIntervalMinutes
    }
  } catch {
    log.warn('Reminders settings unreadable; falling back to defaults')
    return { ...REMINDER_SETTINGS_DEFAULTS }
  }
}

/**
 * Seed once: a setting this device stored locally that differs from its default
 * and that no device has synced yet is pushed into settings sync.
 */
export function seedRemindersSyncedSettings(
  db: DataDb,
  target: Pick<SettingsSyncManager, 'updateField' | 'getPayload'>
): number {
  const raw = getSetting(db, 'reminders')
  if (raw === null) return 0

  let stored: Record<string, unknown> | null
  try {
    stored = parseStoredObject(raw)
    if (!stored) return 0
  } catch {
    log.warn('Reminders settings unreadable; skipping seed')
    return 0
  }

  const { settings, fieldClocks } = target.getPayload()
  let seeded = 0

  for (const field of REMINDERS_SYNCABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(stored, field)) continue
    let value: boolean | ReminderRepeatIntervalMinutes | null
    if (field === 'notificationsEnabled') {
      if (typeof stored[field] !== 'boolean') continue
      value = stored[field]
    } else {
      const rawInterval = stored[field]
      if (rawInterval !== null && typeof rawInterval !== 'number') continue
      value = sanitizeRepeatIntervalMinutes(rawInterval)
    }

    if (value === REMINDER_SETTINGS_DEFAULTS[field]) continue

    const path = `reminders.${field}`
    if (Object.prototype.hasOwnProperty.call(fieldClocks, path)) continue
    if (settings.reminders?.[field] !== undefined) continue

    target.updateField(path, value)
    seeded += 1
  }

  if (seeded > 0) log.info('Seeded reminder settings into settings sync', { seeded })
  return seeded
}

/**
 * Apply merged synced reminder settings into the local `reminders` row without
 * echoing back to settings sync. Returns the sanitized patch to broadcast, or
 * null when nothing valid was present.
 */
export function applyMergedRemindersSettings(
  db: DataDb,
  merged: NonNullable<SyncedSettings['reminders']>
): Partial<ReminderSettings> | null {
  const patch: Partial<ReminderSettings> = {}

  if (typeof merged.notificationsEnabled === 'boolean') {
    patch.notificationsEnabled = merged.notificationsEnabled
  }

  if (
    Object.prototype.hasOwnProperty.call(merged, 'repeatIntervalMinutes') &&
    merged.repeatIntervalMinutes !== undefined
  ) {
    patch.repeatIntervalMinutes = sanitizeRepeatIntervalMinutes(merged.repeatIntervalMinutes)
  }

  if (Object.keys(patch).length === 0) return null

  const current = getReminderSettings(db)
  setSetting(db, 'reminders', JSON.stringify({ ...current, ...patch }))
  return patch
}
