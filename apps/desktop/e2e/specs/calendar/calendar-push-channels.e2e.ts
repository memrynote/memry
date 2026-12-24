// Port of apps/desktop/tests/e2e/calendar-push-channels.e2e.ts: Google push channels end to end.
// Electron skipped it (it needed a real Google account, a staging sync server reachable by
// Google and test hooks that seeded tokens and probed the channel manager). Here a local fake
// Google (`harness/google-calendar.ts`, `MEMRY_TEST_GOOGLE_ORIGIN`) answers `events.watch` and
// `channels.stop` and delivers the webhook, and the local test sync server (with its
// `WEBHOOK_HMAC_KEY`) keeps the channel rows and broadcasts the hint. The probe is what Google and
// the server hold: the fake's open channels and the server's `google_calendar_channels` rows,
// instead of Electron's `getGooglePushChannelProbe`. The app runs its real paths: sign-in,
// `calendar_connect_provider`, `calendar_refresh_provider`, the Settings Disconnect button and the
// realtime socket.
//
// The app names an `https` webhook (`MEMRY_CALENDAR_WEBHOOK_URL`; push is off without one) and the
// fake delivers to the local server on its path. `MEMRY_TEST_GOOGLE_CHANNEL_TTL_SECONDS` at the
// rotation margin makes every channel check renew the channel, so a second pass shows a renewal.
import { expect, test as base } from '../../fixtures/sync-proxy-fixtures'
import { openSettingsView } from '../../harness/app-helpers'
import { signInDevice } from '../../fixtures/sync-auth-fixtures'
import type { Page } from '../../harness/pw-compat/page'
import {
  FAKE_GOOGLE_SOURCE_ID,
  type FakeGoogle,
  type WatchChannel,
  connectFakeGoogle,
  startFakeGoogle
} from '../../harness/google-calendar'
import { type SharedSyncBootstrap, startSharedSyncBootstrap } from '../../harness/sync-backend'
import { type SyncProxy, startSyncProxy } from '../../harness/sync-proxy'
import type { TauriApp } from '../../harness/tauri-lifecycle'
import { invoke } from '../../harness/vault-commands'

const WEBHOOK = 'https://memry-sync.invalid/webhooks/google-calendar'
const SYNC_TIMEOUT = 30_000

interface ServerChannel {
  channel_id: string
  device_id: string
  source_id: string
  resource_id: string | null
}

interface RangeItem {
  title: string
  sourceType: string
  source: { provider: string | null }
}

const fake: FakeGoogle = await startFakeGoogle()

// `page` is the sync fixtures' (vault open, app ready): the harness overrides a fixture only once.
const test = base.extend<{ syncBootstrap: SharedSyncBootstrap; syncProxy: SyncProxy }>({
  // The calendar webhook route HMACs channel tokens with this key; the shared bootstrap has none.
  syncBootstrap: async ({}, use) => {
    base.skip(
      process.platform === 'win32' && process.arch === 'arm64',
      'workerd has no win32-arm64 build'
    )
    const bootstrap = await startSharedSyncBootstrap({
      bindings: { WEBHOOK_HMAC_KEY: 'e2e-calendar-webhook-hmac-key' }
    })
    try {
      await use(bootstrap)
    } finally {
      await bootstrap.server.stop()
    }
  },
  // The hint travels over the realtime socket, which the proxy forwards only on request.
  syncProxy: async ({ syncBootstrap }, use) => {
    const proxy = await startSyncProxy(syncBootstrap.serverUrl, { forwardWebSocket: true })
    try {
      await use(proxy)
    } finally {
      await proxy.close()
    }
  }
})

test.use({
  extraEnv: {
    MEMRY_TEST_GOOGLE_ORIGIN: fake.origin,
    MEMRY_CALENDAR_WEBHOOK_URL: WEBHOOK,
    MEMRY_TEST_GOOGLE_CHANNEL_TTL_SECONDS: '3600'
  }
})

test.afterAll(async () => {
  await fake.close()
})

/** The channel rows the sync server holds for this account. */
async function serverChannels(bootstrap: SharedSyncBootstrap): Promise<ServerChannel[]> {
  const db = await bootstrap.server.getD1()
  const rows = await db
    .prepare(
      `SELECT channel_id, device_id, source_id, resource_id FROM google_calendar_channels
       ORDER BY created_at`
    )
    .all<ServerChannel>()
  return rows.results
}

/** What Google and the server hold for the primary calendar, side by side. */
async function probe(bootstrap: SharedSyncBootstrap): Promise<{
  google: WatchChannel[]
  server: ServerChannel[]
}> {
  return {
    google: fake.channels().filter((channel) => channel.address === WEBHOOK),
    server: await serverChannels(bootstrap)
  }
}

/** One live channel, watched at Google and registered with its resource on the server. */
async function oneLiveChannel(bootstrap: SharedSyncBootstrap): Promise<WatchChannel> {
  let live: WatchChannel | undefined
  await expect
    .poll(
      async () => {
        const { google, server } = await probe(bootstrap)
        live = google.length === 1 ? google[0] : undefined
        return {
          google: google.length,
          server: server.map((row) => ({
            channel: row.channel_id === live?.id,
            source: row.source_id,
            resource: row.resource_id === live?.resourceId
          }))
        }
      },
      { timeout: SYNC_TIMEOUT, intervals: [250, 500, 1_000] }
    )
    .toEqual({
      google: 1,
      server: [{ channel: true, source: FAKE_GOOGLE_SOURCE_ID, resource: true }]
    })
  return live!
}

/**
 * Signs the device in and waits until its realtime socket is open through the proxy: the hint
 * reaches only an open socket, and the server keys channel rows by the signed-in device.
 */
async function signIn(
  app: TauriApp,
  page: Page,
  bootstrap: SharedSyncBootstrap,
  proxy: SyncProxy
): Promise<string> {
  await signInDevice(app, page, bootstrap.deviceA)
  const { deviceId } = await invoke<{ deviceId: string | null }>(page, 'account_get_info')
  if (!deviceId) throw new Error('the signed-in device has no id')
  await expect
    .poll(() => proxy.openSockets(deviceId) > 0, {
      timeout: SYNC_TIMEOUT,
      intervals: [250, 1_000]
    })
    .toBe(true)
  return deviceId
}

test.describe('Google calendar push channels', () => {
  test('watches the calendar after connecting, renews the channel, and stops it on disconnect', async ({
    app,
    page,
    syncBootstrap,
    syncProxy
  }) => {
    // #given the device is signed in to Memry and no channel exists anywhere
    const deviceId = await signIn(app, page, syncBootstrap, syncProxy)
    expect(await probe(syncBootstrap)).toEqual({ google: [], server: [] })

    // #when Google Calendar is connected
    await connectFakeGoogle(app, page, fake)

    // #then the calendar has a channel at Google, registered for this device on the server
    const first = await oneLiveChannel(syncBootstrap)
    expect(first.token).toMatch(/^[0-9a-f]{64}$/)
    expect((await serverChannels(syncBootstrap))[0].device_id).toBe(deviceId)

    // #when the next pass runs past the channel's rotation time
    const refreshed = await invoke<{ success: boolean }>(page, 'calendar_refresh_provider', {
      input: { provider: 'google' }
    })
    expect(refreshed).toMatchObject({ success: true })

    // #then the old channel is stopped at Google and a new one replaces it on both sides
    await expect
      .poll(
        async () => {
          const { google } = await probe(syncBootstrap)
          return {
            oldStopped: fake.stoppedChannels().some((channel) => channel.id === first.id),
            renewed: google.length === 1 && google[0].id !== first.id
          }
        },
        { timeout: SYNC_TIMEOUT, intervals: [250, 500, 1_000] }
      )
      .toEqual({ oldStopped: true, renewed: true })
    const renewed = await oneLiveChannel(syncBootstrap)
    expect(renewed.id).not.toBe(first.id)

    // #when the user disconnects Google Calendar in Settings
    await openSettingsView(page, 'calendar')
    // The first Settings visit after a connect asks where new events go; the user skips it.
    const onboarding = page.getByTestId('google-calendar-onboarding-dialog')
    await onboarding.getByRole('button', { name: 'Skip', exact: true }).click()
    await expect(onboarding).toBeHidden()
    await page.locator('[data-testid^="calendar-account-disconnect-"]').first().click()

    // #then every channel is stopped at Google and deleted on the server
    await expect
      .poll(
        async () => {
          const { google, server } = await probe(syncBootstrap)
          return { google: google.length, server: server.length }
        },
        { timeout: SYNC_TIMEOUT, intervals: [250, 500, 1_000] }
      )
      .toEqual({ google: 0, server: 0 })
    const stopped = new Set(fake.stoppedChannels().map((channel) => channel.id))
    expect({ first: stopped.has(first.id), renewed: stopped.has(renewed.id) }).toEqual({
      first: true,
      renewed: true
    })
  })

  test('a Google webhook reaches the device as a hint, and the hint pulls the change', async ({
    app,
    page,
    syncBootstrap,
    syncProxy
  }) => {
    const summary = `Push-Channel E2E ${Date.now()}`
    const startMs = Math.floor(Date.now() / 1000) * 1000 + 3_600_000
    const endMs = startMs + 3_600_000
    const inRange = async (): Promise<RangeItem | undefined> => {
      const range = await invoke<{ items: RangeItem[] }>(page, 'calendar_get_range', {
        input: {
          startAt: new Date(startMs - 86_400_000).toISOString(),
          endAt: new Date(endMs + 86_400_000).toISOString(),
          includeExternal: true
        }
      })
      return range.items.find((item) => item.title === summary)
    }

    // #given the device is signed in, connected, and the calendar has a live channel
    const deviceId = await signIn(app, page, syncBootstrap, syncProxy)
    await connectFakeGoogle(app, page, fake)
    await oneLiveChannel(syncBootstrap)

    // #when an event is created on Google, outside Memry
    fake.addEvent({
      summary,
      start: { dateTime: new Date(startMs).toISOString(), timeZone: 'UTC' },
      end: { dateTime: new Date(endMs).toISOString(), timeZone: 'UTC' }
    })
    expect(await inRange()).toBeUndefined()
    const hintsBefore = syncProxy.socketFrames.filter(
      (frame) => frame.deviceId === deviceId && frame.type === 'calendar_changes_available'
    ).length

    // #when Google calls the webhook
    expect(await fake.notify(syncBootstrap.serverUrl)).toEqual([200])

    // #then the server sends this device the hint over its socket
    await expect
      .poll(
        () =>
          syncProxy.socketFrames.filter(
            (frame) => frame.deviceId === deviceId && frame.type === 'calendar_changes_available'
          ).length - hintsBefore,
        { timeout: 15_000, intervals: [100, 250, 500] }
      )
      .toBe(1)

    // #then the hint's pass pulls the event, with no pull asked for (the next timed pass is
    // minutes away: `google_sync::TICK`, and a focus pass waits two minutes after the last one)
    await expect
      .poll(inRange, { timeout: 15_000, intervals: [250, 500, 1_000] })
      .toMatchObject({ sourceType: 'external_event', source: { provider: 'google' } })
  })
})
