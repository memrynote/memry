import { getI18n } from 'react-i18next'
import { getActiveLocale } from '@/lib/active-locale'
import { formatDate } from '@/lib/format-date'
import { differenceInCalendarDays } from '@/lib/task-utils'
import { formatDateWithCache, isHour12 } from '@/lib/time-format'

const WEEKDAY_SHORT_OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'short' }
const WEEKDAY_SHORT_KEY = 'weekday=short'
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

export type DueRelative = 'today' | 'tomorrow' | 'this-week' | 'absolute'

export interface FormatTaskDueInput {
  dueDate: string
  dueTime?: string | null
  endAt?: string | null
  completedAt?: string | null
  now?: Date
}

export interface FormatTaskDueResult {
  relative: DueRelative
  label: string
  isOverdue: boolean
}

export function formatTaskDue(input: FormatTaskDueInput): FormatTaskDueResult {
  const t = getI18n().getFixedT(null, 'common')
  const now = input.now ?? new Date()
  const due = parseDateOnly(input.dueDate)
  const dayDelta = differenceInCalendarDays(due, now)

  const completed = !!input.completedAt
  const isOverdue = dayDelta < 0 && !completed

  if (isOverdue) {
    const days = Math.abs(dayDelta)
    return {
      relative: 'absolute',
      label: t('dateRelative.daysOverdue', { count: days }),
      isOverdue: true
    }
  }

  const relative: DueRelative =
    dayDelta === 0
      ? 'today'
      : dayDelta === 1
        ? 'tomorrow'
        : dayDelta > 1 && dayDelta <= 6
          ? 'this-week'
          : 'absolute'

  const datePart =
    relative === 'today'
      ? t('dateRelative.today')
      : relative === 'tomorrow'
        ? t('dateRelative.tomorrow')
        : relative === 'this-week'
          ? weekdayShort(due)
          : absoluteDate(due)

  if (!input.dueTime) {
    return { relative, label: datePart, isOverdue: false }
  }

  const startLabel = formatTime(input.dueTime)
  if (input.endAt) {
    const endLabel = formatTimeFromIso(input.endAt)
    return { relative, label: `${datePart} · ${startLabel} – ${endLabel}`, isOverdue: false }
  }
  return { relative, label: `${datePart} · ${startLabel}`, isOverdue: false }
}

function parseDateOnly(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function weekdayShort(d: Date): string {
  return formatDateWithCache(d, getActiveLocale(), WEEKDAY_SHORT_OPTIONS, WEEKDAY_SHORT_KEY)
}

function absoluteDate(d: Date): string {
  return formatDate(d)
}

function formatTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  const date = new Date()
  date.setHours(h, m, 0, 0)
  const use12h = isHour12()
  return formatDateWithCache(
    date,
    getActiveLocale(),
    use12h ? TIME_12_OPTIONS : TIME_24_OPTIONS,
    use12h ? TIME_12_KEY : TIME_24_KEY
  )
}

function formatTimeFromIso(iso: string): string {
  const use12h = isHour12()
  return formatDateWithCache(
    new Date(iso),
    getActiveLocale(),
    use12h ? TIME_12_OPTIONS : TIME_24_OPTIONS,
    use12h ? TIME_12_KEY : TIME_24_KEY
  )
}
