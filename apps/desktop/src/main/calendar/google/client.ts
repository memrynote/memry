import { z } from 'zod'
import { allDayDateRange } from '../all-day-date'
import { recurrenceOfLines } from '../ical/ical-write'
import { createLogger } from '../../lib/logger'
import { markExpectedWarning } from '../../telemetry/expected-conditions'
import {
  clearGoogleCalendarTokens,
  getGoogleCalendarTokens,
  storeGoogleCalendarTokens
} from './keychain'
import { userMessageForCalendarApiError, userMessageForTokenEndpointError } from './oauth-errors'
import type {
  GoogleCalendarClient,
  GoogleCalendarDescriptor,
  GoogleCalendarRemoteEvent,
  GoogleCalendarUpsertEventInput
} from '../types'

const log = createLogger('Calendar:GoogleClient')
const GOOGLE_API_BASE = 'https://www.googleapis.com/calendar/v3'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

const pendingRefreshes = new Map<string, Promise<string>>()

// events.list defaults to 250 per page and caps at 2500. Pin the default explicitly so the
// page size is visible at the call site instead of being whatever Google picks.
const GOOGLE_EVENTS_PAGE_SIZE = 250
// Safety bound on the pagination loop: a remote that keeps handing back a pageToken must not
// spin forever. 100 pages ≈ 25k events per calendar per pass, far above any real calendar.
const GOOGLE_EVENTS_MAX_PAGES = 100

const GoogleCalendarListItemSchema = z.object({
  id: z.string().min(1),
  summary: z.string().optional(),
  timeZone: z.string().optional(),
  backgroundColor: z.string().optional(),
  primary: z.boolean().optional(),
  accessRole: z.string().optional()
})

const GoogleCalendarListSchema = z.object({
  items: z.array(GoogleCalendarListItemSchema).default([])
})

const GoogleEventDateSchema = z.object({
  date: z.string().optional(),
  dateTime: z.string().optional(),
  timeZone: z.string().optional()
})

const GoogleAttendeeSchema = z.object({
  email: z.string(),
  displayName: z.string().optional(),
  responseStatus: z.enum(['needsAction', 'declined', 'tentative', 'accepted']).optional(),
  optional: z.boolean().optional(),
  organizer: z.boolean().optional(),
  self: z.boolean().optional()
})

const GoogleReminderOverrideSchema = z.object({
  method: z.enum(['email', 'popup']),
  minutes: z.number().int()
})

const GoogleRemindersSchema = z.object({
  useDefault: z.boolean().optional(),
  overrides: z.array(GoogleReminderOverrideSchema).optional()
})

const GoogleConferenceEntryPointSchema = z.object({
  // Google omits this on some third-party conference entries. Requiring it failed the whole
  // events page, so mapRemoteEvent drops untyped entries instead.
  entryPointType: z.string().optional(),
  uri: z.string().optional(),
  label: z.string().optional(),
  pin: z.string().optional(),
  meetingCode: z.string().optional(),
  passcode: z.string().optional(),
  regionCode: z.string().optional()
})

const GoogleConferenceDataSchema = z.object({
  conferenceId: z.string().optional(),
  conferenceSolution: z
    .object({
      key: z.object({ type: z.string().optional() }).partial().optional(),
      name: z.string().optional(),
      iconUri: z.string().optional()
    })
    .optional(),
  entryPoints: z.array(GoogleConferenceEntryPointSchema).optional(),
  notes: z.string().optional()
})

const GoogleEventSchema = z.object({
  id: z.string().min(1),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).default('confirmed'),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  start: GoogleEventDateSchema,
  end: GoogleEventDateSchema.optional(),
  etag: z.string().optional(),
  updated: z.string().optional(),
  attendees: z.array(GoogleAttendeeSchema).optional(),
  reminders: GoogleRemindersSchema.optional(),
  visibility: z.enum(['default', 'public', 'private', 'confidential']).optional(),
  colorId: z.string().optional(),
  conferenceData: GoogleConferenceDataSchema.optional(),
  recurringEventId: z.string().optional(),
  originalStartTime: GoogleEventDateSchema.optional(),
  recurrence: z.array(z.string()).optional()
})

// Items stay unknown at the page level and are parsed one by one in listEvents, so a single
// malformed event cannot fail the whole page (and with it the whole calendar's sync).
const GoogleEventsListSchema = z.object({
  items: z.array(z.unknown()).default([]),
  nextPageToken: z.string().optional(),
  nextSyncToken: z.string().optional()
})

// What a deletion needs even when the rest of the event is malformed. Google
// guarantees only these fields on a cancelled event, and on a cancelled
// occurrence also the series it belongs to and its original start.
const GoogleCancelledEventStubSchema = z.object({
  id: z.string().min(1),
  status: z.literal('cancelled'),
  recurringEventId: z.string().optional().catch(undefined),
  originalStartTime: GoogleEventDateSchema.optional().catch(undefined)
})

const GoogleTokenRefreshSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
  token_type: z.string().min(1)
})

const GoogleWatchChannelResponseSchema = z.object({
  id: z.string().min(1),
  resourceId: z.string().min(1),
  expiration: z.union([z.string(), z.number()]).optional()
})

function resolveGoogleClientId(): string {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim()
  if (!clientId) {
    throw new Error('Missing GOOGLE_CALENDAR_CLIENT_ID')
  }
  return clientId
}

function resolveGoogleClientSecret(): string | undefined {
  return process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() || undefined
}

function eventIdOf(item: unknown): string | null {
  const id = z.object({ id: z.string() }).safeParse(item)
  return id.success ? id.data.id : null
}

function mapCalendar(item: z.infer<typeof GoogleCalendarListItemSchema>): GoogleCalendarDescriptor {
  return {
    id: item.id,
    title: item.summary ?? item.id,
    timezone: item.timeZone ?? null,
    color: item.backgroundColor ?? null,
    isPrimary: item.primary ?? false,
    accessRole: item.accessRole ?? null
  }
}

function resolveOriginalStartTime(raw: z.infer<typeof GoogleEventSchema>): string | null {
  const ost = raw.originalStartTime
  if (!ost) return null
  if (ost.dateTime) return ost.dateTime
  if (ost.date) return `${ost.date}T00:00:00.000Z`
  return null
}

function mapRemoteEvent(
  calendarId: string,
  raw: z.infer<typeof GoogleEventSchema>
): GoogleCalendarRemoteEvent {
  const isAllDay = Boolean(raw.start.date && !raw.start.dateTime)
  const timezone = raw.start.timeZone ?? raw.end?.timeZone ?? 'UTC'

  const startAt = raw.start.dateTime ?? `${raw.start.date}T00:00:00.000Z`
  let endAt = raw.end?.dateTime ?? null
  if (!endAt && raw.end?.date) {
    endAt = `${raw.end.date}T00:00:00.000Z`
  }

  const attendees = raw.attendees
    ? raw.attendees.map((a) => ({
        email: a.email,
        displayName: a.displayName ?? null,
        responseStatus: a.responseStatus ?? null,
        optional: a.optional ?? null,
        organizer: a.organizer ?? null,
        self: a.self ?? null
      }))
    : null

  const reminders = raw.reminders
    ? {
        useDefault: raw.reminders.useDefault ?? true,
        overrides: raw.reminders.overrides ?? []
      }
    : null

  const conferenceData = raw.conferenceData
    ? {
        conferenceId: raw.conferenceData.conferenceId ?? null,
        conferenceSolution: raw.conferenceData.conferenceSolution
          ? {
              key: raw.conferenceData.conferenceSolution.key
                ? { type: raw.conferenceData.conferenceSolution.key.type ?? null }
                : null,
              name: raw.conferenceData.conferenceSolution.name ?? null,
              iconUri: raw.conferenceData.conferenceSolution.iconUri ?? null
            }
          : null,
        entryPoints:
          raw.conferenceData.entryPoints?.flatMap((ep) =>
            ep.entryPointType
              ? [
                  {
                    entryPointType: ep.entryPointType,
                    uri: ep.uri ?? null,
                    label: ep.label ?? null,
                    pin: ep.pin ?? null,
                    meetingCode: ep.meetingCode ?? null,
                    passcode: ep.passcode ?? null,
                    regionCode: ep.regionCode ?? null
                  }
                ]
              : []
          ) ?? [],
        notes: raw.conferenceData.notes ?? null
      }
    : null

  return {
    id: raw.id,
    calendarId,
    title: raw.summary ?? 'Untitled event',
    description: raw.description ?? null,
    location: raw.location ?? null,
    startAt,
    endAt,
    isAllDay,
    timezone,
    status: raw.status,
    etag: raw.etag ?? null,
    updatedAt: raw.updated ?? null,
    attendees,
    reminders,
    visibility: raw.visibility ?? null,
    colorId: raw.colorId ?? null,
    conferenceData,
    recurringEventId: raw.recurringEventId ?? null,
    originalStartTime: resolveOriginalStartTime(raw),
    // An occurrence says nothing about its series' rule.
    ...(raw.recurringEventId ? {} : { seriesRecurrence: recurrenceOfLines(raw.recurrence ?? []) }),
    raw: raw
  }
}

function toGoogleEventPayload(event: GoogleCalendarUpsertEventInput): Record<string, unknown> {
  const allDay = event.isAllDay ? allDayDateRange(event.startAt, event.endAt ?? null) : null
  const payload: Record<string, unknown> = {
    summary: event.title,
    description: event.description ?? undefined,
    location: event.location ?? undefined,
    start: allDay
      ? {
          date: allDay.startDate,
          timeZone: event.timezone
        }
      : {
          dateTime: event.startAt,
          timeZone: event.timezone
        },
    end: allDay
      ? {
          date: allDay.endDate,
          timeZone: event.timezone
        }
      : {
          dateTime: event.endAt ?? event.startAt,
          timeZone: event.timezone
        },
    extendedProperties: {
      private: {
        memrySourceType: event.sourceType,
        memrySourceId: event.sourceId
      }
    }
  }

  // An empty list clears the rule on an update (see withDroppedRecurrence).
  if (event.recurrence) {
    payload.recurrence = event.recurrence
  }

  if (event.attendees && event.attendees.length > 0) {
    payload.attendees = event.attendees.map((a) => {
      const entry: Record<string, unknown> = { email: a.email }
      if (a.displayName) entry.displayName = a.displayName
      if (a.responseStatus) entry.responseStatus = a.responseStatus
      if (a.optional != null) entry.optional = a.optional
      if (a.organizer != null) entry.organizer = a.organizer
      if (a.self != null) entry.self = a.self
      return entry
    })
  }

  if (event.reminders) {
    payload.reminders = {
      useDefault: event.reminders.useDefault,
      overrides: event.reminders.overrides
    }
  }

  if (event.visibility) {
    payload.visibility = event.visibility
  }

  if (event.colorId) {
    payload.colorId = event.colorId
  }

  // conferenceData is read-only for M5 (Memry does not create Meet links);
  // surfacing via the read path is enough. Skip on writes.

  if (event.recurringEventId) {
    payload.recurringEventId = event.recurringEventId
  }
  if (event.originalStartTime) {
    payload.originalStartTime = event.isAllDay
      ? { date: event.originalStartTime.slice(0, 10) }
      : {
          dateTime: event.originalStartTime,
          timeZone: event.timezone
        }
  }

  return payload
}

async function refreshAccessTokenInner(accountId: string): Promise<string> {
  const clientId = resolveGoogleClientId()
  const clientSecret = resolveGoogleClientSecret()
  const { refreshToken } = await getGoogleCalendarTokens(accountId)
  if (!refreshToken) {
    // No refresh token is the disconnected state: the user never finished
    // connecting, disconnected, or Google revoked the grant (invalid_grant below
    // clears the tokens). The user reconnects; it is not a defect (#2531).
    throw markExpectedWarning(
      new Error(`Google Calendar is not connected for account ${accountId}`)
    )
  }

  const params = new URLSearchParams({
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken
  })
  if (clientSecret) {
    params.set('client_secret', clientSecret)
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: params
  })

  if (!response.ok) {
    const raw = await response.text().catch(() => '')
    let errorCode: string | undefined
    let description: string | undefined
    try {
      const parsed: { error?: string; error_description?: string } = JSON.parse(raw)
      errorCode = parsed.error
      description = parsed.error_description
    } catch {
      // raw already holds the plain-text body
    }
    log.error('Failed to refresh Google Calendar access token', {
      status: response.status,
      error: errorCode ?? 'unknown_error',
      errorDescription: description ?? raw,
      accountId,
      hasClientSecret: Boolean(clientSecret)
    })
    if (errorCode === 'invalid_grant') {
      await clearGoogleCalendarTokens(accountId)
    }
    throw new Error(
      userMessageForTokenEndpointError({
        status: response.status,
        errorCode,
        errorDescription: description
      })
    )
  }

  const parsed = GoogleTokenRefreshSchema.parse(await response.json())
  await storeGoogleCalendarTokens({
    accountId,
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token ?? refreshToken
  })
  return parsed.access_token
}

async function refreshAccessToken(accountId: string): Promise<string> {
  const existing = pendingRefreshes.get(accountId)
  if (existing) return existing
  const promise = refreshAccessTokenInner(accountId).finally(() => {
    pendingRefreshes.delete(accountId)
  })
  pendingRefreshes.set(accountId, promise)
  return promise
}

async function throwCalendarApiFailure(
  response: Response,
  operation: string,
  requestContext?: Record<string, unknown>
): Promise<never> {
  const raw = await response.text().catch(() => '')
  let apiStatus: string | undefined
  let apiMessage: string | undefined
  let apiReason: string | undefined
  try {
    const parsed: {
      error?: { status?: string; message?: string; errors?: Array<{ reason?: string }> }
    } = JSON.parse(raw)
    apiStatus = parsed.error?.status
    apiMessage = parsed.error?.message
    apiReason = parsed.error?.errors?.[0]?.reason
  } catch {
    // raw body may be empty or plain text
  }
  log.error(`Failed to ${operation}`, {
    status: response.status,
    apiStatus,
    apiReason,
    apiMessage,
    body: raw.slice(0, 500),
    ...requestContext
  })
  const error = new Error(
    userMessageForCalendarApiError({ status: response.status, apiStatus, apiReason })
  ) as Error & {
    status?: number
    apiStatus?: string
    apiReason?: string
  }
  error.status = response.status
  error.apiStatus = apiStatus
  error.apiReason = apiReason
  throw error
}

async function withAuthorizedResponse(
  accountId: string,
  input: {
    path: string
    init?: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> }
    query?: Record<string, string | undefined | null>
  },
  retry = true
): Promise<Response> {
  const tokens = await getGoogleCalendarTokens(accountId)
  const accessToken = tokens.accessToken ?? (await refreshAccessToken(accountId))

  const url = new URL(`${GOOGLE_API_BASE}${input.path}`)
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (typeof value === 'string' && value.length > 0) {
      url.searchParams.set(key, value)
    }
  }

  const response = await fetch(url, {
    ...input.init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...input.init?.headers
    }
  })

  if (response.status === 401 && retry) {
    log.warn('Google Calendar access token expired, refreshing', { accountId })
    await refreshAccessToken(accountId)
    return await withAuthorizedResponse(accountId, input, false)
  }

  return response
}

export interface CreateGoogleCalendarClientInput {
  accountId: string
}

export function createGoogleCalendarClient(
  clientInput: CreateGoogleCalendarClientInput
): GoogleCalendarClient {
  const { accountId } = clientInput
  if (!accountId?.trim()) {
    throw new Error('createGoogleCalendarClient requires a non-empty accountId')
  }
  return {
    async listCalendars(): Promise<GoogleCalendarDescriptor[]> {
      const response = await withAuthorizedResponse(accountId, {
        path: '/users/me/calendarList'
      })

      if (!response.ok) {
        await throwCalendarApiFailure(response, 'list Google calendars')
      }

      const parsed = GoogleCalendarListSchema.parse(await response.json())
      return parsed.items.map(mapCalendar)
    },

    async createCalendar(input): Promise<GoogleCalendarDescriptor> {
      const response = await withAuthorizedResponse(accountId, {
        path: '/calendars',
        init: {
          method: 'POST',
          body: JSON.stringify({
            summary: input.title,
            timeZone: input.timezone
          })
        }
      })

      if (!response.ok) {
        await throwCalendarApiFailure(response, 'create Google calendar')
      }

      return mapCalendar(GoogleCalendarListItemSchema.parse(await response.json()))
    },

    async listEvents(input): Promise<{
      events: GoogleCalendarRemoteEvent[]
      nextSyncCursor: string | null
      cursorGone?: boolean
    }> {
      const syncToken = input.syncCursor ?? undefined
      const baseQuery: Record<string, string | undefined | null> = syncToken
        ? {
            showDeleted: 'true',
            singleEvents: 'true',
            syncToken
          }
        : {
            showDeleted: 'true',
            singleEvents: 'true',
            timeMin: input.timeMin ?? undefined,
            timeMax: input.timeMax ?? undefined
          }

      // Both branches paginate: a token-based delta can span pages just like a windowed
      // listing. Google only emits nextSyncToken on the LAST page, so reading it before the
      // traversal ends leaves the cursor permanently null and incremental sync never engages.
      const events: GoogleCalendarRemoteEvent[] = []
      let pageToken: string | undefined

      for (let page = 0; page < GOOGLE_EVENTS_MAX_PAGES; page += 1) {
        const response = await withAuthorizedResponse(accountId, {
          path: `/calendars/${encodeURIComponent(input.calendarId)}/events`,
          query: {
            ...baseQuery,
            maxResults: String(GOOGLE_EVENTS_PAGE_SIZE),
            pageToken
          }
        })

        // A 410 anywhere in the traversal invalidates the whole run — the pages already
        // collected came from a token Google has since expired. Drop them and report the
        // cursor as gone so the caller re-syncs from scratch, exactly as on a first-page 410.
        if (response.status === 410) {
          log.info('Google refused the sync token (410 Gone)', {
            calendarId: input.calendarId,
            page
          })
          return { events: [], nextSyncCursor: null, cursorGone: true }
        }

        if (!response.ok) {
          await throwCalendarApiFailure(response, 'list Google calendar events')
        }

        const parsed = GoogleEventsListSchema.parse(await response.json())
        for (const item of parsed.items) {
          const event = GoogleEventSchema.safeParse(item)
          if (event.success) {
            events.push(mapRemoteEvent(input.calendarId, event.data))
            continue
          }
          // The cursor advances past a skipped event, so an incremental sync never sends it
          // again until Google changes it. A cancelled one is still applied as a deletion,
          // so a malformed tombstone cannot leave the event visible locally.
          const stub = GoogleCancelledEventStubSchema.safeParse(item)
          const issuePaths = event.error.issues.map((issue) => issue.path.join('.'))
          // Google's minimal cancellation (no start) is a normal shape, not a malformed one.
          if (!stub.success || issuePaths.some((path) => path !== 'start')) {
            log.warn('Skipping malformed Google Calendar event', {
              calendarId: input.calendarId,
              eventId: stub.success ? stub.data.id : eventIdOf(item),
              issuePaths,
              keptAsCancelled: stub.success
            })
          }
          if (stub.success) {
            events.push(
              mapRemoteEvent(input.calendarId, {
                id: stub.data.id,
                status: 'cancelled',
                start: { date: '1970-01-01' },
                recurringEventId: stub.data.recurringEventId,
                originalStartTime: stub.data.originalStartTime
              })
            )
          }
        }

        if (!parsed.nextPageToken) {
          if (!parsed.nextSyncToken) {
            log.info('Google returned no nextSyncToken on the last page', {
              calendarId: input.calendarId,
              incremental: Boolean(syncToken)
            })
          }
          return { events, nextSyncCursor: parsed.nextSyncToken ?? null }
        }
        pageToken = parsed.nextPageToken
      }

      log.error('Google calendar event pagination hit the page cap; results truncated', {
        calendarId: input.calendarId,
        maxPages: GOOGLE_EVENTS_MAX_PAGES,
        eventCount: events.length
      })
      return { events, nextSyncCursor: null }
    },

    async getEvent(input): Promise<GoogleCalendarRemoteEvent> {
      const response = await withAuthorizedResponse(accountId, {
        path: `/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`
      })

      if (!response.ok) {
        await throwCalendarApiFailure(response, 'fetch Google calendar event')
      }

      return mapRemoteEvent(input.calendarId, GoogleEventSchema.parse(await response.json()))
    },

    async upsertEvent(input): Promise<GoogleCalendarRemoteEvent> {
      const isUpdate = typeof input.eventId === 'string' && input.eventId.length > 0
      const headers: Record<string, string> = {}
      if (isUpdate && input.ifMatch) {
        headers['If-Match'] = input.ifMatch
      }
      const payload = toGoogleEventPayload(input.event)
      // PATCH keeps any field it is not sent. A colour removed in Memry has to
      // be cleared by name, or the next pull brings Google's copy back.
      if (isUpdate && input.event.colorId === null) {
        payload.colorId = null
      }
      const response = await withAuthorizedResponse(accountId, {
        path: isUpdate
          ? `/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId!)}`
          : `/calendars/${encodeURIComponent(input.calendarId)}/events`,
        init: {
          method: isUpdate ? 'PATCH' : 'POST',
          headers,
          body: JSON.stringify(payload)
        }
      })

      if (!response.ok) {
        // A 400 is Google refusing the values we sent, and its message does not
        // say which. start/end carry no title or description.
        await throwCalendarApiFailure(
          response,
          'upsert Google calendar event',
          response.status === 400
            ? { requestStart: payload.start, requestEnd: payload.end }
            : undefined
        )
      }

      return mapRemoteEvent(input.calendarId, GoogleEventSchema.parse(await response.json()))
    },

    async deleteEvent(input): Promise<void> {
      const response = await withAuthorizedResponse(accountId, {
        path: `/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(input.eventId)}`,
        init: {
          method: 'DELETE'
        }
      })

      // 404 and 410 (an event already cancelled, as by another device's delete): it is gone.
      if (!response.ok && response.status !== 404 && response.status !== 410) {
        await throwCalendarApiFailure(response, 'delete Google calendar event')
      }
    },

    async watchCalendar(input): Promise<{ resourceId: string; expiration: number }> {
      const expirationMs = Date.now() + input.ttlSeconds * 1000
      const response = await withAuthorizedResponse(accountId, {
        path: `/calendars/${encodeURIComponent(input.calendarId)}/events/watch`,
        init: {
          method: 'POST',
          body: JSON.stringify({
            id: input.channelId,
            token: input.token,
            type: 'web_hook',
            address: input.webhookUrl,
            expiration: String(expirationMs)
          })
        }
      })

      if (!response.ok) {
        await throwCalendarApiFailure(response, 'watch Google calendar')
      }

      const parsed = GoogleWatchChannelResponseSchema.parse(await response.json())
      const expiration =
        typeof parsed.expiration === 'string'
          ? Number(parsed.expiration)
          : (parsed.expiration ?? expirationMs)
      return {
        resourceId: parsed.resourceId,
        expiration: Number.isFinite(expiration) ? expiration : expirationMs
      }
    },

    async stopChannel(input): Promise<void> {
      const response = await withAuthorizedResponse(accountId, {
        path: '/channels/stop',
        init: {
          method: 'POST',
          body: JSON.stringify({
            id: input.channelId,
            resourceId: input.resourceId
          })
        }
      })

      if (!response.ok && response.status !== 404) {
        await throwCalendarApiFailure(response, 'stop Google calendar channel')
      }
    }
  }
}
