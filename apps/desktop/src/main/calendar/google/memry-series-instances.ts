import { and, eq, inArray, isNull } from 'drizzle-orm'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import type { CalendarExternalEvent } from '@memry/db-schema/schema/calendar-external-events'
import type { DataDb } from '../../database'
import { createLogger } from '../../lib/logger'
import { deleteEventOccurrence } from '../event-series'
import { generatesOccurrence, occurrenceKey } from '../event-recurrence'
import { findCalendarBindingByRemoteEvent } from '../repositories/calendar-sources-repository'
import type { GoogleCalendarRemoteEvent } from '../types'

const log = createLogger('Calendar:GoogleSeriesInstances')

/**
 * Google's listing expands every series (singleEvents), so an occurrence of a
 * series Memry pushed names the series' binding only through
 * `recurringEventId`. The Memry event already shows that occurrence; it is
 * never mirrored (#7731). A cancelled occurrence becomes a cancelled
 * occurrence of the Memry series. An occurrence edited in Google has no
 * Memry row to land in yet, so it is logged.
 *
 * False when `remote` is not an occurrence of a Memry series.
 */
export function applyMemrySeriesInstance(db: DataDb, remote: GoogleCalendarRemoteEvent): boolean {
  if (!remote.recurringEventId) return false
  const binding = findCalendarBindingByRemoteEvent(
    db,
    'google',
    remote.calendarId,
    remote.recurringEventId
  )
  if (!binding) return false
  if (binding.sourceType !== 'event' || !remote.originalStartTime) return true

  const series = db
    .select()
    .from(calendarEvents)
    .where(eq(calendarEvents.id, binding.sourceId))
    .get()
  // An occurrence the series no longer generates was cancelled by Memry
  // itself: deleted, or cut off by an end date.
  if (!series || !generatesOccurrence(series, remote.originalStartTime)) return true

  if (remote.status === 'cancelled') {
    deleteEventOccurrence(db, {
      seriesId: series.id,
      originalStartTime: remote.originalStartTime,
      scope: 'this'
    })
    return true
  }

  const moved =
    occurrenceKey(series.isAllDay, remote.startAt) !==
    occurrenceKey(series.isAllDay, remote.originalStartTime)
  if (moved || remote.title !== series.title) {
    log.info('An occurrence edited in Google is not applied to its Memry series', {
      seriesId: series.id,
      originalStartTime: remote.originalStartTime
    })
  }
  return true
}

/**
 * The ids of the mirrored Google `events` that are occurrences of a Memry
 * series. Older builds and iOS mirror them; the Memry event already shows
 * them, so the projection hides these copies until a pull archives them.
 */
export function occurrencesOfMemrySeries(
  db: DataDb,
  events: Pick<CalendarExternalEvent, 'id' | 'rawPayload'>[]
): Set<string> {
  const seriesIdOf = new Map(
    events.flatMap((event) => {
      const seriesId = event.rawPayload?.recurringEventId
      return typeof seriesId === 'string' ? [[event.id, seriesId] as const] : []
    })
  )
  if (seriesIdOf.size === 0) return new Set()
  const bound = new Set(
    db
      .select({ remoteEventId: calendarBindings.remoteEventId })
      .from(calendarBindings)
      .where(
        and(
          eq(calendarBindings.provider, 'google'),
          eq(calendarBindings.sourceType, 'event'),
          inArray(calendarBindings.remoteEventId, [...new Set(seriesIdOf.values())]),
          isNull(calendarBindings.archivedAt)
        )
      )
      .all()
      .map((binding) => binding.remoteEventId)
  )
  return new Set([...seriesIdOf].flatMap(([id, seriesId]) => (bound.has(seriesId) ? [id] : [])))
}
