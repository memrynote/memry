import ICAL from 'ical.js'
import type { CalendarEvent } from '@memry/db-schema/schema/calendar-events'
import { allDayDate } from './all-day-date'
import { isIanaZone, pad, utcToWallTime, wallTimeToUtcMs } from './ical/ical-time'

/**
 * The recurrence of a native memrynote event (#7731), in the shipped format:
 * `recurrenceRule = { rrule: '<RFC 5545 RRULE body>' }`, `recurrenceExceptions`
 * = the original starts of cancelled occurrences, and an edited occurrence is
 * its own row with `parentEventId` and `originalStartTime`.
 *
 * Timed series repeat on the wall clock of the event's `timezone`, so a 09:00
 * meeting stays at 09:00 across a daylight-saving change. All-day series
 * repeat by date. An occurrence is identified by its original start: the
 * instant for a timed series, the date for an all-day one, whichever shape
 * the stored value has.
 */

// The same caps the iCalendar expander uses: a rule like FREQ=MINUTELY from
// years back must not stall the main process.
const MAX_RECURRENCE_STEPS = 50_000
const MAX_OCCURRENCES = 5_000
const DAY_MS = 24 * 60 * 60 * 1000

export type SeriesRow = Pick<
  CalendarEvent,
  'id' | 'startAt' | 'endAt' | 'timezone' | 'isAllDay' | 'recurrenceRule' | 'recurrenceExceptions'
>

export interface SeriesOccurrence {
  /** The occurrence's original start, the key overrides and exceptions use. */
  originalStartTime: string
  startAt: string
  endAt: string | null
}

export interface SeriesExpansion {
  occurrences: SeriesOccurrence[]
  truncated: boolean
}

/**
 * The RRULE body of a repeating event, or null for a single event. A rule
 * object without a string `rrule` is no rule: that is how a cleared repeat is
 * stored (`clearsRecurrence`).
 */
export function seriesRrule(row: Pick<CalendarEvent, 'recurrenceRule'>): string | null {
  const rrule = row.recurrenceRule?.rrule
  if (typeof rrule !== 'string') return null
  const body = rrule.trim().replace(/^RRULE:/i, '')
  return body.length > 0 ? body : null
}

/**
 * Whether a change to `recurrenceRule` stops the event repeating. Sync applies
 * `recurrenceRule` and `recurrenceExceptions` with `??` (protocol §13.7.17),
 * so a null never reaches another device: a cleared repeat is stored as `{}`
 * and `[]`, which every build reads as no repeat.
 */
export function clearsRecurrence(changes: Pick<Partial<CalendarEvent>, 'recurrenceRule'>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(changes, 'recurrenceRule') &&
    seriesRrule({ recurrenceRule: changes.recurrenceRule ?? null }) === null
  )
}

export const NO_RECURRENCE_RULE: Record<string, unknown> = {}

function ruleParts(rrule: string | null): string {
  return (rrule ?? '')
    .toUpperCase()
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .toSorted()
    .join(';')
}

/** Whether two RRULE bodies are the same rule, part order and case aside. */
export function sameRule(a: string | null, b: string | null): boolean {
  return ruleParts(a) === ruleParts(b)
}

/**
 * The recurrence a provider's copy of a series has that `row` does not: its
 * rule and its cancelled starts, as changes to write. Empty when they match,
 * part order and the shape of a start aside.
 */
export function remoteRecurrenceChanges(
  row: Pick<CalendarEvent, 'isAllDay' | 'recurrenceRule' | 'recurrenceExceptions'>,
  remote: { rrule: string | null; exceptions: string[] }
): Pick<Partial<CalendarEvent>, 'recurrenceRule' | 'recurrenceExceptions'> {
  const changes: Pick<Partial<CalendarEvent>, 'recurrenceRule' | 'recurrenceExceptions'> = {}
  if (!sameRule(seriesRrule(row), remote.rrule)) {
    changes.recurrenceRule = remote.rrule
      ? { ...row.recurrenceRule, rrule: remote.rrule }
      : NO_RECURRENCE_RULE
  }
  const byKey = (starts: string[]): Map<string, string> =>
    new Map(starts.map((iso) => [occurrenceKey(row.isAllDay, iso), iso]))
  const keys = (starts: string[]): string => [...byKey(starts).keys()].toSorted().join(',')
  if (keys(row.recurrenceExceptions ?? []) !== keys(remote.exceptions)) {
    changes.recurrenceExceptions = [...byKey(remote.exceptions).values()]
  }
  return changes
}

export function seriesTimezone(row: Pick<CalendarEvent, 'timezone'>): string {
  return isIanaZone(row.timezone) ? row.timezone : 'UTC'
}

/** How an occurrence's original start compares: by date for all-day, by instant otherwise. */
export function occurrenceKey(isAllDay: boolean, iso: string): string {
  return isAllDay ? allDayDate(iso) : String(Date.parse(iso))
}

type RuleParts = Array<[string, string]>

function parseRule(rrule: string): RuleParts {
  return rrule
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf('=')
      return [part.slice(0, at).toUpperCase(), part.slice(at + 1)] as [string, string]
    })
}

function formatRule(parts: RuleParts): string {
  return parts.map(([key, value]) => `${key}=${value}`).join(';')
}

function getPart(parts: RuleParts, key: string): string | null {
  return parts.find(([name]) => name === key)?.[1] ?? null
}

/** Replace a part in place (keeping the rule's order), append it, or remove it with null. */
function setPart(parts: RuleParts, key: string, value: string | null): RuleParts {
  if (value === null) return parts.filter(([name]) => name !== key)
  if (!parts.some(([name]) => name === key)) return [...parts, [key, value]]
  return parts.map(([name, current]) => [name, name === key ? value : current])
}

export function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00.000Z`)
  next.setUTCDate(next.getUTCDate() + days)
  return next.toISOString().slice(0, 10)
}

function dayDiff(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS
  )
}

function wallOf(iso: string, timezone: string): ReturnType<typeof utcToWallTime> {
  return utcToWallTime(Date.parse(iso), timezone)
}

/** The calendar day an instant falls on: its date for all-day, its wall date in `timezone` otherwise. */
export function occurrenceDate(iso: string, isAllDay: boolean, timezone: string): string {
  if (isAllDay) return allDayDate(iso)
  const wall = wallOf(iso, timezone)
  return `${pad(wall.year, 4)}-${pad(wall.month)}-${pad(wall.day)}`
}

function dateStamp(date: string): string {
  return date.replace(/-/g, '')
}

function utcStamp(ms: number): string {
  return new Date(ms)
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:]/g, '')
}

/** Last moment the rule may produce, from its UNTIL, in the series' terms. */
function untilBound(
  until: string,
  isAllDay: boolean,
  timezone: string
): { date: string } | { ms: number } {
  const date = `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}`
  if (isAllDay) return { date }
  const time = /T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(until)
  if (!time) {
    // A date-only UNTIL on a timed series ends with that day.
    return { ms: wallTimeToUtcMs(wallFields(date, 23, 59, 59), timezone) }
  }
  const [hour, minute, second] = [Number(time[1]), Number(time[2]), Number(time[3])]
  if (time[4] === 'Z') return { ms: Date.parse(`${date}T${time[1]}:${time[2]}:${time[3]}Z`) }
  return { ms: wallTimeToUtcMs(wallFields(date, hour, minute, second), timezone) }
}

function wallFields(
  date: string,
  hour: number,
  minute: number,
  second: number
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const [year, month, day] = date.split('-').map(Number)
  return { year, month, day, hour, minute, second }
}

/**
 * Walk the rule from the series start, calling `visit` with each generated
 * occurrence (exceptions included) until it returns false. COUNT is left to
 * ical.js; UNTIL is applied here, because ical.js would compare a UTC UNTIL
 * with the floating wall-clock times the walk uses.
 */
function walkRule(
  row: SeriesRow,
  rrule: string,
  visit: (originalStartMs: number, date: string) => boolean
): { truncated: boolean } {
  const timezone = seriesTimezone(row)
  const parts = parseRule(rrule)
  const until = getPart(parts, 'UNTIL')
  const recur = ICAL.Recur.fromString(formatRule(setPart(parts, 'UNTIL', null)))
  const bound = until ? untilBound(until, row.isAllDay, timezone) : null

  const startDate = occurrenceDate(row.startAt, row.isAllDay, timezone)
  const wall = wallOf(row.startAt, timezone)
  const dtstart = row.isAllDay
    ? ICAL.Time.fromDateString(startDate)
    : ICAL.Time.fromData({ ...wallFields(startDate, wall.hour, wall.minute, wall.second) })

  const iterator = recur.iterator(dtstart)
  let steps = 0
  for (let next = iterator.next(); next; next = iterator.next()) {
    steps += 1
    if (steps > MAX_RECURRENCE_STEPS) return { truncated: true }
    const date = `${pad(next.year, 4)}-${pad(next.month)}-${pad(next.day)}`
    const ms = row.isAllDay
      ? Date.parse(`${date}T00:00:00.000Z`)
      : wallTimeToUtcMs(wallFields(date, next.hour, next.minute, next.second), timezone)
    if (bound && ('date' in bound ? date > bound.date : ms > bound.ms)) break
    if (!visit(ms, date)) break
  }
  return { truncated: false }
}

/**
 * The occurrences of a series that overlap `window`, without its cancelled
 * occurrences and without those an edited occurrence (an override row)
 * replaces. All-day occurrences come back in the stored UTC-midnight shape;
 * the projection turns them into local days. Null when the rule cannot be read.
 */
export function expandSeries(
  row: SeriesRow,
  window: { startAt: string; endAt: string },
  overriddenKeys: ReadonlySet<string> = new Set()
): SeriesExpansion | null {
  const rrule = seriesRrule(row)
  if (!rrule) return null

  const skipped = new Set([
    ...(row.recurrenceExceptions ?? []).map((iso) => occurrenceKey(row.isAllDay, iso)),
    ...overriddenKeys
  ])
  const timezone = seriesTimezone(row)
  const windowStart = Date.parse(window.startAt)
  // An all-day day is placed on local midnight later, up to a day either way.
  const windowEnd = Date.parse(window.endAt) + (row.isAllDay ? DAY_MS : 0)
  const durationMs = row.endAt ? Date.parse(row.endAt) - Date.parse(row.startAt) : null
  const spanDays = row.endAt
    ? dayDiff(
        occurrenceDate(row.startAt, true, timezone),
        occurrenceDate(row.endAt, true, timezone)
      )
    : null

  const occurrences: SeriesOccurrence[] = []
  let truncated = false
  try {
    const walk = walkRule(row, rrule, (ms, date) => {
      if (ms >= windowEnd) return false
      const originalStartTime = new Date(ms).toISOString()
      const endAt = row.isAllDay
        ? spanDays === null
          ? null
          : `${addDays(date, spanDays)}T00:00:00.000Z`
        : durationMs === null
          ? null
          : new Date(ms + durationMs).toISOString()
      const endMs = endAt ? Date.parse(endAt) : ms
      if (endMs + (row.isAllDay ? DAY_MS : 0) < windowStart) return true
      if (skipped.has(occurrenceKey(row.isAllDay, originalStartTime))) return true
      occurrences.push({ originalStartTime, startAt: originalStartTime, endAt })
      if (occurrences.length >= MAX_OCCURRENCES) {
        truncated = true
        return false
      }
      return true
    })
    truncated ||= walk.truncated
  } catch {
    return null
  }
  return { occurrences, truncated }
}

/** Whether the series has a live occurrence starting at `originalStart`. */
export function generatesOccurrence(row: SeriesRow, originalStart: string): boolean {
  const key = occurrenceKey(row.isAllDay, originalStart)
  const start = occurrenceStartKey(row, originalStart)
  const expansion = expandSeries(row, {
    startAt: start,
    endAt: new Date(Date.parse(start) + 1).toISOString()
  })
  return (
    expansion?.occurrences.some(
      (occurrence) => occurrenceKey(row.isAllDay, occurrence.originalStartTime) === key
    ) ?? false
  )
}

/**
 * The stored form of an occurrence's original start: the instant for a timed
 * series, UTC midnight of the day for an all-day one (the shape providers use
 * for an all-day `originalStartTime`).
 */
export function occurrenceStartKey(row: SeriesRow, originalStart: string): string {
  return row.isAllDay
    ? `${occurrenceKey(true, originalStart)}T00:00:00.000Z`
    : new Date(Date.parse(originalStart)).toISOString()
}

/** Whether `iso` names the occurrence at `split` or a later one. */
export function isAtOrAfter(row: SeriesRow, iso: string, split: string): boolean {
  const key = occurrenceKey(row.isAllDay, iso)
  const splitKey = occurrenceKey(row.isAllDay, split)
  return row.isAllDay ? key >= splitKey : Number(key) >= Number(splitKey)
}

/** An occurrence's own times, in the shape the series row stores them. */
export function occurrenceTimes(
  row: SeriesRow,
  originalStart: string
): { startAt: string; endAt: string | null } {
  if (!row.isAllDay) {
    const startMs = Date.parse(originalStart)
    const durationMs = row.endAt ? Date.parse(row.endAt) - Date.parse(row.startAt) : null
    return {
      startAt: new Date(startMs).toISOString(),
      endAt: durationMs === null ? null : new Date(startMs + durationMs).toISOString()
    }
  }
  const date = occurrenceKey(true, originalStart)
  const span = row.endAt ? dayDiff(allDayDate(row.startAt), allDayDate(row.endAt)) : null
  return {
    startAt: localMidnight(date),
    endAt: span === null ? null : localMidnight(addDays(date, span))
  }
}

/** How many occurrences the rule generates before `split` (COUNT counts cancelled ones too). */
function occurrencesBefore(row: SeriesRow, rrule: string, split: string): number {
  const splitKey = occurrenceKey(row.isAllDay, split)
  const splitMs = row.isAllDay ? Date.parse(`${splitKey}T00:00:00.000Z`) : Number(splitKey)
  let count = 0
  walkRule(row, rrule, (ms) => {
    if (ms >= splitMs) return false
    count += 1
    return true
  })
  return count
}

/** Whether `originalStart` is the first occurrence of the series. */
export function isFirstOccurrence(row: SeriesRow, originalStart: string): boolean {
  const rrule = seriesRrule(row)
  return !rrule || occurrencesBefore(row, rrule, originalStart) === 0
}

/**
 * The series' rule cut to end just before `split`: COUNT becomes the number
 * of occurrences before it, otherwise UNTIL is the last moment before it.
 */
export function ruleEndingBefore(row: SeriesRow, split: string): string {
  const rrule = seriesRrule(row) ?? ''
  const parts = parseRule(rrule)
  if (getPart(parts, 'COUNT') !== null) {
    return formatRule(setPart(parts, 'COUNT', String(occurrencesBefore(row, rrule, split))))
  }
  const until = row.isAllDay
    ? dateStamp(addDays(occurrenceKey(true, split), -1))
    : utcStamp(Date.parse(split) - 1000)
  return formatRule(setPart(parts, 'UNTIL', until))
}

/**
 * The rule for the series that continues from `split`: what COUNT has left,
 * with its weekdays (or day of month) moved when the occurrence moved days.
 */
export function ruleContinuingFrom(row: SeriesRow, split: string, dayShift: number): string {
  const rrule = seriesRrule(row) ?? ''
  let parts = parseRule(rrule)
  const count = getPart(parts, 'COUNT')
  if (count !== null) {
    const left = Math.max(1, Number(count) - occurrencesBefore(row, rrule, split))
    parts = setPart(parts, 'COUNT', String(left))
  }
  return shiftRuleDays(formatRule(parts), dayShift)
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const WEEKDAY_PART = /^([+-]?\d{0,2})(SU|MO|TU|WE|TH|FR|SA)$/

/**
 * Move a rule's day selectors by `dayShift` days, so a weekly Tuesday series
 * whose occurrence moves to Wednesday repeats on Wednesdays. Only the plain
 * forms the editor writes move (BYDAY weekdays, a single BYMONTHDAY); any
 * other rule is returned unchanged.
 */
export function shiftRuleDays(rrule: string, dayShift: number): string {
  if (dayShift === 0) return rrule
  const parts = parseRule(rrule)
  const freq = getPart(parts, 'FREQ')
  const byDay = getPart(parts, 'BYDAY')
  const byMonthDay = getPart(parts, 'BYMONTHDAY')
  if ((freq === 'WEEKLY' || freq === 'MONTHLY') && byDay) {
    const shifted = byDay.split(',').map((entry) => {
      const match = WEEKDAY_PART.exec(entry.trim().toUpperCase())
      if (!match) return null
      const index = (WEEKDAYS.indexOf(match[2]) + (dayShift % 7) + 7) % 7
      return `${match[1]}${WEEKDAYS[index]}`
    })
    if (shifted.some((entry) => entry === null)) return rrule
    return formatRule(setPart(parts, 'BYDAY', shifted.join(',')))
  }
  if (freq === 'MONTHLY' && byMonthDay && /^\d{1,2}$/.test(byMonthDay)) {
    const day = Number(byMonthDay) + dayShift
    if (day < 1 || day > 31) return rrule
    return formatRule(setPart(parts, 'BYMONTHDAY', String(day)))
  }
  return rrule
}

/**
 * Where an occurrence moved: the number of days and, for a timed result, the
 * new wall-clock time. Applied to the series start (and to the starts that
 * name occurrences) it moves every occurrence the same way.
 */
export interface OccurrenceMove {
  dayShift: number
  isAllDay: boolean
  timezone: string
  wallTime: { hour: number; minute: number; second: number } | null
  /** Timed results: the new duration; null keeps none. */
  durationMs: number | null
  /** All-day results: the new span in days; null keeps none. */
  spanDays: number | null
}

export function describeMove(
  row: SeriesRow,
  originalStart: string,
  next: { startAt: string; endAt: string | null; isAllDay: boolean; timezone: string }
): OccurrenceMove {
  const timezone = isIanaZone(next.timezone) ? next.timezone : seriesTimezone(row)
  const from = occurrenceDate(originalStart, row.isAllDay, seriesTimezone(row))
  const to = occurrenceDate(next.startAt, next.isAllDay, timezone)
  const wall = wallOf(next.startAt, timezone)
  return {
    dayShift: dayDiff(from, to),
    isAllDay: next.isAllDay,
    timezone,
    wallTime: next.isAllDay ? null : { hour: wall.hour, minute: wall.minute, second: 0 },
    durationMs: next.endAt ? Date.parse(next.endAt) - Date.parse(next.startAt) : null,
    spanDays: next.endAt ? dayDiff(to, occurrenceDate(next.endAt, next.isAllDay, timezone)) : null
  }
}

/**
 * Apply a move to one start of the series. `shape` picks how an all-day day
 * is written: `stored` is local midnight, as memrynote saves an all-day
 * event's start; `key` is UTC midnight, the shape occurrence keys use.
 */
export function moveStart(
  row: SeriesRow,
  iso: string,
  move: OccurrenceMove,
  shape: 'stored' | 'key'
): string {
  const date = addDays(occurrenceDate(iso, row.isAllDay, seriesTimezone(row)), move.dayShift)
  if (move.wallTime) {
    const { hour, minute, second } = move.wallTime
    return new Date(
      wallTimeToUtcMs(wallFields(date, hour, minute, second), move.timezone)
    ).toISOString()
  }
  return shape === 'key' ? `${date}T00:00:00.000Z` : localMidnight(date)
}

export function movedEnd(start: string, move: OccurrenceMove): string | null {
  if (!move.isAllDay) {
    return move.durationMs === null
      ? null
      : new Date(Date.parse(start) + move.durationMs).toISOString()
  }
  if (move.spanDays === null) return null
  return localMidnight(addDays(allDayDate(start), move.spanDays))
}

function localMidnight(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(year, month - 1, day).toISOString()
}
