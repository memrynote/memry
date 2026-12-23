import type { RepeatConfig } from '@/data/task-model'

/**
 * The repeat options the task pickers offer, as the RRULE body a calendar
 * event stores in `recurrenceRule.rrule` (#7731), and back. A rule the pickers
 * cannot show (BYSETPOS, several month days, an hourly rule...) reads as null,
 * so the form shows it as text and keeps it as it is.
 */

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const
const LAST_WEEK = 5

const pad = (value: number, width = 2): string => String(value).padStart(width, '0')

/** UNTIL for a rule that ends on `endDate`: the date itself, or the end of that local day in UTC. */
function untilValue(endDate: Date, isAllDay: boolean): string {
  const y = endDate.getFullYear()
  const m = endDate.getMonth()
  const d = endDate.getDate()
  if (isAllDay) return `${y}${pad(m + 1)}${pad(d)}`
  return new Date(y, m, d, 23, 59, 59)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
}

export function repeatConfigToRrule(config: RepeatConfig, isAllDay: boolean): string {
  const parts = [`FREQ=${config.frequency.toUpperCase()}`]
  if (config.interval > 1) parts.push(`INTERVAL=${config.interval}`)

  if (config.frequency === 'weekly' && config.daysOfWeek && config.daysOfWeek.length > 0) {
    const days = [...new Set(config.daysOfWeek)].toSorted((a, b) => a - b)
    parts.push(`BYDAY=${days.map((day) => WEEKDAYS[day]).join(',')}`)
  }
  if (config.frequency === 'monthly') {
    if (config.monthlyType === 'dayOfMonth' && config.dayOfMonth) {
      parts.push(`BYMONTHDAY=${config.dayOfMonth}`)
    } else if (
      config.monthlyType === 'weekPattern' &&
      config.weekOfMonth &&
      config.dayOfWeekForMonth !== undefined
    ) {
      const ordinal = config.weekOfMonth === LAST_WEEK ? -1 : config.weekOfMonth
      parts.push(`BYDAY=${ordinal}${WEEKDAYS[config.dayOfWeekForMonth]}`)
    }
  }

  if (config.endType === 'count' && config.endCount) parts.push(`COUNT=${config.endCount}`)
  if (config.endType === 'date' && config.endDate) {
    parts.push(`UNTIL=${untilValue(config.endDate, isAllDay)}`)
  }
  return parts.join(';')
}

function parseUntil(value: string): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value)
  if (!match) return null
  const [, y, m, d, hh, mm, ss, utc] = match
  if (hh === undefined) return new Date(Number(y), Number(m) - 1, Number(d))
  const instant = utc
    ? new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)))
    : new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss))
  return new Date(instant.getFullYear(), instant.getMonth(), instant.getDate())
}

const positiveInt = (value: string | undefined): number | null =>
  value !== undefined && /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null

const weekdayIndex = (code: string): number => (WEEKDAYS as readonly string[]).indexOf(code)

const FREQUENCIES: Partial<Record<string, RepeatConfig['frequency']>> = {
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  YEARLY: 'yearly'
}

/** The picker config for `rrule`, or null when the pickers cannot show it. */
export function rruleToRepeatConfig(rrule: string): RepeatConfig | null {
  const parts = new Map<string, string>()
  for (const token of rrule.split(';')) {
    const [key, value, extra] = token.split('=')
    if (!key || value === undefined || extra !== undefined || parts.has(key)) return null
    parts.set(key.toUpperCase(), value.toUpperCase())
  }
  const { FREQ, INTERVAL, BYDAY, BYMONTHDAY, COUNT, UNTIL, ...rest } = Object.fromEntries(parts)
  if (Object.keys(rest).length > 0 || (COUNT && UNTIL)) return null

  const frequency = FREQUENCIES[FREQ ?? '']
  const interval = INTERVAL === undefined ? 1 : positiveInt(INTERVAL)
  if (!frequency || interval === null) return null

  const config: RepeatConfig = {
    frequency,
    interval,
    endType: 'never',
    completedCount: 0,
    createdAt: new Date()
  }

  if (COUNT !== undefined) {
    const count = positiveInt(COUNT)
    if (count === null) return null
    config.endType = 'count'
    config.endCount = count
  }
  if (UNTIL !== undefined) {
    const endDate = parseUntil(UNTIL)
    if (!endDate) return null
    config.endType = 'date'
    config.endDate = endDate
  }

  if (frequency === 'weekly') {
    if (BYMONTHDAY !== undefined) return null
    if (BYDAY !== undefined) {
      const days = BYDAY.split(',').map(weekdayIndex)
      if (days.some((day) => day < 0)) return null
      config.daysOfWeek = days
    }
    return config
  }

  if (frequency === 'monthly') {
    if (BYDAY !== undefined && BYMONTHDAY !== undefined) return null
    if (BYMONTHDAY !== undefined) {
      const day = positiveInt(BYMONTHDAY)
      if (day === null || day > 31) return null
      config.monthlyType = 'dayOfMonth'
      config.dayOfMonth = day
    }
    if (BYDAY !== undefined) {
      const match = /^(-1|[1-4])(SU|MO|TU|WE|TH|FR|SA)$/.exec(BYDAY)
      if (!match) return null
      config.monthlyType = 'weekPattern'
      config.weekOfMonth = match[1] === '-1' ? LAST_WEEK : Number(match[1])
      config.dayOfWeekForMonth = weekdayIndex(match[2])
    }
    return config
  }

  return BYDAY === undefined && BYMONTHDAY === undefined ? config : null
}
