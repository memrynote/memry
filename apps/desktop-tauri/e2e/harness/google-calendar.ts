// A local fake Google for the calendar-google specs, reached through `MEMRY_TEST_GOOGLE_ORIGIN`
// (HOOKS.md): the e2e build sends the OAuth consent, token exchange, identity, revoke and every
// Calendar API v3 call to this one origin on Google's paths, so no real account is used. It
// keeps one account with one primary calendar, and its events, in memory.
import * as http from 'node:http'

import { invokeTest } from './invoke-test'
import type { Page } from './pw-compat/page'
import { expect } from './test'
import { invoke } from './vault-commands'
import { pollUntil } from './wait'

type App = Parameters<typeof invokeTest>[0]

export const FAKE_GOOGLE_EMAIL = 'calendar-e2e@example.com'
/** The primary calendar's source row (`google-calendar:<calendar id>`). */
export const FAKE_GOOGLE_SOURCE_ID = `google-calendar:${FAKE_GOOGLE_EMAIL}`
const GRANTED =
  'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar'
const REFRESH_TOKEN = 'fake-google-refresh'

export interface GoogleEventTime {
  dateTime?: string
  date?: string
  timeZone?: string
}

export interface GoogleEvent {
  id: string
  status: string
  summary?: string
  start?: GoogleEventTime
  end?: GoogleEventTime
  etag: string
  updated: string
  [field: string]: unknown
}

export interface FakeGoogle {
  /** The origin to hand the app as `MEMRY_TEST_GOOGLE_ORIGIN`. */
  origin: string
  /** An event created on Google's side, as the Electron spec's `events.insert` did. */
  addEvent(fields: { summary: string; start: GoogleEventTime; end: GoogleEventTime }): string
  /** The primary calendar's events, as Google holds them. */
  events(): GoogleEvent[]
  /** `METHOD path` of every request, in order. */
  requests(): string[]
  close(): Promise<void>
}

const PRIMARY = {
  id: FAKE_GOOGLE_EMAIL,
  summary: 'Fake primary',
  timeZone: 'UTC',
  backgroundColor: '#4285f4',
  primary: true
}

export async function startFakeGoogle(): Promise<FakeGoogle> {
  const events = new Map<string, GoogleEvent & { version: number }>()
  const requests: string[] = []
  const accessTokens = new Set<string>()
  let version = 0
  let issued = 0

  const issue = (): string => {
    issued += 1
    const token = `fake-google-access-${issued}`
    accessTokens.add(token)
    return token
  }

  const store = (body: Record<string, unknown>, id: string): GoogleEvent => {
    version += 1
    // Google keeps event times at whole seconds: it drops the milliseconds it is sent.
    for (const key of ['start', 'end']) {
      const time = body[key] as GoogleEventTime | undefined
      if (time?.dateTime) {
        body = { ...body, [key]: { ...time, dateTime: wholeSeconds(time.dateTime) } }
      }
    }
    const event = {
      status: 'confirmed',
      ...body,
      id,
      etag: `"${version}"`,
      updated: new Date().toISOString(),
      version
    } as GoogleEvent & { version: number }
    events.set(id, event)
    return withoutVersion(event)
  }

  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://google.invalid')
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push(`${request.method} ${url.pathname}`)
      const json = (status: number, value: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(value))
      }

      // The consent page: the user grants at once and Google sends the browser back.
      if (request.method === 'GET' && url.pathname === '/o/oauth2/v2/auth') {
        const back = new URL(url.searchParams.get('redirect_uri') ?? '')
        back.searchParams.set('code', 'fake-google-code')
        back.searchParams.set('state', url.searchParams.get('state') ?? '')
        response.writeHead(302, { location: back.toString() }).end()
        return
      }
      if (request.method === 'POST' && url.pathname === '/token') {
        const form = new URLSearchParams(body)
        const grant = form.get('grant_type')
        if (grant === 'authorization_code' && form.get('code') === 'fake-google-code') {
          json(200, {
            access_token: issue(),
            refresh_token: REFRESH_TOKEN,
            expires_in: 3599,
            scope: GRANTED,
            token_type: 'Bearer'
          })
        } else if (grant === 'refresh_token' && form.get('refresh_token') === REFRESH_TOKEN) {
          json(200, { access_token: issue(), expires_in: 3599, token_type: 'Bearer' })
        } else {
          json(400, { error: 'invalid_grant' })
        }
        return
      }
      if (request.method === 'POST' && url.pathname === '/revoke') {
        json(200, {})
        return
      }

      const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]
      if (!bearer || !accessTokens.has(bearer)) {
        json(401, {
          error: { code: 401, status: 'UNAUTHENTICATED', message: 'Invalid Credentials' }
        })
        return
      }
      if (request.method === 'GET' && url.pathname === '/oauth2/v2/userinfo') {
        json(200, { email: FAKE_GOOGLE_EMAIL, verified_email: true, name: 'Calendar E2E' })
        return
      }
      if (
        request.method === 'GET' &&
        url.pathname === '/calendar/v3/users/me/calendarList/primary'
      ) {
        json(200, PRIMARY)
        return
      }
      if (request.method === 'GET' && url.pathname === '/calendar/v3/users/me/calendarList') {
        json(200, { items: [PRIMARY] })
        return
      }

      const match = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname)
      if (!match || decodeURIComponent(match[1]) !== PRIMARY.id) {
        json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'Not Found' } })
        return
      }
      const eventId = match[2] === undefined ? undefined : decodeURIComponent(match[2])
      const existing = eventId === undefined ? undefined : events.get(eventId)

      if (request.method === 'GET' && eventId === undefined) {
        // A sync token is the version it was handed at; the next page lists what changed since.
        const since = Number(url.searchParams.get('syncToken') ?? '0')
        const items = [...events.values()].filter((event) => event.version > since)
        json(200, { items: items.map(withoutVersion), nextSyncToken: String(version) })
        return
      }
      if (request.method === 'POST' && eventId === undefined) {
        const input = JSON.parse(body) as Record<string, unknown>
        const id = typeof input.id === 'string' ? input.id : `fake${version + 1}`
        if (events.has(id)) {
          json(409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'duplicate' } })
          return
        }
        json(200, store(input, id))
        return
      }
      if (!existing || eventId === undefined) {
        json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'Not Found' } })
        return
      }
      if (request.method === 'GET') {
        json(200, withoutVersion(existing))
        return
      }
      if (request.method === 'PATCH') {
        const ifMatch = request.headers['if-match']
        if (ifMatch && ifMatch !== existing.etag) {
          json(412, {
            error: { code: 412, status: 'FAILED_PRECONDITION', message: 'Precondition' }
          })
          return
        }
        json(200, store({ ...withoutVersion(existing), ...JSON.parse(body) }, eventId))
        return
      }
      if (request.method === 'DELETE') {
        store({ ...withoutVersion(existing), status: 'cancelled' }, eventId)
        response.writeHead(204).end()
        return
      }
      json(405, { error: { code: 405, message: 'unsupported' } })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  return {
    origin: `http://127.0.0.1:${port}`,
    addEvent(fields) {
      return store({ ...fields }, `googleside${version + 1}`).id
    },
    events: () => [...events.values()].map(withoutVersion),
    requests: () => [...requests],
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

function wholeSeconds(dateTime: string): string {
  return dateTime.replace(/\.\d+(?=Z$|[+-]\d\d:\d\d$)/, '')
}

function withoutVersion(event: GoogleEvent & { version?: number }): GoogleEvent {
  const { version: _version, ...rest } = event
  return rest
}

interface ConnectAnswer {
  success: boolean
  error?: string
}

declare global {
  interface Window {
    __memryGoogleConnect?: Promise<{ ok: boolean; value?: unknown; failure?: unknown }>
  }
}

/**
 * Connects the fake account through `calendar_connect_provider`, as the Settings button does.
 * The command waits for the browser, which the e2e build records instead of opening
 * (`e2e_os_opens`), so the call is started in the page, the consent URL is read from the record,
 * and this side plays the browser: it loads the consent page, which sends it back to the app's
 * loopback with the code.
 *
 * The connect starts a sync pass and answers before it ends. A `calendar_refresh_provider` during
 * that pass returns at once without syncing (`GoogleSync::sync_now` skips while a pass runs), so
 * this waits until the pass has stamped the primary calendar's `lastSyncedAt`.
 */
export async function connectFakeGoogle(app: App, page: Page, fake: FakeGoogle): Promise<void> {
  await page.evaluate(() => {
    window.__memryGoogleConnect = window.__TAURI__.core
      .invoke('calendar_connect_provider', { input: { provider: 'google' } })
      .then(
        (value) => ({ ok: true, value }),
        (failure: unknown) => ({ ok: false, failure })
      )
    return null
  })
  const prefix = `url ${fake.origin}/o/oauth2/v2/auth?`
  const consent = await pollUntil(
    async () => {
      const opens = await invokeTest<string[]>(app, 'e2e_os_opens')
      return opens.find((entry) => entry.startsWith(prefix))?.slice('url '.length)
    },
    { timeoutMs: 30_000 }
  )
  if (!consent) throw new Error('the app never opened the Google consent page')
  const landed = await fetch(consent)
  expect(landed.status).toBe(200)
  const outcome = await page.evaluate(() => window.__memryGoogleConnect)
  expect(outcome).toMatchObject({ ok: true, value: { success: true } })
  expect((outcome?.value as ConnectAnswer | undefined)?.error).toBeUndefined()
  const synced = await pollUntil(
    async () => {
      const { sources } = await invoke<{ sources: { id: string; lastSyncedAt: string | null }[] }>(
        page,
        'calendar_list_sources',
        { input: { provider: 'google' } }
      )
      return (
        sources.find((source) => source.id === FAKE_GOOGLE_SOURCE_ID)?.lastSyncedAt ?? undefined
      )
    },
    { timeoutMs: 30_000 }
  )
  if (!synced) throw new Error('the connect pass never synced the primary calendar')
}
