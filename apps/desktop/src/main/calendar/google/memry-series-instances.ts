import { and, eq, inArray, isNull } from 'drizzle-orm'
import { calendarBindings, type CalendarBinding } from '@memry/db-schema/schema/calendar-bindings'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import type { CalendarExternalEvent } from '@memry/db-schema/schema/calendar-external-events'
import type { DataDb } from '../../database'
import { createLogger } from '../../lib/logger'
import { deleteEventOccurrence } from '../event-series'
import { generatesOccurrence, occurrenceKey, sameRule } from '../event-recurrence'
import { recurrenceOfLines } from '../ical/ical-write'
import { findCalendarBindingByRemoteEvent } from '../repositories/calendar-sources-repository'
import type { GoogleCalendarClient, GoogleCalendarRemoteEvent } from '../types'

const log = createLogger('Calendar:GoogleSeriesInstances')

/**
 * Whether a provider's copy of a Memry series (`master`) still repeats the
 * way Memry last pushed it (`snapshot`, the binding's last pushed event): the
 * same rule, and with 'rule and start', from the same first start.
 */
export function repeatsAsPushed(
  snapshot: Record<string, unknown> | null,
  master: Pick<GoogleCalendarRemoteEvent, 'seriesRecurrence' | 'startAt' | 'isAllDay'>,
  compare: 'rule' | 'rule and start'
): boolean {
  if (!snapshot || !master.seriesRecurrence) return false
  const pushed = recurrenceOfLines(Array.isArray(snapshot.recurrence) ? snapshot.recurrence : [])
  if (!sameRule(pushed.rrule, master.seriesRecurrence.rrule)) return false
  if (compare === 'rule') return true
  return typeof snapshot.startAt === 'string'
    ? occurrenceKey(master.isAllDay, snapshot.startAt) ===
        occurrenceKey(master.isAllDay, master.startAt)
    : false
}

/**
 * Google's listing expands every series (singleEvents), so an occurrence of a
 * series Memry pushed names the series' binding only through
 * `recurringEventId`. The Memry event already shows that occurrence; it is
 * never mirrored (#7731).
 *
 * A cancelled occurrence becomes a cancelled occurrence of the Memry series,
 * but only while Google repeats the series as Memry pushed it. A rule changed
 * in Google cancels every old occurrence; applying those would cancel the
 * whole Memry series. The master is read once per series per pull. An
 * occurrence edited in Google has no Memry row to land in yet, so it is logged.
 *
 * The returned function answers false when `remote` is not an occurrence of
 * a Memry series.
 */
export function memrySeriesInstances(
  db: DataDb,
  client: Pick<GoogleCalendarClient, 'getEvent'>
): (remote: GoogleCalendarRemoteEvent) => Promise<boolean> {
  const verdicts = new Map<string, Promise<boolean>>()
  const masterRepeatsAsPushed = (binding: CalendarBinding, seriesId: string): Promise<boolean> => {
    let verdict = verdicts.get(binding.id)
    if (!verdict) {
      verdict = readRepeatsAsPushed(client, binding, seriesId)
      verdicts.set(binding.id, verdict)
    }
    return verdict
  }

  return async (remote) => {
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
    // itself (deleted, or cut off by an end date), or belongs to a rule
    // Google has and Memry does not.
    if (!series || !generatesOccurrence(series, remote.originalStartTime)) return true

    if (remote.status === 'cancelled') {
      if (!(await masterRepeatsAsPushed(binding, series.id))) return true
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
}

async function readRepeatsAsPushed(
  client: Pick<GoogleCalendarClient, 'getEvent'>,
  binding: CalendarBinding,
  seriesId: string
): Promise<boolean> {
  const context = { seriesId, remoteEventId: binding.remoteEventId }
  let master: GoogleCalendarRemoteEvent
  try {
    master = await client.getEvent({
      calendarId: binding.remoteCalendarId,
      eventId: binding.remoteEventId
    })
  } catch (error) {
    log.warn('Could not read a Memry series from Google; its cancelled occurrences are skipped', {
      ...context,
      error: String(error)
    })
    return false
  }
  if (repeatsAsPushed(binding.lastLocalSnapshot ?? null, master, 'rule and start')) {
    return true
  }
  log.info('Google repeats a Memry series differently; its cancelled occurrences are skipped', {
    ...context,
    googleRule: master.seriesRecurrence?.rrule ?? null,
    googleStart: master.startAt
  })
  return false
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
