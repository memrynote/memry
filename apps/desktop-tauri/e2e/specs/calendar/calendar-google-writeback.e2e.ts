// Port of apps/desktop/tests/e2e/calendar-google-writeback.e2e.ts: the push direction (Memry
// to Google). Electron ran it against a real Google account behind `GOOGLE_CALENDAR_E2E=1`, with
// test hooks that inserted the `calendar_events` row, called `pushSourceToGoogleCalendar` and
// read the event back from Google. Here a local fake Google (`harness/google-calendar.ts`,
// `MEMRY_TEST_GOOGLE_ORIGIN`) stands in for the account and the case drives the real entry
// points: `calendar_connect_provider`, `calendar_create_event` with `targetCalendarId` on the
// primary calendar (as the Electron hook set it, so no managed calendar is created), then
// `calendar_refresh_provider`, whose push drain sends it; the fake holds what Google received.
import { appReady } from '../../harness/app-ready'
import {
  FAKE_GOOGLE_EMAIL,
  type FakeGoogle,
  connectFakeGoogle,
  startFakeGoogle
} from '../../harness/google-calendar'
import { vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expect, test as base } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface RangeItem {
  sourceId: string
  binding: { provider: string; remoteCalendarId: string; remoteEventId: string } | null
}

const fake: FakeGoogle = await startFakeGoogle()

const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await vaultOpen(page)
    await appReady(page)
    await use(page)
  }
})

test.use({ extraEnv: { MEMRY_TEST_GOOGLE_ORIGIN: fake.origin } })

test.afterAll(async () => {
  await fake.close()
})

/** Google keeps event times at whole seconds (Electron spec). */
const secondsFloor = (ms: number): number => Math.floor(ms / 1000) * 1000

test.describe('Google Calendar write-back (Memry to Google push)', () => {
  test('pushes a locally created calendar event to Google', async ({ app, page }) => {
    const title = `Write-back E2E ${Date.now()}`
    const startMs = Date.now() + 3_600_000
    const endMs = startMs + 3_600_000

    // #given the account is connected (the primary calendar becomes a selected source)
    await connectFakeGoogle(app, page, fake)

    // #when a Memry event is created locally on the primary calendar
    const created = await invoke<{ success: boolean; event: { id: string } | null }>(
      page,
      'calendar_create_event',
      {
        input: {
          title,
          startAt: new Date(startMs).toISOString(),
          endAt: new Date(endMs).toISOString(),
          targetCalendarId: FAKE_GOOGLE_EMAIL
        }
      }
    )
    expect(created.success).toBe(true)
    const eventId = created.event!.id

    // #when the push runs (the refresh drains the push queue before its pull)
    const refreshed = await invoke<{ success: boolean }>(page, 'calendar_refresh_provider', {
      input: { provider: 'google' }
    })
    expect(refreshed).toMatchObject({ success: true })

    // #then Google holds the event with the fields written
    const pushed = fake.events().find((event) => event.summary === title)
    expect(pushed).toBeDefined()
    expect(pushed!.status).toBe('confirmed')
    expect(new Date(pushed!.start?.dateTime ?? '').getTime()).toBe(secondsFloor(startMs))
    expect(new Date(pushed!.end?.dateTime ?? '').getTime()).toBe(secondsFloor(endMs))

    // #then the local event is bound to that Google event
    const range = await invoke<{ items: RangeItem[] }>(page, 'calendar_get_range', {
      input: {
        startAt: new Date(startMs - 86_400_000).toISOString(),
        endAt: new Date(endMs + 86_400_000).toISOString()
      }
    })
    expect(range.items.find((item) => item.sourceId === eventId)?.binding).toMatchObject({
      provider: 'google',
      remoteCalendarId: FAKE_GOOGLE_EMAIL,
      remoteEventId: pushed!.id
    })
  })
})
