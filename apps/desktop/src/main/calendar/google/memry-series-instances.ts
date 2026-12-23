import { and, eq, inArray, isNull } from 'drizzle-orm'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import type { CalendarExternalEvent } from '@memry/db-schema/schema/calendar-external-events'
import type { DataDb } from '../../database'
import { createLogger } from '../../lib/logger'
import { occurrenceKey } from '../event-recurrence'
import { findCalendarBindingByRemoteEvent } from '../repositories/calendar-sources-repository'
import type { GoogleCalendarRemoteEvent } from '../types'

const log = createLogger('Calendar:GoogleSeriesInstances')

/**
 * Google's listing expands every series (singleEvents), so an occurrence of a
 * series Memry pushed names the series' binding only through
 * `recurringEventId`. The Memry event already shows that occurrence; it is
 * never mirrored (#7731).
 *
 * An occurrence cancelled or edited in Google changes nothing in Memry until
 * single occurrences round-trip. A Google cancellation cannot be told apart
 * from the ones Memry's own series changes cause (a moved series, a switch
 * between timed and all-day), so turning them into exceptions lost whole
 * series. They are logged instead.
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
  if (!series) return true

  const resized =
    remote.endAt &&
    series.endAt &&
    Date.parse(remote.endAt) - Date.parse(remote.startAt) !==
      Date.parse(series.endAt) - Date.parse(series.startAt)
  const edited =
    remote.status === 'cancelled' ||
    remote.isAllDay !== series.isAllDay ||
    resized ||
    remote.description !== series.description ||
    remote.location !== series.location ||
    occurrenceKey(series.isAllDay, remote.startAt) !==
      occurrenceKey(series.isAllDay, remote.originalStartTime) ||
    remote.title !== series.title
  if (edited) {
    log.warn('An occurrence changed in Google is not applied to its Memry series', {
      seriesId: series.id,
      originalStartTime: remote.originalStartTime,
      status: remote.status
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
  rows: Array<{
    event: Pick<CalendarExternalEvent, 'id' | 'rawPayload'>
    source: { provider: string; remoteId: string }
  }>
): Set<string> {
  const seriesKeyOf = new Map(
    rows.flatMap(({ event, source }) => {
      if (source.provider !== 'google') return []
      const seriesId = event.rawPayload?.recurringEventId
      return typeof seriesId === 'string'
        ? [[event.id, { remoteCalendarId: source.remoteId, seriesId }] as const]
        : []
    })
  )
  if (seriesKeyOf.size === 0) return new Set()
  const bound = new Set(
    db
      .select({
        remoteCalendarId: calendarBindings.remoteCalendarId,
        remoteEventId: calendarBindings.remoteEventId
      })
      .from(calendarBindings)
      .where(
        and(
          eq(calendarBindings.provider, 'google'),
          eq(calendarBindings.sourceType, 'event'),
          inArray(calendarBindings.remoteEventId, [
            ...new Set([...seriesKeyOf.values()].map((entry) => entry.seriesId))
          ]),
          isNull(calendarBindings.archivedAt)
        )
      )
      .all()
      .map((binding) => `${binding.remoteCalendarId}\0${binding.remoteEventId}`)
  )
  return new Set(
    [...seriesKeyOf].flatMap(([id, { remoteCalendarId, seriesId }]) =>
      bound.has(`${remoteCalendarId}\0${seriesId}`) ? [id] : []
    )
  )
}
