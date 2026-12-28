import { getI18n } from 'react-i18next'
import type { InboxItem, InboxItemListItem } from '@/types'
import type { ClockFormat } from '@/lib/time-format'
import { formatDateWithCache, formatTimeOfDay } from '@/lib/time-format'
import { getActiveLocale } from '@/lib/active-locale'

const SHORT_MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const SHORT_MONTH_DAY_KEY = 'day=numeric&month=short'

// Time period groups
export type TimePeriod = 'TODAY' | 'YESTERDAY' | 'OLDER'

export interface GroupedItems<T = InboxItemListItem> {
  period: TimePeriod
  items: T[]
}

// Helper to check if two dates are the same day
const isSameDay = (date1: Date, date2: Date): boolean => {
  return (
    date1.getFullYear() === date2.getFullYear() &&
    date1.getMonth() === date2.getMonth() &&
    date1.getDate() === date2.getDate()
  )
}

/**
 * Get Date object from item's createdAt field
 * Handles both Date objects and ISO strings
 */
export const getItemDate = (item: InboxItem | InboxItemListItem): Date => {
  const createdAt = item.createdAt
  return createdAt instanceof Date ? createdAt : new Date(createdAt)
}

/**
 * Helper to group items by time period.
 *
 * Inbox items default to `createdAt`. Anything else — the project hub groups
 * notes, files and events into the same buckets — supplies its own accessor.
 */
export function groupItemsByTimePeriod<T extends InboxItem | InboxItemListItem>(
  items: T[],
  dateAccessor?: (item: T) => Date
): GroupedItems<T>[]
export function groupItemsByTimePeriod<T>(
  items: T[],
  dateAccessor: (item: T) => Date
): GroupedItems<T>[]
export function groupItemsByTimePeriod<T>(
  items: T[],
  dateAccessor?: (item: T) => Date
): GroupedItems<T>[] {
  const now = new Date()
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)

  const groups: Record<TimePeriod, T[]> = {
    TODAY: [],
    YESTERDAY: [],
    OLDER: []
  }

  items.forEach((item) => {
    const itemDate = dateAccessor
      ? dateAccessor(item)
      : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- without a dateAccessor, callers group InboxItem or InboxItemListItem; T is not constrained to them
        getItemDate(item as InboxItem | InboxItemListItem)
    if (isSameDay(itemDate, now)) {
      groups.TODAY.push(item)
    } else if (isSameDay(itemDate, yesterday)) {
      groups.YESTERDAY.push(item)
    } else {
      groups.OLDER.push(item)
    }
  })

  // Return only non-empty groups in order
  const result: GroupedItems<T>[] = []
  if (groups.TODAY.length > 0) result.push({ period: 'TODAY', items: groups.TODAY })
  if (groups.YESTERDAY.length > 0) result.push({ period: 'YESTERDAY', items: groups.YESTERDAY })
  if (groups.OLDER.length > 0) result.push({ period: 'OLDER', items: groups.OLDER })

  return result
}

// Helper to format timestamp based on time period
export const formatTimestamp = (
  timestamp: Date,
  period: TimePeriod,
  clockFormat: ClockFormat = '12h'
): string => {
  if (period === 'TODAY' || period === 'YESTERDAY') {
    return formatTimeOfDay(timestamp, clockFormat)
  }
  // For OLDER items, show date like "Dec 24"
  return formatDateWithCache(
    timestamp,
    getActiveLocale(),
    SHORT_MONTH_DAY_OPTIONS,
    SHORT_MONTH_DAY_KEY
  )
}

// Helper to format voice memo duration
export const formatDuration = (seconds: number): string => {
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

// Compact relative time (Paper-style: "2m", "1h", "3d")
export const formatCompactRelativeTime = (date: Date | string): string => {
  const d = typeof date === 'string' ? new Date(date) : date
  const now = new Date()
  const diffMs = now.getTime() - d.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMins / 60)
  const diffDays = Math.floor(diffHours / 24)

  const t = getI18n().getFixedT(null, 'common')
  if (diffMins < 1) return t('dateRelative.now')
  if (diffMins < 60) return t('dateRelative.minutesShort', { count: diffMins })
  if (diffHours < 24) return t('dateRelative.hoursShort', { count: diffHours })
  if (diffDays < 30) return t('dateRelative.daysShort', { count: diffDays })
  return formatDateWithCache(d, getActiveLocale(), SHORT_MONTH_DAY_OPTIONS, SHORT_MONTH_DAY_KEY)
}

export { extractDomain } from './url-metadata'
