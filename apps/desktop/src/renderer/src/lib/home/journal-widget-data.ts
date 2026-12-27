import { replaceWikiLinks } from '@memry/shared/wiki-target'
import type { HeatmapEntry } from '@memry/contracts/journal-api'
import { formatDateWithCache } from '@/lib/time-format'

const WEEKDAY_NARROW_OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'narrow' }
const WEEKDAY_NARROW_KEY = 'weekday=narrow'
const WEEKDAY_SHORT_OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'short' }
const WEEKDAY_SHORT_KEY = 'weekday=short'
const MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const MONTH_DAY_KEY = 'day=numeric&month=short'

export interface WeekDay {
  iso: string
  dayNum: number
  weekdayNarrow: string
  hasEntry: boolean
  isToday: boolean
}

export interface UpcomingDay {
  iso: string
  dayNum: number
  weekdayShort: string
  isToday: boolean
}

export type RelativeDayLabel =
  | { kind: 'today' }
  | { kind: 'yesterday' }
  | { kind: 'date'; text: string }

function toLocalIso(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function parseIso(iso: string): Date {
  return new Date(`${iso}T00:00:00`)
}

/** Seven days ending on `todayIso` (oldest first, today last). */
export function buildWeekDays(todayIso: string, entryDates: Set<string>, lang: string): WeekDay[] {
  const today = parseIso(todayIso)
  const days: WeekDay[] = []
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(today)
    d.setDate(today.getDate() - offset)
    const iso = toLocalIso(d)
    days.push({
      iso,
      dayNum: d.getDate(),
      weekdayNarrow: formatDateWithCache(d, lang, WEEKDAY_NARROW_OPTIONS, WEEKDAY_NARROW_KEY),
      hasEntry: entryDates.has(iso),
      isToday: iso === todayIso
    })
  }
  return days
}

/**
 * `count` consecutive days starting at `todayIso` (today first, then the future).
 *
 * All arithmetic runs on local calendar fields, never UTC: `parseIso` lands on local
 * midnight and `setDate` steps whole local days, so a DST boundary inside the window
 * still advances exactly one calendar day.
 */
export function buildUpcomingDays(todayIso: string, lang: string, count = 4): UpcomingDay[] {
  const today = parseIso(todayIso)
  const days: UpcomingDay[] = []
  for (let offset = 0; offset < count; offset++) {
    const d = new Date(today)
    d.setDate(today.getDate() + offset)
    days.push({
      iso: toLocalIso(d),
      dayNum: d.getDate(),
      weekdayShort: formatDateWithCache(d, lang, WEEKDAY_SHORT_OPTIONS, WEEKDAY_SHORT_KEY),
      isToday: offset === 0
    })
  }
  return days
}

/**
 * Dates with content, most recent first, capped at `limit`.
 *
 * `excludeIso` drops one date from the result -- the widget uses it to keep today
 * out of this list, since the Upcoming section's "Today" row already previews it
 * and would otherwise render the same entry snippet twice.
 */
export function recentEntryDates(
  entries: HeatmapEntry[],
  limit: number,
  excludeIso?: string
): string[] {
  return entries
    .filter((e) => e.level > 0 && e.date !== excludeIso)
    .map((e) => e.date)
    .toSorted((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .slice(0, limit)
}

export function relativeDayLabel(iso: string, todayIso: string, lang: string): RelativeDayLabel {
  if (iso === todayIso) return { kind: 'today' }
  const yesterday = parseIso(todayIso)
  yesterday.setDate(yesterday.getDate() - 1)
  if (iso === toLocalIso(yesterday)) return { kind: 'yesterday' }
  return {
    kind: 'date',
    text: formatDateWithCache(parseIso(iso), lang, MONTH_DAY_OPTIONS, MONTH_DAY_KEY)
  }
}

// ponytail: light markdown strip — drop frontmatter/markers, collapse whitespace, slice.
// Upgrade to the shared snippet util if entries need richer formatting.
export function entrySnippet(content: string, max = 140): string {
  const withoutLinks = replaceWikiLinks(
    content.replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  )
  const text = withoutLinks
    // The heading half went with the brackets above. Keeping it left
    // `Note#Heading`, and the `#` strip below then welded that into
    // `NoteHeading`.
    .replace(/[#>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}
