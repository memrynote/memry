import { eq } from 'drizzle-orm'
import type {
  DeleteCalendarEventOccurrenceInput,
  UpdateCalendarEventOccurrenceInput
} from '@memry/contracts/calendar-api'
import { calendarEvents, type CalendarEvent } from '@memry/db-schema/schema/calendar-events'
import type { DataDb } from '../database'
import {
  applyCalendarEventChanges,
  cancelOccurrence,
  changesEndingSeries,
  deleteCalendarEvent,
  eventChangesFromInput,
  insertCalendarEvent,
  listOccurrenceOverrides,
  removeCalendarEventRow,
  type CalendarEventChanges
} from './calendar-event-writes'
import {
  clearsRecurrence,
  describeMove,
  isAtOrAfter,
  isFirstOccurrence,
  moveStart,
  movedEnd,
  occurrenceKey,
  occurrenceStartKey,
  occurrenceTimes,
  ruleContinuingFrom,
  ruleEndingBefore,
  seriesRrule,
  shiftRuleDays,
  type OccurrenceMove
} from './event-recurrence'
import { assertEditScopeAllowed } from './event-series-scopes'
import { findLiveBinding } from './provider/write-routing'

/**
 * Edit and delete scopes for a native repeating event (#7731), with Google
 * Calendar's semantics:
 *
 * - `this`: one occurrence. An edit writes an override row (`parentEventId`,
 *   `originalStartTime`); a delete cancels the occurrence in the series'
 *   `recurrenceExceptions`. `event-series-scopes` says when a series
 *   cannot take that edit.
 * - `following`: the series ends just before the occurrence and a new series
 *   starts there with the edit. Overrides from the occurrence on are dropped.
 *   On the first occurrence this is `all`.
 * - `all`: the series row itself. Moving an occurrence moves every occurrence
 *   by the same days and to the same time; overrides are kept and still name
 *   the occurrence they replace.
 */

type OccurrenceChanges = Omit<
  UpdateCalendarEventOccurrenceInput,
  'seriesId' | 'originalStartTime' | 'scope'
>

function getEvent(db: DataDb, id: string): CalendarEvent | undefined {
  return db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).get()
}

function getSeries(db: DataDb, id: string): CalendarEvent | null {
  const row = getEvent(db, id)
  return row && !row.archivedAt && seriesRrule(row) ? row : null
}

function withoutRecurrence(changes: CalendarEventChanges): CalendarEventChanges {
  const { recurrenceRule: _rule, recurrenceExceptions: _exceptions, ...rest } = changes
  return rest
}

/** The fields a new row made from a series carries over (not its times or recurrence). */
function copiedFields(series: CalendarEvent) {
  return {
    title: series.title,
    description: series.description,
    location: series.location,
    timezone: series.timezone,
    isAllDay: series.isAllDay,
    attendees: series.attendees,
    reminders: series.reminders,
    visibility: series.visibility,
    colorId: series.colorId,
    conferenceData: series.conferenceData,
    targetCalendarId: series.targetCalendarId
  }
}

/** Where the edit puts the occurrence, falling back to where it is now. */
function nextTimes(
  series: CalendarEvent,
  originalStart: string,
  input: OccurrenceChanges
): { startAt: string; endAt: string | null; isAllDay: boolean; timezone: string } {
  const current = occurrenceTimes(series, originalStart)
  return {
    startAt: input.startAt ?? current.startAt,
    endAt: Object.prototype.hasOwnProperty.call(input, 'endAt')
      ? (input.endAt ?? null)
      : current.endAt,
    isAllDay: input.isAllDay ?? series.isAllDay,
    timezone: input.timezone ?? series.timezone
  }
}

function sameTimes(
  series: CalendarEvent,
  originalStart: string,
  next: ReturnType<typeof nextTimes>
): boolean {
  const current = occurrenceTimes(series, originalStart)
  const key = (iso: string | null): string | null =>
    iso === null ? null : occurrenceKey(series.isAllDay, iso)
  return (
    next.isAllDay === series.isAllDay &&
    key(next.startAt) === key(current.startAt) &&
    key(next.endAt) === key(current.endAt)
  )
}

function findOverride(
  db: DataDb,
  series: CalendarEvent,
  originalStart: string
): CalendarEvent | undefined {
  const key = occurrenceKey(series.isAllDay, originalStart)
  return listOccurrenceOverrides(db, series.id).find(
    (row) =>
      row.originalStartTime !== null &&
      occurrenceKey(series.isAllDay, row.originalStartTime) === key
  )
}

function editThis(
  db: DataDb,
  series: CalendarEvent,
  originalStart: string,
  input: OccurrenceChanges
): CalendarEvent {
  const existing = findOverride(db, series, originalStart)
  if (existing) {
    return applyCalendarEventChanges(
      db,
      existing.id,
      withoutRecurrence(eventChangesFromInput(existing, input))
    )
  }
  return insertCalendarEvent(db, {
    ...copiedFields(series),
    ...occurrenceTimes(series, originalStart),
    ...withoutRecurrence(eventChangesFromInput(series, input)),
    recurrenceRule: null,
    recurrenceExceptions: null,
    parentEventId: series.id,
    originalStartTime: occurrenceStartKey(series, originalStart)
  })
}

/** Move every start that names an occurrence (exceptions, override keys) with the series. */
function moveOccurrenceKeys(
  db: DataDb,
  series: CalendarEvent,
  move: OccurrenceMove,
  exceptions: string[]
): string[] {
  for (const override of listOccurrenceOverrides(db, series.id)) {
    if (!override.originalStartTime) continue
    applyCalendarEventChanges(db, override.id, {
      originalStartTime: moveStart(series, override.originalStartTime, move, 'key')
    })
  }
  return exceptions.map((iso) => moveStart(series, iso, move, 'key'))
}

function editAll(
  db: DataDb,
  series: CalendarEvent,
  originalStart: string,
  input: OccurrenceChanges
): CalendarEvent {
  const {
    startAt: _s,
    endAt: _e,
    isAllDay: _a,
    timezone: _t,
    ...fieldChanges
  } = eventChangesFromInput(series, input)
  const next = nextTimes(series, originalStart, input)
  const unmoved = sameTimes(series, originalStart, next)
  if (clearsRecurrence(fieldChanges)) {
    // The event that is left is the edited occurrence, at the times the edit gave it.
    return applyCalendarEventChanges(
      db,
      series.id,
      changesEndingSeries(db, series, { ...fieldChanges, ...next })
    )
  }
  if (unmoved) return applyCalendarEventChanges(db, series.id, fieldChanges)

  const move = describeMove(series, originalStart, next)
  const startAt = moveStart(series, series.startAt, move, 'stored')
  const rrule = seriesRrule(series) ?? ''
  const exceptions = moveOccurrenceKeys(db, series, move, series.recurrenceExceptions ?? [])
  return applyCalendarEventChanges(db, series.id, {
    ...fieldChanges,
    startAt,
    endAt: movedEnd(startAt, move),
    isAllDay: move.isAllDay,
    timezone: move.timezone,
    ...(fieldChanges.recurrenceRule === undefined && move.dayShift !== 0
      ? { recurrenceRule: { ...series.recurrenceRule, rrule: shiftRuleDays(rrule, move.dayShift) } }
      : {}),
    ...(exceptions.length > 0 ? { recurrenceExceptions: exceptions } : {})
  })
}

/** End the series just before `split`, dropping what it held from there on. */
function endSeriesBefore(db: DataDb, series: CalendarEvent, split: string): string[] {
  const exceptions = series.recurrenceExceptions ?? []
  const kept = exceptions.filter((iso) => !isAtOrAfter(series, iso, split))
  applyCalendarEventChanges(db, series.id, {
    recurrenceRule: { ...series.recurrenceRule, rrule: ruleEndingBefore(series, split) },
    ...(kept.length !== exceptions.length ? { recurrenceExceptions: kept } : {})
  })
  for (const override of listOccurrenceOverrides(db, series.id)) {
    if (override.originalStartTime && isAtOrAfter(series, override.originalStartTime, split)) {
      removeCalendarEventRow(db, override)
    }
  }
  return exceptions.filter((iso) => isAtOrAfter(series, iso, split))
}

function editFollowing(
  db: DataDb,
  series: CalendarEvent,
  originalStart: string,
  input: OccurrenceChanges
): CalendarEvent {
  const next = nextTimes(series, originalStart, input)
  const move = describeMove(series, originalStart, next)
  const changes = eventChangesFromInput(series, input)
  const laterExceptions = endSeriesBefore(db, series, originalStart)
  const timesMoved = !sameTimes(series, originalStart, next)
  const exceptions = timesMoved
    ? laterExceptions.map((iso) => moveStart(series, iso, move, 'key'))
    : laterExceptions

  // The new series goes to the calendar the original was written to.
  const targetCalendarId =
    series.targetCalendarId ??
    findLiveBinding(db, { sourceType: 'event', sourceId: series.id })?.remoteCalendarId ??
    null

  return insertCalendarEvent(db, {
    ...copiedFields(series),
    targetCalendarId,
    ...withoutRecurrence(changes),
    ...next,
    recurrenceRule:
      changes.recurrenceRule !== undefined
        ? changes.recurrenceRule
        : {
            ...series.recurrenceRule,
            rrule: ruleContinuingFrom(series, originalStart, move.dayShift)
          },
    // Cancelled starts mean nothing on an event that does not repeat.
    recurrenceExceptions: exceptions.length > 0 && !clearsRecurrence(changes) ? exceptions : null,
    parentEventId: null,
    originalStartTime: null
  })
}

/** Null when the series does not exist or does not repeat. */
export function updateEventOccurrence(
  db: DataDb,
  input: UpdateCalendarEventOccurrenceInput
): CalendarEvent | null {
  const { seriesId, originalStartTime, scope, ...changes } = input
  const series = getSeries(db, seriesId)
  if (!series) return null
  assertEditScopeAllowed(db, series.id, scope)
  if (scope === 'this') return editThis(db, series, originalStartTime, changes)
  if (scope === 'following' && !isFirstOccurrence(series, originalStartTime)) {
    return editFollowing(db, series, originalStartTime, changes)
  }
  return editAll(db, series, originalStartTime, changes)
}

/** False when the series does not exist or does not repeat. */
export function deleteEventOccurrence(
  db: DataDb,
  input: DeleteCalendarEventOccurrenceInput
): boolean {
  const series = getSeries(db, input.seriesId)
  if (!series) return false
  const { originalStartTime: originalStart, scope } = input

  if (scope === 'this') {
    const override = findOverride(db, series, originalStart)
    if (override) removeCalendarEventRow(db, override)
    cancelOccurrence(db, series, originalStart)
    return true
  }
  if (scope === 'following' && !isFirstOccurrence(series, originalStart)) {
    endSeriesBefore(db, series, originalStart)
    return true
  }
  return deleteCalendarEvent(db, series.id)
}
