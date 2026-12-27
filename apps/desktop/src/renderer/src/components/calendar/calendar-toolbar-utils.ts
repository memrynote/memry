import { getCachedDateTimeFormat } from '@/lib/time-format'
import type { CalendarWorkspaceView } from './calendar-toolbar'
import { addLocalDays, getStartOfWeek, parseLocalDate } from './date-utils'

const WEEKDAY_LONG_OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'long' }
const WEEKDAY_LONG_KEY = 'weekday=long'
const SHORT_DATE_YEAR_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric'
}
const SHORT_DATE_YEAR_KEY = 'day=numeric&month=short&year=numeric'

export function getSubLabel(
  view: CalendarWorkspaceView,
  anchorDate: string,
  locale?: string
): string {
  const date = parseLocalDate(anchorDate)

  if (view === 'day') {
    return getCachedDateTimeFormat(locale, WEEKDAY_LONG_OPTIONS, WEEKDAY_LONG_KEY).format(date)
  }

  if (view === 'week') {
    const start = parseLocalDate(getStartOfWeek(anchorDate))
    const end = parseLocalDate(addLocalDays(getStartOfWeek(anchorDate), 6))
    const fmt = getCachedDateTimeFormat(locale, SHORT_DATE_YEAR_OPTIONS, SHORT_DATE_YEAR_KEY)
    return `${fmt.format(start)} – ${fmt.format(end)}`
  }

  if (view === 'month' || view === 'timeline') {
    const first = new Date(date.getFullYear(), date.getMonth(), 1)
    const last = new Date(date.getFullYear(), date.getMonth() + 1, 0)
    const fmt = getCachedDateTimeFormat(locale, SHORT_DATE_YEAR_OPTIONS, SHORT_DATE_YEAR_KEY)
    return `${fmt.format(first)} – ${fmt.format(last)}`
  }

  return String(date.getFullYear())
}
