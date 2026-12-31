import { z } from 'zod'
import { CalendarChannels } from './ipc-channels.ts'
import { CalendarEventColorSchema, type CalendarEventColor } from './calendar-colors.ts'
import { UtcTimestampSchema } from './utc-timestamp.ts'

export { CalendarChannels }

const JsonRecordSchema = z.record(z.string(), z.unknown())

export const CalendarSourceKindSchema = z.enum(['account', 'calendar'])
export const CalendarSourceSyncStatusSchema = z.enum(['idle', 'ok', 'error', 'pending'])
export const CalendarProjectionSourceTypeSchema = z.enum([
  'event',
  'task',
  'reminder',
  'inbox_snooze',
  'external_event',
  'note',
  'note_date'
])
export const CalendarProjectionVisualTypeSchema = z.enum([
  'event',
  'task',
  'reminder',
  'snooze',
  'external_event',
  'note',
  'note_date'
])
export const CalendarChangeEntityTypeSchema = z.enum([
  'calendar_event',
  'calendar_source',
  'calendar_binding',
  'calendar_external_event',
  'projection'
])

export const CalendarEventReminderOverrideSchema = z.object({
  method: z.enum(['email', 'popup']).default('popup'),
  minutes: z.number().int().min(0).max(40320)
})

export const CalendarEventRemindersSchema = z.object({
  useDefault: z.boolean(),
  overrides: z.array(CalendarEventReminderOverrideSchema).max(5)
})

export const CreateCalendarEventSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(5000).optional().nullable(),
  location: z.string().max(500).optional().nullable(),
  startAt: UtcTimestampSchema,
  endAt: UtcTimestampSchema.optional().nullable(),
  timezone: z.string().min(1).default('UTC'),
  isAllDay: z.boolean().default(false),
  recurrenceRule: JsonRecordSchema.optional().nullable(),
  recurrenceExceptions: z.array(z.string()).optional().nullable(),
  reminders: CalendarEventRemindersSchema.optional().nullable(),
  targetCalendarId: z.string().nullable().optional(),
  color: CalendarEventColorSchema.nullable().optional()
})

export const UpdateCalendarEventSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(5000).optional().nullable(),
  location: z.string().max(500).optional().nullable(),
  startAt: UtcTimestampSchema.optional(),
  endAt: UtcTimestampSchema.optional().nullable(),
  timezone: z.string().min(1).optional(),
  isAllDay: z.boolean().optional(),
  recurrenceRule: JsonRecordSchema.optional().nullable(),
  recurrenceExceptions: z.array(z.string()).optional().nullable(),
  reminders: CalendarEventRemindersSchema.optional().nullable(),
  targetCalendarId: z.string().nullable().optional(),
  color: CalendarEventColorSchema.nullable().optional()
})

/**
 * #7731: which occurrences of a native repeating event an edit or delete
 * reaches: the one occurrence, it and every later one, or the whole series.
 */
export const CalendarEventOccurrenceScopeSchema = z.enum(['this', 'following', 'all'])

/** One occurrence of a series, named by the series id and its original start. */
const CalendarEventOccurrenceRefSchema = z.object({
  seriesId: z.string().min(1),
  originalStartTime: UtcTimestampSchema,
  scope: CalendarEventOccurrenceScopeSchema
})

export const UpdateCalendarEventOccurrenceSchema = CalendarEventOccurrenceRefSchema.extend(
  UpdateCalendarEventSchema.omit({ id: true }).shape
)

export const DeleteCalendarEventOccurrenceSchema = CalendarEventOccurrenceRefSchema

/** #7731: which edit scopes one repeating event allows. */
export const GetEventSeriesScopesSchema = z.object({
  seriesId: z.string().min(1)
})

export const PromoteExternalEventSchema = z.object({
  externalEventId: z.string().min(1)
})

/** #2374: one mirrored external event with its details, for the read-only event card. */
export const GetExternalEventSchema = z.object({
  externalEventId: z.string().min(1)
})

export const ListGoogleCalendarsSchema = z.object({}).optional().default({})

export const SetDefaultGoogleCalendarSchema = z.object({
  calendarId: z.string().nullable(),
  markOnboardingComplete: z.boolean().default(true)
})

export const ListCalendarEventsSchema = z.object({
  includeArchived: z.boolean().default(false)
})

/** #869: query-driven event lookup for pickers that must reach every event. */
export const SearchCalendarEventsSchema = z.object({
  query: z.string().min(1),
  limit: z.number().int().positive().max(100).default(20),
  /** Also search mirrored provider events that were never promoted. Their items carry `kind: 'external_event'`. */
  includeExternal: z.boolean().default(false)
})

/** The notes whose relation properties link to one calendar item. */
export const ListLinkedNotesSchema = z.object({
  sourceType: z.enum(['event', 'external_event']),
  sourceId: z.string().min(1)
})

export const GetCalendarRangeSchema = z.object({
  startAt: UtcTimestampSchema,
  endAt: UtcTimestampSchema,
  includeUnselectedSources: z.boolean().default(false),
  // true = completed tasks stay in the range, flagged `task.isCompleted`, for
  // the calendar page to draw faded. Omitted = open tasks only, as every other
  // reader (home, day panels, the agent MCP surface) expects.
  includeCompletedTasks: z.boolean().optional(),
  // true = an open repeating task also projects its later due dates as
  // read-only `isOccurrence` items, for the calendar page. Omitted = none, so
  // no reader that acts on a task item gets a preview of a later date.
  includeTaskOccurrences: z.boolean().optional(),
  // false = native memrynote events only, no Google-synced external events
  // (forced by the agent MCP surface for Google Workspace Limited Use).
  // Kept for older renderers; `externalProviders` narrows it per provider.
  includeExternal: z.boolean().optional(),
  // #1394: allow-list of providers whose external events may appear. The
  // agent read path sends exactly the providers the user consented to; an
  // empty list means no external events at all. Omitted = no filter.
  externalProviders: z.array(z.string().min(1)).max(64).optional()
})

export const ListCalendarSourcesSchema = z.object({
  provider: z.string().min(1).optional(),
  kind: CalendarSourceKindSchema.optional(),
  selectedOnly: z.boolean().optional()
})

export const UpdateCalendarSourceSelectionSchema = z.object({
  id: z.string().min(1),
  isSelected: z.boolean()
})

/**
 * What a non-OAuth provider needs to connect (#1392). OAuth providers send no
 * connection payload; the flow runs in main.
 */
export const CalendarProviderConnectionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('url'),
    url: z.string().trim().min(1).max(4096),
    title: z.string().trim().max(200).optional()
  }),
  z.object({
    kind: z.literal('basic'),
    serverUrl: z.string().trim().min(1).max(4096),
    username: z.string().trim().min(1).max(320),
    password: z.string().min(1).max(1024),
    /** Server preset the user picked, for copy and telemetry only. */
    preset: z.string().trim().max(64).optional(),
    /** Remote calendar ids to show; omitted = the provider's default selection. */
    selectedCalendarIds: z.array(z.string().min(1).max(4096)).max(500).optional(),
    /**
     * #1396: the user saw the devices below CALENDAR_MULTI_WRITER_MIN_APP_VERSION
     * and chose to connect anyway. Without it, a writable provider refuses to
     * connect while such devices exist.
     */
    acknowledgeOutdatedDevices: z.boolean().optional()
  })
])

/**
 * The first build that never double-pushes an item another provider holds and
 * resolves a non-Google `target_calendar_id` correctly (#2372). A device below
 * it mishandles bindings and targets from a second writable provider (#1396),
 * so connecting one first lists those devices. Set to the release that ships
 * the write routing; anything built before it compares lower.
 */
export const CALENDAR_MULTI_WRITER_MIN_APP_VERSION = '2026.925.0'

export const CheckProviderWriterCompatSchema = z.object({
  provider: z.string().min(1)
})

export type CheckProviderWriterCompatInput = z.infer<typeof CheckProviderWriterCompatSchema>

export interface CalendarWriterCompatDevice {
  id: string
  name: string
  platform: string
  /** null when the server has no version for the device: treated as outdated. */
  appVersion: string | null
}

export interface CalendarWriterCompatResponse {
  /** false when connecting this provider adds no second writer (Google, read-only providers). */
  required: boolean
  /** false when the device list could not be read; the user must acknowledge blind. */
  verified: boolean
  minVersion: string
  outdatedDevices: CalendarWriterCompatDevice[]
}

export const CalendarProviderRequestSchema = z.object({
  provider: z.string().min(1),
  accountId: z.string().min(1).optional(),
  /** #1392: one source of a provider, for providers whose sources have no account (ICS). */
  sourceId: z.string().min(1).optional(),
  /** #1392: additive. Older callers send `{ provider }` only. */
  connection: CalendarProviderConnectionSchema.optional(),
  /** #1392: attach `capabilities` to the returned status. */
  includeCapabilities: z.boolean().optional()
})

/**
 * #1401: run a provider's discovery with the given connection and report what
 * it found, saving nothing ("Test connection").
 */
export const DiscoverProviderCalendarsSchema = z.object({
  provider: z.string().min(1),
  connection: CalendarProviderConnectionSchema
})

export type DiscoverProviderCalendarsInput = z.infer<typeof DiscoverProviderCalendarsSchema>

export interface DiscoveredProviderCalendar {
  /** The remote calendar id (a CalDAV collection URL). */
  id: string
  title: string
  color: string | null
}

export interface DiscoverProviderCalendarsResponse {
  success: boolean
  calendars: DiscoveredProviderCalendar[]
  /** A code the renderer localizes (`unauthorized`, `unreachable`, `not_caldav`, ...). */
  errorCode?: string
  error?: string
}

export const ListProviderCalendarsSchema = z.object({
  provider: z.string().min(1)
})

export const SetDefaultProviderCalendarSchema = z.object({
  provider: z.string().min(1),
  calendarId: z.string().nullable(),
  markOnboardingComplete: z.boolean().default(true)
})

export const RetryCalendarSourceSyncSchema = z.object({
  sourceId: z.string().min(1)
})

export type RetryCalendarSourceSyncInput = z.infer<typeof RetryCalendarSourceSyncSchema>

/** `calendar_sources.provider` for read-only calendars subscribed by URL (#1207). */
export const ICS_CALENDAR_PROVIDER = 'ics'

/** `calendar_sources.provider` for the Google Calendar API provider. */
export const GOOGLE_CALENDAR_PROVIDER = 'google'

/** `calendar_sources.provider` for CalDAV servers (RFC 4791): iCloud, Fastmail, Nextcloud, ... */
export const CALDAV_CALENDAR_PROVIDER = 'caldav'

/**
 * `calendar_sources.provider` for the calendars macOS Calendar.app already has,
 * read through EventKit (#2374). macOS only, read-only, and nothing it writes
 * leaves the device.
 */
export const APPLE_EVENTKIT_CALENDAR_PROVIDER = 'apple-eventkit'

/**
 * `errorCode` a provider operation returns when the provider exists in this
 * build but not on this OS (the macOS Calendar provider on Windows or Linux).
 */
export const CALENDAR_PROVIDER_UNSUPPORTED_PLATFORM = 'unsupported_platform'

/**
 * Whether a provider's rows travel through sync. `synced` rows are enqueued
 * like any other record; `device` rows never leave the device that wrote them.
 */
export type CalendarProviderScope = 'synced' | 'device'

export type CalendarProviderIncrementalMode =
  | 'sync-token'
  | 'delta-link'
  | 'sync-collection'
  | 'ctag-etag'
  | 'conditional-get'
  | 'full'

export type CalendarProviderAuthFlow = 'oauth2' | 'basic' | 'url' | 'os-permission'

/** The `process.platform` values the desktop app ships on. */
export type CalendarProviderPlatform = 'darwin' | 'win32' | 'linux'

/**
 * What a calendar provider can do (#1391). Every "is this read-only / can this
 * be promoted / does this sync" decision reads these instead of comparing
 * provider ids.
 */
export interface CalendarProviderCapabilities {
  supportsWrite: boolean
  supportsCreateCalendar: boolean
  supportsPush: boolean
  supportsMultiAccount: boolean
  requiresMemryAccount: boolean
  /** Whether `calendar_external_events` mirrored from this provider sync. The cursor travels only if the mirror travels. */
  mirrorScope: CalendarProviderScope
  /** Whether the provider's `calendar_sources` rows themselves sync. */
  sourceScope: CalendarProviderScope
  /** Omitted = every platform. A provider outside its platforms does not exist there. */
  platforms?: CalendarProviderPlatform[]
  incrementalMode: CalendarProviderIncrementalMode
  authFlow: CalendarProviderAuthFlow
  /** For `supportsPush: false` providers: how often this device polls, in milliseconds. */
  pollIntervalMs?: number
}

/**
 * Providers whose rows must never be enqueued by the shared sync handlers.
 * `@memry/sync-client` cannot read the desktop capability table, so the
 * device-local subset lives here and the desktop table is tested against it.
 *
 * - `sources`: `sourceScope: 'device'`. Their `calendar_sources` rows stay on the device.
 * - `mirrors`: `mirrorScope: 'device'`. Their `calendar_external_events` stay on the device.
 *   A device-local source always has a device-local mirror, so `sources` is a subset.
 */
export const DEVICE_LOCAL_CALENDAR_PROVIDERS: {
  readonly sources: readonly string[]
  readonly mirrors: readonly string[]
} = {
  sources: [APPLE_EVENTKIT_CALENDAR_PROVIDER],
  mirrors: [ICS_CALENDAR_PROVIDER, APPLE_EVENTKIT_CALENDAR_PROVIDER]
}

/**
 * Why a feed could not be fetched or read. Stored as `calendar_sources.last_error`
 * for ICS sources, so each device's renderer localizes it rather than showing a
 * message written in another device's language.
 */
export const IcsFeedErrorCodeSchema = z.enum([
  'invalid_url',
  'unreachable',
  'timeout',
  'not_found',
  'unauthorized',
  'http_error',
  'too_large',
  'not_a_calendar',
  // #1397: added after the first release. An older renderer shows these as
  // its generic "couldn't update ({code})" message.
  'too_many_redirects',
  'unsupported_redirect'
])

export const SubscribeIcsCalendarSchema = z.object({
  url: z.string().trim().min(1).max(4096),
  title: z.string().trim().max(200).optional()
})

export const IcsCalendarSourceRequestSchema = z.object({
  sourceId: z.string().min(1)
})

/**
 * #1398: rename or recolour a subscription. Both land on the synced source row,
 * so every device shows them. `color` is stored as its `#rrggbb`, the format
 * `calendar_sources.color` already carries for Google calendars, so older
 * builds paint it without knowing the name. There is no "clear colour": the
 * source sync merge keeps the old value when the incoming one is null.
 */
export const UpdateIcsCalendarSchema = z.object({
  sourceId: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  color: CalendarEventColorSchema.optional()
})

export type IcsFeedErrorCode = z.infer<typeof IcsFeedErrorCodeSchema>
export type SubscribeIcsCalendarInput = z.infer<typeof SubscribeIcsCalendarSchema>
export type IcsCalendarSourceRequest = z.infer<typeof IcsCalendarSourceRequestSchema>
export type UpdateIcsCalendarInput = z.infer<typeof UpdateIcsCalendarSchema>

/** #1398: what a subscription put on the calendar, for the confirmation after subscribing. */
export interface IcsCalendarFeedSummary {
  eventCount: number
  /** Start of the earliest and latest mirrored instance; null when there are none. */
  firstStartAt: string | null
  lastStartAt: string | null
}

export interface IcsCalendarMutationResponse {
  success: boolean
  source: CalendarSourceRecord | null
  errorCode?: IcsFeedErrorCode
  error?: string
  /** #1398: set by a successful subscribe. */
  summary?: IcsCalendarFeedSummary
}

export interface RetryCalendarSourceSyncResponse {
  success: boolean
  source: CalendarSourceRecord | null
  error?: string
}

export type CalendarSourceKind = z.infer<typeof CalendarSourceKindSchema>
export type CalendarSourceSyncStatus = z.infer<typeof CalendarSourceSyncStatusSchema>
export type CalendarProjectionSourceType = z.infer<typeof CalendarProjectionSourceTypeSchema>
export type CalendarProjectionVisualType = z.infer<typeof CalendarProjectionVisualTypeSchema>
export type CalendarChangeEntityType = z.infer<typeof CalendarChangeEntityTypeSchema>

export type CreateCalendarEventInput = z.infer<typeof CreateCalendarEventSchema>
export type UpdateCalendarEventInput = z.infer<typeof UpdateCalendarEventSchema>
export type CalendarEventOccurrenceScope = z.infer<typeof CalendarEventOccurrenceScopeSchema>
export type UpdateCalendarEventOccurrenceInput = z.infer<typeof UpdateCalendarEventOccurrenceSchema>
export type DeleteCalendarEventOccurrenceInput = z.infer<typeof DeleteCalendarEventOccurrenceSchema>
export type GetEventSeriesScopesInput = z.infer<typeof GetEventSeriesScopesSchema>
export type ListCalendarEventsInput = z.infer<typeof ListCalendarEventsSchema>
export type SearchCalendarEventsInput = z.infer<typeof SearchCalendarEventsSchema>
export type ListLinkedNotesInput = z.infer<typeof ListLinkedNotesSchema>
export type GetCalendarRangeInput = z.infer<typeof GetCalendarRangeSchema>
export type ListCalendarSourcesInput = z.infer<typeof ListCalendarSourcesSchema>
export type UpdateCalendarSourceSelectionInput = z.infer<typeof UpdateCalendarSourceSelectionSchema>
export type CalendarProviderRequest = z.infer<typeof CalendarProviderRequestSchema>
export type CalendarProviderConnection = z.infer<typeof CalendarProviderConnectionSchema>
export type ListProviderCalendarsInput = z.infer<typeof ListProviderCalendarsSchema>
export type SetDefaultProviderCalendarInput = z.infer<typeof SetDefaultProviderCalendarSchema>
export type PromoteExternalEventInput = z.infer<typeof PromoteExternalEventSchema>
export type GetExternalEventInput = z.infer<typeof GetExternalEventSchema>
export type ListGoogleCalendarsInput = z.infer<typeof ListGoogleCalendarsSchema>
export type SetDefaultGoogleCalendarInput = z.infer<typeof SetDefaultGoogleCalendarSchema>

export interface CalendarEventAttendeeRecord {
  email: string
  displayName?: string | null
  responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted' | null
  optional?: boolean | null
  organizer?: boolean | null
  self?: boolean | null
}

export interface CalendarEventRemindersRecord {
  useDefault: boolean
  overrides: Array<{ method: 'email' | 'popup'; minutes: number }>
}

export interface CalendarEventConferenceDataRecord {
  conferenceId?: string | null
  entryPoints?: Array<{
    entryPointType: string
    uri?: string | null
    label?: string | null
    pin?: string | null
    meetingCode?: string | null
    passcode?: string | null
    regionCode?: string | null
  }>
  notes?: string | null
  conferenceSolution?: {
    key?: { type?: string | null } | null
    name?: string | null
    iconUri?: string | null
  } | null
}

export type CalendarEventVisibility = 'default' | 'public' | 'private' | 'confidential'

export interface CalendarEventRecord {
  id: string
  title: string
  description: string | null
  location: string | null
  startAt: string
  endAt: string | null
  timezone: string
  isAllDay: boolean
  recurrenceRule: Record<string, unknown> | null
  recurrenceExceptions: string[] | null
  attendees: CalendarEventAttendeeRecord[] | null
  reminders: CalendarEventRemindersRecord | null
  visibility: CalendarEventVisibility | null
  /** Google Calendar's colour id, as stored and synced. Read `color` instead. */
  colorId: string | null
  color: CalendarEventColor | null
  conferenceData: CalendarEventConferenceDataRecord | null
  parentEventId: string | null
  originalStartTime: string | null
  targetCalendarId: string | null
  archivedAt: string | null
  syncedAt: string | null
  createdAt: string
  modifiedAt: string
}

export interface CalendarSourceRecord {
  id: string
  provider: string
  kind: CalendarSourceKind
  accountId: string | null
  remoteId: string
  title: string
  timezone: string | null
  color: string | null
  isPrimary: boolean
  isSelected: boolean
  isMemryManaged: boolean
  syncCursor: string | null
  syncStatus: CalendarSourceSyncStatus
  lastSyncedAt: string | null
  lastError: string | null
  metadata: Record<string, unknown> | null
  archivedAt: string | null
  syncedAt: string | null
  createdAt: string
  modifiedAt: string
}

export interface CalendarProjectionEditability {
  canMove: boolean
  canResize: boolean
  canEditText: boolean
  canDelete: boolean
}

export interface CalendarProjectionBinding {
  provider: string
  remoteCalendarId: string
  remoteEventId: string
  ownershipMode: string
  writebackMode: string
}

export interface CalendarProjectionSourceMeta {
  provider: string | null
  calendarSourceId: string | null
  title: string | null
  color: string | null
  kind: CalendarSourceKind | null
  isMemryManaged: boolean
}

export interface CalendarProjectionItem {
  projectionId: string
  sourceType: CalendarProjectionSourceType
  sourceId: string
  title: string
  descriptionPreview: string | null
  startAt: string
  endAt: string | null
  isAllDay: boolean
  timezone: string
  visualType: CalendarProjectionVisualType
  editability: CalendarProjectionEditability
  source: CalendarProjectionSourceMeta
  binding: CalendarProjectionBinding | null
  /**
   * Minutes the reminder has been snoozed from its original `remindAt`.
   * Positive = snoozed into the future, negative = pulled earlier.
   * Null for non-reminders or reminders with no active snooze.
   */
  snoozeOffsetMinutes: number | null
  /**
   * For `note_date` items: the source note id and the inline date pill's stable
   * anchor id, so a click can open the note scrolled to that exact pill.
   * Undefined for item types that don't navigate to a note anchor.
   */
  noteId?: string | null
  anchorId?: string | null
  /**
   * For `note_date` items: true once the reminder has fired (status `triggered`
   * or `dismissed`). The chip is kept on the calendar but rendered faded so the
   * date isn't lost. Undefined/false for upcoming or non-`note_date` items.
   */
  isTriggered?: boolean
  /**
   * For `event` and `external_event` items: the event's own colour, set in
   * Memry or in Google. Null when the event shows its calendar's colour.
   * Undefined for other item types.
   */
  color?: CalendarEventColor | null
  /**
   * The `#rrggbb` to paint the item with: the event's own colour, else the
   * colour of the Google calendar it lives on. Null or undefined keeps the
   * item-type colour.
   */
  displayColor?: string | null
  tags?: string[]
  projectIds?: string[]
  /**
   * For `event` and `external_event` items: the user's own reply to the
   * invite, from the attendee the provider marks as `self`. Null when the user
   * is not an attendee or organises the event. Undefined for other item types.
   */
  responseStatus?: CalendarEventAttendeeRecord['responseStatus']
  /**
   * For `task` items: the task's project and status, so a chip can offer the
   * project's own statuses, and whether it is done. Undefined for other types
   * and for an occurrence.
   */
  task?: {
    projectId: string
    statusId: string | null
    isCompleted: boolean
  }
  /**
   * For `task` items: a date a repeating task will be due on later, not the
   * task row itself. `sourceId` is the current task; moving it retimes the
   * whole series and its date stays.
   */
  isOccurrence?: boolean
  /**
   * For `event` items: one occurrence of a native repeating event. `sourceId`
   * is the series row; `originalStartTime` names this occurrence in the
   * occurrence edit and delete operations. Undefined for single events and for
   * a series' edited occurrences, which are events of their own.
   */
  recurrence?: {
    seriesId: string
    originalStartTime: string
    rrule: string
  }
}

export interface CalendarEventSeriesScopes {
  /**
   * The provider the series is written to when it cannot take an edit of one
   * occurrence ("This event"), or null when it can. Deletes are never blocked.
   */
  editThisBlockedBy: string | null
}

export type CalendarProviderAccountConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'reconnect_required'
  | 'error'

export interface CalendarProviderAccountStatus {
  accountId: string
  email: string
  status: CalendarProviderAccountConnectionStatus
  lastSyncedAt: string | null
  lastError: string | null
  /**
   * #1401: why a `reconnect_required` account needs attention on this device:
   * it never had the credential here (`missing`), or the server rejected it
   * (`rejected`, e.g. a revoked app password). Omitted when unknown.
   */
  reconnectReason?: 'missing' | 'rejected'
  /** #1401: for basic-auth accounts, what a reconnect form prefills. Never a password. */
  serverUrl?: string
  username?: string
  preset?: string | null
}

export interface CalendarProviderStatus {
  provider: string
  /** #1392: optional so an older renderer that ignores it keeps working. */
  capabilities?: CalendarProviderCapabilities
  connected: boolean
  hasLocalAuth: boolean
  account: Pick<CalendarSourceRecord, 'id' | 'title'> | null
  accounts: CalendarProviderAccountStatus[]
  calendars: {
    total: number
    selected: number
    memryManaged: number
  }
  lastSyncedAt: string | null
}

export interface CalendarChangedEvent {
  entityType: CalendarChangeEntityType
  id: string
}

/**
 * A local change its calendar provider refused for a reason a retry will not
 * change, such as a calendar the account can only read (#7367). The change
 * stays in MemryNote only. `message` says why, in the user's language.
 */
export interface CalendarWriteFailedEvent {
  sourceType: 'event' | 'task' | 'reminder' | 'inbox_snooze'
  sourceId: string
  message: string
}

export interface CalendarEventMutationResponse {
  success: boolean
  event: CalendarEventRecord | null
  error?: string
}

export interface CalendarDeleteResponse {
  success: boolean
  error?: string
}

export interface CalendarEventListResponse {
  events: CalendarEventRecord[]
}

/**
 * Lean event summary for pickers: exactly the fields a card candidate needs.
 * Deliberately not CalendarEventRecord — attendees, reminders, conferenceData
 * and clocks are dead weight over IPC for a search result.
 */
export interface CalendarEventSearchItem {
  id: string
  title: string
  startAt: string
  endAt: string | null
  isAllDay: boolean
  /** Absent on native events. `external_event` only when the search asked for `includeExternal`. */
  kind?: 'event' | 'external_event'
}

export interface CalendarLinkedNote {
  id: string
  title: string
  emoji: string | null
  iconColor?: string | null
}

export interface CalendarLinkedNotesResponse {
  notes: CalendarLinkedNote[]
}

export interface CalendarEventSearchResponse {
  events: CalendarEventSearchItem[]
}

export interface CalendarRangeResponse {
  items: CalendarProjectionItem[]
}

export interface CalendarSourceListResponse {
  sources: CalendarSourceRecord[]
}

export interface CalendarSourceMutationResponse {
  success: boolean
  source: CalendarSourceRecord | null
  error?: string
}

export interface CalendarProviderMutationResponse {
  success: boolean
  status: CalendarProviderStatus
  error?: string
  /** #1392: a code the renderer localizes (an `IcsFeedErrorCode`, a CalDAV connect failure). */
  errorCode?: string
  /** #1392: the source a URL connect created or a per-source refresh touched. */
  source?: CalendarSourceRecord | null
}

/**
 * #2374: what the read-only event card shows for a mirrored event. Fields a
 * provider does not supply are null (an ICS feed has no attendees).
 */
export interface CalendarExternalEventDetails {
  id: string
  title: string
  description: string | null
  location: string | null
  startAt: string
  endAt: string | null
  timezone: string | null
  isAllDay: boolean
  status: string
  recurrenceRule: Record<string, unknown> | null
  attendees: CalendarEventAttendeeRecord[] | null
  reminders: CalendarEventRemindersRecord | null
  conferenceData: CalendarEventConferenceDataRecord | null
  source: {
    id: string
    provider: string
    title: string
    color: string | null
    /** The account the calendar belongs to, when the provider knows it. */
    accountTitle: string | null
  } | null
}

export interface GetExternalEventResponse {
  event: CalendarExternalEventDetails | null
}

export interface CalendarProviderDescriptor {
  id: string
  capabilities: CalendarProviderCapabilities
}

export interface ListCalendarProvidersResponse {
  providers: CalendarProviderDescriptor[]
}

// ============================================================================
// M2: Calendar targeting + editable externals
// ============================================================================

export interface GoogleCalendarDescriptorRecord {
  id: string
  title: string
  timezone: string | null
  color: string | null
  isPrimary: boolean
}

export interface ListGoogleCalendarsResponse {
  calendars: GoogleCalendarDescriptorRecord[]
  primary: GoogleCalendarDescriptorRecord | null
  currentDefaultId: string | null
}

export type ProviderCalendarDescriptorRecord = GoogleCalendarDescriptorRecord

export interface ListProviderCalendarsResponse {
  provider: string
  calendars: ProviderCalendarDescriptorRecord[]
  primary: ProviderCalendarDescriptorRecord | null
  currentDefaultId: string | null
}

export interface PromoteExternalEventResponse {
  success: boolean
  eventId: string | null
  error?: string
}

export interface SetDefaultGoogleCalendarResponse {
  success: boolean
  error?: string
}

export type SetDefaultProviderCalendarResponse = SetDefaultGoogleCalendarResponse

// ============================================================================
// Calendar Event Alerts (in-app & desktop notifications)
// ============================================================================

export interface CalendarEventAlert {
  alertKey: string
  sourceType: 'event' | 'external_event'
  eventId: string
  title: string
  startAt: string
  endAt: string | null
  isAllDay: boolean
  location: string | null
  minutesBefore: number
  isRepeat?: boolean
}

export interface CalendarEventAlertDueEvent {
  alerts: CalendarEventAlert[]
  count: number
}

export interface CalendarEventAlertClickedEvent {
  alert: CalendarEventAlert
}

export const DismissCalendarEventAlertSchema = z.object({
  alertKey: z.string().min(1)
})

export const SnoozeCalendarEventAlertSchema = z.object({
  alertKey: z.string().min(1),
  snoozeUntil: UtcTimestampSchema
})

export type DismissCalendarEventAlertInput = z.infer<typeof DismissCalendarEventAlertSchema>
export type SnoozeCalendarEventAlertInput = z.infer<typeof SnoozeCalendarEventAlertSchema>
