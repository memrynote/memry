function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function toLocalDateString(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function toLocalDateKey(value: string): string {
  return toLocalDateString(new Date(value))
}

/**
 * Minimal shape every calendar view shares: a projection item's local span.
 * `endAt` is exclusive for all-day items (projection stores next-day midnight)
 * and for timed items that land exactly on midnight.
 */
export interface DateSpanLike {
  startAt: string
  endAt?: string | null
  isAllDay?: boolean
}

// A span longer than this is almost certainly bad data; rendering a bar per day
// for it would stall the grid.
const MAX_SPAN_DAYS = 400

export interface SpanBounds {
  startKey: string
  endKey: string
  isMultiDay: boolean
}

export function spanStartDateKey(item: DateSpanLike): string {
  return toLocalDateKey(item.startAt)
}

function spanEndDateKeyForStart(item: DateSpanLike, startKey: string): string {
  if (!item.endAt) return startKey
  const end = new Date(item.endAt)
  if (Number.isNaN(end.getTime())) return startKey
  const endsOnMidnight =
    end.getHours() === 0 &&
    end.getMinutes() === 0 &&
    end.getSeconds() === 0 &&
    end.getMilliseconds() === 0
  // Exclusive end: a span ending at midnight belongs to the previous day.
  const inclusiveEnd = item.isAllDay || endsOnMidnight ? new Date(end.getTime() - 1) : end
  const endKey = toLocalDateString(inclusiveEnd)
  return endKey < startKey ? startKey : endKey
}

/** Parses `startAt` and `endAt` once to derive inclusive day bounds and span status. */
export function getSpanBounds(item: DateSpanLike): SpanBounds {
  const startKey = spanStartDateKey(item)
  const endKey = spanEndDateKeyForStart(item, startKey)
  return { startKey, endKey, isMultiDay: endKey > startKey }
}

/** Last day the span actually covers, inclusive. */
export function spanEndDateKey(item: DateSpanLike): string {
  return spanEndDateKeyForStart(item, spanStartDateKey(item))
}

export function spanDayCount(item: DateSpanLike): number {
  const { startKey, endKey, isMultiDay } = getSpanBounds(item)
  if (!isMultiDay) return 1
  const days = dayIndexFromDate(endKey) - dayIndexFromDate(startKey) + 1
  return Math.min(Math.max(days, 1), MAX_SPAN_DAYS)
}

export function isMultiDaySpan(item: DateSpanLike): boolean {
  return getSpanBounds(item).isMultiDay
}

/** True when the span covers `date` (a `YYYY-MM-DD` local day key). */
export function spanCoversDate(item: DateSpanLike, date: string): boolean {
  const { startKey, endKey } = getSpanBounds(item)
  return date >= startKey && date <= endKey
}

/** Every local day key the span covers, inclusive, start first. */
export function spanDateKeys(item: DateSpanLike): string[] {
  const { startKey, endKey, isMultiDay } = getSpanBounds(item)
  if (!isMultiDay) return [startKey]
  const startIdx = dayIndexFromDate(startKey)
  const count = Math.min(Math.max(dayIndexFromDate(endKey) - startIdx + 1, 1), MAX_SPAN_DAYS)
  if (count === 1) return [startKey]
  return Array.from({ length: count }, (_, i) => dateFromDayIndex(startIdx + i))
}

export function parseLocalDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day, 0, 0, 0, 0)
}

export function addLocalDays(value: string, amount: number): string {
  const date = parseLocalDate(value)
  date.setDate(date.getDate() + amount)
  return toLocalDateString(date)
}

// Clamps the day to the target month's length: Oct 31 + 1 month is Nov 30, not
// Dec 1, so a month step never skips or repeats a month.
export function addLocalMonths(value: string, amount: number): string {
  const [year, month, day] = value.split('-').map(Number)
  const targetMonth = month - 1 + amount
  const lastDay = new Date(year, targetMonth + 1, 0).getDate()
  return toLocalDateString(new Date(year, targetMonth, Math.min(day, lastDay)))
}

export function addLocalYears(value: string, amount: number): string {
  return addLocalMonths(value, 12 * amount)
}

export function toStartOfLocalDayIso(value: string): string {
  return parseLocalDate(value).toISOString()
}

export function toLocalDateInputValue(value: string): string {
  return toLocalDateString(new Date(value))
}

export function toLocalDateTimeInputValue(value: string): string {
  const date = new Date(value)
  return `${toLocalDateString(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function localInputToIso(value: string, isAllDay: boolean): string {
  const normalized = isAllDay ? `${value}T00:00:00` : value
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid calendar input datetime: ${value}`)
  }
  return date.toISOString()
}

export function getStartOfWeek(value: string, weekStartsOn: 0 | 1 = 0): string {
  const date = parseLocalDate(value)
  const diff = (date.getDay() - weekStartsOn + 7) % 7
  date.setDate(date.getDate() - diff)
  return toLocalDateString(date)
}

// The first column of the Week view: the configured week start of the anchor's week. When the
// seven days from the anchor hold today but today's week starts later (a Monday anchor flipped to
// Sunday-first while today is Sunday), today's week is shown instead, so the flip never hides today.
export function getWeekViewStart(
  anchorDate: string,
  weekStartsOn: 0 | 1,
  today: string = toLocalDateString(new Date())
): string {
  const holdsToday = today >= anchorDate && today <= addLocalDays(anchorDate, 6)
  return getStartOfWeek(holdsToday ? today : anchorDate, weekStartsOn)
}

const MAX_WEEKDAY_FORMATTER_CACHE_SIZE = 32
const weekdayFormatterCache = new Map<string, Intl.DateTimeFormat>()

function getWeekdayFormatter(locale: string, weekday: 'short' | 'narrow'): Intl.DateTimeFormat {
  const key = `${locale}|${weekday}`
  const cached = weekdayFormatterCache.get(key)
  if (cached) {
    weekdayFormatterCache.delete(key)
    weekdayFormatterCache.set(key, cached)
    return cached
  }
  const formatter = new Intl.DateTimeFormat(locale, { weekday })
  if (weekdayFormatterCache.size >= MAX_WEEKDAY_FORMATTER_CACHE_SIZE) {
    const oldestKey = weekdayFormatterCache.keys().next().value
    if (oldestKey !== undefined) {
      weekdayFormatterCache.delete(oldestKey)
    }
  }
  weekdayFormatterCache.set(key, formatter)
  return formatter
}

// Weekday header labels rotated to the given week start. June 7 2020 is a
// Sunday, so `7 + weekStartsOn` picks the first column's weekday.
export function getWeekdayLabels(
  locale: string,
  weekStartsOn: 0 | 1,
  weekday: 'short' | 'narrow' = 'short'
): string[] {
  const formatter = getWeekdayFormatter(locale, weekday)
  return Array.from({ length: 7 }, (_, i) =>
    formatter.format(new Date(2020, 5, 7 + weekStartsOn + i))
  )
}

export function getWeekNumber(value: string): number {
  const date = parseLocalDate(value)
  const startOfYear = new Date(date.getFullYear(), 0, 1)
  const daysSinceStart = Math.floor((date.getTime() - startOfYear.getTime()) / 86400000)
  return Math.ceil((daysSinceStart + startOfYear.getDay() + 1) / 7)
}

export function getMonthGridDays(anchorDate: string, weekStartsOn: 0 | 1 = 0): string[] {
  const anchor = parseLocalDate(anchorDate)
  const year = anchor.getFullYear()
  const month = anchor.getMonth()
  const firstDay = new Date(year, month, 1)
  const leadingDays = (firstDay.getDay() - weekStartsOn + 7) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const totalCells = Math.ceil((leadingDays + daysInMonth) / 7) * 7
  return Array.from({ length: totalCells }, (_, i) => {
    const d = new Date(year, month, 1 - leadingDays + i)
    return toLocalDateString(d)
  })
}

export function getTodayDateKey(): string {
  return toLocalDateString(new Date())
}

export function isToday(value: string): boolean {
  return value === getTodayDateKey()
}

export function isSameMonth(dateStr: string, anchorDate: string): boolean {
  return dateStr.slice(0, 7) === anchorDate.slice(0, 7)
}

const DAY_INDEX_EPOCH_MS = Date.UTC(2020, 0, 1)
const MS_PER_DAY = 86_400_000

export function dayIndexFromDate(value: string): number {
  const [year, month, day] = value.split('-').map(Number)
  const dateMs = Date.UTC(year, month - 1, day)
  return Math.round((dateMs - DAY_INDEX_EPOCH_MS) / MS_PER_DAY)
}

export function dateFromDayIndex(index: number): string {
  const utc = new Date(DAY_INDEX_EPOCH_MS + index * MS_PER_DAY)
  return `${utc.getUTCFullYear()}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}`
}

export function isWeekend(date: string): boolean {
  const d = parseLocalDate(date).getDay()
  return d === 0 || d === 6
}

// Fixed 42-cell (6-row) grid so year-view mini-months stay uniform.
export function getMonthGridDaysFixed(anchorDate: string, weekStartsOn: 0 | 1 = 1): string[] {
  const anchor = parseLocalDate(anchorDate)
  const year = anchor.getFullYear()
  const month = anchor.getMonth()
  const firstDay = new Date(year, month, 1)
  const leadingDays = (firstDay.getDay() - weekStartsOn + 7) % 7
  const TOTAL_CELLS = 42
  return Array.from({ length: TOTAL_CELLS }, (_, i) => {
    const d = new Date(year, month, 1 - leadingDays + i)
    return toLocalDateString(d)
  })
}
