import { and, eq, isNull } from 'drizzle-orm'
import {
  GOOGLE_CALENDAR_PROVIDER,
  type CalendarEventRepeatSupport,
  type GetEventRepeatSupportInput
} from '@memry/contracts/calendar-api'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import type { DataDb } from '../database'
import { providerCapabilities } from './provider/capabilities'
import {
  findCalendarByRemoteId,
  findLiveBinding,
  readDefaultWriteTarget
} from './provider/write-routing'

/**
 * Whether an event may repeat (#7731). Each edited occurrence is a row of its
 * own, and no calendar provider writer turns such a row into an occurrence of
 * the remote series yet: Google and CalDAV would each create a separate event
 * next to the unchanged original. So an event that a connected writable
 * provider would push gets no Repeat, and it stays in memrynote's own calendar
 * when it repeats.
 *
 * The route mirrors `resolveWriteRoute`, with the calendar the form has picked
 * in place of the stored one. "Connected" is any live account of the provider
 * on any device, because a device with the account pushes what syncs to it.
 */
export function getEventRepeatSupport(
  db: DataDb,
  input: GetEventRepeatSupportInput
): CalendarEventRepeatSupport {
  const binding = input.eventId
    ? findLiveBinding(db, { sourceType: 'event', sourceId: input.eventId })
    : null
  const provider =
    binding?.provider ??
    (input.targetCalendarId
      ? (findCalendarByRemoteId(db, input.targetCalendarId)?.provider ?? GOOGLE_CALENDAR_PROVIDER)
      : (readDefaultWriteTarget(db)?.provider ?? GOOGLE_CALENDAR_PROVIDER))

  const pushes = providerCapabilities(provider).supportsWrite && hasLiveAccount(db, provider)
  return { blockedByProvider: pushes ? provider : null }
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
