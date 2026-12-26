import type { GeneralSettings } from '@memry/contracts/settings-schemas'
import { getActiveLocale } from '@/lib/active-locale'

export type ClockFormat = GeneralSettings['clockFormat']

// Module-scoped clock format so pure (non-React) helpers and Intl calls follow the
// user's 12h/24h setting, the same way `setDateFormatPref` serves date helpers.
// Kept in sync by useClockFormatSync at the app root. '12h' is the settings default.
let currentClockFormat: ClockFormat = '12h'

export function setClockFormatPref(format: ClockFormat): void {
  currentClockFormat = format
}

export function getClockFormatPref(): ClockFormat {
  return currentClockFormat
}

/** `hour12` for an Intl call that shows a time, so it honors the clock setting. */
export function isHour12(format: ClockFormat = currentClockFormat): boolean {
  return format === '12h'
}

// Any fixed calendar day works: only the time-of-day is ever formatted, so this
// just gives Intl a Date to read the hour and minute off.
const CLOCK_REFERENCE_YEAR = 2000

const MAX_FORMATTER_CACHE_SIZE = 64
const dateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>()

const HOUR_12_OPTIONS: Intl.DateTimeFormatOptions = { hour: 'numeric', hour12: true }
const HOUR_12_KEY = 'hour=numeric&hour12=true'

const TIME_12_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true
}
const TIME_12_KEY = 'hour=numeric&hour12=true&minute=2-digit'

const TIME_24_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  hour12: false
}
const TIME_24_KEY = 'hour=numeric&hour12=false&minute=2-digit'

function serializeFormatOptions(options: Intl.DateTimeFormatOptions): string {
  const entries = Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return entries.map(([key, value]) => `${key}=${String(value)}`).join('&')
}

/**
 * Returns a cached `Intl.DateTimeFormat` for `(locale, options)` from a bounded LRU cache.
 * Hot call sites with static options may pass a precomputed canonical `optionsKey`.
 */
export function getCachedDateTimeFormat(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
  optionsKey?: string
): Intl.DateTimeFormat {
  const key = `${locale ?? ''}|${optionsKey ?? serializeFormatOptions(options)}`
  const cached = dateTimeFormatterCache.get(key)
  if (cached) {
    dateTimeFormatterCache.delete(key)
    dateTimeFormatterCache.set(key, cached)
    return cached
  }
  const formatter = new Intl.DateTimeFormat(locale, options)
  if (dateTimeFormatterCache.size >= MAX_FORMATTER_CACHE_SIZE) {
    const oldestKey = dateTimeFormatterCache.keys().next().value
    if (oldestKey !== undefined) {
      dateTimeFormatterCache.delete(oldestKey)
    }
  }
  dateTimeFormatterCache.set(key, formatter)
  return formatter
}

export function formatHour(hour: number, format: ClockFormat): string {
  if (format === '24h') {
    return `${String(hour).padStart(2, '0')}:00`
  }
  return getCachedDateTimeFormat(getActiveLocale(), HOUR_12_OPTIONS, HOUR_12_KEY).format(
    new Date(CLOCK_REFERENCE_YEAR, 0, 1, hour)
  )
}

export function formatTimeOfDay(date: Date, format: ClockFormat): string {
  const use12h = format === '12h'
  return getCachedDateTimeFormat(
    getActiveLocale(),
    use12h ? TIME_12_OPTIONS : TIME_24_OPTIONS,
    use12h ? TIME_12_KEY : TIME_24_KEY
  ).format(date)
}

export function formatTimeString(time: string, format: ClockFormat): string {
  const [hours, minutes] = time.split(':').map(Number)
  // Stored times that are not `HH:mm` (an empty-ish value, `"9"`, anything an
  // older version or an importer wrote) used to degrade into a garbage string.
  // Intl would build an Invalid Date out of them and throw mid-render instead,
  // so hand the raw value back rather than taking the whole view down.
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return time
  if (format === '24h') {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
  }
  return getCachedDateTimeFormat(getActiveLocale(), TIME_12_OPTIONS, TIME_12_KEY).format(
    new Date(CLOCK_REFERENCE_YEAR, 0, 1, hours, minutes)
  )
}
