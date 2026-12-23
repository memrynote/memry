import { and, eq, isNull } from 'drizzle-orm'
import {
  GOOGLE_CALENDAR_PROVIDER,
  type CalendarEventOccurrenceScope,
  type CalendarEventSeriesScopes,
  type GetEventSeriesScopesInput
} from '@memry/contracts/calendar-api'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import type { DataDb } from '../database'
import { providerCapabilities } from './provider/capabilities'
import {
  findCalendarByRemoteId,
  findLiveBinding,
  readDefaultWriteTarget
} from './provider/write-routing'

/**
 * Which edit scopes a repeating event allows (#7731). An edit of one
 * occurrence is an override row, and no provider writer turns that row into an
 * occurrence of the remote series: Google and CalDAV would each create a
 * separate event next to the unchanged one. So a series a connected writable
 * provider pushes takes no "This event" edit. Its whole-series writes (rule,
 * UNTIL, EXDATE, a moved DTSTART) do round-trip, so every other scope, and
 * deleting one occurrence, stay.
 *
 * The route mirrors `resolveWriteRoute`. "Connected" is any live account of
 * the provider on any device, because a device with the account pushes what
 * syncs to it.
 */
export function getEventSeriesScopes(
  db: DataDb,
  input: GetEventSeriesScopesInput
): CalendarEventSeriesScopes {
  const provider = seriesProvider(db, input.seriesId)
  const pushes = providerCapabilities(provider).supportsWrite && hasLiveAccount(db, provider)
  return { editThisBlockedBy: pushes ? provider : null }
}

export class EditThisUnavailableError extends Error {
  constructor(seriesId: string, provider: string) {
    super(`One occurrence of ${seriesId} cannot be edited on its own: ${provider} gets the series`)
    this.name = 'EditThisUnavailableError'
  }
}

export function assertEditScopeAllowed(
  db: DataDb,
  seriesId: string,
  scope: CalendarEventOccurrenceScope
): void {
  if (scope !== 'this') return
  const blockedBy = getEventSeriesScopes(db, { seriesId }).editThisBlockedBy
  if (blockedBy) throw new EditThisUnavailableError(seriesId, blockedBy)
}

function seriesProvider(db: DataDb, seriesId: string): string {
  const binding = findLiveBinding(db, { sourceType: 'event', sourceId: seriesId })
  if (binding) return binding.provider
  const targetCalendarId = db
    .select({ targetCalendarId: calendarEvents.targetCalendarId })
    .from(calendarEvents)
    .where(eq(calendarEvents.id, seriesId))
    .get()?.targetCalendarId
  if (targetCalendarId) {
    return findCalendarByRemoteId(db, targetCalendarId)?.provider ?? GOOGLE_CALENDAR_PROVIDER
  }
  return readDefaultWriteTarget(db)?.provider ?? GOOGLE_CALENDAR_PROVIDER
}

function hasLiveAccount(db: DataDb, provider: string): boolean {
  return (
    db
      .select({ id: calendarSources.id })
      .from(calendarSources)
      .where(and(eq(calendarSources.provider, provider), isNull(calendarSources.archivedAt)))
      .get() !== undefined
  )
}
