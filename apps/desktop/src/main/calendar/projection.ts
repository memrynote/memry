import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, lt, ne, or, sql } from 'drizzle-orm'
import {
  type CalendarProjectionBinding,
  type CalendarProjectionEditability,
  type CalendarProjectionItem,
  type CalendarProjectionSourceMeta,
  type CalendarRangeResponse,
  type GetCalendarRangeInput
} from '@memry/contracts/calendar-api'
import {
  calendarColorHex,
  calendarDisplayHex,
  calendarEventColorFromColorId
} from '@memry/contracts/calendar-colors'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarEvents, type CalendarAttendee } from '@memry/db-schema/schema/calendar-events'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import { reminders } from '@memry/db-schema/schema/reminders'
import { tasks } from '@memry/db-schema/schema/tasks'
import { upcomingDueDates, type RepeatConfig } from '@memry/domain-tasks'
import { createLogger } from '../lib/logger'
import { inboxItems } from '@memry/db-schema/schema/inbox'
import { noteCache, noteProperties } from '@memry/db-schema/schema/notes-cache'
import type { DataDb, IndexDb } from '../database'
import { allDayDate } from './all-day-date'
import { expandSeries, occurrenceKey, seriesRrule } from './event-recurrence'
import { occurrencesOfMemrySeries } from './google/memry-series-instances'
import { sourceCapabilities } from './provider/capabilities'

const LOCAL_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

const log = createLogger('Calendar:Projection')

function getDescriptionPreview(value: string | null | undefined): string | null {
  if (!value) return null
  return value.length > 280 ? `${value.slice(0, 277)}...` : value
}

function toLocalDateString(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function toLocalInstant(dateStr: string, timeStr: string | null): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const [hours, minutes] = (timeStr ?? '00:00').split(':').map(Number)
  return new Date(year, month - 1, day, hours, minutes, 0, 0).toISOString()
}

function toLocalAllDayEnd(dateStr: string): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  return new Date(year, month - 1, day + 1, 0, 0, 0, 0).toISOString()
}

// The calendar reads every instant in local time, so a UTC-midnight all-day date
// would land a day early west of UTC and run a day long east of it.
function toLocalAllDaySpan(
  startAt: string,
  endAt: string | null
): { startAt: string; endAt: string | null } {
  return {
    startAt: toLocalInstant(allDayDate(startAt), null),
    endAt: endAt ? toLocalInstant(allDayDate(endAt), null) : null
  }
}

// The SQL range filter compares stored instants, so it can admit an all-day
// item from the neighbouring day; drop it once the span is in local midnights.
function overlapsRange(item: CalendarProjectionItem, input: GetCalendarRangeInput): boolean {
  if (!item.isAllDay) return true
  const startsInRange = item.startAt >= input.startAt
  const endsInRange = item.endAt !== null && item.endAt > input.startAt
  return item.startAt < input.endAt && (startsInRange || endsInRange)
}

function getLocalDueDateRange(
  input: GetCalendarRangeInput
): { startDate: string; endDate: string } | null {
  const start = new Date(input.startAt)
  const end = new Date(input.endAt)

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return null
  }

  return {
    startDate: toLocalDateString(start),
    endDate: toLocalDateString(new Date(end.getTime() - 1))
  }
}

function toBinding(
  row: typeof calendarBindings.$inferSelect | undefined
): CalendarProjectionBinding | null {
  if (!row) return null

  return {
    provider: row.provider,
    remoteCalendarId: row.remoteCalendarId,
    remoteEventId: row.remoteEventId,
    ownershipMode: row.ownershipMode,
    writebackMode: row.writebackMode
  }
}

function loadBindingsBySource(
  db: DataDb,
  sourceType: typeof calendarBindings.$inferSelect.sourceType,
  sourceIds: string[]
): Map<string, CalendarProjectionBinding> {
  if (sourceIds.length === 0) return new Map()

  const rows = db
    .select()
    .from(calendarBindings)
    .where(
      and(
        eq(calendarBindings.sourceType, sourceType),
        inArray(calendarBindings.sourceId, sourceIds),
        isNull(calendarBindings.archivedAt)
      )
    )
    .all()

  return new Map(
    rows.map((row) => {
      const binding = toBinding(row)
      return [row.sourceId, binding!] as const
    })
  )
}

function nativeSource(title: string): CalendarProjectionSourceMeta {
  return {
    provider: null,
    calendarSourceId: null,
    title,
    color: null,
    kind: null,
    isMemryManaged: true
  }
}

function externalSource(row: typeof calendarSources.$inferSelect): CalendarProjectionSourceMeta {
  return {
    provider: row.provider,
    calendarSourceId: row.id,
    title: row.title,
    color: calendarDisplayHex(row.color),
    kind: row.kind,
    isMemryManaged: row.isMemryManaged
  }
}

function sortProjectionItems(items: CalendarProjectionItem[]): CalendarProjectionItem[] {
  return [...items].toSorted((left, right) => {
    if (left.startAt !== right.startAt) return left.startAt.localeCompare(right.startAt)
    return left.projectionId.localeCompare(right.projectionId)
  })
}

type EventRow = typeof calendarEvents.$inferSelect

const eventEditability: CalendarProjectionEditability = {
  canMove: true,
  canResize: true,
  canEditText: true,
  canDelete: true
}

/**
 * Native events in the range. A repeating event (#7731) projects one item per
 * occurrence, keyed by its original start; its edited occurrences are rows of
 * their own and project like any single event.
 */
function loadMemryEvents(db: DataDb, input: GetCalendarRangeInput): CalendarProjectionItem[] {
  const singles = db
    .select()
    .from(calendarEvents)
    .where(
      and(
        isNull(calendarEvents.archivedAt),
        sql`${calendarEvents.startAt} < ${input.endAt}`,
        sql`coalesce(${calendarEvents.endAt}, ${calendarEvents.startAt}) >= ${input.startAt}`
      )
    )
    .orderBy(asc(calendarEvents.startAt))
    .all()
    .filter((row) => seriesRrule(row) === null)
  const series = loadSeriesRows(db, input)
  const rows = [...singles, ...series.map((entry) => entry.row)]

  const bindings = loadBindingsBySource(
    db,
    'event',
    rows.map((row) => row.id)
  )
  const calendarColors = rows.length > 0 ? loadGoogleCalendarColors(db) : new Map<string, string>()

  const toItem = (
    row: EventRow,
    timing: { startAt: string; endAt: string | null },
    occurrence?: { originalStartTime: string; rrule: string }
  ): CalendarProjectionItem => ({
    projectionId: occurrence
      ? `event:${row.id}:${occurrence.originalStartTime}`
      : `event:${row.id}`,
    sourceType: 'event',
    sourceId: row.id,
    title: row.title,
    descriptionPreview: getDescriptionPreview(row.description),
    ...(row.isAllDay ? toLocalAllDaySpan(timing.startAt, timing.endAt) : timing),
    isAllDay: row.isAllDay,
    timezone: row.timezone,
    visualType: 'event',
    editability: eventEditability,
    source: nativeSource('memrynote'),
    binding: bindings.get(row.id) ?? null,
    snoozeOffsetMinutes: null,
    ...eventColors(
      row.colorId,
      calendarColors.get(bindings.get(row.id)?.remoteCalendarId ?? row.targetCalendarId ?? '')
    ),
    responseStatus: ownResponseStatus(row.attendees),
    ...(occurrence
      ? {
          recurrence: {
            seriesId: row.id,
            originalStartTime: occurrence.originalStartTime,
            rrule: occurrence.rrule
          }
        }
      : {})
  })

  const items = [
    ...singles.map((row) => toItem(row, { startAt: row.startAt, endAt: row.endAt ?? null })),
    ...series.flatMap(({ row, overridden }) => {
      const expansion = expandSeries(row, input, overridden)
      if (!expansion) {
        log.warn('repeating event has a rule that cannot be read; showing its first occurrence', {
          eventId: row.id
        })
        return [toItem(row, { startAt: row.startAt, endAt: row.endAt ?? null })]
      }
      if (expansion.truncated) {
        log.warn('repeating event stopped at the occurrence limit', { eventId: row.id })
      }
      const rrule = seriesRrule(row) ?? ''
      return expansion.occurrences.map((occurrence) =>
        toItem(row, occurrence, { originalStartTime: occurrence.originalStartTime, rrule })
      )
    })
  ]
  return items.filter((item) => overlapsRange(item, input))
}

/** Repeating events that start before the range ends, with the occurrences their overrides replace. */
function loadSeriesRows(
  db: DataDb,
  input: GetCalendarRangeInput
): Array<{ row: EventRow; overridden: Set<string> }> {
  const rows = db
    .select()
    .from(calendarEvents)
    .where(
      and(
        isNull(calendarEvents.archivedAt),
        isNotNull(calendarEvents.recurrenceRule),
        sql`${calendarEvents.startAt} < ${input.endAt}`
      )
    )
    .all()
    .filter((row) => seriesRrule(row) !== null)
  if (rows.length === 0) return []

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
          rows.map((row) => row.id)
        ),
        isNotNull(calendarEvents.originalStartTime)
      )
    )
    .all()

  return rows.map((row) => ({
    row,
    overridden: new Set(
      overrides
        .filter((override) => override.parentEventId === row.id)
        .map((override) => occurrenceKey(row.isAllDay, override.originalStartTime!))
    )
  }))
}

/**
 * An event shows its own colour, or else the colour of the calendar it lives
 * on, as Google Calendar does.
 */
function eventColors(
  colorId: string | null,
  calendarHex: string | null | undefined
): Pick<CalendarProjectionItem, 'color' | 'displayColor'> {
  const color = calendarEventColorFromColorId(colorId)
  return { color, displayColor: color ? calendarColorHex(color) : (calendarHex ?? null) }
}

/**
 * The user's reply to an invite: the attendee the provider marks as `self`.
 * The organiser's own event is theirs, not an invite, so it carries none.
 */
function ownResponseStatus(
  attendees: CalendarAttendee[] | null
): CalendarProjectionItem['responseStatus'] {
  const self = attendees?.find((attendee) => attendee.self === true)
  return self && !self.organizer ? (self.responseStatus ?? null) : null
}

/** Display colour of each synced Google calendar, keyed by its Google calendar id. */
function loadGoogleCalendarColors(db: DataDb): Map<string, string> {
  const rows = db
    .select({ remoteId: calendarSources.remoteId, color: calendarSources.color })
    .from(calendarSources)
    .where(
      and(
        eq(calendarSources.provider, 'google'),
        eq(calendarSources.kind, 'calendar'),
        isNull(calendarSources.archivedAt)
      )
    )
    .all()

  const colors = new Map<string, string>()
  for (const row of rows) {
    const hex = calendarDisplayHex(row.color)
    if (hex) colors.set(row.remoteId, hex)
  }
  return colors
}

const taskEditability = (canResize: boolean): CalendarProjectionEditability => ({
  canMove: true,
  canResize,
  canEditText: true,
  canDelete: true
})

type TaskRow = typeof tasks.$inferSelect

const READ_ONLY: CalendarProjectionEditability = {
  canMove: false,
  canResize: false,
  canEditText: false,
  canDelete: false
}

function taskTiming(
  row: TaskRow,
  dueDate: string
): Pick<CalendarProjectionItem, 'startAt' | 'endAt' | 'isAllDay'> & { canResize: boolean } {
  const isAllDay = !row.dueTime
  const startAt = toLocalInstant(dueDate, row.dueTime ?? null)
  const blockMinutes = isAllDay ? null : row.durationMinutes
  return {
    startAt,
    endAt: isAllDay
      ? toLocalAllDayEnd(dueDate)
      : blockMinutes
        ? new Date(Date.parse(startAt) + blockMinutes * 60_000).toISOString()
        : null,
    isAllDay,
    canResize: blockMinutes !== null
  }
}

/**
 * The dates an open repeating task will next be due, from today on. Only the
 * current occurrence is a task row; completing it creates the next one, which
 * then projects as a real task. An occurrence can be moved and resized, which
 * retimes the series (#7731); its date and text stay the series'.
 */
function loadTaskOccurrenceItems(
  db: DataDb,
  dueRange: { startDate: string; endDate: string }
): CalendarProjectionItem[] {
  const today = toLocalDateString(new Date())
  const from = today > dueRange.startDate ? today : dueRange.startDate
  const rows = db
    .select()
    .from(tasks)
    .where(
      and(
        isNotNull(tasks.repeatConfig),
        isNotNull(tasks.dueDate),
        lt(tasks.dueDate, dueRange.endDate),
        isNull(tasks.completedAt),
        isNull(tasks.archivedAt)
      )
    )
    .all()

  return rows.flatMap((row) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the column is untyped JSON; upcomingDueDates reads it the way completing the task does
    const repeatConfig = row.repeatConfig as RepeatConfig | null
    const { dates, truncated } = upcomingDueDates({ ...row, repeatConfig }, from, dueRange.endDate)
    if (truncated) log.warn('repeating task previews stopped at the step limit', { taskId: row.id })
    return dates.map((dueDate): CalendarProjectionItem => {
      const { startAt, endAt, isAllDay, canResize } = taskTiming(row, dueDate)
      return {
        projectionId: `task:${row.id}:${dueDate}`,
        sourceType: 'task',
        sourceId: row.id,
        title: row.title,
        descriptionPreview: getDescriptionPreview(row.description),
        startAt,
        endAt,
        isAllDay,
        timezone: LOCAL_TIMEZONE,
        visualType: 'task',
        editability: { ...READ_ONLY, canMove: true, canResize },
        source: nativeSource('memrynote Tasks'),
        binding: null,
        snoozeOffsetMinutes: null,
        isOccurrence: true
      }
    })
  })
}

function loadTaskItems(db: DataDb, input: GetCalendarRangeInput): CalendarProjectionItem[] {
  const dueRange = getLocalDueDateRange(input)
  if (!dueRange) return []

  const rows = db
    .select()
    .from(tasks)
    .where(
      and(
        isNotNull(tasks.dueDate),
        gte(tasks.dueDate, dueRange.startDate),
        lte(tasks.dueDate, dueRange.endDate),
        input.includeCompletedTasks ? undefined : isNull(tasks.completedAt),
        isNull(tasks.archivedAt)
      )
    )
    .orderBy(asc(tasks.dueDate), asc(tasks.dueTime), asc(tasks.position))
    .all()

  const bindings = loadBindingsBySource(
    db,
    'task',
    rows.map((row) => row.id)
  )

  const items = rows.map((row): CalendarProjectionItem => {
    const { canResize, ...timing } = taskTiming(row, row.dueDate!)

    return {
      projectionId: `task:${row.id}`,
      sourceType: 'task',
      sourceId: row.id,
      title: row.title,
      descriptionPreview: getDescriptionPreview(row.description),
      ...timing,
      timezone: LOCAL_TIMEZONE,
      visualType: 'task',
      editability: taskEditability(canResize),
      source: nativeSource('memrynote Tasks'),
      binding: bindings.get(row.id) ?? null,
      snoozeOffsetMinutes: null,
      task: {
        projectId: row.projectId,
        statusId: row.statusId,
        isCompleted: row.completedAt !== null
      }
    }
  })
  return input.includeTaskOccurrences ? [...items, ...loadTaskOccurrenceItems(db, dueRange)] : items
}

function loadReminderItems(db: DataDb, input: GetCalendarRangeInput): CalendarProjectionItem[] {
  const rows = db
    .select()
    .from(reminders)
    .where(
      and(
        // `note_date` reminders are derived from inline date pills; surfacing
        // them on the calendar is Phase 2 (read-only, own source type). Until
        // then they only fire into the inbox — exclude them here so they don't
        // leak in as editable generic 'Reminder' chips.
        ne(reminders.targetType, 'note_date'),
        or(
          and(
            eq(reminders.status, 'pending'),
            gte(reminders.remindAt, input.startAt),
            lt(reminders.remindAt, input.endAt)
          ),
          and(
            eq(reminders.status, 'snoozed'),
            isNotNull(reminders.snoozedUntil),
            gte(reminders.snoozedUntil, input.startAt),
            lt(reminders.snoozedUntil, input.endAt)
          )
        )
      )
    )
    .orderBy(asc(reminders.remindAt))
    .all()

  const bindings = loadBindingsBySource(
    db,
    'reminder',
    rows.map((row) => row.id)
  )

  const editability: CalendarProjectionEditability = {
    canMove: true,
    canResize: false,
    canEditText: true,
    canDelete: true
  }

  return rows.map((row) => {
    const isSnoozed = row.status === 'snoozed' && !!row.snoozedUntil
    const effectiveStartAt = isSnoozed ? row.snoozedUntil! : row.remindAt
    const snoozeOffsetMinutes = isSnoozed
      ? Math.round(
          (new Date(row.snoozedUntil!).getTime() - new Date(row.remindAt).getTime()) / 60000
        )
      : null

    return {
      projectionId: `reminder:${row.id}`,
      sourceType: 'reminder',
      sourceId: row.id,
      title: row.title?.trim() || 'Reminder',
      descriptionPreview: getDescriptionPreview(row.note ?? row.highlightText),
      startAt: effectiveStartAt,
      endAt: null,
      isAllDay: false,
      timezone: LOCAL_TIMEZONE,
      visualType: 'reminder',
      editability,
      source: nativeSource('memrynote Reminders'),
      binding: bindings.get(row.id) ?? null,
      snoozeOffsetMinutes
    }
  })
}

function loadNoteDateReminderItems(
  db: DataDb,
  indexDb: IndexDb,
  input: GetCalendarRangeInput
): CalendarProjectionItem[] {
  const rows = db
    .select()
    .from(reminders)
    .where(
      and(
        eq(reminders.targetType, 'note_date'),
        // note_date chips persist after firing (the date lives in the note), so
        // we include every status — upcoming (`pending`), snoozed, and already
        // fired (`triggered`/`dismissed`, rendered faded). Snoozed positions by
        // `snoozedUntil`; all other statuses by `remindAt`.
        or(
          and(
            ne(reminders.status, 'snoozed'),
            gte(reminders.remindAt, input.startAt),
            lt(reminders.remindAt, input.endAt)
          ),
          and(
            eq(reminders.status, 'snoozed'),
            isNotNull(reminders.snoozedUntil),
            gte(reminders.snoozedUntil, input.startAt),
            lt(reminders.snoozedUntil, input.endAt)
          )
        )
      )
    )
    .orderBy(asc(reminders.remindAt))
    .all()

  if (rows.length === 0) return []

  const noteIds = [...new Set(rows.map((row) => row.targetId))]
  const titleRows = indexDb
    .select({ id: noteCache.id, title: noteCache.title })
    .from(noteCache)
    .where(inArray(noteCache.id, noteIds))
    .all()
  const titleById = new Map(titleRows.map((row) => [row.id, row.title]))

  const editability: CalendarProjectionEditability = {
    canMove: false,
    canResize: false,
    canEditText: false,
    canDelete: false
  }

  return rows.map((row) => {
    const isSnoozed = row.status === 'snoozed' && !!row.snoozedUntil
    const effectiveStartAt = isSnoozed ? row.snoozedUntil! : row.remindAt
    const snoozeOffsetMinutes = isSnoozed
      ? Math.round(
          (new Date(row.snoozedUntil!).getTime() - new Date(row.remindAt).getTime()) / 60000
        )
      : null

    return {
      projectionId: `note_date:${row.id}`,
      sourceType: 'note_date' as const,
      sourceId: row.id,
      title: titleById.get(row.targetId)?.trim() || 'Untitled',
      descriptionPreview: getDescriptionPreview(row.note),
      startAt: effectiveStartAt,
      endAt: null,
      isAllDay: false,
      timezone: LOCAL_TIMEZONE,
      visualType: 'note_date' as const,
      editability,
      source: nativeSource('memrynote Notes'),
      binding: null,
      snoozeOffsetMinutes,
      noteId: row.targetId,
      anchorId: row.anchorId,
      isTriggered: row.status === 'triggered' || row.status === 'dismissed'
    }
  })
}

function loadInboxSnoozeItems(db: DataDb, input: GetCalendarRangeInput): CalendarProjectionItem[] {
  const rows = db
    .select()
    .from(inboxItems)
    .where(
      and(
        isNotNull(inboxItems.snoozedUntil),
        gte(inboxItems.snoozedUntil, input.startAt),
        lt(inboxItems.snoozedUntil, input.endAt),
        isNull(inboxItems.filedAt),
        isNull(inboxItems.archivedAt)
      )
    )
    .orderBy(asc(inboxItems.snoozedUntil))
    .all()

  const bindings = loadBindingsBySource(
    db,
    'inbox_snooze',
    rows.map((row) => row.id)
  )

  const editability: CalendarProjectionEditability = {
    canMove: true,
    canResize: false,
    canEditText: false,
    canDelete: true
  }

  return rows.map((row) => ({
    projectionId: `inbox_snooze:${row.id}`,
    sourceType: 'inbox_snooze',
    sourceId: row.id,
    title: row.title,
    descriptionPreview: getDescriptionPreview(row.content),
    startAt: row.snoozedUntil!,
    endAt: null,
    isAllDay: false,
    timezone: LOCAL_TIMEZONE,
    visualType: 'snooze',
    editability,
    source: nativeSource('memrynote Inbox'),
    binding: bindings.get(row.id) ?? null,
    snoozeOffsetMinutes: null
  }))
}

function loadExternalEvents(db: DataDb, input: GetCalendarRangeInput): CalendarProjectionItem[] {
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
        sql`${calendarExternalEvents.startAt} < ${input.endAt}`,
        sql`coalesce(${calendarExternalEvents.endAt}, ${calendarExternalEvents.startAt}) >= ${input.startAt}`,
        input.includeUnselectedSources ? undefined : eq(calendarSources.isSelected, true),
        input.externalProviders
          ? inArray(calendarSources.provider, input.externalProviders)
          : undefined
      )
    )
    .orderBy(asc(calendarExternalEvents.startAt))
    .all()
  const hidden = occurrencesOfMemrySeries(
    db,
    rows.flatMap(({ event, source }) => (source.provider === 'google' ? [event] : []))
  )

  // Events from a writable provider become editable by promotion into a
  // memrynote event. A provider with no write path (a subscribed feed, or one
  // this build does not know) has nowhere to write back, so its events are
  // read-only.
  const promotable: CalendarProjectionEditability = {
    canMove: true,
    canResize: true,
    canEditText: true,
    canDelete: true
  }
  const readOnly: CalendarProjectionEditability = {
    canMove: false,
    canResize: false,
    canEditText: false,
    canDelete: false
  }

  const items: CalendarProjectionItem[] = rows
    .filter(({ event }) => !hidden.has(event.id))
    .map(({ event, source }) => ({
      projectionId: `external_event:${event.id}`,
      sourceType: 'external_event',
      sourceId: event.id,
      title: event.title,
      descriptionPreview: getDescriptionPreview(event.description),
      ...(event.isAllDay
        ? toLocalAllDaySpan(event.startAt, event.endAt ?? null)
        : { startAt: event.startAt, endAt: event.endAt ?? null }),
      isAllDay: event.isAllDay,
      timezone: event.timezone ?? source.timezone ?? LOCAL_TIMEZONE,
      visualType: 'external_event',
      editability: sourceCapabilities(source).supportsWrite ? promotable : readOnly,
      source: externalSource(source),
      binding: null,
      snoozeOffsetMinutes: null,
      ...eventColors(event.colorId ?? null, calendarDisplayHex(source.color)),
      responseStatus: ownResponseStatus(event.attendees)
    }))
  return items.filter((item) => overlapsRange(item, input))
}

// Date-property values are usually full ISO instants (the date editor stores
// localMidnight.toISOString()), but may also be bare YYYY-MM-DD (hand-written /
// imported frontmatter). For a bare date, use it directly as the calendar day —
// parsing it via `new Date()` would treat it as UTC midnight and shift the day
// for users west of UTC. For a full instant, position by its local day.
// Known caveat: a date set as an instant on a device in one timezone can render
// a day off when viewed in a very different timezone. The proper fix is storing
// date-only values (write-side follow-up), tracked separately.
function localDayOfDateValue(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return null
  return toLocalDateString(parsed)
}

function loadNoteDatePropertyItems(
  indexDb: IndexDb,
  enabledNames: string[],
  input: GetCalendarRangeInput
): CalendarProjectionItem[] {
  if (enabledNames.length === 0) return []

  const rows = indexDb
    .select({
      noteId: noteProperties.noteId,
      name: noteProperties.name,
      value: noteProperties.value,
      title: noteCache.title
    })
    .from(noteProperties)
    .innerJoin(noteCache, eq(noteProperties.noteId, noteCache.id))
    .where(
      and(
        inArray(noteProperties.name, enabledNames),
        eq(noteProperties.type, 'date'),
        isNotNull(noteProperties.value),
        gte(noteProperties.value, input.startAt),
        lt(noteProperties.value, input.endAt)
      )
    )
    .all()

  const editability: CalendarProjectionEditability = {
    canMove: false,
    canResize: false,
    canEditText: false,
    canDelete: false
  }

  return rows.flatMap((row) => {
    const dateStr = localDayOfDateValue(row.value!)
    if (dateStr === null) return []
    return [
      {
        projectionId: `note:${row.noteId}:${row.name}`,
        sourceType: 'note' as const,
        sourceId: row.noteId,
        title: row.title,
        descriptionPreview: row.name,
        startAt: toLocalInstant(dateStr, null),
        endAt: toLocalAllDayEnd(dateStr),
        isAllDay: true,
        timezone: LOCAL_TIMEZONE,
        visualType: 'note' as const,
        editability,
        source: nativeSource('memrynote Notes'),
        binding: null,
        snoozeOffsetMinutes: null
      }
    ]
  })
}

// When the global "show notes on calendar" setting is on, plot every regular note
// as an all-day chip on its creation day. Reads the existing created_at instant —
// nothing is written to the note. Journals (date != null) already appear via their
// journal date, and non-markdown files are excluded.
function loadNotesByCreatedDate(
  indexDb: IndexDb,
  input: GetCalendarRangeInput
): CalendarProjectionItem[] {
  const rows = indexDb
    .select({
      id: noteCache.id,
      title: noteCache.title,
      createdAt: noteCache.createdAt
    })
    .from(noteCache)
    .where(
      and(
        eq(noteCache.fileType, 'markdown'),
        isNull(noteCache.date),
        gte(noteCache.createdAt, input.startAt),
        lt(noteCache.createdAt, input.endAt)
      )
    )
    .all()

  const editability: CalendarProjectionEditability = {
    canMove: false,
    canResize: false,
    canEditText: false,
    canDelete: false
  }

  return rows.flatMap((row) => {
    const dateStr = localDayOfDateValue(row.createdAt)
    if (dateStr === null) return []
    return [
      {
        projectionId: `note-created:${row.id}`,
        sourceType: 'note' as const,
        sourceId: row.id,
        title: row.title,
        descriptionPreview: null,
        startAt: toLocalInstant(dateStr, null),
        endAt: toLocalAllDayEnd(dateStr),
        isAllDay: true,
        timezone: LOCAL_TIMEZONE,
        visualType: 'note' as const,
        editability,
        source: nativeSource('memrynote Notes'),
        binding: null,
        snoozeOffsetMinutes: null
      }
    ]
  })
}

export function getCalendarRangeProjection(
  db: DataDb,
  indexDb: IndexDb,
  input: GetCalendarRangeInput,
  enabledNames: string[],
  showNotesByCreated = false
): CalendarRangeResponse {
  const notePropertyItems = loadNoteDatePropertyItems(indexDb, enabledNames, input)

  // A note whose calendar-enabled date property lands on its creation day would
  // otherwise chip twice (once per source); keep only the property chip that day.
  const notePropertyDays = new Set(
    notePropertyItems.map((item) => `${item.sourceId}:${item.startAt}`)
  )
  const noteCreatedItems = showNotesByCreated
    ? loadNotesByCreatedDate(indexDb, input).filter(
        (item) => !notePropertyDays.has(`${item.sourceId}:${item.startAt}`)
      )
    : []

  const items = sortProjectionItems([
    ...loadMemryEvents(db, input),
    ...loadTaskItems(db, input),
    ...loadReminderItems(db, input),
    ...loadNoteDateReminderItems(db, indexDb, input),
    ...loadInboxSnoozeItems(db, input),
    ...(input.includeExternal === false || input.externalProviders?.length === 0
      ? []
      : loadExternalEvents(db, input)),
    ...notePropertyItems,
    ...noteCreatedItems
  ])

  return { items }
}
