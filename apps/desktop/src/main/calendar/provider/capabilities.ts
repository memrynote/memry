import {
  APPLE_EVENTKIT_CALENDAR_PROVIDER,
  CALDAV_CALENDAR_PROVIDER,
  GOOGLE_CALENDAR_PROVIDER,
  ICS_CALENDAR_PROVIDER,
  type CalendarProviderCapabilities
} from '@memry/contracts/calendar-api'

/**
 * Declared capabilities per provider (#1391). Each entry reproduces what the
 * provider already does; the table names the behaviour, it does not change it.
 */
export const PROVIDER_CAPABILITIES: Readonly<Record<string, CalendarProviderCapabilities>> = {
  [GOOGLE_CALENDAR_PROVIDER]: {
    supportsWrite: true,
    supportsCreateCalendar: true,
    supportsPush: true,
    supportsMultiAccount: true,
    // Sync and token refresh talk to Google directly. Only the optional push
    // relay goes through the Memry account; signed out, the runner polls.
    requiresMemryAccount: false,
    mirrorScope: 'synced',
    sourceScope: 'synced',
    incrementalMode: 'sync-token',
    authFlow: 'oauth2'
  },
  [ICS_CALENDAR_PROVIDER]: {
    supportsWrite: false,
    supportsCreateCalendar: false,
    supportsPush: false,
    supportsMultiAccount: false,
    requiresMemryAccount: false,
    // Every device reads the feed itself; validators live in memory, so the
    // mirror stays on the device (#2355).
    mirrorScope: 'device',
    sourceScope: 'synced',
    incrementalMode: 'conditional-get',
    authFlow: 'url'
  },
  [CALDAV_CALENDAR_PROVIDER]: {
    // #1400: PUT/DELETE with If-Match through the generalized write engine.
    supportsWrite: true,
    // MKCALENDAR is optional server-side and Memry never needs its own
    // collection: the default write target is always an existing calendar.
    supportsCreateCalendar: false,
    supportsPush: false,
    supportsMultiAccount: true,
    // Like ICS, CalDAV talks to the server directly.
    requiresMemryAccount: false,
    // #1399 decision: synced. Credentials never leave the device, so with a
    // device-local mirror a second device would show the account as needing
    // its password and no events at all until the app password is entered
    // there too. A synced mirror is what Google users already get, and an app
    // password per device is real friction. The rule from #1391 holds: the
    // sync-token/ctag cursor lives on the synced source row, so it travels
    // with the mirror.
    mirrorScope: 'synced',
    sourceScope: 'synced',
    incrementalMode: 'sync-collection',
    authFlow: 'basic',
    pollIntervalMs: 15 * 60 * 1000
  },
  [APPLE_EVENTKIT_CALENDAR_PROVIDER]: {
    // #2374: read-only. Promotion would create a synced event and binding for
    // a provider Windows, Linux and older builds cannot reach.
    supportsWrite: false,
    supportsCreateCalendar: false,
    // EKEventStoreChanged: a local notification, no relay and no polling.
    supportsPush: true,
    // One "This Mac" connection; macOS owns the accounts behind it.
    supportsMultiAccount: false,
    requiresMemryAccount: false,
    // Neither the calendars nor their events leave the Mac. Other platforms
    // and older builds never receive a row from this provider.
    mirrorScope: 'device',
    sourceScope: 'device',
    platforms: ['darwin'],
    // Local and cheap: re-read the window on every change.
    incrementalMode: 'full',
    authFlow: 'os-permission'
  }
}

/**
 * What an unknown provider id gets: nothing writable, nothing synced from this
 * device. A row written by a newer build for a provider this build does not
 * know must never be pushed to, promoted, or re-enqueued.
 */
export const UNKNOWN_PROVIDER_CAPABILITIES: CalendarProviderCapabilities = {
  supportsWrite: false,
  supportsCreateCalendar: false,
  supportsPush: false,
  supportsMultiAccount: false,
  requiresMemryAccount: false,
  mirrorScope: 'device',
  sourceScope: 'synced',
  incrementalMode: 'full',
  authFlow: 'url'
}

export function providerCapabilities(providerId: string): CalendarProviderCapabilities {
  return PROVIDER_CAPABILITIES[providerId] ?? UNKNOWN_PROVIDER_CAPABILITIES
}

export function isKnownProvider(providerId: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROVIDER_CAPABILITIES, providerId)
}

/**
 * Access roles under which Google lists a calendar the account can only read
 * (#7367): a calendar shared read-only, a subscribed public calendar, a
 * holiday calendar. Google refuses every write to one with a 403.
 */
const READ_ONLY_ACCESS_ROLES: ReadonlySet<unknown> = new Set(['reader', 'freeBusyReader'])

/**
 * What one calendar can do: its provider's capabilities, without writes when
 * discovery recorded a read-only `accessRole` in the source's metadata.
 * Compat: a row without the key (written by an older build, or before
 * discovery ran) keeps its provider's capabilities, as before #7367.
 */
export function sourceCapabilities(source: {
  provider: string
  metadata?: Record<string, unknown> | null
}): CalendarProviderCapabilities {
  const capabilities = providerCapabilities(source.provider)
  if (READ_ONLY_ACCESS_ROLES.has(source.metadata?.accessRole)) {
    return { ...capabilities, supportsWrite: false }
  }
  return capabilities
}

export function isProviderAvailableOn(
  capabilities: Pick<CalendarProviderCapabilities, 'platforms'>,
  platform: string = process.platform
): boolean {
  return !capabilities.platforms || (capabilities.platforms as string[]).includes(platform)
}
