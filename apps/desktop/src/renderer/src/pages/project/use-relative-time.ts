import { useNowMinute } from '@/hooks/use-now-minute'
import { getCachedDateTimeFormat } from '@/lib/time-format'

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60_000
const SHORT_MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const SHORT_MONTH_DAY_KEY = 'day=numeric&month=short'

/**
 * Pure formatter — `now` is passed in, so this is testable and render-safe.
 *
 * Floors at every step, matching `note-card-pieces.tsx`: rounding would label a
 * 1h31m-old note "2h" here and "1h" on a folder card for the same timestamp.
 */
export function formatRelative(then: Date, language: string, now: number): string {
  const minutes = Math.floor((now - then.getTime()) / 60_000)
  if (minutes < 60) return `${Math.max(minutes, 1)}m`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / (60 * 24))}d`
  return getCachedDateTimeFormat(language, SHORT_MONTH_DAY_OPTIONS, SHORT_MONTH_DAY_KEY).format(
    then
  )
}

/** Compact relative label — "2h", "3d", else a short date. Refreshes each minute while < 7d old. */
export function useRelativeTime(iso: string | null, language: string): string | null {
  const thenMs = iso ? Date.parse(iso) : Number.NaN
  const untilMs = Number.isFinite(thenMs) ? thenMs + SEVEN_DAYS_MS : null
  const now = useNowMinute(untilMs)
  if (!iso) return null
  return formatRelative(new Date(thenMs), language, now)
}
