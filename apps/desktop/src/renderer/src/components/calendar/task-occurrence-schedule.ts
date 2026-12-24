import type { DragEndEvent } from '@dnd-kit/core'
import { droppedDuration, formatClockMinutes, resolveDropOptions } from './drop-time'
import type { CalendarProjectionItem } from '@/services/calendar-service'

/**
 * A future occurrence of an open repeating task. The core keeps these read-only
 * (shared conformance vectors pin `editability` to all false), so the renderer
 * decides they can be rescheduled: every write lands on the series task's own
 * time and duration, never on its date.
 */
export function isTaskOccurrence(item: CalendarProjectionItem): boolean {
  return item.sourceType === 'task' && item.isOccurrence === true
}

/** Same rule as the real row: only a series with a duration (an end, and not all-day) resizes. */
export function isTaskOccurrenceResizable(item: CalendarProjectionItem): boolean {
  return isTaskOccurrence(item) && !item.isAllDay && Boolean(item.endAt)
}

/** What a gesture writes to the series task. `dueDate` is never part of it. */
export interface OccurrenceSchedulePatch {
  dueTime: string | null
  durationMinutes?: number
}

function clockTimeOf(iso: string): string {
  const date = new Date(iso)
  return formatClockMinutes(date.getHours() * 60 + date.getMinutes())
}

/**
 * Patch for a move or resize on the time grid. The dropped day is ignored: the
 * occurrence stays on its own day and only the clock time of `startAt` counts.
 * A series with a duration keeps writing it, so a resize lands as the new
 * `durationMinutes`; a series without one gets none, because the grid fills a
 * default end that must not become a duration.
 */
export function occurrencePatchFromGrid(
  item: CalendarProjectionItem,
  startAt: string,
  endAt: string | null
): OccurrenceSchedulePatch {
  const patch: OccurrenceSchedulePatch = { dueTime: clockTimeOf(startAt) }
  if (item.endAt && endAt) {
    patch.durationMinutes = Math.round((Date.parse(endAt) - Date.parse(startAt)) / 60000)
  }
  return patch
}

/**
 * Patch for a chip dropped on a date cell: a timed column sets the time under
 * the pointer, the all-day row clears it, and a month cell (no time of its own)
 * does nothing. Null when the drop changes nothing.
 */
export function occurrencePatchFromDrop(
  item: CalendarProjectionItem,
  overData: Record<string, unknown> | undefined,
  event: Pick<DragEndEvent, 'active' | 'over'>
): OccurrenceSchedulePatch | null {
  const options = resolveDropOptions(overData, event)
  if (!options || !('dueTime' in options)) return null
  const dueTime = options.dueTime ?? null
  const previousTime = item.isAllDay ? null : clockTimeOf(item.startAt)
  if (dueTime === previousTime) return null
  const durationMinutes = droppedDuration(previousTime, dueTime, options.durationIfUntimed)
  return { dueTime, ...(durationMinutes ? { durationMinutes } : {}) }
}

/** The series state a patch replaced, for undo. */
export function previousOccurrenceSchedule(item: CalendarProjectionItem): OccurrenceSchedulePatch {
  if (item.isAllDay) return { dueTime: null }
  const previous: OccurrenceSchedulePatch = { dueTime: clockTimeOf(item.startAt) }
  if (item.endAt) {
    previous.durationMinutes = Math.round(
      (Date.parse(item.endAt) - Date.parse(item.startAt)) / 60000
    )
  }
  return previous
}
