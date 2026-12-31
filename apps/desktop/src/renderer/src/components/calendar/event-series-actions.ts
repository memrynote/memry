import { getI18n } from 'react-i18next'

import {
  calendarService,
  deleteCalendarOccurrence,
  updateCalendarOccurrence,
  type CalendarProjectionItem,
  type CalendarSeriesScope,
  type UpdateCalendarEventInput
} from '@/services/calendar-service'

import type { EventSeriesAction } from './event-series-scope-dialog'
import type { ScopeOptions } from './use-event-series-scope'

/**
 * The calendar page's writes to repeating events (#7731). An occurrence carries its series and
 * original start (`item.eventOccurrence`); each change to one asks for its scope first, then
 * goes to the series owner in one call. Each returns a falsy value on cancellation
 * and throws when the write fails.
 */

export type AskScope = (
  action: EventSeriesAction,
  options?: ScopeOptions
) => Promise<CalendarSeriesScope | null>

type Occurrence = NonNullable<CalendarProjectionItem['eventOccurrence']>

type EventFields = Omit<UpdateCalendarEventInput, 'id'>

const failure = (key: 'saveFailed' | 'deleteFailed'): string =>
  getI18n().getFixedT(null, 'calendar')(`series.errors.${key}`)

/**
 * A series on Google or CalDAV takes no override: neither writer can send one occurrence's
 * change, only the series' rule and its excluded dates (a delete of "This event" stays).
 */
const onProvider = (occurrence: Occurrence): 'provider' | null =>
  occurrence.writesToProvider ? 'provider' : null

/** The `recurrenceRule` a save sends: only when the repeat changed; `null` ends it. */
export function repeatChange(
  rule: string | null | undefined,
  original: string | null | undefined
): Pick<EventFields, 'recurrenceRule'> {
  const next = rule ?? null
  if (next === (original ?? null)) return {}
  return { recurrenceRule: next ? { rrule: next } : null }
}

/** Write tags with the chosen override or split, never against the pre-edit series id. */
export async function saveOccurrenceEdit(
  occurrence: Occurrence,
  fields: EventFields | null,
  askScope: AskScope,
  tags?: string[]
): Promise<boolean> {
  // A new repeat is the series' rule, which one occurrence cannot carry.
  const scope = await askScope('edit', {
    thisUnavailable:
      !fields && occurrence.writesToProvider
        ? 'privateTags'
        : fields?.recurrenceRule !== undefined
          ? 'repeatChanged'
          : onProvider(occurrence)
  })
  if (!scope) return false
  if (!fields && tags && scope === 'all') {
    await calendarService.setEventTags(occurrence.seriesId, false, tags)
    return true
  }
  // The series keeps its own zone: an occurrence edit never rewrites it.
  const { timezone: _zone, ...rest } = fields ?? {}
  const result = await updateCalendarOccurrence(
    { id: occurrence.seriesId, ...rest },
    { originalStartTime: occurrence.originalStartTime, scope, ...(tags ? { tags } : {}) }
  )
  if (!result.success) throw new Error(result.error ?? failure('saveFailed'))
  return true
}

/** A drag or resize of one occurrence to `startAt`–`endAt`. */
export async function moveOccurrence(
  item: CalendarProjectionItem,
  startAt: string,
  endAt: string | null,
  askScope: AskScope
): Promise<boolean> {
  const occurrence = item.eventOccurrence
  if (!occurrence) return false
  const scope = await askScope('move', { thisUnavailable: onProvider(occurrence) })
  if (!scope) return false
  const result = await updateCalendarOccurrence(
    { id: occurrence.seriesId, startAt, endAt, isAllDay: item.isAllDay },
    { originalStartTime: occurrence.originalStartTime, scope }
  )
  if (!result.success) throw new Error(result.error ?? failure('saveFailed'))
  return true
}

/** Deletes one occurrence, in the scope the user picks. */
export async function deleteOccurrence(
  item: CalendarProjectionItem,
  askScope: AskScope
): Promise<boolean> {
  const occurrence = item.eventOccurrence
  if (!occurrence) return false
  const scope = await askScope('delete')
  if (!scope) return false
  const result = await deleteCalendarOccurrence(occurrence.seriesId, {
    originalStartTime: occurrence.originalStartTime,
    scope
  })
  if (!result.success) throw new Error(result.error ?? failure('deleteFailed'))
  return true
}
