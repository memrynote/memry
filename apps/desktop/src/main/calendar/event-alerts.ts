/**
 * Calendar Event Alert Scheduler
 *
 * Fires OS desktop notifications and in-app toast events for upcoming Memry
 * calendar events (and optionally mirrored external calendar events).
 * Never creates Inbox items.
 *
 * @module main/calendar/event-alerts
 */

import { Notification } from 'electron'
import { and, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import {
  CalendarChannels,
  type CalendarEventAlert,
  type CalendarEventAlertDueEvent
} from '@memry/contracts/calendar-api'
import {
  CALENDAR_SETTINGS_DEFAULTS,
  type CalendarSettings
} from '@memry/contracts/settings-schemas'
import {
  calendarEvents,
  type CalendarEvent,
  type CalendarReminders
} from '@memry/db-schema/schema/calendar-events'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import { getDatabase } from '../database'
import type { DataDb } from '../database/types'
import { getSetting } from '../database/queries/settings'
import { getStatus } from '../vault'
import { getMainWindow } from '../main-window'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import { createLogger } from '../lib/logger'
import { getMainI18n } from '../lib/main-i18n'
import { hasMinuteTick, registerMinuteTick, unregisterMinuteTick } from '../lib/minute-tick'
import { trackMainError } from '../telemetry/diagnostics'
import { getReminderSettings } from '../settings/reminders-settings-sync'
import { allDayDateRange } from './all-day-date'
import { expandSeries, occurrenceKey, seriesRrule } from './event-recurrence'
import { occurrencesOfMemrySeries } from './google/memry-series-instances'

const log = createLogger('Calendar:EventAlerts')

const MINUTE_TICK_ID = 'calendar-event-alerts'
const MAX_LEAD_MINUTES = 40_320
const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_TIMED_DURATION_MS = 15 * 60_000
const DISMISSED_RETENTION_MS = 48 * 60 * 60 * 1000
const MAX_LIVE_NOTIFICATIONS = 50

interface AlertTrackState {
  firstFiredAtMs: number
  lastNotifiedAtMs: number
  eventEndMs: number
  dismissed: boolean
  snoozedUntilMs: number | null
}

const alertStates = new Map<string, AlertTrackState>()
const liveNotifications = new Map<string, Notification>()

// ============================================================================
// Helpers
// ============================================================================

function readCalendarSettings(db: DataDb): CalendarSettings {
  const raw = getSetting(db, 'calendar')
  if (!raw) return { ...CALENDAR_SETTINGS_DEFAULTS }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...CALENDAR_SETTINGS_DEFAULTS }
    }
    const record = parsed as Partial<CalendarSettings>
    return {
      ...CALENDAR_SETTINGS_DEFAULTS,
      ...record,
      defaultEventReminderMinutes:
        typeof record.defaultEventReminderMinutes === 'number' &&
        Number.isInteger(record.defaultEventReminderMinutes) &&
        record.defaultEventReminderMinutes >= 0 &&
        record.defaultEventReminderMinutes <= MAX_LEAD_MINUTES
          ? record.defaultEventReminderMinutes
          : null,
      notifyExternalEvents:
        typeof record.notifyExternalEvents === 'boolean'
          ? record.notifyExternalEvents
          : CALENDAR_SETTINGS_DEFAULTS.notifyExternalEvents
    }
  } catch {
    return { ...CALENDAR_SETTINGS_DEFAULTS }
  }
}

export function resolveEffectivePopupMinutes(
  reminders: CalendarReminders | null | undefined,
  defaultEventReminderMinutes: number | null
): number[] {
  if (!reminders) return []
  const overrides = Array.isArray(reminders.overrides) ? reminders.overrides : []
  if (reminders.useDefault && overrides.length === 0) {
    return defaultEventReminderMinutes !== null ? [defaultEventReminderMinutes] : []
  }
  const seen = new Set<number>()
  for (const override of overrides) {
    if (
      override.method === 'popup' &&
      Number.isInteger(override.minutes) &&
      override.minutes >= 0 &&
      override.minutes <= MAX_LEAD_MINUTES
    ) {
      seen.add(override.minutes)
    }
  }
  return [...seen]
}

function localMidnightMs(dateStr: string): number {
  const [year, month, day] = dateStr.split('-').map(Number)
  return new Date(year, month - 1, day, 0, 0, 0, 0).getTime()
}

function resolveOccurrenceBounds(
  startAt: string,
  endAt: string | null,
  isAllDay: boolean
): {
  startMs: number
  endMs: number
  normalizedStartAt: string
  normalizedEndAt: string | null
} | null {
  if (isAllDay) {
    const range = allDayDateRange(startAt, endAt)
    const startMs = localMidnightMs(range.startDate)
    const endMs = localMidnightMs(range.endDate)
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null
    return {
      startMs,
      endMs: endMs > startMs ? endMs : startMs + DAY_MS,
      normalizedStartAt: new Date(startMs).toISOString(),
      normalizedEndAt: new Date(endMs > startMs ? endMs : startMs + DAY_MS).toISOString()
    }
  }

  const startMs = Date.parse(startAt)
  if (Number.isNaN(startMs)) return null
  const parsedEnd = endAt ? Date.parse(endAt) : Number.NaN
  const endMs =
    !Number.isNaN(parsedEnd) && parsedEnd > startMs
      ? parsedEnd
      : startMs + DEFAULT_TIMED_DURATION_MS
  return {
    startMs,
    endMs,
    normalizedStartAt: new Date(startMs).toISOString(),
    normalizedEndAt: !Number.isNaN(parsedEnd) ? new Date(parsedEnd).toISOString() : null
  }
}

export function buildCalendarAlertKey(
  sourceType: 'event' | 'external_event',
  eventId: string,
  occurrenceStartAt: string,
  minutesBefore: number
): string {
  return `cal_alert:${sourceType}:${eventId}:${occurrenceStartAt}:${minutesBefore}`
}

function formatAlertBody(alert: CalendarEventAlert, nowMs: number): string {
  const t = getMainI18n().getFixedT(null, 'system')
  const startMs = Date.parse(alert.startAt)
  const diffMs = startMs - nowMs

  let timing: string
  if (alert.isAllDay) {
    if (diffMs <= 0) {
      timing = t('notification.calendarAlert.allDayToday')
    } else {
      const remainingMinutes = Math.ceil(diffMs / 60_000)
      if (remainingMinutes >= 1440) {
        timing = t('notification.calendarAlert.startsInDays', {
          days: Math.max(1, Math.round(remainingMinutes / 1440))
        })
      } else if (remainingMinutes >= 60) {
        timing = t('notification.calendarAlert.startsInHours', {
          hours: Math.max(1, Math.round(remainingMinutes / 60))
        })
      } else {
        timing = t('notification.calendarAlert.allDayUpcoming')
      }
    }
  } else if (diffMs <= 0) {
    timing =
      Math.abs(diffMs) < 60_000
        ? t('notification.calendarAlert.startingNow')
        : t('notification.calendarAlert.started')
  } else {
    const remainingMinutes = Math.ceil(diffMs / 60_000)
    if (remainingMinutes >= 1440 && remainingMinutes % 1440 === 0) {
      timing = t('notification.calendarAlert.startsInDays', {
        days: Math.round(remainingMinutes / 1440)
      })
    } else if (remainingMinutes >= 60 && remainingMinutes % 60 === 0) {
      timing = t('notification.calendarAlert.startsInHours', {
        hours: Math.round(remainingMinutes / 60)
      })
    } else {
      timing = t('notification.calendarAlert.startsInMinutes', {
        minutes: Math.max(1, remainingMinutes)
      })
    }
  }

  return alert.location ? `${timing} · ${alert.location}` : timing
}

// ============================================================================
// Desktop Notifications
// ============================================================================

function releaseNotification(alertKey: string, dismissBanner = false): void {
  const notification = liveNotifications.get(alertKey)
  if (!notification) return

  liveNotifications.delete(alertKey)

  if (dismissBanner) {
    try {
      notification.close()
    } catch (error) {
      log.warn(`Failed to close notification for calendar alert ${alertKey}:`, error)
    }
  }

  notification.removeAllListeners()
}

function trackNotification(alertKey: string, notification: Notification): void {
  liveNotifications.set(alertKey, notification)
  while (liveNotifications.size > MAX_LIVE_NOTIFICATIONS) {
    const oldest = liveNotifications.keys().next().value
    if (oldest === undefined) break
    releaseNotification(oldest)
  }
}

function removeDeliveredNotification(alertKey: string): void {
  releaseNotification(alertKey, true)

  if (process.platform !== 'darwin') return
  if (typeof Notification.remove !== 'function') return

  try {
    Notification.remove(alertKey)
  } catch (error) {
    log.warn(`Failed to remove delivered notification for calendar alert ${alertKey}:`, error)
  }
}

function showCalendarAlertDesktopNotification(alert: CalendarEventAlert, nowMs: number): void {
  if (!Notification.isSupported()) {
    log.warn('Desktop notifications not supported')
    return
  }

  releaseNotification(alert.alertKey, true)

  try {
    const notification = new Notification({
      id: alert.alertKey,
      groupId: 'memry-calendar-alerts',
      title: alert.title,
      body: formatAlertBody(alert, nowMs),
      silent: false
    })

    notification.on('click', () => {
      releaseNotification(alert.alertKey)
      const win = getMainWindow()
      if (!win) return
      if (win.isMinimized()) win.restore()
      win.focus()
      win.webContents.send(CalendarChannels.events.EVENT_ALERT_CLICKED, { alert })
    })

    notification.on('close', () => {
      releaseNotification(alert.alertKey)
    })

    notification.on('failed', (_event, error) => {
      log.error(`Desktop notification failed for calendar alert ${alert.alertKey}:`, error)
      trackMainError('calendar', 'event_alert_notification_failed', error)
      releaseNotification(alert.alertKey)
    })

    notification.show()
    trackNotification(alert.alertKey, notification)
  } catch (error) {
    log.error('Failed to show calendar alert desktop notification:', error)
    trackMainError('calendar', 'event_alert_notification_show', error)
  }
}

// ============================================================================
// Candidate Collection & Evaluation
// ============================================================================

interface AlertCandidate {
  sourceType: 'event' | 'external_event'
  eventId: string
  title: string
  location: string | null
  isAllDay: boolean
  startAt: string
  endAt: string | null
  popupMinutes: number[]
}

function loadNativeCandidates(
  db: DataDb,
  nowMs: number,
  defaultEventReminderMinutes: number | null
): AlertCandidate[] {
  const rows = db
    .select()
    .from(calendarEvents)
    .where(and(isNull(calendarEvents.archivedAt), isNotNull(calendarEvents.reminders)))
    .all()

  if (rows.length === 0) return []

  const seriesRows: CalendarEvent[] = []
  const candidates: AlertCandidate[] = []

  for (const row of rows) {
    const popupMinutes = resolveEffectivePopupMinutes(row.reminders, defaultEventReminderMinutes)
    if (popupMinutes.length === 0) continue

    if (seriesRrule(row) !== null) {
      seriesRows.push(row)
      continue
    }

    candidates.push({
      sourceType: 'event',
      eventId: row.id,
      title: row.title,
      location: row.location ?? null,
      isAllDay: row.isAllDay,
      startAt: row.startAt,
      endAt: row.endAt ?? null,
      popupMinutes
    })
  }

  if (seriesRows.length === 0) return candidates

  const overrides = db
    .select({
      parentEventId: calendarEvents.parentEventId,
      originalStartTime: calendarEvents.originalStartTime
    })
    .from(calendarEvents)
    .where(
      and(
        isNull(calendarEvents.archivedAt),
        inArray(
          calendarEvents.parentEventId,
          seriesRows.map((row) => row.id)
        ),
        isNotNull(calendarEvents.originalStartTime)
      )
    )
    .all()

  const windowStartIso = new Date(nowMs - DAY_MS).toISOString()

  for (const row of seriesRows) {
    const popupMinutes = resolveEffectivePopupMinutes(row.reminders, defaultEventReminderMinutes)
    if (popupMinutes.length === 0) continue
    const maxLeadMs = Math.max(...popupMinutes) * 60_000
    const windowEndIso = new Date(nowMs + maxLeadMs + DAY_MS).toISOString()

    const overriddenKeys = new Set(
      overrides
        .filter((o) => o.parentEventId === row.id && o.originalStartTime !== null)
        .map((o) => occurrenceKey(row.isAllDay, o.originalStartTime!))
    )

    const expansion = expandSeries(
      row,
      { startAt: windowStartIso, endAt: windowEndIso },
      overriddenKeys
    )

    const occurrences = expansion
      ? expansion.occurrences
      : [{ startAt: row.startAt, endAt: row.endAt ?? null }]

    for (const occurrence of occurrences) {
      candidates.push({
        sourceType: 'event',
        eventId: row.id,
        title: row.title,
        location: row.location ?? null,
        isAllDay: row.isAllDay,
        startAt: occurrence.startAt,
        endAt: occurrence.endAt,
        popupMinutes
      })
    }
  }

  return candidates
}

function loadExternalCandidates(
  db: DataDb,
  nowMs: number,
  defaultEventReminderMinutes: number | null
): AlertCandidate[] {
  const windowStartIso = new Date(nowMs - DAY_MS).toISOString()
  const windowEndIso = new Date(nowMs + MAX_LEAD_MINUTES * 60_000 + DAY_MS).toISOString()

  const rows = db
    .select({
      event: calendarExternalEvents,
      source: calendarSources
    })
    .from(calendarExternalEvents)
    .innerJoin(calendarSources, eq(calendarExternalEvents.sourceId, calendarSources.id))
    .where(
      and(
        isNull(calendarExternalEvents.archivedAt),
        isNull(calendarSources.archivedAt),
        eq(calendarSources.isSelected, true),
        ne(calendarExternalEvents.status, 'cancelled'),
        isNotNull(calendarExternalEvents.reminders),
        sql`${calendarExternalEvents.startAt} < ${windowEndIso}`,
        sql`coalesce(${calendarExternalEvents.endAt}, ${calendarExternalEvents.startAt}) >= ${windowStartIso}`
      )
    )
    .all()

  if (rows.length === 0) return []

  const hidden = occurrencesOfMemrySeries(db, rows)
  const candidates: AlertCandidate[] = []

  for (const { event } of rows) {
    if (hidden.has(event.id)) continue
    const popupMinutes = resolveEffectivePopupMinutes(event.reminders, defaultEventReminderMinutes)
    if (popupMinutes.length === 0) continue

    candidates.push({
      sourceType: 'external_event',
      eventId: event.id,
      title: event.title,
      location: event.location ?? null,
      isAllDay: event.isAllDay,
      startAt: event.startAt,
      endAt: event.endAt ?? null,
      popupMinutes
    })
  }

  return candidates
}

function pruneExpiredStates(nowMs: number): void {
  for (const [key, state] of alertStates.entries()) {
    const expiredByEnd = state.eventEndMs > 0 && nowMs >= state.eventEndMs + DAY_MS
    const expiredByAge = nowMs - state.firstFiredAtMs >= DISMISSED_RETENTION_MS
    if (expiredByEnd || expiredByAge) {
      alertStates.delete(key)
    }
  }
}

// ============================================================================
// Public Scheduler & Actions
// ============================================================================

export function processDueCalendarEventAlerts(nowMs = Date.now()): CalendarEventAlert[] {
  if (!getStatus().isOpen) return []

  try {
    const db = getDatabase()
    const reminderSettings = getReminderSettings(db)
    const calendarSettings = readCalendarSettings(db)

    pruneExpiredStates(nowMs)

    const candidates: AlertCandidate[] = [
      ...loadNativeCandidates(db, nowMs, calendarSettings.defaultEventReminderMinutes),
      ...(calendarSettings.notifyExternalEvents
        ? loadExternalCandidates(db, nowMs, calendarSettings.defaultEventReminderMinutes)
        : [])
    ]

    const repeatIntervalMs =
      reminderSettings.repeatIntervalMinutes !== null
        ? reminderSettings.repeatIntervalMinutes * 60_000
        : null

    const dueAlerts: CalendarEventAlert[] = []

    for (const candidate of candidates) {
      const bounds = resolveOccurrenceBounds(candidate.startAt, candidate.endAt, candidate.isAllDay)
      if (!bounds) continue
      if (nowMs >= bounds.endMs) continue

      for (const minutesBefore of candidate.popupMinutes) {
        const fireAtMs = bounds.startMs - minutesBefore * 60_000
        if (fireAtMs > nowMs) continue

        const alertKey = buildCalendarAlertKey(
          candidate.sourceType,
          candidate.eventId,
          bounds.normalizedStartAt,
          minutesBefore
        )

        const existing = alertStates.get(alertKey)
        if (existing?.dismissed) continue

        let shouldNotify = false
        let isRepeat = false

        if (!existing) {
          alertStates.set(alertKey, {
            firstFiredAtMs: nowMs,
            lastNotifiedAtMs: nowMs,
            eventEndMs: bounds.endMs,
            dismissed: false,
            snoozedUntilMs: null
          })
          shouldNotify = true
        } else if (existing.snoozedUntilMs !== null) {
          if (nowMs >= existing.snoozedUntilMs) {
            existing.snoozedUntilMs = null
            existing.lastNotifiedAtMs = nowMs
            existing.eventEndMs = bounds.endMs
            shouldNotify = true
          }
        } else if (
          repeatIntervalMs !== null &&
          nowMs - existing.lastNotifiedAtMs >= repeatIntervalMs
        ) {
          existing.lastNotifiedAtMs = nowMs
          existing.eventEndMs = bounds.endMs
          shouldNotify = true
          isRepeat = true
        }

        if (!shouldNotify) continue

        const alert: CalendarEventAlert = {
          alertKey,
          sourceType: candidate.sourceType,
          eventId: candidate.eventId,
          title: candidate.title,
          startAt: bounds.normalizedStartAt,
          endAt: bounds.normalizedEndAt,
          isAllDay: candidate.isAllDay,
          location: candidate.location,
          minutesBefore,
          ...(isRepeat ? { isRepeat: true } : {})
        }

        if (reminderSettings.notificationsEnabled) {
          showCalendarAlertDesktopNotification(alert, nowMs)
        }

        dueAlerts.push(alert)
      }
    }

    if (dueAlerts.length > 0) {
      const payload: CalendarEventAlertDueEvent = {
        alerts: dueAlerts,
        count: dueAlerts.length
      }
      broadcastToAllWindows(CalendarChannels.events.EVENT_ALERT_DUE, payload)
      log.debug(`Emitted ${dueAlerts.length} calendar event alert(s)`)
    }

    return dueAlerts
  } catch (error) {
    log.error('Error processing calendar event alerts:', error)
    return []
  }
}

export function dismissCalendarEventAlert(alertKey: string): void {
  const nowMs = Date.now()
  const existing = alertStates.get(alertKey)
  alertStates.set(alertKey, {
    firstFiredAtMs: existing?.firstFiredAtMs ?? nowMs,
    lastNotifiedAtMs: existing?.lastNotifiedAtMs ?? nowMs,
    eventEndMs: existing?.eventEndMs ?? nowMs + DAY_MS,
    dismissed: true,
    snoozedUntilMs: null
  })
  removeDeliveredNotification(alertKey)
}

export function snoozeCalendarEventAlert(alertKey: string, snoozeUntil: string): void {
  const snoozeMs = Date.parse(snoozeUntil)
  const nowMs = Date.now()
  if (Number.isNaN(snoozeMs) || snoozeMs <= nowMs) {
    throw new Error('Snooze time must be in the future')
  }
  const existing = alertStates.get(alertKey)
  alertStates.set(alertKey, {
    firstFiredAtMs: existing?.firstFiredAtMs ?? nowMs,
    lastNotifiedAtMs: existing?.lastNotifiedAtMs ?? nowMs,
    eventEndMs: existing?.eventEndMs ?? snoozeMs + DAY_MS,
    dismissed: false,
    snoozedUntilMs: snoozeMs
  })
  removeDeliveredNotification(alertKey)
}

/** Clear tracked alerts and OS banners for an event that was edited or deleted. */
export function invalidateCalendarEventAlerts(eventId: string): void {
  const nativePrefix = `cal_alert:event:${eventId}:`
  const externalPrefix = `cal_alert:external_event:${eventId}:`

  for (const key of alertStates.keys()) {
    if (key.startsWith(nativePrefix) || key.startsWith(externalPrefix)) {
      alertStates.delete(key)
    }
  }

  for (const key of liveNotifications.keys()) {
    if (key.startsWith(nativePrefix) || key.startsWith(externalPrefix)) {
      removeDeliveredNotification(key)
    }
  }
}

export function startCalendarEventAlertScheduler(): void {
  if (hasMinuteTick(MINUTE_TICK_ID)) {
    log.warn('Calendar event alert scheduler already running')
    return
  }

  processDueCalendarEventAlerts()
  registerMinuteTick(MINUTE_TICK_ID, () => {
    processDueCalendarEventAlerts()
  })
}

export function stopCalendarEventAlertScheduler(): void {
  if (hasMinuteTick(MINUTE_TICK_ID)) {
    unregisterMinuteTick(MINUTE_TICK_ID)
    log.info('Calendar event alert scheduler stopped')
  }
}

export function resetCalendarEventAlertsState(): void {
  for (const key of liveNotifications.keys()) {
    releaseNotification(key, true)
  }
  alertStates.clear()
}
