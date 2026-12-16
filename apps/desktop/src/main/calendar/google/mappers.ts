import { isDeepStrictEqual } from 'node:util'
import { isCalendarDate } from '@memry/contracts/calendar-date'
import { allDayDate } from '../all-day-date'
import type {
  CalendarExternalEvent,
  NewCalendarExternalEvent
} from '@memry/db-schema/schema/calendar-external-events'
import type {
  calendarEvents,
  CalendarAttendee,
  CalendarConferenceData,
  CalendarReminders,
  CalendarVisibility
} from '@memry/db-schema/schema/calendar-events'
import type { inboxItems } from '@memry/db-schema/schema/inbox'
import type { reminders } from '@memry/db-schema/schema/reminders'
import type { tasks } from '@memry/db-schema/schema/tasks'
import type {
  CalendarSyncSourceType,
  GoogleCalendarRemoteEvent,
  GoogleCalendarUpsertEventInput
} from '../types'

export interface CalendarEventChanges {
  title: string
  description: string | null
  location: string | null
  startAt: string
  endAt: string | null
  isAllDay: boolean
  timezone: string
  attendees: CalendarAttendee[] | null
  reminders: CalendarReminders | null
  visibility: CalendarVisibility | null
  colorId: string | null
  conferenceData: CalendarConferenceData | null
  parentEventId: string | null
  originalStartTime: string | null
}

const LOCAL_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

function toTimeZoneDateParts(
  iso: string,
  timeZone: string
): { year: string; month: string; day: string; hour: string; minute: string } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })

  const parts = formatter.formatToParts(new Date(iso))
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''

  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute')
  }
}

const TASK_DUE_TIME = /^(\d{1,2}):(\d{2})(?::\d{2})?$/

/**
 * Why a task's stored schedule cannot become a calendar event, or null when it
 * can. Sync, the Rust core, and inbox filing store `dueDate`/`dueTime` as
 * unchecked strings, and the conversions below turn a bad one into a payload
 * Google rejects: a day the calendar lacks goes out as an all-day `date`
 * verbatim, a year past 9999 becomes a `+010000-...` dateTime, and a year under
 * 100 is read as 19xx by `new Date`.
 */
export function taskScheduleProblem(
  row: Pick<typeof tasks.$inferSelect, 'dueDate' | 'dueTime'>
): string | null {
  if (!row.dueDate) return 'no due date'
  if (!isCalendarDate(row.dueDate)) return 'dueDate is not a real calendar date'
  if (!row.dueTime) return null
  const time = TASK_DUE_TIME.exec(row.dueTime)
  if (!time || Number(time[1]) > 23 || Number(time[2]) > 59) {
    return 'dueTime is not a valid time of day'
  }
  return null
}

function toLocalDateTime(dateStr: string, timeStr: string | null): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const [hours, minutes] = (timeStr ?? '00:00').split(':').map(Number)
  return new Date(year, month - 1, day, hours, minutes, 0, 0).toISOString()
}

/**
 * An all-day date travels as UTC midnight of that calendar day, the same
 * convention the Google and CalDAV readers use. Local midnight converted to
 * UTC lands on the previous day east of UTC, and writers slice the date part.
 */
function toAllDayStart(dateStr: string): string {
  return `${dateStr}T00:00:00.000Z`
}

function toAllDayEnd(dateStr: string): string {
  const date = new Date(`${dateStr}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString()
}

function toGoogleRecurrenceArray(
  rule: Record<string, unknown> | null | undefined
): string[] | null {
  if (!rule) return null
  const rrule = typeof rule.rrule === 'string' ? rule.rrule : null
  return rrule ? [`RRULE:${rrule}`] : null
}

function isoToUtcIcalStamp(iso: string): string {
  // 2026-05-10T09:00:00.000Z → 20260510T090000Z
  const trimmed = iso.replace(/\.\d+/, '')
  return trimmed.replace(/[-:]/g, '')
}

function isoToZonedIcalStamp(iso: string, timezone: string): string {
  // Convert the UTC instant to wall-clock components in `timezone`,
  // then emit YYYYMMDDTHHMMSS (no trailing Z — TZID carries the zone).
  const parts = toTimeZoneDateParts(iso, timezone)
  const seconds = getZonedSeconds(iso, timezone)
  return `${parts.year}${parts.month}${parts.day}T${parts.hour}${parts.minute}${seconds}`
}

function getZonedSeconds(iso: string, timezone: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    second: '2-digit',
    hourCycle: 'h23'
  })
  const second =
    formatter.formatToParts(new Date(iso)).find((part) => part.type === 'second')?.value ?? '00'
  // Some runtimes emit '0' instead of '00' for second: '2-digit'. Pad defensively.
  return second.padStart(2, '0')
}

function buildExdateLine(iso: string, timezone: string, isAllDay: boolean): string {
  // An all-day series repeats by date, so its exceptions are dates too.
  if (isAllDay) return `EXDATE;VALUE=DATE:${allDayDate(iso).replace(/-/g, '')}`
  if (timezone === 'UTC') {
    return `EXDATE:${isoToUtcIcalStamp(iso)}`
  }
  return `EXDATE;TZID=${timezone}:${isoToZonedIcalStamp(iso, timezone)}`
}

function toGoogleRecurrenceWithExceptions(
  rule: Record<string, unknown> | null | undefined,
  exceptions: string[] | null | undefined,
  timezone: string,
  isAllDay: boolean
): string[] | null {
  const rruleLines = toGoogleRecurrenceArray(rule) ?? []
  const exdateLines =
    exceptions && exceptions.length > 0
      ? exceptions.map((iso) => buildExdateLine(iso, timezone, isAllDay))
      : []

  const all = [...rruleLines, ...exdateLines]
  return all.length > 0 ? all : null
}

export function mapCalendarEventToGoogleInput(
  row: typeof calendarEvents.$inferSelect
): GoogleCalendarUpsertEventInput {
  return {
    sourceType: 'event',
    sourceId: row.id,
    title: row.title,
    description: row.description ?? null,
    location: row.location ?? null,
    startAt: row.startAt,
    endAt: row.endAt ?? null,
    isAllDay: row.isAllDay,
    timezone: row.timezone,
    recurrence: toGoogleRecurrenceWithExceptions(
      row.recurrenceRule,
      row.recurrenceExceptions ?? null,
      row.timezone,
      row.isAllDay
    ),
    attendees: row.attendees ?? null,
    reminders: row.reminders ?? null,
    visibility: row.visibility ?? null,
    colorId: row.colorId ?? null,
    conferenceData: row.conferenceData ?? null,
    recurringEventId: row.parentEventId ?? null,
    originalStartTime: row.originalStartTime ?? null
  }
}

export function mapTaskToGoogleInput(
  row: typeof tasks.$inferSelect
): GoogleCalendarUpsertEventInput {
  const problem = taskScheduleProblem(row)
  if (problem || !row.dueDate) {
    throw new Error(`Task ${row.id} cannot be a calendar event: ${problem ?? 'no due date'}`)
  }

  const isAllDay = !row.dueTime

  return {
    sourceType: 'task',
    sourceId: row.id,
    title: row.title,
    description: row.description ?? null,
    location: null,
    startAt: isAllDay
      ? toAllDayStart(row.dueDate)
      : toLocalDateTime(row.dueDate, row.dueTime ?? null),
    endAt: isAllDay ? toAllDayEnd(row.dueDate) : null,
    isAllDay,
    timezone: LOCAL_TIMEZONE,
    recurrence: null
  }
}

export function mapReminderToGoogleInput(
  row: typeof reminders.$inferSelect
): GoogleCalendarUpsertEventInput {
  const startAt = row.status === 'snoozed' && row.snoozedUntil ? row.snoozedUntil : row.remindAt

  return {
    sourceType: 'reminder',
    sourceId: row.id,
    title: row.title?.trim() || 'Reminder',
    description: row.note ?? row.highlightText ?? null,
    location: null,
    startAt,
    endAt: null,
    isAllDay: false,
    timezone: LOCAL_TIMEZONE,
    recurrence: null
  }
}

export function mapInboxSnoozeToGoogleInput(
  row: typeof inboxItems.$inferSelect
): GoogleCalendarUpsertEventInput {
  if (!row.snoozedUntil) {
    throw new Error(`Inbox item ${row.id} is not snoozed`)
  }

  return {
    sourceType: 'inbox_snooze',
    sourceId: row.id,
    title: row.title,
    description: row.content ?? null,
    location: null,
    startAt: row.snoozedUntil,
    endAt: null,
    isAllDay: false,
    timezone: LOCAL_TIMEZONE,
    recurrence: null
  }
}

export function mapGoogleEventToExternalEventRecord(
  sourceId: string,
  event: GoogleCalendarRemoteEvent,
  now: string
): NewCalendarExternalEvent {
  return {
    id: `calendar_external_event:${sourceId}:${event.id}`,
    sourceId,
    remoteEventId: event.id,
    remoteEtag: event.etag,
    remoteUpdatedAt: event.updatedAt,
    title: event.title,
    description: event.description,
    location: event.location,
    startAt: event.startAt,
    endAt: event.endAt,
    timezone: event.timezone,
    isAllDay: event.isAllDay,
    status: event.status,
    recurrenceRule: null,
    attendees: event.attendees ?? null,
    reminders: event.reminders ?? null,
    visibility: event.visibility ?? null,
    colorId: event.colorId ?? null,
    conferenceData: event.conferenceData ?? null,
    rawPayload: event.raw,
    archivedAt: event.status === 'cancelled' ? now : null,
    createdAt: now,
    modifiedAt: now
  }
}

const EXTERNAL_EVENT_BOOKKEEPING_KEYS = new Set<string>([
  'id',
  'clock',
  'syncedAt',
  'createdAt',
  'modifiedAt'
])

/**
 * JSON round trip, the way the row's JSON columns are stored: an optional
 * property set to `undefined` is dropped and a missing value reads as null.
 */
function storedForm(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null))
}

/**
 * Whether the stored row already holds everything `record` would write. The
 * clock, sync stamp, and created/modified times are bookkeeping, not content,
 * so a re-import of an event Google did not change compares equal.
 */
export function externalEventMatchesRecord(
  existing: CalendarExternalEvent,
  record: NewCalendarExternalEvent
): boolean {
  const incoming: Record<string, unknown> = record
  return Object.entries(existing).every(
    ([key, stored]) =>
      EXTERNAL_EVENT_BOOKKEEPING_KEYS.has(key) ||
      isDeepStrictEqual(storedForm(stored), storedForm(incoming[key]))
  )
}

export function mapGoogleEventToCalendarEventChanges(
  event: GoogleCalendarRemoteEvent
): CalendarEventChanges {
  return {
    title: event.title,
    description: event.description,
    location: event.location,
    startAt: event.startAt,
    endAt: event.endAt,
    isAllDay: event.isAllDay,
    timezone: event.timezone,
    attendees: event.attendees ?? null,
    reminders: event.reminders ?? null,
    visibility: event.visibility ?? null,
    colorId: event.colorId ?? null,
    conferenceData: event.conferenceData ?? null,
    parentEventId: event.recurringEventId ?? null,
    originalStartTime: event.originalStartTime ?? null
  }
}

export function mapGoogleEventToTaskSchedule(event: GoogleCalendarRemoteEvent): {
  dueDate: string
  dueTime: string | null
} {
  const timeZone = event.timezone || LOCAL_TIMEZONE

  if (event.isAllDay) {
    // All-day startAt is UTC midnight of the calendar day; the date part is
    // the day. Projecting it into a zone west of UTC would yield the day before.
    return { dueDate: event.startAt.slice(0, 10), dueTime: null }
  }

  const parts = toTimeZoneDateParts(event.startAt, timeZone)
  return {
    dueDate: `${parts.year}-${parts.month}-${parts.day}`,
    dueTime: `${parts.hour}:${parts.minute}`
  }
}

export function mapGoogleEventToReminderAt(event: GoogleCalendarRemoteEvent): string {
  if (event.isAllDay) {
    return event.startAt.replace(/T.*$/, 'T00:00:00.000Z')
  }

  return event.startAt
}

export function getLocalSourceTimezone(event: GoogleCalendarRemoteEvent): string {
  return event.timezone || LOCAL_TIMEZONE
}

export function supportsDeleteClearSchedule(sourceType: CalendarSyncSourceType): boolean {
  return sourceType !== 'event'
}
