import type { RepeatConfig } from '@/data/task-model'

/**
 * A repeating event's rule as the tasks' repeat picker edits it (#7731). The event stores an
 * RFC 5545 RRULE body (`recurrenceRule.rrule`, no `RRULE:` prefix); the picker edits a
 * `RepeatConfig`. This module is the one place the two convert. A rule the picker cannot say
 * (BYSETPOS, BYMONTH, several month days, ...) reads as `null`, and the caller keeps the rule
 * text as it is.
 */

const WEEKDAYS: readonly string[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
/** Parts the picker can say; any other part makes the rule one it cannot edit. */
const KNOWN_PARTS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'COUNT', 'UNTIL', 'WKST'])

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

function dateStamp(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
}

/** The last instant of `date`'s local day, as the UTC stamp a zoned rule's UNTIL takes. */
function endOfDayUtcStamp(date: Date): string {
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59)
  return (
    `${end.getUTCFullYear()}${pad(end.getUTCMonth() + 1)}${pad(end.getUTCDate())}` +
    `T${pad(end.getUTCHours())}${pad(end.getUTCMinutes())}${pad(end.getUTCSeconds())}Z`
  )
}

/** The RRULE body for a picker config. An all-day series ends on a date, a timed one in UTC. */
export function repeatConfigToRrule(config: RepeatConfig, isAllDay: boolean): string {
  const parts = [`FREQ=${config.frequency.toUpperCase()}`]
  if (config.interval > 1) parts.push(`INTERVAL=${config.interval}`)
  if (config.frequency === 'weekly' && config.daysOfWeek?.length) {
    const days = [...new Set(config.daysOfWeek)].toSorted((a, b) => a - b)
    parts.push(`BYDAY=${days.map((day) => WEEKDAYS[day]).join(',')}`)
  }
  if (config.frequency === 'monthly') {
    if (config.monthlyType === 'weekPattern' && config.dayOfWeekForMonth !== undefined) {
      const ordinal = config.weekOfMonth === 5 ? -1 : (config.weekOfMonth ?? 1)
      parts.push(`BYDAY=${ordinal}${WEEKDAYS[config.dayOfWeekForMonth]}`)
    } else if (config.monthlyType === 'dayOfMonth' && config.dayOfMonth) {
      parts.push(`BYMONTHDAY=${config.dayOfMonth}`)
    }
  }
  if (config.endType === 'count' && config.endCount) parts.push(`COUNT=${config.endCount}`)
  if (config.endType === 'date' && config.endDate) {
    const end = new Date(config.endDate)
    parts.push(`UNTIL=${isAllDay ? dateStamp(end) : endOfDayUtcStamp(end)}`)
  }
  return parts.join(';')
}

function untilDate(value: string): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value)
  if (!match) return null
  const [, y, m, d, hh, mm, ss, z] = match
  if (hh !== undefined && z) {
    const at = new Date(Date.UTC(+y, +m - 1, +d, +hh, +mm, +ss))
    return new Date(at.getFullYear(), at.getMonth(), at.getDate())
  }
  return new Date(+y, +m - 1, +d)
}

/** The picker config for an RRULE body, or `null` when the picker cannot say it. */
export function rruleToRepeatConfig(rrule: string): RepeatConfig | null {
  const fields = new Map<string, string>()
  for (const part of rrule.trim().split(';')) {
    if (!part) continue
    const [key, value] = part.split('=')
    if (!key || value === undefined) return null
    const name = key.trim().toUpperCase()
    if (!KNOWN_PARTS.has(name) || fields.has(name)) return null
    fields.set(name, value.trim().toUpperCase())
  }
  const frequency = fields.get('FREQ')?.toLowerCase()
  if (
    frequency !== 'daily' &&
    frequency !== 'weekly' &&
    frequency !== 'monthly' &&
    frequency !== 'yearly'
  ) {
    return null
  }
  const interval = Number(fields.get('INTERVAL') ?? '1')
  if (!Number.isInteger(interval) || interval < 1) return null
  const config: RepeatConfig = {
    frequency,
    interval,
    endType: 'never',
    completedCount: 0,
    createdAt: new Date()
  }

  const byDay = fields.get('BYDAY')?.split(',') ?? []
  const byMonthDay = fields.get('BYMONTHDAY')
  if (frequency === 'weekly') {
    if (byMonthDay !== undefined) return null
    const days = byDay.map((code) => WEEKDAYS.indexOf(code))
    if (days.some((day) => day < 0)) return null
    if (days.length) config.daysOfWeek = days
  } else if (frequency === 'monthly') {
    if (byDay.length && byMonthDay !== undefined) return null
    if (byDay.length === 1) {
      const match = /^(-1|[1-4])(SU|MO|TU|WE|TH|FR|SA)$/.exec(byDay[0])
      if (!match) return null
      config.monthlyType = 'weekPattern'
      config.weekOfMonth = match[1] === '-1' ? 5 : Number(match[1])
      config.dayOfWeekForMonth = WEEKDAYS.indexOf(match[2])
    } else if (byDay.length > 1) {
      return null
    } else if (byMonthDay !== undefined) {
      const day = Number(byMonthDay)
      if (!Number.isInteger(day) || day < 1 || day > 31) return null
      config.monthlyType = 'dayOfMonth'
      config.dayOfMonth = day
    }
  } else if (byDay.length || byMonthDay !== undefined) {
    return null
  }

  const count = fields.get('COUNT')
  const until = fields.get('UNTIL')
  if (count !== undefined && until !== undefined) return null
  if (count !== undefined) {
    const n = Number(count)
    if (!Number.isInteger(n) || n < 1) return null
    config.endType = 'count'
    config.endCount = n
  } else if (until !== undefined) {
    const date = untilDate(until)
    if (!date) return null
    config.endType = 'date'
    config.endDate = date
  }
  return config
}

/** The `rrule` text of a stored `recurrenceRule`, or `null` for none (`{}` included). */
export function rruleOf(rule: Record<string, unknown> | null | undefined): string | null {
  const text = rule?.rrule
  return typeof text === 'string' && text.trim() ? text : null
}
