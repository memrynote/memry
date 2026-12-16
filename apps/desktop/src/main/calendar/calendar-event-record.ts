import type { CalendarEventRecord } from '@memry/contracts/calendar-api'
import { calendarEventColorFromColorId } from '@memry/contracts/calendar-colors'
import type { CalendarEvent } from '@memry/db-schema/schema/calendar-events'

export function mapCalendarEvent(row: CalendarEvent): CalendarEventRecord {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    location: row.location ?? null,
    startAt: row.startAt,
    endAt: row.endAt ?? null,
    timezone: row.timezone,
    isAllDay: row.isAllDay,
    recurrenceRule: row.recurrenceRule ?? null,
    recurrenceExceptions: row.recurrenceExceptions ?? null,
    attendees: row.attendees ?? null,
    reminders: row.reminders ?? null,
    visibility: row.visibility ?? null,
    colorId: row.colorId ?? null,
    color: calendarEventColorFromColorId(row.colorId),
    conferenceData: row.conferenceData ?? null,
    parentEventId: row.parentEventId ?? null,
    originalStartTime: row.originalStartTime ?? null,
    targetCalendarId: row.targetCalendarId ?? null,
    archivedAt: row.archivedAt ?? null,
    syncedAt: row.syncedAt ?? null,
    createdAt: row.createdAt,
    modifiedAt: row.modifiedAt
  }
}
