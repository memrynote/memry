import type { z } from 'zod'
import {
  ICS_CALENDAR_PROVIDER,
  type CalendarChangedEvent,
  type CalendarDeleteResponse,
  type CalendarEventListResponse,
  type CalendarEventMutationResponse,
  type CalendarEventRecord,
  type CalendarEventSearchResponse,
  type CalendarLinkedNotesResponse,
  type CalendarProjectionItem as ContractProjectionItem,
  type CalendarProjectionVisualType,
  type CalendarProviderMutationResponse,
  type CalendarProviderRequestSchema,
  type CalendarProviderStatus,
  type CalendarRangeResponse as ContractRangeResponse,
  type CalendarSourceListResponse,
  type CalendarSourceMutationResponse,
  type CalendarSourceRecord,
  type CalendarWriterCompatResponse,
  type CheckProviderWriterCompatSchema,
  type CreateCalendarEventSchema,
  type DiscoverProviderCalendarsResponse,
  type DiscoverProviderCalendarsSchema,
  type GetCalendarRangeSchema,
  type GetExternalEventResponse,
  type GetExternalEventSchema,
  type IcsCalendarMutationResponse,
  type IcsCalendarSourceRequestSchema,
  type ListCalendarEventsSchema,
  type ListCalendarProvidersResponse,
  type ListCalendarSourcesSchema,
  type ListGoogleCalendarsResponse,
  type ListGoogleCalendarsSchema,
  type ListLinkedNotesSchema,
  type ListProviderCalendarsResponse,
  type ListProviderCalendarsSchema,
  type PromoteExternalEventResponse,
  type PromoteExternalEventSchema,
  type RetryCalendarSourceSyncResponse,
  type RetryCalendarSourceSyncSchema,
  type SearchCalendarEventsSchema,
  type SetDefaultGoogleCalendarResponse,
  type SetDefaultGoogleCalendarSchema,
  type SetDefaultProviderCalendarResponse,
  type SetDefaultProviderCalendarSchema,
  type SubscribeIcsCalendarSchema,
  type UpdateCalendarEventSchema,
  type UpdateCalendarSourceSelectionSchema,
  type UpdateIcsCalendarSchema
} from '@memry/contracts/calendar-api'
import {
  commands,
  events,
  type CalendarCreateEventInput as CreateEventCommandInput,
  type CalendarEventAlertClickedEvent,
  type CalendarEventAlertDueEvent,
  type CalendarEventAlertView,
  type CalendarEventOccurrenceView,
  type CalendarOccurrenceInput,
  type CalendarSeriesScope,
  type CalendarUpdateEventInput as UpdateEventCommandInput,
  type CalendarWriteFailedEvent,
  type IcsMutationView
} from '../../../generated/bindings'
import { extractErrorMessage } from '../lib/ipc-error'
import { createLogger } from '../lib/logger'
import { subscribeToEvent } from './tauri-event'

const log = createLogger('CalendarService')

/* The renderer's inputs: each contract schema before its defaults apply. */
export type CreateCalendarEventInput = z.input<typeof CreateCalendarEventSchema>
export type UpdateCalendarEventInput = z.input<typeof UpdateCalendarEventSchema>
export type ListCalendarEventsInput = z.input<typeof ListCalendarEventsSchema>
type SearchCalendarEventsInput = z.input<typeof SearchCalendarEventsSchema>
export type GetCalendarRangeInput = z.input<typeof GetCalendarRangeSchema>
export type ListCalendarSourcesInput = z.input<typeof ListCalendarSourcesSchema>
export type UpdateCalendarSourceSelectionInput = z.input<typeof UpdateCalendarSourceSelectionSchema>
export type CalendarProviderRequest = z.input<typeof CalendarProviderRequestSchema>
export type ListGoogleCalendarsInput = z.input<typeof ListGoogleCalendarsSchema>
export type PromoteExternalEventInput = z.input<typeof PromoteExternalEventSchema>
type GetExternalEventInput = z.input<typeof GetExternalEventSchema>
type ListLinkedNotesInput = z.input<typeof ListLinkedNotesSchema>
export type SetDefaultGoogleCalendarInput = z.input<typeof SetDefaultGoogleCalendarSchema>
export type RetryCalendarSourceSyncInput = z.input<typeof RetryCalendarSourceSyncSchema>
type SubscribeIcsCalendarInput = z.input<typeof SubscribeIcsCalendarSchema>
type IcsCalendarSourceRequest = z.input<typeof IcsCalendarSourceRequestSchema>
type UpdateIcsCalendarInput = z.input<typeof UpdateIcsCalendarSchema>
type ListProviderCalendarsInput = z.input<typeof ListProviderCalendarsSchema>
type SetDefaultProviderCalendarInput = z.input<typeof SetDefaultProviderCalendarSchema>
type CheckProviderWriterCompatInput = z.input<typeof CheckProviderWriterCompatSchema>
type DiscoverProviderCalendarsInput = z.input<typeof DiscoverProviderCalendarsSchema>

/**
 * A range item. An occurrence of a repeating memrynote event names its series and original
 * start (`eventOccurrence`), which the occurrence edits and deletes take (#7731).
 */
export type CalendarProjectionItem = ContractProjectionItem & {
  eventOccurrence?: CalendarEventOccurrenceView | null
}

export type CalendarRangeResponse = Omit<ContractRangeResponse, 'items'> & {
  items: CalendarProjectionItem[]
}

export type {
  CalendarChangedEvent,
  CalendarDeleteResponse,
  CalendarEventAlertClickedEvent,
  CalendarEventAlertDueEvent,
  CalendarEventAlertView,
  CalendarEventListResponse,
  CalendarEventMutationResponse,
  CalendarEventRecord,
  CalendarOccurrenceInput,
  CalendarProjectionVisualType,
  CalendarSeriesScope,
  CalendarProviderMutationResponse,
  CalendarProviderStatus,
  CalendarSourceListResponse,
  CalendarSourceMutationResponse,
  CalendarSourceRecord,
  IcsCalendarMutationResponse,
  ListGoogleCalendarsResponse,
  PromoteExternalEventResponse,
  RetryCalendarSourceSyncResponse,
  SetDefaultGoogleCalendarResponse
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
 * optional field is left out, so the generated types are wider than the contract's. The event
 * writes take the contract's inputs, whose `recurrenceRule` record is `Value` in the bindings.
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

/** Calendar operations over their Rust commands (#3546). */
export const calendarService = {
  setEventTags: async (id: string, external: boolean, tags: string[]): Promise<void> => {
    await commands.calendarSetEventTags(id, external, tags)
  },
  getRange: async (input: GetCalendarRangeInput): Promise<CalendarRangeResponse> =>
    (await commands.calendarGetRange(input)) as CalendarRangeResponse,

  searchEvents: async (input: SearchCalendarEventsInput): Promise<CalendarEventSearchResponse> =>
    (await commands.calendarSearchEvents(input)) as CalendarEventSearchResponse,

  createEvent: (input: CreateCalendarEventInput): Promise<CalendarEventMutationResponse> =>
    answered(
      async () =>
        (await commands.calendarCreateEvent(
          input as CreateEventCommandInput
        )) as CalendarEventMutationResponse,
      (error) => ({ success: false, event: null, error })
    ),

  listEvents: async (options?: ListCalendarEventsInput): Promise<CalendarEventListResponse> =>
    (await commands.calendarListEvents(options ?? {})) as CalendarEventListResponse,

  getEvent: async (id: string): Promise<CalendarEventRecord | null> =>
    (await commands.calendarGetEvent(id)) as CalendarEventRecord | null,

  updateEvent: (input: UpdateCalendarEventInput): Promise<CalendarEventMutationResponse> =>
    answered(
      async () =>
        (await commands.calendarUpdateEvent(
          input as UpdateEventCommandInput
        )) as CalendarEventMutationResponse,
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
    ),

  /** A rename or recolour; the answer echoes the updated row, as the handler's did. */
  updateIcsCalendar: (input: UpdateIcsCalendarInput): Promise<IcsCalendarMutationResponse> =>
    answered(async () => icsAnswer(await commands.calendarUpdateIcs(input)), icsRefused),

  /** macOS's Calendars privacy pane; `success: false` elsewhere. */
  openOsCalendarSettings: (): Promise<{ success: boolean }> => commands.calendarOpenOsSettings(),

  dismissEventAlert: async (alertKey: string): Promise<void> => {
    await commands.calendarDismissEventAlert(alertKey)
  },

  snoozeEventAlert: async (alertKey: string, snoozeUntilMs: number): Promise<void> => {
    await commands.calendarSnoozeEventAlert(alertKey, snoozeUntilMs)
  }
}

/**
 * One occurrence of the series `input.id` edited in `occurrence.scope` (#7731). A Tauri command
 * with no Electron RPC method, so it sits beside `calendarService`, which mirrors that RPC.
 */
export function updateCalendarOccurrence(
  input: UpdateCalendarEventInput,
  occurrence: CalendarOccurrenceInput
): Promise<CalendarEventMutationResponse> {
  return answered(
    async () =>
      (await commands.calendarUpdateOccurrence(
        input as UpdateEventCommandInput,
        occurrence
      )) as CalendarEventMutationResponse,
    (error) => ({ success: false, event: null, error })
  )
}

/** One occurrence of the series `id` deleted in `occurrence.scope` (#7731). */
export function deleteCalendarOccurrence(
  id: string,
  occurrence: CalendarOccurrenceInput
): Promise<CalendarDeleteResponse> {
  return answered(
    async () => (await commands.calendarDeleteOccurrence(id, occurrence)) as CalendarDeleteResponse,
    (error) => ({ success: false, error })
  )
}

// oxlint-enable typescript/no-unsafe-type-assertion

export type CalendarClientAPI = typeof calendarService

export function onCalendarChanged(callback: (event: CalendarChangedEvent) => void): () => void {
  return subscribeToEvent(events.calendarChangedEvent, callback)
}

/** A calendar provider refused a change for good, such as one to a read-only calendar (#7367). */
export function onCalendarWriteFailed(
  callback: (event: CalendarWriteFailedEvent) => void
): () => void {
  return subscribeToEvent(events.calendarWriteFailedEvent, callback)
}

export function onCalendarEventAlertDue(
  callback: (event: CalendarEventAlertDueEvent) => void
): () => void {
  return subscribeToEvent(events.calendarEventAlertDueEvent, callback)
}

export function onCalendarEventAlertClicked(
  callback: (event: CalendarEventAlertClickedEvent) => void
): () => void {
  return subscribeToEvent(events.calendarEventAlertClickedEvent, callback)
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
  return calendarService.listGoogleCalendars()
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
