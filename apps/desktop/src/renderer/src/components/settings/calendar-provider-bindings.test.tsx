import {
  commands,
  type ProviderDescriptor,
  type ProviderStatus
} from '../../../../generated/bindings'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, screen, waitFor, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { renderWithProviders, userEvent } from '@tests/utils/render'
import { useOtherWritableCalendars } from '@/hooks/use-writable-calendars'
import { CalendarProviderSections } from './calendar-provider-sections'

vi.mock('../../../../generated/bindings', async () => {
  const shared = await import('@tests/utils/binding-mocks')
  return {
    ...shared,
    commands: {
      ...shared.commands,
      calendarListProviders: vi.fn(),
      calendarGetProviderStatus: vi.fn(),
      calendarListSources: vi.fn(),
      calendarListProviderCalendars: vi.fn(),
      calendarSetDefaultProviderCalendar: vi.fn(),
      settingsGetCalendarProvider: vi.fn(),
      settingsSetCalendarProvider: vi.fn()
    }
  }
})

vi.mock('@/components/settings/google-calendar-connection', () => ({
  GoogleCalendarConnection: () => <div data-testid="google-section-body">google</div>
}))

vi.mock('@/components/settings/ics-calendar-subscriptions', () => ({
  IcsCalendarSubscriptions: () => <div data-testid="ics-section-body">ics</div>
}))

/** `calendar_list_providers` on Linux, as the Rust table answers it. */
const PROVIDERS: ProviderDescriptor[] = [
  {
    id: 'google',
    capabilities: {
      supportsWrite: true,
      supportsCreateCalendar: true,
      supportsPush: true,
      supportsMultiAccount: true,
      requiresMemryAccount: false,
      mirrorScope: 'synced',
      sourceScope: 'synced',
      incrementalMode: 'sync-token',
      authFlow: 'oauth2'
    }
  },
  {
    id: 'ics',
    capabilities: {
      supportsWrite: false,
      supportsCreateCalendar: false,
      supportsPush: false,
      supportsMultiAccount: false,
      requiresMemryAccount: false,
      mirrorScope: 'device',
      sourceScope: 'synced',
      incrementalMode: 'conditional-get',
      authFlow: 'url'
    }
  },
  {
    id: 'caldav',
    capabilities: {
      supportsWrite: true,
      supportsCreateCalendar: false,
      supportsPush: false,
      supportsMultiAccount: true,
      requiresMemryAccount: false,
      mirrorScope: 'synced',
      sourceScope: 'synced',
      incrementalMode: 'sync-collection',
      authFlow: 'basic',
      pollIntervalMs: 900000
    }
  }
]

const WORK = {
  id: 'https://dav.example/work/',
  title: 'Work',
  timezone: 'Europe/Istanbul',
  color: '#112233',
  isPrimary: false
}

function status(provider: string): ProviderStatus {
  const connected = provider === 'caldav'
  return {
    provider,
    connected,
    hasLocalAuth: connected,
    account: connected ? { id: 'caldav-account', title: 'alice' } : null,
    accounts: connected
      ? [
          {
            accountId: 'alice',
            email: 'alice',
            status: 'connected',
            lastSyncedAt: null,
            lastError: null,
            serverUrl: 'https://dav.example/',
            username: 'alice',
            preset: null
          }
        ]
      : [],
    calendars: { total: 1, selected: 1, memryManaged: 0 },
    lastSyncedAt: null
  }
}

let i18nEn: I18nInstance

describe('calendar providers over the generated bindings', () => {
  beforeAll(async () => {
    i18nEn = await createRendererI18n({ locale: 'en' })
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(commands.calendarListProviders).mockResolvedValue({ providers: PROVIDERS })
    vi.mocked(commands.calendarGetProviderStatus).mockImplementation(
      async ({ provider }: { provider: string }) => status(provider)
    )
    vi.mocked(commands.calendarListSources).mockResolvedValue({ sources: [] })
    vi.mocked(commands.calendarListProviderCalendars).mockImplementation(
      async ({ provider }: { provider: string }) => ({
        provider,
        calendars: provider === 'caldav' ? [WORK] : [],
        primary: null,
        currentDefaultId: null
      })
    )
    vi.mocked(commands.calendarSetDefaultProviderCalendar).mockResolvedValue({ success: true })
    vi.mocked(commands.settingsGetCalendarProvider).mockResolvedValue({
      agentReadEventsConsent: null,
      pushEventsToProvider: true
    })
    vi.mocked(commands.settingsSetCalendarProvider).mockResolvedValue(null)
  })

  it('Settings → Calendar lists the providers and sets a CalDAV calendar as the default', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <I18nextProvider i18n={i18nEn}>
        <CalendarProviderSections />
      </I18nextProvider>
    )
    const section = await screen.findByTestId('calendar-provider-section-caldav')
    expect(
      screen.getAllByTestId(/^calendar-provider-section-/).map((el) => el.dataset.testid)
    ).toEqual([
      'calendar-provider-section-google',
      'calendar-provider-section-ics',
      'calendar-provider-section-caldav'
    ])
    await waitFor(() =>
      expect(commands.calendarGetProviderStatus).toHaveBeenCalledWith({ provider: 'caldav' })
    )
    await user.click(within(section).getAllByRole('button')[0])

    const select = await within(section).findByTestId('calendar-provider-default-target-caldav')
    await user.selectOptions(select, WORK.id)
    expect(commands.calendarListProviderCalendars).toHaveBeenCalledWith({ provider: 'caldav' })
    expect(commands.calendarSetDefaultProviderCalendar).toHaveBeenCalledWith({
      provider: 'caldav',
      calendarId: WORK.id
    })
  })

  it('the event target picker offers the writable calendars of every provider but Google', async () => {
    const { result } = renderHook(() => useOtherWritableCalendars())
    await waitFor(() =>
      expect(result.current.groups).toEqual([
        { provider: 'caldav', calendars: [WORK], currentDefaultId: null }
      ])
    )
    expect(commands.calendarListProviderCalendars).toHaveBeenCalledTimes(1)
  })
})
