import { and, eq, isNull } from 'drizzle-orm'
import type {
  CreateCalendarEventInput,
  UpdateCalendarEventInput
} from '@memry/contracts/calendar-api'
import {
  calendarEventColorFromColorId,
  colorIdForCalendarEventColor
} from '@memry/contracts/calendar-colors'
import {
  calendarEvents,
  type CalendarEvent,
  type NewCalendarEvent
} from '@memry/db-schema/schema/calendar-events'
import type { DataDb } from '../database'
import { generateId } from '../lib/id'
import { createLogger } from '../lib/logger'
import { trackMainError } from '../telemetry/diagnostics'
import { emitCalendarChanged } from './change-events'
import { invalidateCalendarEventAlerts } from './event-alerts'
import {
  clearsRecurrence,
  NO_RECURRENCE_RULE,
  occurrenceKey,
  occurrenceStartKey,
  seriesRrule
} from './event-recurrence'
import {
  syncCalendarEventCreate,
  syncCalendarEventDelete,
  syncCalendarEventUpdate
} from './runtime-effects'

/**
 * The one writer of native calendar events: create, update and delete, each
 * persisted, enqueued for device sync, offered to the event's calendar
 * provider, and announced to the renderer. The IPC handlers and the repeating
 * event operations (`event-series.ts`) both go through here.
 */

const log = createLogger('Calendar:EventWrites')

export type CalendarEventChanges = Partial<Omit<NewCalendarEvent, 'id' | 'createdAt'>>

function getEvent(db: DataDb, id: string): CalendarEvent | undefined {
  return db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).get()
}

/** The live rows that replace single occurrences of `seriesId`. */
export function listOccurrenceOverrides(db: DataDb, seriesId: string): CalendarEvent[] {
  return db
    .select()
    .from(calendarEvents)
    .where(and(eq(calendarEvents.parentEventId, seriesId), isNull(calendarEvents.archivedAt)))
    .all()
}

type EventInputFields = Omit<UpdateCalendarEventInput, 'id'>

function has(input: EventInputFields, key: keyof EventInputFields): boolean {
  return Object.prototype.hasOwnProperty.call(input, key)
}

/**
 * The column changes an update input asks for, relative to `existing`. Keys
 * the input leaves out stay as they are.
 */
export function eventChangesFromInput(
  existing: Pick<CalendarEvent, 'colorId'>,
  input: EventInputFields
): CalendarEventChanges {
  const changes: CalendarEventChanges = {}
  if (has(input, 'title')) changes.title = input.title
  if (has(input, 'description')) changes.description = input.description ?? null
  if (has(input, 'location')) changes.location = input.location ?? null
  if (has(input, 'startAt')) changes.startAt = input.startAt
  if (has(input, 'endAt')) changes.endAt = input.endAt ?? null
  if (has(input, 'timezone')) changes.timezone = input.timezone
  if (has(input, 'isAllDay')) changes.isAllDay = input.isAllDay
  if (has(input, 'recurrenceRule')) changes.recurrenceRule = input.recurrenceRule ?? null
  if (has(input, 'recurrenceExceptions')) {
    changes.recurrenceExceptions = input.recurrenceExceptions ?? null
  }
  if (has(input, 'reminders')) {
    changes.reminders = input.reminders ?? null
  }
  if (has(input, 'targetCalendarId')) changes.targetCalendarId = input.targetCalendarId ?? null
  // The form sends the colour on every save. Re-saving the colour the event
  // already has must not mark colorId as edited, or each save would bump its
  // field clock and push it to Google again.
  if (
    has(input, 'color') &&
    calendarEventColorFromColorId(existing.colorId) !== (input.color ?? null)
  ) {
    changes.colorId = colorIdForCalendarEventColor(input.color ?? null)
  }
  return changes
}

/** Insert a row and publish it. */
export function insertCalendarEvent(
  db: DataDb,
  values: Omit<NewCalendarEvent, 'id' | 'createdAt' | 'modifiedAt'>
): CalendarEvent {
  const now = new Date().toISOString()
  const id = generateId()
  db.insert(calendarEvents)
    .values({ ...values, id, createdAt: now, modifiedAt: now })
    .run()
  const created = getEvent(db, id)
  if (!created) throw new Error('Failed to load created calendar event')

  try {
    syncCalendarEventCreate(id)
  } catch (error) {
    log.warn('syncCalendarEventCreate failed; event persisted locally', error)
    // The event will never reach device sync or Google — permanent divergence.
    trackMainError('calendar', 'event_create_sync_enqueue', error)
  }
  emitCalendarChanged({ entityType: 'calendar_event', id })
  return created
}

export function createCalendarEvent(db: DataDb, input: CreateCalendarEventInput): CalendarEvent {
  return insertCalendarEvent(db, {
    title: input.title,
    description: input.description ?? null,
    location: input.location ?? null,
    startAt: input.startAt,
    endAt: input.endAt ?? null,
    timezone: input.timezone,
    isAllDay: input.isAllDay,
    recurrenceRule: input.recurrenceRule ?? null,
    recurrenceExceptions: input.recurrenceExceptions ?? null,
    reminders: input.reminders ?? null,
    targetCalendarId: input.targetCalendarId ?? null,
    colorId: colorIdForCalendarEventColor(input.color ?? null)
  })
}

/**
 * An update never stores null in `recurrenceRule` or `recurrenceExceptions`:
 * sync applies both with `??` (protocol §13.7.17), so a null would leave the
 * old repeat on every other device. A clear writes `{}` and `[]` instead.
 */
function withExplicitClears(changes: CalendarEventChanges): CalendarEventChanges {
  const explicit = { ...changes }
  if (clearsRecurrence(changes)) explicit.recurrenceRule = NO_RECURRENCE_RULE
  if ('recurrenceExceptions' in changes && !changes.recurrenceExceptions?.length) {
    explicit.recurrenceExceptions = []
  }
  return explicit
}

/** Write `changes` to a row and publish the fields that changed. */
export function applyCalendarEventChanges(
  db: DataDb,
  id: string,
  requested: CalendarEventChanges
): CalendarEvent {
  const changes = withExplicitClears(requested)
  db.update(calendarEvents)
    .set({ ...changes, modifiedAt: new Date().toISOString() })
    .where(eq(calendarEvents.id, id))
    .run()
  const updated = getEvent(db, id)
  if (!updated) throw new Error('Failed to load updated calendar event')

  const changedFields = Object.keys(changes).filter((field) => field !== 'targetCalendarId')
  syncCalendarEventUpdate(id, changedFields)
  invalidateCalendarEventAlerts(id)
  emitCalendarChanged({ entityType: 'calendar_event', id })
  return updated
}

/**
 * Changes that stop `existing` repeating also drop its edited and cancelled
 * occurrences, which no longer name anything.
 */
export function changesEndingSeries(
  db: DataDb,
  existing: CalendarEvent,
  changes: CalendarEventChanges
): CalendarEventChanges {
  if (!clearsRecurrence(changes) || !seriesRrule(existing)) return changes
  for (const override of listOccurrenceOverrides(db, existing.id)) {
    removeCalendarEventRow(db, override)
  }
  return existing.recurrenceExceptions?.length ? { ...changes, recurrenceExceptions: [] } : changes
}

/** Null when the event does not exist. */
export function updateCalendarEvent(
  db: DataDb,
  input: UpdateCalendarEventInput
): { event: CalendarEvent; changedFieldCount: number } | null {
  const existing = getEvent(db, input.id)
  if (!existing) return null
  const changes = changesEndingSeries(db, existing, eventChangesFromInput(existing, input))
  const event = applyCalendarEventChanges(db, input.id, changes)
  return {
    event,
    changedFieldCount: Object.keys(changes).filter((field) => field !== 'targetCalendarId').length
  }
}

/** Remove one row, without touching its series or its overrides. */
export function removeCalendarEventRow(db: DataDb, row: CalendarEvent): void {
  db.delete(calendarEvents).where(eq(calendarEvents.id, row.id)).run()
  syncCalendarEventDelete(row.id, JSON.stringify(row))
  invalidateCalendarEventAlerts(row.id)
  emitCalendarChanged({ entityType: 'calendar_event', id: row.id })
}

/** Add an occurrence's original start to its series' cancelled occurrences. */
export function cancelOccurrence(db: DataDb, series: CalendarEvent, originalStart: string): void {
  const key = occurrenceKey(series.isAllDay, originalStart)
  const exceptions = series.recurrenceExceptions ?? []
  if (exceptions.some((iso) => occurrenceKey(series.isAllDay, iso) === key)) return
  applyCalendarEventChanges(db, series.id, {
    recurrenceExceptions: [...exceptions, occurrenceStartKey(series, originalStart)]
  })
}

/**
 * Delete an event. A repeating event takes its edited occurrences with it.
 * An edited occurrence leaves a cancelled occurrence behind in its series,
 * so the original does not come back. False when the event does not exist.
 */
export function deleteCalendarEvent(db: DataDb, id: string): boolean {
  const existing = getEvent(db, id)
  if (!existing) return false

  if (existing.parentEventId && existing.originalStartTime) {
    const series = getEvent(db, existing.parentEventId)
    if (series && seriesRrule(series)) {
      cancelOccurrence(db, series, existing.originalStartTime)
    }
  }
  if (seriesRrule(existing)) {
    for (const override of listOccurrenceOverrides(db, id)) {
      removeCalendarEventRow(db, override)
    }
  }
  removeCalendarEventRow(db, existing)
  return true
}
