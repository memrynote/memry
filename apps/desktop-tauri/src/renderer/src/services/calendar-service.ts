import type {
  CalendarChangedEvent,
  CalendarClientAPI,
  CalendarDeleteResponse,
  CalendarEventListResponse,
  CalendarEventMutationResponse,
  CalendarEventRecord,
  CalendarProjectionItem,
  CalendarProjectionVisualType,
  CalendarProviderMutationResponse,
  CalendarProviderRequest,
  CalendarProviderStatus,
  CalendarRangeResponse,
  CalendarSourceListResponse,
  CalendarSourceMutationResponse,
  CalendarSourceRecord,
  CheckProviderWriterCompatInput,
  CreateCalendarEventInput,
  DiscoverProviderCalendarsInput,
  GetCalendarRangeInput,
  IcsCalendarMutationResponse,
  IcsCalendarSourceRequest,
  ListCalendarEventsInput,
  ListCalendarSourcesInput,
  ListGoogleCalendarsInput,
  ListGoogleCalendarsResponse,
  ListProviderCalendarsInput,
  PromoteExternalEventInput,
  PromoteExternalEventResponse,
  RetryCalendarSourceSyncInput,
  RetryCalendarSourceSyncResponse,
  SetDefaultGoogleCalendarInput,
  SetDefaultGoogleCalendarResponse,
  SetDefaultProviderCalendarInput,
  SubscribeIcsCalendarInput,
  UpdateCalendarSourceSelectionInput,
  UpdateCalendarEventInput
} from '@memry/rpc/calendar'
import {
  ICS_CALENDAR_PROVIDER,
  type CalendarLinkedNotesResponse,
  type CalendarWriterCompatResponse,
  type DiscoverProviderCalendarsResponse,
  type GetExternalEventResponse,
  type CalendarEventSearchResponse,
  type GetExternalEventInput,
  type ListCalendarProvidersResponse,
  type ListLinkedNotesInput,
  type ListProviderCalendarsResponse,
  type SetDefaultProviderCalendarResponse
} from '@memry/contracts/calendar-api'
import { commands, events, type IcsMutationView } from '../../../generated/bindings'
import { extractErrorMessage } from '../lib/ipc-error'
import { createLogger } from '../lib/logger'
import { subscribeToEvent } from './tauri-event'
import { createWindowApiForwarder } from './window-api-forwarder'

const log = createLogger('CalendarService')

export type {
  CalendarChangedEvent,
  CalendarClientAPI,
  CalendarDeleteResponse,
  CalendarEventListResponse,
  CalendarEventMutationResponse,
  CalendarEventRecord,
  CalendarProjectionItem,
  CalendarProjectionVisualType,
  CalendarProviderMutationResponse,
  CalendarProviderRequest,
  CalendarProviderStatus,
  CalendarRangeResponse,
  CalendarSourceListResponse,
  CalendarSourceMutationResponse,
  CalendarSourceRecord,
  CreateCalendarEventInput,
  GetCalendarRangeInput,
  IcsCalendarMutationResponse,
  ListCalendarEventsInput,
  ListCalendarSourcesInput,
  ListGoogleCalendarsInput,
  ListGoogleCalendarsResponse,
  PromoteExternalEventInput,
  PromoteExternalEventResponse,
  RetryCalendarSourceSyncInput,
  RetryCalendarSourceSyncResponse,
  SetDefaultGoogleCalendarInput,
  SetDefaultGoogleCalendarResponse,
  UpdateCalendarSourceSelectionInput,
  UpdateCalendarEventInput
}

/**
 * A mutation that failed in Rust answers `success: false` with the reason, as Electron's
 * `withDb` answered a handler that threw.
 */
async function answered<T extends { success: boolean }>(
  call: () => Promise<T>,
  refused: (error: string) => T
): Promise<T> {
  try {
    return await call()
  } catch (error) {
    return refused(extractErrorMessage(error))
  }
}

/*
 * The commands send the contract's shapes (`calendar/views.rs`). Their JSON fields (recurrence,
 * attendees, reminders, conference data, source metadata) travel as `Value`, and an absent
 * optional field is left out, so the generated types are wider than the contract's.
 */
// oxlint-disable typescript/no-unsafe-type-assertion -- see above: the commands send the contract shapes

/**
 * The ICS commands answer the source's id; Electron's handlers sent the row, whose title the
 * subscribe confirmation shows. The list holds no archived source, so an unsubscribe answers null.
 */
async function icsAnswer({
  sourceId,
  ...answer
}: IcsMutationView): Promise<IcsCalendarMutationResponse> {
  let source: CalendarSourceRecord | null = null
  if (sourceId) {
    try {
      const { sources } = await commands.calendarListSources({ provider: ICS_CALENDAR_PROVIDER })
      source = (sources.find((row) => row.id === sourceId) ?? null) as CalendarSourceRecord | null
    } catch (error) {
      // The feed action itself is done; only its echo of the row is missing.
      log.warn('calendar feed source lookup failed', extractErrorMessage(error))
    }
  }
  return { ...answer, source } as IcsCalendarMutationResponse
}

const icsRefused = (error: string): IcsCalendarMutationResponse => ({
  success: false,
  source: null,
  error
})

/** The native calendar methods served from Rust commands (`commands/calendar.rs`, #3546 29b). */
const ported = {
  getRange: async (input: GetCalendarRangeInput): Promise<CalendarRangeResponse> =>
    (await commands.calendarGetRange(input)) as CalendarRangeResponse,

  searchEvents: async (
    input: Parameters<CalendarClientAPI['searchEvents']>[0]
  ): Promise<CalendarEventSearchResponse> =>
    (await commands.calendarSearchEvents(input)) as CalendarEventSearchResponse,

  createEvent: (input: CreateCalendarEventInput): Promise<CalendarEventMutationResponse> =>
    answered(
      async () => (await commands.calendarCreateEvent(input)) as CalendarEventMutationResponse,
      (error) => ({ success: false, event: null, error })
    ),

  listEvents: async (options?: ListCalendarEventsInput): Promise<CalendarEventListResponse> =>
    (await commands.calendarListEvents(options ?? {})) as CalendarEventListResponse,

  getEvent: async (id: string): Promise<CalendarEventRecord | null> =>
    (await commands.calendarGetEvent(id)) as CalendarEventRecord | null,

  updateEvent: (input: UpdateCalendarEventInput): Promise<CalendarEventMutationResponse> =>
    answered(
      async () => (await commands.calendarUpdateEvent(input)) as CalendarEventMutationResponse,
      (error) => ({ success: false, event: null, error })
    ),

  deleteEvent: (id: string): Promise<CalendarDeleteResponse> =>
    answered(
      async () => (await commands.calendarDeleteEvent(id)) as CalendarDeleteResponse,
      (error) => ({ success: false, error })
    ),

  listLinkedNotes: (input: ListLinkedNotesInput): Promise<CalendarLinkedNotesResponse> =>
    commands.calendarListLinkedNotes(input),

  getExternalEvent: async (input: GetExternalEventInput): Promise<GetExternalEventResponse> =>
    (await commands.calendarGetExternalEvent(input)) as GetExternalEventResponse,

  promoteExternalEvent: (input: PromoteExternalEventInput): Promise<PromoteExternalEventResponse> =>
    answered(
      async () =>
        (await commands.calendarPromoteExternalEvent(input)) as PromoteExternalEventResponse,
      (error) => ({ success: false, eventId: null, error })
    ),

  listSources: async (options?: ListCalendarSourcesInput): Promise<CalendarSourceListResponse> =>
    (await commands.calendarListSources(options ?? {})) as CalendarSourceListResponse,

  updateSourceSelection: (
    input: UpdateCalendarSourceSelectionInput
  ): Promise<CalendarSourceMutationResponse> =>
    answered(
      async () =>
        (await commands.calendarUpdateSourceSelection(input)) as CalendarSourceMutationResponse,
      (error) => ({ success: false, source: null, error })
    ),

  listProviders: async (): Promise<ListCalendarProvidersResponse> =>
    (await commands.calendarListProviders()) as ListCalendarProvidersResponse,

  getProviderStatus: async (input: CalendarProviderRequest): Promise<CalendarProviderStatus> =>
    (await commands.calendarGetProviderStatus(input)) as CalendarProviderStatus,

  /** Electron's `withDb` answered a failure in place of the list; here it rejects. */
  listProviderCalendars: (
    input: ListProviderCalendarsInput
  ): Promise<ListProviderCalendarsResponse> => commands.calendarListProviderCalendars(input),

  setDefaultProviderCalendar: (
    input: SetDefaultProviderCalendarInput
  ): Promise<SetDefaultProviderCalendarResponse> =>
    answered(
      async () =>
        (await commands.calendarSetDefaultProviderCalendar(
          input
        )) as SetDefaultProviderCalendarResponse,
      (error) => ({ success: false, error })
    ),

  /** Google's onboarding and event-form list (`listProviderCalendars` with Google), likewise rejecting. */
  listGoogleCalendars: async (): Promise<ListGoogleCalendarsResponse> => {
    const { calendars, primary, currentDefaultId } = await commands.calendarListProviderCalendars({
      provider: 'google'
    })
    return { calendars, primary, currentDefaultId }
  },

  setDefaultGoogleCalendar: (
    input: SetDefaultGoogleCalendarInput
  ): Promise<SetDefaultGoogleCalendarResponse> =>
    answered(
      async () =>
        (await commands.calendarSetDefaultProviderCalendar({
          provider: 'google',
          calendarId: input.calendarId,
          markOnboardingComplete: input.markOnboardingComplete
        })) as SetDefaultGoogleCalendarResponse,
      (error) => ({ success: false, error })
    ),

  /*
   * A provider command that throws rejects, and every caller shows the error (the forms through
   * `extractErrorMessage`, the panels through the mutation's error). Electron's `withDb` answered
   * `{ success: false, error }` with no `status`, which this contract's type cannot carry.
   */
  connectProvider: async (
    input: CalendarProviderRequest
  ): Promise<CalendarProviderMutationResponse> =>
    (await commands.calendarConnectProvider(input)) as CalendarProviderMutationResponse,

  disconnectProvider: async (
    input: CalendarProviderRequest
  ): Promise<CalendarProviderMutationResponse> =>
    (await commands.calendarDisconnectProvider(input)) as CalendarProviderMutationResponse,

  refreshProvider: async (
    input: CalendarProviderRequest
  ): Promise<CalendarProviderMutationResponse> =>
    (await commands.calendarRefreshProvider(input)) as CalendarProviderMutationResponse,

  discoverProviderCalendars: async (
    input: DiscoverProviderCalendarsInput
  ): Promise<DiscoverProviderCalendarsResponse> =>
    (await commands.calendarDiscoverProviderCalendars(input)) as DiscoverProviderCalendarsResponse,

  checkProviderWriterCompat: (
    input: CheckProviderWriterCompatInput
  ): Promise<CalendarWriterCompatResponse> => commands.calendarCheckProviderWriterCompat(input),

  retrySourceSync: (
    input: RetryCalendarSourceSyncInput
  ): Promise<RetryCalendarSourceSyncResponse> =>
    answered(
      async () =>
        (await commands.calendarRetrySourceSync({
          sourceId: input.sourceId
        })) as RetryCalendarSourceSyncResponse,
      (error) => ({ success: false, source: null, error })
    ),

  /** Google's settings rows: a source of any other provider is refused, as its handler did. */
  retryGoogleCalendarSourceSync: (
    input: RetryCalendarSourceSyncInput
  ): Promise<RetryCalendarSourceSyncResponse> =>
    answered(
      async () =>
        (await commands.calendarRetrySourceSync({
          sourceId: input.sourceId,
          googleOnly: true
        })) as RetryCalendarSourceSyncResponse,
      (error) => ({ success: false, source: null, error })
    ),

  subscribeIcsCalendar: (input: SubscribeIcsCalendarInput): Promise<IcsCalendarMutationResponse> =>
    answered(async () => icsAnswer(await commands.calendarSubscribeIcs(input)), icsRefused),

  refreshIcsCalendar: (input: IcsCalendarSourceRequest): Promise<IcsCalendarMutationResponse> =>
    answered(async () => icsAnswer(await commands.calendarRefreshIcs(input)), icsRefused),

  unsubscribeIcsCalendar: (input: IcsCalendarSourceRequest): Promise<IcsCalendarMutationResponse> =>
    answered(
      async () => icsAnswer({ ...(await commands.calendarUnsubscribeIcs(input)), sourceId: null }),
      icsRefused
    )
} satisfies Partial<CalendarClientAPI>

// oxlint-enable typescript/no-unsafe-type-assertion

export const calendarService: CalendarClientAPI = createWindowApiForwarder<
  CalendarClientAPI,
  keyof typeof ported
>(() => window.api.calendar, ported)

export function onCalendarChanged(callback: (event: CalendarChangedEvent) => void): () => void {
  return subscribeToEvent(events.calendarChangedEvent, callback)
}

export function getGoogleCalendarStatus(): Promise<CalendarProviderStatus> {
  return calendarService.getProviderStatus({ provider: 'google' })
}

export function connectGoogleCalendarProvider(): Promise<CalendarProviderMutationResponse> {
  return calendarService.connectProvider({ provider: 'google' })
}

/**
 * Omitting `accountId` disconnects every linked Google account — that is the
 * main-process fallback branch. Pass one to unlink a single account.
 */
export function disconnectGoogleCalendarProvider(
  accountId?: string
): Promise<CalendarProviderMutationResponse> {
  return calendarService.disconnectProvider({
    provider: 'google',
    ...(accountId ? { accountId } : {})
  })
}

export function refreshGoogleCalendarProvider(): Promise<CalendarProviderMutationResponse> {
  return calendarService.refreshProvider({ provider: 'google' })
}

export function updateGoogleCalendarSourceSelection(
  input: UpdateCalendarSourceSelectionInput
): Promise<CalendarSourceMutationResponse> {
  return calendarService.updateSourceSelection(input)
}

export function listGoogleCalendars(): Promise<ListGoogleCalendarsResponse> {
  return calendarService.listGoogleCalendars({})
}

export function setDefaultGoogleCalendar(
  input: SetDefaultGoogleCalendarInput
): Promise<SetDefaultGoogleCalendarResponse> {
  return calendarService.setDefaultGoogleCalendar(input)
}

export function promoteExternalCalendarEvent(
  input: PromoteExternalEventInput
): Promise<PromoteExternalEventResponse> {
  return calendarService.promoteExternalEvent(input)
}

export function retryGoogleCalendarSourceSync(
  input: RetryCalendarSourceSyncInput
): Promise<RetryCalendarSourceSyncResponse> {
  return calendarService.retryGoogleCalendarSourceSync(input)
}
