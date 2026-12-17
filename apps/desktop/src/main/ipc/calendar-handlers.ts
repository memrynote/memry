import { ipcMain, shell } from 'electron'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { CalendarChannels } from '@memry/contracts/ipc-channels'
import {
  CALENDAR_PROVIDER_UNSUPPORTED_PLATFORM,
  CreateCalendarEventSchema,
  GetCalendarRangeSchema,
  ListCalendarEventsSchema,
  ListCalendarSourcesSchema,
  ListGoogleCalendarsSchema,
  ListProviderCalendarsSchema,
  PromoteExternalEventSchema,
  GetExternalEventSchema,
  ListLinkedNotesSchema,
  RetryCalendarSourceSyncSchema,
  SearchCalendarEventsSchema,
  SetDefaultGoogleCalendarSchema,
  SetDefaultProviderCalendarSchema,
  UpdateCalendarSourceSelectionSchema,
  CalendarProviderRequestSchema,
  CheckProviderWriterCompatSchema,
  DiscoverProviderCalendarsSchema,
  DismissCalendarEventAlertSchema,
  SnoozeCalendarEventAlertSchema,
  UpdateCalendarEventSchema,
  type CalendarDeleteResponse,
  type CalendarEventListResponse,
  type CalendarEventMutationResponse,
  type CalendarEventRecord,
  type CalendarEventSearchItem,
  type CalendarEventSearchResponse,
  type CalendarProviderMutationResponse,
  type CalendarProviderStatus,
  type CalendarRangeResponse,
  type CalendarSourceListResponse,
  type CalendarSourceMutationResponse,
  type CalendarSourceRecord,
  type CalendarWriterCompatResponse,
  type DiscoverProviderCalendarsResponse,
  type ListCalendarProvidersResponse,
  type ListGoogleCalendarsResponse,
  type ListProviderCalendarsResponse,
  type PromoteExternalEventResponse,
  type GetExternalEventResponse,
  type CalendarLinkedNotesResponse,
  type RetryCalendarSourceSyncResponse,
  type SetDefaultGoogleCalendarResponse,
  type SetDefaultProviderCalendarResponse
} from '@memry/contracts/calendar-api'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { trackCalendar } from './calendar-telemetry'
import { trackMainError } from '../telemetry/diagnostics'
import { trackMainEvent } from '../telemetry/track'
import { requireDatabase, getIndexDatabase, type DataDb } from '../database'
import { createStringHandler, createValidatedHandler, withDb } from './validate'
import {
  getCalendarSourceById,
  listCalendarSources as listCalendarSourceRows
} from '../calendar/repositories/calendar-sources-repository'
import { searchCalendarEventsByTitle } from '../calendar/repositories/calendar-events-repository'
import { searchCalendarExternalEventsByTitle } from '../calendar/repositories/calendar-external-events-repository'
import { listLinkedNotes } from '../calendar/linked-notes'
import { resolveDefaultGoogleAccountId } from '../calendar/google/oauth'
import { getCalendarRangeProjection } from '../calendar/projection'
import { getExternalEventDetails } from '../calendar/external-event-details'
import { getCalendarEnabledPropertyNames } from '../calendar/calendar-property-visibility'
import { getCalendarSettings } from './settings-handlers'
import { listGoogleCalendars, setDefaultGoogleCalendar } from '../calendar/google/onboarding'
import { createGoogleCalendarClient } from '../calendar/google/client'
import { googleCalendarProvider } from '../calendar/google/google-provider'
import {
  promoteExternalEvent,
  ExternalEventNotFoundError,
  ExternalEventReadOnlyError,
  ExternalEventSourceMissingError
} from '../calendar/promote-external-event'
import {
  createCalendarEvent,
  deleteCalendarEvent,
  updateCalendarEvent
} from '../calendar/calendar-event-writes'
import { dismissCalendarEventAlert, snoozeCalendarEventAlert } from '../calendar/event-alerts'
import { mapCalendarEvent } from '../calendar/calendar-event-record'
import {
  registerCalendarEventSeriesHandlers,
  unregisterCalendarEventSeriesHandlers
} from './calendar-event-series-handlers'
import { getMainI18n } from '../lib/main-i18n'
import { mapCalendarSource } from '../calendar/calendar-source-record'
import { registerCalendarIcsHandlers, unregisterCalendarIcsHandlers } from './calendar-ics-handlers'
import { registerBuiltinCalendarProviders } from '../calendar/provider/builtin-providers'
import {
  getProvider,
  isProviderExcludedOnPlatform,
  listProviders,
  unsupportedProviderError
} from '../calendar/provider/registry'
import {
  purgeCalendarSourceMirrors,
  upsertSyncedCalendarSource
} from '../calendar/provider/source-mirrors'
import { buildProviderStatus } from '../calendar/provider/status'
import { checkProviderWriterCompat } from '../calendar/provider/writer-compat'
import { createWriterCompatDeps } from '../calendar/provider/writer-compat-runtime'

/** Lean picker projection — deliberately not mapCalendarEvent (#869). */
function toEventSearchItem(row: typeof calendarEvents.$inferSelect): CalendarEventSearchItem {
  return {
    id: row.id,
    title: row.title,
    startAt: row.startAt,
    endAt: row.endAt ?? null,
    isAllDay: row.isAllDay
  }
}

function sortSources(sources: CalendarSourceRecord[]): CalendarSourceRecord[] {
  return [...sources].toSorted((left, right) => {
    if (left.kind !== right.kind) {
      return left.kind === 'account' ? -1 : 1
    }
    return left.title.localeCompare(right.title)
  })
}

async function unsupportedProvider(
  db: DataDb,
  provider: string
): Promise<CalendarProviderMutationResponse> {
  return {
    success: false,
    status: await buildProviderStatus(db, provider),
    error: unsupportedProviderError(provider),
    // The error text stays byte-identical; the code tells a provider this OS
    // does not offer (macOS Calendar on Windows/Linux) from one that does not exist.
    ...(isProviderExcludedOnPlatform(provider)
      ? { errorCode: CALENDAR_PROVIDER_UNSUPPORTED_PLATFORM }
      : {})
  }
}

export function registerCalendarHandlers(): void {
  registerBuiltinCalendarProviders()
  registerCalendarIcsHandlers()
  ipcMain.handle(
    CalendarChannels.invoke.CREATE_EVENT,
    createValidatedHandler(
      CreateCalendarEventSchema,
      withDb((db, input): CalendarEventMutationResponse => {
        const created = createCalendarEvent(db, input)
        trackCalendar('calendar_event_created', 'created', 'calendar_page')
        return { success: true, event: mapCalendarEvent(created) }
      }, 'errors:calendar.createEventFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.GET_EVENT,
    createStringHandler((id): CalendarEventRecord | null => {
      const row = requireDatabase()
        .select()
        .from(calendarEvents)
        .where(eq(calendarEvents.id, id))
        .get()

      return row ? mapCalendarEvent(row) : null
    })
  )

  ipcMain.handle(
    CalendarChannels.invoke.UPDATE_EVENT,
    createValidatedHandler(
      UpdateCalendarEventSchema,
      withDb((db, input): CalendarEventMutationResponse => {
        const result = updateCalendarEvent(db, input)
        if (!result) {
          return {
            success: false,
            event: null,
            error: getMainI18n().t('errors:calendar.eventNotFound')
          }
        }
        trackCalendar('calendar_event_updated', 'updated', undefined, {
          itemCount: result.changedFieldCount
        })
        return { success: true, event: mapCalendarEvent(result.event) }
      }, 'errors:calendar.updateEventFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.DELETE_EVENT,
    createStringHandler(
      withDb((db, id): CalendarDeleteResponse => {
        if (!deleteCalendarEvent(db, id)) {
          return { success: false, error: getMainI18n().t('errors:calendar.eventNotFound') }
        }
        // Direct trackMainEvent: trackCalendar's name union predates this event.
        trackMainEvent('calendar_event_deleted', {
          surface: 'calendar',
          action: 'deleted',
          source: 'calendar_page',
          result: 'success'
        })
        return { success: true }
      }, 'errors:calendar.deleteEventFailed')
    )
  )

  registerCalendarEventSeriesHandlers()

  ipcMain.handle(
    CalendarChannels.invoke.LIST_EVENTS,
    createValidatedHandler(ListCalendarEventsSchema, (input): CalendarEventListResponse => {
      const db = requireDatabase()
      const conditions = input.includeArchived ? [] : [isNull(calendarEvents.archivedAt)]
      const rows = db
        .select()
        .from(calendarEvents)
        .where(and(...conditions))
        .orderBy(asc(calendarEvents.startAt))
        .all()

      return { events: rows.map(mapCalendarEvent) }
    })
  )

  ipcMain.handle(
    CalendarChannels.invoke.SEARCH_EVENTS,
    createValidatedHandler(SearchCalendarEventsSchema, (input): CalendarEventSearchResponse => {
      const db = requireDatabase()
      const options = { query: input.query, limit: input.limit, now: new Date().toISOString() }
      const events = searchCalendarEventsByTitle(db, options).map(toEventSearchItem)
      if (!input.includeExternal) return { events }

      const external = searchCalendarExternalEventsByTitle(db, options).map(
        (row): CalendarEventSearchItem => ({
          id: row.id,
          title: row.title,
          startAt: row.startAt,
          endAt: row.endAt ?? null,
          isAllDay: row.isAllDay,
          kind: 'external_event'
        })
      )
      const nowMs = Date.parse(options.now)
      const distance = (item: CalendarEventSearchItem): number =>
        Math.abs(Date.parse(item.startAt) - nowMs) || 0
      return {
        events: [...events, ...external]
          .toSorted((a, b) => distance(a) - distance(b))
          .slice(0, input.limit)
      }
    })
  )

  ipcMain.handle(
    CalendarChannels.invoke.GET_RANGE,
    createValidatedHandler(GetCalendarRangeSchema, (input): CalendarRangeResponse => {
      return getCalendarRangeProjection(
        requireDatabase(),
        getIndexDatabase(),
        input,
        getCalendarEnabledPropertyNames(),
        getCalendarSettings().showNotesOnCalendar
      )
    })
  )

  ipcMain.handle(
    CalendarChannels.invoke.LIST_SOURCES,
    createValidatedHandler(ListCalendarSourcesSchema, (input): CalendarSourceListResponse => {
      const rows = listCalendarSourceRows(requireDatabase(), input)
      return { sources: sortSources(rows.map(mapCalendarSource)) }
    })
  )

  ipcMain.handle(
    CalendarChannels.invoke.UPDATE_SOURCE_SELECTION,
    createValidatedHandler(
      UpdateCalendarSourceSelectionSchema,
      withDb((db, input): CalendarSourceMutationResponse => {
        const existing = getCalendarSourceById(db, input.id)
        if (!existing) {
          return {
            success: false,
            source: null,
            error: getMainI18n().t('errors:calendar.sourceNotFound')
          }
        }

        if (existing.kind !== 'calendar') {
          return {
            success: false,
            source: null,
            error: getMainI18n().t('errors:calendar.onlySourcesSelectable')
          }
        }

        const updated = upsertSyncedCalendarSource(db, {
          ...existing,
          isSelected: input.isSelected,
          modifiedAt: new Date().toISOString()
        })
        const saved = getCalendarSourceById(db, existing.id) ?? existing

        const definition = getProvider(existing.provider)
        if (definition) {
          definition.onSelectionChanged(db, existing, saved)
        } else if (!input.isSelected) {
          // A provider this build does not know still gets the purge: nothing
          // here polls an unselected source, so its events would be stranded.
          purgeCalendarSourceMirrors(db, existing.provider, [existing])
        }

        return { success: true, source: updated }
      }, 'errors:calendar.updateSourceSelectionFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.GET_PROVIDER_STATUS,
    createValidatedHandler(
      CalendarProviderRequestSchema,
      async (input): Promise<CalendarProviderStatus> => {
        return await buildProviderStatus(requireDatabase(), input.provider, {
          includeCapabilities: input.includeCapabilities
        })
      }
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.CONNECT_PROVIDER,
    createValidatedHandler(
      CalendarProviderRequestSchema,
      withDb(async (db, input): Promise<CalendarProviderMutationResponse> => {
        const definition = getProvider(input.provider)
        if (!definition) return await unsupportedProvider(db, input.provider)
        return await definition.connect(db, input)
      }, 'errors:calendar.connectProviderFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.DISCONNECT_PROVIDER,
    createValidatedHandler(
      CalendarProviderRequestSchema,
      withDb(async (db, input): Promise<CalendarProviderMutationResponse> => {
        const definition = getProvider(input.provider)
        if (!definition) return await unsupportedProvider(db, input.provider)
        return await definition.disconnect(db, input)
      }, 'errors:calendar.disconnectProviderFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.REFRESH_PROVIDER,
    createValidatedHandler(
      CalendarProviderRequestSchema,
      withDb(async (db, input): Promise<CalendarProviderMutationResponse> => {
        const definition = getProvider(input.provider)
        if (!definition) return await unsupportedProvider(db, input.provider)
        return await definition.refresh(db, input)
      }, 'errors:calendar.refreshProviderFailed')
    )
  )

  ipcMain.handle(CalendarChannels.invoke.LIST_PROVIDERS, (): ListCalendarProvidersResponse => ({
    providers: listProviders().map((definition) => ({
      id: definition.id,
      capabilities: definition.capabilities
    }))
  }))

  ipcMain.handle(
    CalendarChannels.invoke.LIST_PROVIDER_CALENDARS,
    createValidatedHandler(
      ListProviderCalendarsSchema,
      withDb(async (db, input): Promise<ListProviderCalendarsResponse> => {
        const definition = getProvider(input.provider)
        if (!definition?.listCalendars) {
          return { provider: input.provider, calendars: [], primary: null, currentDefaultId: null }
        }
        return await definition.listCalendars(db)
      }, 'errors:calendar.listGoogleCalendarsFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.SET_DEFAULT_PROVIDER_CALENDAR,
    createValidatedHandler(
      SetDefaultProviderCalendarSchema,
      withDb((db, input): SetDefaultProviderCalendarResponse => {
        const definition = getProvider(input.provider)
        if (!definition?.setDefaultCalendar) {
          return { success: false, error: unsupportedProviderError(input.provider) }
        }
        return definition.setDefaultCalendar(db, input)
      }, 'errors:calendar.setDefaultGoogleCalendarFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.DISCOVER_PROVIDER_CALENDARS,
    createValidatedHandler(
      DiscoverProviderCalendarsSchema,
      async (input): Promise<DiscoverProviderCalendarsResponse> => {
        const definition = getProvider(input.provider)
        if (!definition?.discover) {
          return {
            success: false,
            calendars: [],
            error: unsupportedProviderError(input.provider),
            ...(isProviderExcludedOnPlatform(input.provider)
              ? { errorCode: CALENDAR_PROVIDER_UNSUPPORTED_PLATFORM }
              : {})
          }
        }
        return await definition.discover(input.connection)
      }
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.CHECK_PROVIDER_WRITER_COMPAT,
    createValidatedHandler(
      CheckProviderWriterCompatSchema,
      withDb(
        async (db, input): Promise<CalendarWriterCompatResponse> =>
          await checkProviderWriterCompat(input.provider, createWriterCompatDeps(db)),
        'errors:calendar.connectProviderFailed'
      )
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.OPEN_OS_CALENDAR_SETTINGS,
    async (): Promise<{ success: boolean }> => {
      // A fixed deep link (never user input), so it bypasses the http(s)
      // openExternal allowlist, as the microphone settings link does.
      if (process.platform !== 'darwin') return { success: false }
      await shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'
      )
      return { success: true }
    }
  )

  ipcMain.handle(
    CalendarChannels.invoke.RETRY_SOURCE_SYNC,
    createValidatedHandler(
      RetryCalendarSourceSyncSchema,
      withDb(async (db, input): Promise<RetryCalendarSourceSyncResponse> => {
        const source = getCalendarSourceById(db, input.sourceId)
        if (!source) {
          return {
            success: false,
            source: null,
            error: getMainI18n().t('errors:calendar.sourceNotFound')
          }
        }
        const definition = getProvider(source.provider)
        if (!definition) {
          return { success: false, source: null, error: unsupportedProviderError(source.provider) }
        }
        if (source.kind !== 'calendar') {
          return {
            success: false,
            source: null,
            error: getMainI18n().t('errors:calendar.onlyCalendarSourcesRetryable')
          }
        }
        return await definition.retrySource(db, source)
      }, 'errors:calendar.syncFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.LIST_GOOGLE_CALENDARS,
    createValidatedHandler(
      ListGoogleCalendarsSchema,
      withDb(async (db): Promise<ListGoogleCalendarsResponse> => {
        const accountId = resolveDefaultGoogleAccountId(db)
        if (!accountId) {
          return { calendars: [], primary: null, currentDefaultId: null }
        }
        return await listGoogleCalendars(db, createGoogleCalendarClient({ accountId }))
      }, 'errors:calendar.listGoogleCalendarsFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.SET_DEFAULT_GOOGLE_CALENDAR,
    createValidatedHandler(
      SetDefaultGoogleCalendarSchema,
      withDb((db, input): SetDefaultGoogleCalendarResponse => {
        return setDefaultGoogleCalendar(db, input)
      }, 'errors:calendar.setDefaultGoogleCalendarFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.RETRY_GOOGLE_CALENDAR_SOURCE_SYNC,
    createValidatedHandler(
      RetryCalendarSourceSyncSchema,
      withDb(async (db, input): Promise<RetryCalendarSourceSyncResponse> => {
        const source = getCalendarSourceById(db, input.sourceId)
        if (!source) {
          return {
            success: false,
            source: null,
            error: getMainI18n().t('errors:calendar.sourceNotFound')
          }
        }
        if (source.provider !== 'google' || source.kind !== 'calendar') {
          return {
            success: false,
            source: null,
            error: getMainI18n().t('errors:calendar.onlyGoogleSourcesRetryable')
          }
        }
        return await googleCalendarProvider.retrySource(db, source)
      }, 'errors:calendar.retryGoogleSourceSyncFailed')
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.GET_EXTERNAL_EVENT,
    createValidatedHandler(
      GetExternalEventSchema,
      withDb(
        (db, input): GetExternalEventResponse => ({
          event: getExternalEventDetails(db, input.externalEventId)
        }),
        'errors:calendar.getExternalEventFailed'
      )
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.LIST_LINKED_NOTES,
    createValidatedHandler(
      ListLinkedNotesSchema,
      withDb(
        (db, input): CalendarLinkedNotesResponse => ({
          notes: listLinkedNotes(db, getIndexDatabase(), input)
        }),
        'errors:calendar.listLinkedNotesFailed'
      )
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.DISMISS_EVENT_ALERT,
    createValidatedHandler(
      DismissCalendarEventAlertSchema,
      (input): { success: boolean; error?: string } => {
        dismissCalendarEventAlert(input.alertKey)
        return { success: true }
      }
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.SNOOZE_EVENT_ALERT,
    createValidatedHandler(
      SnoozeCalendarEventAlertSchema,
      (input): { success: boolean; error?: string } => {
        try {
          snoozeCalendarEventAlert(input.alertKey, input.snoozeUntil)
          return { success: true }
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : String(error)
          }
        }
      }
    )
  )

  ipcMain.handle(
    CalendarChannels.invoke.PROMOTE_EXTERNAL_EVENT,
    createValidatedHandler(
      PromoteExternalEventSchema,
      withDb((db, input): PromoteExternalEventResponse => {
        try {
          return promoteExternalEvent(db, input)
        } catch (err) {
          if (
            err instanceof ExternalEventNotFoundError ||
            err instanceof ExternalEventSourceMissingError
          ) {
            // SourceMissing especially is referential breakage between
            // calendar_external_events and calendar_sources, not a user state.
            trackMainError('calendar', 'promote_external_event', err)
            return { success: false, eventId: null, error: err.message }
          }
          if (err instanceof ExternalEventReadOnlyError) {
            return { success: false, eventId: null, error: err.message }
          }
          throw err
        }
      }, 'errors:calendar.promoteExternalEventFailed')
    )
  )
}

export function unregisterCalendarHandlers(): void {
  unregisterCalendarIcsHandlers()
  unregisterCalendarEventSeriesHandlers()
  ipcMain.removeHandler(CalendarChannels.invoke.CREATE_EVENT)
  ipcMain.removeHandler(CalendarChannels.invoke.GET_EVENT)
  ipcMain.removeHandler(CalendarChannels.invoke.UPDATE_EVENT)
  ipcMain.removeHandler(CalendarChannels.invoke.DELETE_EVENT)
  ipcMain.removeHandler(CalendarChannels.invoke.LIST_EVENTS)
  ipcMain.removeHandler(CalendarChannels.invoke.SEARCH_EVENTS)
  ipcMain.removeHandler(CalendarChannels.invoke.GET_RANGE)
  ipcMain.removeHandler(CalendarChannels.invoke.LIST_SOURCES)
  ipcMain.removeHandler(CalendarChannels.invoke.UPDATE_SOURCE_SELECTION)
  ipcMain.removeHandler(CalendarChannels.invoke.GET_PROVIDER_STATUS)
  ipcMain.removeHandler(CalendarChannels.invoke.CONNECT_PROVIDER)
  ipcMain.removeHandler(CalendarChannels.invoke.DISCONNECT_PROVIDER)
  ipcMain.removeHandler(CalendarChannels.invoke.REFRESH_PROVIDER)
  ipcMain.removeHandler(CalendarChannels.invoke.LIST_GOOGLE_CALENDARS)
  ipcMain.removeHandler(CalendarChannels.invoke.SET_DEFAULT_GOOGLE_CALENDAR)
  ipcMain.removeHandler(CalendarChannels.invoke.PROMOTE_EXTERNAL_EVENT)
  ipcMain.removeHandler(CalendarChannels.invoke.RETRY_GOOGLE_CALENDAR_SOURCE_SYNC)
  ipcMain.removeHandler(CalendarChannels.invoke.LIST_PROVIDERS)
  ipcMain.removeHandler(CalendarChannels.invoke.LIST_PROVIDER_CALENDARS)
  ipcMain.removeHandler(CalendarChannels.invoke.SET_DEFAULT_PROVIDER_CALENDAR)
  ipcMain.removeHandler(CalendarChannels.invoke.RETRY_SOURCE_SYNC)
  ipcMain.removeHandler(CalendarChannels.invoke.CHECK_PROVIDER_WRITER_COMPAT)
  ipcMain.removeHandler(CalendarChannels.invoke.OPEN_OS_CALENDAR_SETTINGS)
  ipcMain.removeHandler(CalendarChannels.invoke.GET_EXTERNAL_EVENT)
  ipcMain.removeHandler(CalendarChannels.invoke.LIST_LINKED_NOTES)
  ipcMain.removeHandler(CalendarChannels.invoke.DISCOVER_PROVIDER_CALENDARS)
  ipcMain.removeHandler(CalendarChannels.invoke.DISMISS_EVENT_ALERT)
  ipcMain.removeHandler(CalendarChannels.invoke.SNOOZE_EVENT_ALERT)
}
