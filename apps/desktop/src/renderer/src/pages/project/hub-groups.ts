import { groupItemsByTimePeriod, type GroupedItems, type TimePeriod } from '@/lib/inbox-utils'
import type {
  ProjectLinkedEvent,
  ProjectLinkedFile,
  ProjectLinkedNote
} from '@memry/contracts/tasks-api'

/**
 * The hub lists notes, files and events with the Inbox's time sections. Notes
 * and files reuse the Inbox buckets verbatim (Today / Yesterday / Older) off
 * their last-modified stamp.
 *
 * Events cannot: they mostly point forward, and every future event would land
 * in "Older". They get their own forward-facing buckets instead, rendered with
 * the same section chrome.
 */
export type EventPeriod = 'TODAY' | 'TOMORROW' | 'UPCOMING' | 'PAST'

/** i18n key under `projectHub.groups` for a section label. */
export const periodLabelKey = (period: TimePeriod | EventPeriod): string =>
  `projectHub.groups.${period.toLowerCase()}`

const byModifiedAt = (item: ProjectLinkedNote | ProjectLinkedFile): Date =>
  new Date(item.modifiedAt)

export const groupNotesByModified = (
  notes: ProjectLinkedNote[]
): GroupedItems<ProjectLinkedNote>[] => groupItemsByTimePeriod(notes, byModifiedAt)

export const groupFilesByModified = (
  files: ProjectLinkedFile[]
): GroupedItems<ProjectLinkedFile>[] => groupItemsByTimePeriod(files, byModifiedAt)

export interface GroupedEvents {
  period: EventPeriod
  items: ProjectLinkedEvent[]
}

const startOfDay = (date: Date): Date => {
  const copy = new Date(date)
  copy.setHours(0, 0, 0, 0)
  return copy
}

/** `days` ahead of `from`, via setDate so a DST boundary does not shift the cut. */
const addDays = (from: Date, days: number): Date => {
  const copy = new Date(from)
  copy.setDate(copy.getDate() + days)
  return copy
}

interface TimedEvent {
  event: ProjectLinkedEvent
  startMs: number
}

const byStartMsAsc = (a: TimedEvent, b: TimedEvent): number => a.startMs - b.startMs
const byStartMsDesc = (a: TimedEvent, b: TimedEvent): number => b.startMs - a.startMs

export const groupEventsByStart = (
  events: ProjectLinkedEvent[],
  now: Date = new Date()
): GroupedEvents[] => {
  const today = startOfDay(now)
  const todayMs = today.getTime()
  const tomorrowMs = addDays(today, 1).getTime()
  const dayAfterMs = addDays(today, 2).getTime()

  const groups: Record<EventPeriod, TimedEvent[]> = {
    TODAY: [],
    TOMORROW: [],
    UPCOMING: [],
    PAST: []
  }

  for (const event of events) {
    const startMs = Date.parse(event.startAt)
    const entry = { event, startMs }
    if (startMs < todayMs) groups.PAST.push(entry)
    else if (startMs < tomorrowMs) groups.TODAY.push(entry)
    else if (startMs < dayAfterMs) groups.TOMORROW.push(entry)
    else groups.UPCOMING.push(entry)
  }

  // Soonest first while looking forward; most recent first when looking back.
  groups.TODAY.sort(byStartMsAsc)
  groups.TOMORROW.sort(byStartMsAsc)
  groups.UPCOMING.sort(byStartMsAsc)
  groups.PAST.sort(byStartMsDesc)

  const order: EventPeriod[] = ['TODAY', 'TOMORROW', 'UPCOMING', 'PAST']
  const result: GroupedEvents[] = []
  for (const period of order) {
    const bucket = groups[period]
    if (bucket.length > 0) {
      result.push({ period, items: bucket.map((entry) => entry.event) })
    }
  }
  return result
}
