import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import type {
  CalendarProviderCapabilities,
  CalendarProviderDescriptor,
  CalendarProviderStatus,
  CalendarSourceRecord
} from '@memry/contracts/calendar-api'
import { renderWithProviders, userEvent } from '@tests/utils/render'
import { CalendarProviderSections } from './calendar-provider-sections'

const mocks = vi.hoisted(() => ({
  listProviders: vi.fn(),
  getProviderStatus: vi.fn(),
  listSources: vi.fn(),
  connectProvider: vi.fn(),
  checkProviderWriterCompat: vi.fn(),
  disconnectProvider: vi.fn(),
  refreshProvider: vi.fn(),
  updateSourceSelection: vi.fn(),
  retrySourceSync: vi.fn(),
  listProviderCalendars: vi.fn(),
  setDefaultProviderCalendar: vi.fn(),
  openOsCalendarSettings: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

vi.mock('@/services/calendar-service', () => ({
  onCalendarChanged: vi.fn(() => () => {}),
  calendarService: mocks
}))

vi.mock('@/components/settings/google-calendar-connection', () => ({
  GoogleCalendarConnection: () => <div data-testid="google-section-body">google</div>
}))

vi.mock('@/components/settings/ics-calendar-subscriptions', () => ({
  IcsCalendarSubscriptions: () => <div data-testid="ics-section-body">ics</div>
}))

const BASE: CalendarProviderCapabilities = {
  supportsWrite: false,
  supportsCreateCalendar: false,
  supportsPush: false,
  supportsMultiAccount: true,
  requiresMemryAccount: false,
  mirrorScope: 'synced',
  sourceScope: 'synced',
  incrementalMode: 'sync-collection',
  authFlow: 'basic',
  pollIntervalMs: 15 * 60 * 1000
}

const PROVIDERS: CalendarProviderDescriptor[] = [
  {
    id: 'google',
    capabilities: { ...BASE, supportsWrite: true, supportsPush: true, authFlow: 'oauth2' }
  },
  { id: 'ics', capabilities: { ...BASE, supportsMultiAccount: false, authFlow: 'url' } },
  { id: 'read-only-dav', capabilities: BASE },
  {
    id: 'writable-single',
    capabilities: { ...BASE, supportsWrite: true, supportsMultiAccount: false }
  }
]

function status(provider: string, connected: boolean): CalendarProviderStatus {
  return {
    provider,
    connected,
    hasLocalAuth: connected,
    account: connected ? { id: `${provider}-account`, title: 'me@example.com' } : null,
    accounts: connected
      ? [
          {
            accountId: `${provider}-account`,
            email: 'me@example.com',
            status: 'connected',
            lastSyncedAt: null,
            lastError: null
          }
        ]
      : [],
    calendars: { total: 0, selected: 0, memryManaged: 0 },
    lastSyncedAt: null
  }
}

let i18nEn: I18nInstance

function renderSections(): void {
  renderWithProviders(
    <I18nextProvider i18n={i18nEn}>
      <CalendarProviderSections />
    </I18nextProvider>
  )
}

/** Provider rows start collapsed unless connected Google or an account needs attention. */
async function expandProvider(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name }))
}

describe('provider-aware Settings → Calendar shell (#1395)', () => {
  beforeAll(async () => {
    i18nEn = await createRendererI18n({ locale: 'en' })
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listProviders.mockResolvedValue({ providers: PROVIDERS })
    mocks.getProviderStatus.mockImplementation(async ({ provider }: { provider: string }) =>
      status(provider, true)
    )
    mocks.listSources.mockResolvedValue({ sources: [] })
    mocks.listProviderCalendars.mockResolvedValue({
      provider: 'writable-single',
      calendars: [],
      primary: null,
      currentDefaultId: null
    })
    mocks.setDefaultProviderCalendar.mockResolvedValue({ success: true })
    window.api = {
      ...window.api,
      settings: {
        ...window.api.settings,
        getCalendarProviderSettings: vi.fn(async () => ({
          agentReadEventsConsent: null,
          pushEventsToProvider: true
        })),
        setCalendarProviderSettings: vi.fn(async () => ({ success: true }))
      }
    }
  })

  it('renders one section per provider main offers, Google and ICS with their own components', async () => {
    renderSections()

    expect(await screen.findByTestId('calendar-provider-section-read-only-dav')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('calendar-provider-section-google')).getByTestId(
        'google-section-body'
      )
    ).toBeInTheDocument()
    expect(
      within(screen.getByTestId('calendar-provider-section-ics')).getByTestId('ics-section-body')
    ).toBeInTheDocument()
    // A provider main left out (another platform's) does not exist here.
    expect(screen.queryByTestId('calendar-provider-section-apple-eventkit')).toBeNull()
  })

  it('a read-only provider shows the badge and its poll interval, and no push switch', async () => {
    const user = userEvent.setup()
    renderSections()

    const panel = await screen.findByTestId('calendar-provider-panel-read-only-dav')
    expect(
      await within(panel).findByTestId('calendar-provider-read-only-read-only-dav')
    ).toBeInTheDocument()
    await expandProvider(user, 'read-only-dav')
    expect(within(panel).getByTestId('calendar-provider-poll-read-only-dav')).toHaveTextContent(
      'every 15 minutes'
    )
    expect(within(panel).queryByTestId('calendar-provider-push-read-only-dav')).toBeNull()
    // Every non-Google provider gets its own AI answer.
    expect(
      await within(panel).findByTestId('calendar-provider-agent-access-read-only-dav')
    ).toBeInTheDocument()
  })

  it('a writable provider offers the push switch and no read-only badge', async () => {
    const user = userEvent.setup()
    renderSections()
    await expandProvider(user, 'writable-single')

    const panel = await screen.findByTestId('calendar-provider-panel-writable-single')
    expect(
      await within(panel).findByTestId('calendar-provider-push-writable-single')
    ).toBeInTheDocument()
    expect(within(panel).queryByTestId('calendar-provider-read-only-writable-single')).toBeNull()
  })

  it('a writable provider can hold the default calendar; choosing one sets it (#2372)', async () => {
    mocks.listProviderCalendars.mockImplementation(async ({ provider }: { provider: string }) => ({
      provider,
      calendars:
        provider === 'writable-single'
          ? [
              {
                id: 'https://dav.example.com/work/',
                title: 'Work',
                timezone: null,
                color: null,
                isPrimary: false
              }
            ]
          : [],
      primary: null,
      currentDefaultId: null
    }))
    const user = userEvent.setup()
    renderSections()
    await expandProvider(user, 'writable-single')
    await expandProvider(user, 'read-only-dav')

    const select = await screen.findByTestId('calendar-provider-default-target-writable-single')
    expect(screen.queryByTestId('calendar-provider-default-target-read-only-dav')).toBeNull()
    await user.selectOptions(select, 'https://dav.example.com/work/')
    expect(mocks.setDefaultProviderCalendar).toHaveBeenCalledWith({
      provider: 'writable-single',
      calendarId: 'https://dav.example.com/work/'
    })
  })

  it('Retry on a calendar in error retries that source and shows a failed retry', async () => {
    const failing: CalendarSourceRecord = {
      id: 'dav:work',
      provider: 'read-only-dav',
      kind: 'calendar',
      accountId: 'read-only-dav-account',
      remoteId: 'https://dav.example.com/work/',
      title: 'Work',
      timezone: null,
      color: null,
      isPrimary: false,
      isSelected: true,
      isMemryManaged: false,
      syncCursor: null,
      syncStatus: 'error',
      lastSyncedAt: null,
      lastError: 'offline',
      metadata: null,
      archivedAt: null,
      syncedAt: null,
      createdAt: '2026-09-24T08:00:00.000Z',
      modifiedAt: '2026-09-24T08:00:00.000Z'
    }
    mocks.listSources.mockImplementation(async ({ provider }: { provider: string }) => ({
      sources: provider === 'read-only-dav' ? [failing] : []
    }))
    mocks.retrySourceSync.mockResolvedValue({
      success: false,
      source: failing,
      error: 'The server did not answer'
    })
    const user = userEvent.setup()
    renderSections()
    await expandProvider(user, 'read-only-dav')

    const panel = await screen.findByTestId('calendar-provider-panel-read-only-dav')
    await user.click(await within(panel).findByRole('button', { name: 'Retry now' }))
    expect(mocks.retrySourceSync).toHaveBeenCalledWith({ sourceId: 'dav:work' })
    expect(await within(panel).findByText('The server did not answer')).toBeInTheDocument()
  })

  it('multi-account providers list accounts with Add account; single-connection ones do not', async () => {
    const user = userEvent.setup()
    renderSections()
    await expandProvider(user, 'read-only-dav')
    await expandProvider(user, 'writable-single')

    const multi = await screen.findByTestId('calendar-provider-panel-read-only-dav')
    expect(
      await within(multi).findByTestId('calendar-provider-account-read-only-dav-account')
    ).toBeInTheDocument()
    expect(
      within(multi).getByTestId('calendar-provider-add-account-read-only-dav')
    ).toBeInTheDocument()

    const single = screen.getByTestId('calendar-provider-panel-writable-single')
    await within(single).findByRole('button', { name: 'Disconnect' })
    expect(within(single).queryByTestId('calendar-provider-add-account-writable-single')).toBeNull()
    expect(
      within(single).queryByTestId('calendar-provider-account-writable-single-account')
    ).toBeNull()
  })

  it('a basic-auth provider that is not connected shows the server, username and app password form', async () => {
    mocks.getProviderStatus.mockImplementation(async ({ provider }: { provider: string }) =>
      status(provider, false)
    )
    const user = userEvent.setup()
    renderSections()
    await expandProvider(user, 'read-only-dav')

    const form = await screen.findByTestId('calendar-basic-connect-read-only-dav')
    expect(within(form).getByLabelText('Server address')).toBeInTheDocument()
    expect(within(form).getByLabelText('Username')).toBeInTheDocument()
    expect(within(form).getByLabelText('App password')).toBeInTheDocument()
  })

  it('a writable provider lists outdated devices and connects only after an acknowledgement (#1396)', async () => {
    mocks.getProviderStatus.mockImplementation(async ({ provider }: { provider: string }) =>
      status(provider, false)
    )
    mocks.checkProviderWriterCompat.mockResolvedValue({
      required: true,
      verified: true,
      minVersion: '2026.925.0',
      outdatedDevices: [
        { id: 'old-pc', name: 'Old PC', platform: 'windows', appVersion: '2026.919.1' }
      ]
    })
    mocks.connectProvider.mockResolvedValue({
      success: true,
      status: status('writable-single', true)
    })
    const user = userEvent.setup()
    renderSections()
    await expandProvider(user, 'writable-single')

    const form = await screen.findByTestId('calendar-basic-connect-writable-single')
    await user.type(within(form).getByLabelText('Server address'), 'https://dav.example.com')
    await user.type(within(form).getByLabelText('Username'), 'me')
    await user.type(within(form).getByLabelText('App password'), 'secret')
    await user.click(within(form).getByRole('button', { name: 'Connect' }))

    const warning = await within(form).findByTestId('calendar-writer-compat-warning')
    expect(warning).toHaveTextContent('Old PC')
    expect(mocks.connectProvider).not.toHaveBeenCalled()
    expect(within(form).getByRole('button', { name: 'Connect' })).toBeDisabled()

    await user.click(within(warning).getByRole('checkbox'))
    await user.click(within(form).getByRole('button', { name: 'Connect' }))

    await waitFor(() =>
      expect(mocks.connectProvider).toHaveBeenCalledWith({
        provider: 'writable-single',
        connection: {
          kind: 'basic',
          serverUrl: 'https://dav.example.com',
          username: 'me',
          password: 'secret',
          acknowledgeOutdatedDevices: true
        }
      })
    )
  })

  it('a refused connect on a provider without its own form shows the error and stays disconnected', async () => {
    mocks.listProviders.mockResolvedValue({
      providers: [{ id: 'oauth-dav', capabilities: { ...BASE, authFlow: 'oauth2' } }]
    })
    mocks.getProviderStatus.mockImplementation(async ({ provider }: { provider: string }) =>
      status(provider, false)
    )
    mocks.connectProvider.mockRejectedValue(new Error('The sign-in was cancelled.'))
    const user = userEvent.setup()
    renderSections()
    await expandProvider(user, 'oauth-dav')
    await waitFor(() => expect(mocks.getProviderStatus).toHaveBeenCalled())
    const statusReads = mocks.getProviderStatus.mock.calls.length

    await user.click(await screen.findByRole('button', { name: 'Connect' }))

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('The sign-in was cancelled.'))
    expect(mocks.connectProvider).toHaveBeenCalledWith({ provider: 'oauth-dav' })
    expect(mocks.getProviderStatus).toHaveBeenCalledTimes(statusReads)
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument()
  })
})

describe('Settings → Calendar → Add calendar', () => {
  beforeAll(async () => {
    i18nEn ??= await createRendererI18n({ locale: 'en' })
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listProviders.mockResolvedValue({ providers: PROVIDERS })
    mocks.getProviderStatus.mockImplementation(async ({ provider }: { provider: string }) =>
      status(provider, provider !== 'writable-single')
    )
    mocks.listSources.mockResolvedValue({ sources: [] })
    mocks.listProviderCalendars.mockResolvedValue({
      provider: 'writable-single',
      calendars: [],
      primary: null,
      currentDefaultId: null
    })
    window.api = {
      ...window.api,
      settings: {
        ...window.api.settings,
        getCalendarProviderSettings: vi.fn(async () => ({ agentReadEventsConsent: null })),
        setCalendarProviderSettings: vi.fn(async () => ({ success: true }))
      }
    }
  })

  it('opens a disconnected provider on its connect form', async () => {
    const user = userEvent.setup()
    renderSections()
    await screen.findByTestId('calendar-provider-panel-writable-single')
    expect(screen.queryByTestId('calendar-basic-connect-writable-single')).toBeNull()

    await user.click(screen.getByTestId('calendar-add-calendar'))
    await user.click(await screen.findByTestId('calendar-add-calendar-writable-single'))

    expect(await screen.findByTestId('calendar-basic-connect-writable-single')).toBeInTheDocument()
  })

  it('opens a connected multi-account provider with its add-account form showing', async () => {
    const user = userEvent.setup()
    renderSections()
    const panel = await screen.findByTestId('calendar-provider-panel-read-only-dav')
    await within(panel).findByText('· me@example.com')
    expect(screen.queryByTestId('calendar-basic-connect-read-only-dav')).toBeNull()

    await user.click(screen.getByTestId('calendar-add-calendar'))
    await user.click(await screen.findByTestId('calendar-add-calendar-read-only-dav'))

    expect(await screen.findByTestId('calendar-basic-connect-read-only-dav')).toBeInTheDocument()
  })
})

describe('Settings → Calendar → This Mac (#2374)', () => {
  const MAC: CalendarProviderDescriptor = {
    id: 'apple-eventkit',
    capabilities: {
      supportsWrite: false,
      supportsCreateCalendar: false,
      supportsPush: true,
      supportsMultiAccount: false,
      requiresMemryAccount: false,
      mirrorScope: 'device',
      sourceScope: 'device',
      platforms: ['darwin'],
      incrementalMode: 'full',
      authFlow: 'os-permission'
    }
  }

  function macCalendar(
    id: string,
    title: string,
    metadata: Record<string, unknown>,
    isSelected = true
  ): CalendarSourceRecord {
    return {
      id: `apple-eventkit:${id}`,
      provider: 'apple-eventkit',
      kind: 'calendar',
      accountId: 'this-mac',
      remoteId: id,
      title,
      timezone: null,
      color: null,
      isPrimary: false,
      isSelected,
      isMemryManaged: false,
      syncCursor: null,
      syncStatus: 'ok',
      lastSyncedAt: null,
      lastError: null,
      metadata,
      archivedAt: null,
      syncedAt: null,
      createdAt: '2026-09-24T08:00:00.000Z',
      modifiedAt: '2026-09-24T08:00:00.000Z'
    }
  }

  function macStatus(
    connected: boolean,
    account: Partial<CalendarProviderStatus['accounts'][number]> = {}
  ): CalendarProviderStatus {
    const base = status('apple-eventkit', connected)
    return connected
      ? {
          ...base,
          accounts: [{ ...base.accounts[0], accountId: 'this-mac', email: 'This Mac', ...account }]
        }
      : base
  }

  beforeAll(async () => {
    i18nEn ??= await createRendererI18n({ locale: 'en' })
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listProviders.mockResolvedValue({ providers: [MAC] })
    mocks.getProviderStatus.mockResolvedValue(macStatus(false))
    mocks.listSources.mockResolvedValue({ sources: [] })
    mocks.openOsCalendarSettings.mockResolvedValue({ success: true })
    window.api = {
      ...window.api,
      settings: {
        ...window.api.settings,
        getCalendarProviderSettings: vi.fn(async () => ({ agentReadEventsConsent: null })),
        setCalendarProviderSettings: vi.fn(async () => ({ success: true }))
      }
    }
  })

  it('has no entry when main does not list it (Windows, Linux)', async () => {
    mocks.listProviders.mockResolvedValue({ providers: PROVIDERS })
    renderSections()

    await screen.findByTestId('calendar-provider-section-read-only-dav')
    expect(screen.queryByTestId('calendar-provider-section-apple-eventkit')).toBeNull()
    expect(screen.queryByText('This Mac')).toBeNull()
  })

  it('explains what it reads and asks for access only when the user presses the button', async () => {
    mocks.connectProvider.mockResolvedValue({ success: true, status: macStatus(true) })
    const user = userEvent.setup()
    renderSections()

    const section = await screen.findByTestId('calendar-provider-section-apple-eventkit')
    expect(within(section).getByText('This Mac')).toBeInTheDocument()
    await expandProvider(user, 'This Mac')
    expect(within(section).getByText(/never leave this Mac/)).toBeInTheDocument()
    expect(mocks.connectProvider).not.toHaveBeenCalled()

    await user.click(within(section).getByRole('button', { name: 'Allow calendar access' }))
    expect(mocks.connectProvider).toHaveBeenCalledWith({ provider: 'apple-eventkit' })
  })

  it('a denied permission explains the fix and links to System Settings', async () => {
    mocks.connectProvider.mockResolvedValue({
      success: false,
      errorCode: 'permission_denied',
      status: macStatus(false)
    })
    const user = userEvent.setup()
    renderSections()

    const section = await screen.findByTestId('calendar-provider-section-apple-eventkit')
    await expandProvider(user, 'This Mac')
    await user.click(within(section).getByRole('button', { name: 'Allow calendar access' }))

    const problem = await within(section).findByTestId('macos-calendar-problem')
    expect(problem).toHaveTextContent('Privacy & Security → Calendars')
    await user.click(within(problem).getByRole('button', { name: 'Open System Settings' }))
    expect(mocks.openOsCalendarSettings).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['permission_restricted', /management profile/, false],
    ['permission_write_only', /Full Access/, true]
  ])('%s gets its own copy', async (errorCode, copy, fixable) => {
    mocks.connectProvider.mockResolvedValue({
      success: false,
      errorCode,
      status: macStatus(false)
    })
    const user = userEvent.setup()
    renderSections()

    const section = await screen.findByTestId('calendar-provider-section-apple-eventkit')
    await expandProvider(user, 'This Mac')
    await user.click(within(section).getByRole('button', { name: 'Allow calendar access' }))

    const problem = await within(section).findByTestId('macos-calendar-problem')
    expect(problem).toHaveTextContent(copy)
    expect(within(problem).queryByRole('button', { name: 'Open System Settings' }) !== null).toBe(
      fixable
    )
  })

  it('groups calendars by account and labels one already connected directly', async () => {
    mocks.getProviderStatus.mockResolvedValue(macStatus(true))
    mocks.listSources.mockResolvedValue({
      sources: [
        macCalendar('home', 'Home', { sourceTitle: 'iCloud', connectedVia: null }),
        macCalendar(
          'work',
          'Work',
          { sourceTitle: 'me@example.com', connectedVia: 'google' },
          false
        ),
        macCalendar('birthdays', 'Birthdays', { sourceTitle: 'Other', connectedVia: null })
      ]
    })
    const user = userEvent.setup()
    renderSections()

    const section = await screen.findByTestId('calendar-provider-section-apple-eventkit')
    await expandProvider(user, 'This Mac')
    const google = await within(section).findByRole('region', { name: 'me@example.com' })
    expect(within(google).getByRole('checkbox', { name: 'Work' })).not.toBeChecked()
    expect(google).toHaveTextContent('Already connected via Google Calendar')
    expect(
      within(within(section).getByRole('region', { name: 'iCloud' })).getByRole('checkbox', {
        name: 'Home'
      })
    ).toBeChecked()
    expect(within(section).getByTestId('calendar-provider-read-only-apple-eventkit')).toBeVisible()
  })

  it('a permission revoked in System Settings shows why, with the fix', async () => {
    mocks.getProviderStatus.mockResolvedValue(
      macStatus(true, {
        status: 'reconnect_required',
        reconnectReason: 'rejected',
        lastError: 'permission_denied'
      })
    )
    renderSections()

    const section = await screen.findByTestId('calendar-provider-section-apple-eventkit')
    const problem = await within(section).findByTestId('macos-calendar-problem')
    expect(problem).toHaveAttribute('data-code', 'permission_denied')
    expect(within(problem).getByRole('button', { name: 'Check again' })).toBeInTheDocument()
  })
})
