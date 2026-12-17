import type { z } from 'zod'
import { CalendarChannels } from '../../contracts/src/ipc-channels.ts'
import {
  type CreateCalendarEventSchema,
  type UpdateCalendarEventSchema,
  type UpdateCalendarEventOccurrenceSchema,
  type DeleteCalendarEventOccurrenceSchema,
  type GetEventSeriesScopesSchema,
  type CalendarEventSeriesScopes,
  type ListCalendarEventsSchema,
  type ListGoogleCalendarsSchema,
  type ListProviderCalendarsSchema,
  type GetCalendarRangeSchema,
  type IcsCalendarSourceRequestSchema,
  type ListCalendarSourcesSchema,
  type PromoteExternalEventSchema,
  type GetExternalEventSchema,
  type ListLinkedNotesSchema,
  type RetryCalendarSourceSyncSchema,
  type SearchCalendarEventsSchema,
  type SetDefaultGoogleCalendarSchema,
  type SetDefaultProviderCalendarSchema,
  type SubscribeIcsCalendarSchema,
  type UpdateCalendarSourceSelectionSchema,
  type UpdateIcsCalendarSchema,
  type CalendarProviderRequestSchema,
  type CheckProviderWriterCompatSchema,
  type DiscoverProviderCalendarsSchema,
  type DismissCalendarEventAlertSchema,
  type SnoozeCalendarEventAlertSchema,
  type CalendarChangedEvent,
  type CalendarWriteFailedEvent,
  type CalendarEventAlert,
  type CalendarEventAlertDueEvent,
  type CalendarEventAlertClickedEvent,
  type CalendarDeleteResponse,
  type CalendarEventListResponse,
  type CalendarEventMutationResponse,
  type CalendarEventRecord,
  type CalendarEventSearchResponse,
  type CalendarProjectionItem,
  type CalendarProjectionVisualType,
  type CalendarProviderMutationResponse,
  type CalendarProviderStatus,
  type CalendarRangeResponse,
  type CalendarSourceListResponse,
  type CalendarSourceMutationResponse,
  type CalendarSourceRecord,
  type CalendarWriterCompatResponse,
  type DiscoverProviderCalendarsResponse,
  type IcsCalendarMutationResponse,
  type IcsFeedErrorCode,
  type ListCalendarProvidersResponse,
  type ListGoogleCalendarsResponse,
  type ListProviderCalendarsResponse,
  type PromoteExternalEventResponse,
  type GetExternalEventResponse,
  type CalendarExternalEventDetails,
  type CalendarLinkedNotesResponse,
  type RetryCalendarSourceSyncResponse,
  type SetDefaultGoogleCalendarResponse,
  type SetDefaultProviderCalendarResponse
} from '../../contracts/src/calendar-api.ts'
import {
  defineDomain,
  defineEvent,
  defineMethod,
  type RpcClient,
  type RpcSubscriptions
} from './schema.ts'

export type CreateCalendarEventInput = z.input<typeof CreateCalendarEventSchema>
export type UpdateCalendarEventInput = z.input<typeof UpdateCalendarEventSchema>
export type UpdateCalendarEventOccurrenceInput = z.input<typeof UpdateCalendarEventOccurrenceSchema>
export type DeleteCalendarEventOccurrenceInput = z.input<typeof DeleteCalendarEventOccurrenceSchema>
export type GetEventSeriesScopesInput = z.input<typeof GetEventSeriesScopesSchema>
export type ListCalendarEventsInput = z.input<typeof ListCalendarEventsSchema>
export type SearchCalendarEventsInput = z.input<typeof SearchCalendarEventsSchema>
export type GetCalendarRangeInput = z.input<typeof GetCalendarRangeSchema>
export type ListCalendarSourcesInput = z.input<typeof ListCalendarSourcesSchema>
export type UpdateCalendarSourceSelectionInput = z.input<typeof UpdateCalendarSourceSelectionSchema>
export type CalendarProviderRequest = z.input<typeof CalendarProviderRequestSchema>
export type ListGoogleCalendarsInput = z.input<typeof ListGoogleCalendarsSchema>
export type PromoteExternalEventInput = z.input<typeof PromoteExternalEventSchema>
export type GetExternalEventInput = z.input<typeof GetExternalEventSchema>
export type ListLinkedNotesInput = z.input<typeof ListLinkedNotesSchema>
export type SetDefaultGoogleCalendarInput = z.input<typeof SetDefaultGoogleCalendarSchema>
export type RetryCalendarSourceSyncInput = z.input<typeof RetryCalendarSourceSyncSchema>
export type SubscribeIcsCalendarInput = z.input<typeof SubscribeIcsCalendarSchema>
export type IcsCalendarSourceRequest = z.input<typeof IcsCalendarSourceRequestSchema>
export type UpdateIcsCalendarInput = z.input<typeof UpdateIcsCalendarSchema>
export type ListProviderCalendarsInput = z.input<typeof ListProviderCalendarsSchema>
export type SetDefaultProviderCalendarInput = z.input<typeof SetDefaultProviderCalendarSchema>
export type CheckProviderWriterCompatInput = z.input<typeof CheckProviderWriterCompatSchema>
export type DiscoverProviderCalendarsInput = z.input<typeof DiscoverProviderCalendarsSchema>
export type DismissCalendarEventAlertInput = z.input<typeof DismissCalendarEventAlertSchema>
export type SnoozeCalendarEventAlertInput = z.input<typeof SnoozeCalendarEventAlertSchema>

export type {
  CalendarChangedEvent,
  CalendarWriteFailedEvent,
  CalendarEventAlert,
  CalendarEventAlertDueEvent,
  CalendarEventAlertClickedEvent,
  CalendarDeleteResponse,
  CalendarEventListResponse,
  CalendarEventMutationResponse,
  CalendarEventRecord,
  CalendarEventSeriesScopes,
  CalendarEventSearchResponse,
  CalendarProjectionItem,
  CalendarProjectionVisualType,
  CalendarProviderMutationResponse,
  CalendarProviderStatus,
  CalendarRangeResponse,
  CalendarSourceListResponse,
  CalendarSourceMutationResponse,
  CalendarSourceRecord,
  IcsCalendarMutationResponse,
  IcsFeedErrorCode,
  ListGoogleCalendarsResponse,
  PromoteExternalEventResponse,
  GetExternalEventResponse,
  CalendarExternalEventDetails,
  CalendarLinkedNotesResponse,
  RetryCalendarSourceSyncResponse,
  SetDefaultGoogleCalendarResponse
}

export const calendarRpc = defineDomain({
  name: 'calendar',
  methods: {
    createEvent: defineMethod<
      (input: CreateCalendarEventInput) => Promise<CalendarEventMutationResponse>
    >({
      channel: CalendarChannels.invoke.CREATE_EVENT,
      params: ['input']
    }),
    getEvent: defineMethod<(id: string) => Promise<CalendarEventRecord | null>>({
      channel: CalendarChannels.invoke.GET_EVENT,
      params: ['id']
    }),
    updateEvent: defineMethod<
      (input: UpdateCalendarEventInput) => Promise<CalendarEventMutationResponse>
    >({
      channel: CalendarChannels.invoke.UPDATE_EVENT,
      params: ['input']
    }),
    deleteEvent: defineMethod<(id: string) => Promise<CalendarDeleteResponse>>({
      channel: CalendarChannels.invoke.DELETE_EVENT,
      params: ['id']
    }),
    updateEventOccurrence: defineMethod<
      (input: UpdateCalendarEventOccurrenceInput) => Promise<CalendarEventMutationResponse>
    >({
      channel: CalendarChannels.invoke.UPDATE_EVENT_OCCURRENCE,
      params: ['input']
    }),
    deleteEventOccurrence: defineMethod<
      (input: DeleteCalendarEventOccurrenceInput) => Promise<CalendarDeleteResponse>
    >({
      channel: CalendarChannels.invoke.DELETE_EVENT_OCCURRENCE,
      params: ['input']
    }),
    getEventSeriesScopes: defineMethod<
      (input: GetEventSeriesScopesInput) => Promise<CalendarEventSeriesScopes>
    >({
      channel: CalendarChannels.invoke.GET_EVENT_SERIES_SCOPES,
      params: ['input']
    }),
    listEvents: defineMethod<
      (options?: ListCalendarEventsInput) => Promise<CalendarEventListResponse>
    >({
      channel: CalendarChannels.invoke.LIST_EVENTS,
      params: ['options'],
      invokeArgs: ['options ?? {}']
    }),
    searchEvents: defineMethod<
      (input: SearchCalendarEventsInput) => Promise<CalendarEventSearchResponse>
    >({
      channel: CalendarChannels.invoke.SEARCH_EVENTS,
      params: ['input']
    }),
    getRange: defineMethod<(input: GetCalendarRangeInput) => Promise<CalendarRangeResponse>>({
      channel: CalendarChannels.invoke.GET_RANGE,
      params: ['input']
    }),
    listSources: defineMethod<
      (options?: ListCalendarSourcesInput) => Promise<CalendarSourceListResponse>
    >({
      channel: CalendarChannels.invoke.LIST_SOURCES,
      params: ['options'],
      invokeArgs: ['options ?? {}']
    }),
    updateSourceSelection: defineMethod<
      (input: UpdateCalendarSourceSelectionInput) => Promise<CalendarSourceMutationResponse>
    >({
      channel: CalendarChannels.invoke.UPDATE_SOURCE_SELECTION,
      params: ['input']
    }),
    getProviderStatus: defineMethod<
      (input: CalendarProviderRequest) => Promise<CalendarProviderStatus>
    >({
      channel: CalendarChannels.invoke.GET_PROVIDER_STATUS,
      params: ['input']
    }),
    connectProvider: defineMethod<
      (input: CalendarProviderRequest) => Promise<CalendarProviderMutationResponse>
    >({
      channel: CalendarChannels.invoke.CONNECT_PROVIDER,
      params: ['input']
    }),
    disconnectProvider: defineMethod<
      (input: CalendarProviderRequest) => Promise<CalendarProviderMutationResponse>
    >({
      channel: CalendarChannels.invoke.DISCONNECT_PROVIDER,
      params: ['input']
    }),
    refreshProvider: defineMethod<
      (input: CalendarProviderRequest) => Promise<CalendarProviderMutationResponse>
    >({
      channel: CalendarChannels.invoke.REFRESH_PROVIDER,
      params: ['input']
    }),
    listProviders: defineMethod<() => Promise<ListCalendarProvidersResponse>>({
      channel: CalendarChannels.invoke.LIST_PROVIDERS
    }),
    listProviderCalendars: defineMethod<
      (input: ListProviderCalendarsInput) => Promise<ListProviderCalendarsResponse>
    >({
      channel: CalendarChannels.invoke.LIST_PROVIDER_CALENDARS,
      params: ['input']
    }),
    setDefaultProviderCalendar: defineMethod<
      (input: SetDefaultProviderCalendarInput) => Promise<SetDefaultProviderCalendarResponse>
    >({
      channel: CalendarChannels.invoke.SET_DEFAULT_PROVIDER_CALENDAR,
      params: ['input']
    }),
    discoverProviderCalendars: defineMethod<
      (input: DiscoverProviderCalendarsInput) => Promise<DiscoverProviderCalendarsResponse>
    >({
      channel: CalendarChannels.invoke.DISCOVER_PROVIDER_CALENDARS,
      params: ['input']
    }),
    checkProviderWriterCompat: defineMethod<
      (input: CheckProviderWriterCompatInput) => Promise<CalendarWriterCompatResponse>
    >({
      channel: CalendarChannels.invoke.CHECK_PROVIDER_WRITER_COMPAT,
      params: ['input']
    }),
    openOsCalendarSettings: defineMethod<() => Promise<{ success: boolean }>>({
      channel: CalendarChannels.invoke.OPEN_OS_CALENDAR_SETTINGS
    }),
    retrySourceSync: defineMethod<
      (input: RetryCalendarSourceSyncInput) => Promise<RetryCalendarSourceSyncResponse>
    >({
      channel: CalendarChannels.invoke.RETRY_SOURCE_SYNC,
      params: ['input']
    }),
    listGoogleCalendars: defineMethod<
      (options?: ListGoogleCalendarsInput) => Promise<ListGoogleCalendarsResponse>
    >({
      channel: CalendarChannels.invoke.LIST_GOOGLE_CALENDARS,
      params: ['options'],
      invokeArgs: ['options ?? {}']
    }),
    setDefaultGoogleCalendar: defineMethod<
      (input: SetDefaultGoogleCalendarInput) => Promise<SetDefaultGoogleCalendarResponse>
    >({
      channel: CalendarChannels.invoke.SET_DEFAULT_GOOGLE_CALENDAR,
      params: ['input']
    }),
    getExternalEvent: defineMethod<
      (input: GetExternalEventInput) => Promise<GetExternalEventResponse>
    >({
      channel: CalendarChannels.invoke.GET_EXTERNAL_EVENT,
      params: ['input']
    }),
    listLinkedNotes: defineMethod<
      (input: ListLinkedNotesInput) => Promise<CalendarLinkedNotesResponse>
    >({
      channel: CalendarChannels.invoke.LIST_LINKED_NOTES,
      params: ['input']
    }),
    promoteExternalEvent: defineMethod<
      (input: PromoteExternalEventInput) => Promise<PromoteExternalEventResponse>
    >({
      channel: CalendarChannels.invoke.PROMOTE_EXTERNAL_EVENT,
      params: ['input']
    }),
    retryGoogleCalendarSourceSync: defineMethod<
      (input: RetryCalendarSourceSyncInput) => Promise<RetryCalendarSourceSyncResponse>
    >({
      channel: CalendarChannels.invoke.RETRY_GOOGLE_CALENDAR_SOURCE_SYNC,
      params: ['input']
    }),
    subscribeIcsCalendar: defineMethod<
      (input: SubscribeIcsCalendarInput) => Promise<IcsCalendarMutationResponse>
    >({
      channel: CalendarChannels.invoke.SUBSCRIBE_ICS_CALENDAR,
      params: ['input']
    }),
    unsubscribeIcsCalendar: defineMethod<
      (input: IcsCalendarSourceRequest) => Promise<IcsCalendarMutationResponse>
    >({
      channel: CalendarChannels.invoke.UNSUBSCRIBE_ICS_CALENDAR,
      params: ['input']
    }),
    refreshIcsCalendar: defineMethod<
      (input: IcsCalendarSourceRequest) => Promise<IcsCalendarMutationResponse>
    >({
      channel: CalendarChannels.invoke.REFRESH_ICS_CALENDAR,
      params: ['input']
    }),
    updateIcsCalendar: defineMethod<
      (input: UpdateIcsCalendarInput) => Promise<IcsCalendarMutationResponse>
    >({
      channel: CalendarChannels.invoke.UPDATE_ICS_CALENDAR,
      params: ['input']
    }),
    dismissEventAlert: defineMethod<
      (input: DismissCalendarEventAlertInput) => Promise<{ success: boolean; error?: string }>
    >({
      channel: CalendarChannels.invoke.DISMISS_EVENT_ALERT,
      params: ['input']
    }),
    snoozeEventAlert: defineMethod<
      (input: SnoozeCalendarEventAlertInput) => Promise<{ success: boolean; error?: string }>
    >({
      channel: CalendarChannels.invoke.SNOOZE_EVENT_ALERT,
      params: ['input']
    })
  },
  events: {
    onCalendarChanged: defineEvent<CalendarChangedEvent>(CalendarChannels.events.CHANGED),
    onCalendarWriteFailed: defineEvent<CalendarWriteFailedEvent>(
      CalendarChannels.events.WRITE_FAILED
    ),
    onCalendarEventAlertDue: defineEvent<CalendarEventAlertDueEvent>(
      CalendarChannels.events.EVENT_ALERT_DUE
    ),
    onCalendarEventAlertClicked: defineEvent<CalendarEventAlertClickedEvent>(
      CalendarChannels.events.EVENT_ALERT_CLICKED
    )
  }
})

export type CalendarClientAPI = RpcClient<typeof calendarRpc>
export type CalendarSubscriptions = RpcSubscriptions<typeof calendarRpc>
