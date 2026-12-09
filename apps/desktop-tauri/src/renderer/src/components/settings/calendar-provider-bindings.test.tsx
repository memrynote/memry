/**
 * Settings → Calendar and the event form's target picker read the provider list, statuses and
 * calendars, and set the default target, through the generated bindings: the window bridge
 * (the Electron shim) throws on any call here.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, screen, waitFor, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { renderWithProviders, userEvent } from '@tests/utils/render'
import { useOtherWritableCalendars } from '@/hooks/use-writable-calendars'
import { CalendarProviderSections } from './calendar-provider-sections'

const commands = vi.hoisted(() => ({
  calendarListProviders: vi.fn(),
  calendarGetProviderStatus: vi.fn(),
  calendarListSources: vi.fn(),
  calendarListProviderCalendars: vi.fn(),
  calendarSetDefaultProviderCalendar: vi.fn()
}))

vi.mock('../../../../generated/bindings', () => ({
  commands,
  events: { calendarChangedEvent: { listen: async () => () => {} } }
}))

vi.mock('@/components/settings/google-calendar-connection', () => ({
  GoogleCalendarConnection: () => <div data-testid="google-section-body">google</div>
}))

vi.mock('@/components/settings/ics-calendar-subscriptions', () => ({
  IcsCalendarSubscriptions: () => <div data-testid="ics-section-body">ics</div>
}))

/** `calendar_list_providers` on Linux, as the Rust table answers it. */
const PROVIDERS = [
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

function status(provider: string): unknown {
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
    commands.calendarListProviders.mockResolvedValue({ providers: PROVIDERS })
    commands.calendarGetProviderStatus.mockImplementation(
      async ({ provider }: { provider: string }) => status(provider)
    )
    commands.calendarListSources.mockResolvedValue({ sources: [] })
    commands.calendarListProviderCalendars.mockImplementation(
      async ({ provider }: { provider: string }) => ({
        provider,
        calendars: provider === 'caldav' ? [WORK] : [],
        primary: null,
        currentDefaultId: null
      })
    )
    commands.calendarSetDefaultProviderCalendar.mockResolvedValue({ success: true })
    const shim = new Proxy(
      {},
      {
        get: (_, method) => () => {
          throw new Error(`window.api.calendar.${String(method)} is the shim`)
        }
      }
    )
    // `window.api.calendar` is gone from the type; the shim stands in for an old build's.
    window.api = Object.assign(
      {
        ...window.api,
        settings: {
          ...window.api.settings,
          getCalendarProviderSettings: vi.fn(async () => ({
            agentReadEventsConsent: null,
            pushEventsToProvider: true
          })),
          setCalendarProviderSettings: vi.fn(async () => ({ success: true }))
        }
      },
      { calendar: shim }
    )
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
