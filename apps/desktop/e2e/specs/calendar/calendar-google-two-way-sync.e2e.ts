// Port of apps/desktop/tests/e2e/calendar-google-two-way-sync.e2e.ts: the import direction
// (Google to Memry). Electron ran it against a real Google account behind
// `GOOGLE_CALENDAR_E2E=1` and test hooks that seeded the refresh token, replayed the connect's
// side effects and called Google directly. Here a local fake Google (`harness/google-calendar.ts`,
// `MEMRY_TEST_GOOGLE_ORIGIN`) stands in for the account, so the case always runs and drives the
// real entry points: `calendar_connect_provider` through the OAuth loopback,
// `calendar_retry_source_sync` on the primary calendar for the pull (Electron's
// `syncGoogleCalendarSourceForE2E`, one source) and
// `calendar_get_range` for what the vault holds.
import { appReady } from '../../harness/app-ready'
import {
  FAKE_GOOGLE_SOURCE_ID,
  type FakeGoogle,
  connectFakeGoogle,
  startFakeGoogle
} from '../../harness/google-calendar'
import { vaultOpen } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import { expect, test as base } from '../../harness/test'
import { invoke } from '../../harness/vault-commands'

interface RangeItem {
  sourceType: string
  title: string
  startAt: string
  endAt: string | null
  source: { provider: string | null }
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

test.describe('Google Calendar two-way sync (direct-pull verification)', () => {
  test('imports a Google-side event into the calendar through a Google pull', async ({
    app,
    page
  }) => {
    const summary = `Two-way-sync E2E ${Date.now()}`
    const startMs = Math.floor(Date.now() / 1000) * 1000 + 3_600_000
    const endMs = startMs + 3_600_000

    // #given the account is connected (the primary calendar becomes a selected source)
    await connectFakeGoogle(app, page, fake)

    // #when an event is created directly on Google
    const remoteId = fake.addEvent({
      summary,
      start: { dateTime: new Date(startMs).toISOString(), timeZone: 'UTC' },
      end: { dateTime: new Date(endMs).toISOString(), timeZone: 'UTC' }
    })
    expect(remoteId).toBeTruthy()

    // #when the desktop pulls the calendar from Google
    const pulled = await invoke<{ success: boolean; error?: string | null }>(
      page,
      'calendar_retry_source_sync',
      { input: { sourceId: FAKE_GOOGLE_SOURCE_ID } }
    )
    expect(pulled).toMatchObject({ success: true })

    // #then the event is in the vault's calendar with its title and times
    const range = await invoke<{ items: RangeItem[] }>(page, 'calendar_get_range', {
      input: {
        startAt: new Date(startMs - 86_400_000).toISOString(),
        endAt: new Date(endMs + 86_400_000).toISOString(),
        includeExternal: true
      }
    })
    const imported = range.items.find((item) => item.title === summary)
    expect(imported).toMatchObject({ sourceType: 'external_event', source: { provider: 'google' } })
    expect(new Date(imported!.startAt).getTime()).toBe(startMs)
    expect(new Date(imported!.endAt ?? '').getTime()).toBe(endMs)
  })
})
