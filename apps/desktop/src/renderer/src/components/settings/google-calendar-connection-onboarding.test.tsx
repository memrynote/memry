import { commands } from '../../../../generated/bindings'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@tests/utils/render'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { GoogleCalendarConnection } from './google-calendar-connection'
import type { CalendarProviderStatus } from '@/services/calendar-service'

const { mockGetGoogleCalendarStatus, mockListSources, mockLogError } = vi.hoisted(() => ({
  mockGetGoogleCalendarStatus: vi.fn(),
  mockListSources: vi.fn(),
  mockLogError: vi.fn()
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    error: mockLogError,
    warn: vi.fn(),
    info: vi.fn(),
    verbose: vi.fn(),
    debug: vi.fn(),
    log: vi.fn()
  })
}))

vi.mock('@/services/calendar-service', () => ({
  getGoogleCalendarStatus: mockGetGoogleCalendarStatus,
  connectGoogleCalendarProvider: vi.fn(),
  disconnectGoogleCalendarProvider: vi.fn(),
  refreshGoogleCalendarProvider: vi.fn(),
  retryGoogleCalendarSourceSync: vi.fn(),
  updateGoogleCalendarSourceSelection: vi.fn(),
  onCalendarChanged: vi.fn(() => () => {}),
  calendarService: { listSources: mockListSources, updateSourceSelection: vi.fn() },
  listGoogleCalendars: vi.fn(async () => ({
    calendars: [],
    primary: null,
    currentDefaultId: null
  })),
  setDefaultGoogleCalendar: vi.fn(async () => ({ success: true })),
  promoteExternalCalendarEvent: vi.fn(async () => ({ success: true, eventId: null }))
}))

const CONNECTED_STATUS: CalendarProviderStatus = {
  provider: 'google',
  connected: true,
  hasLocalAuth: true,
  account: { id: 'google-account-1', title: 'user@example.com' },
  accounts: [
    {
      accountId: 'user@example.com',
      email: 'user@example.com',
      status: 'connected',
      lastSyncedAt: '2026-04-12T08:00:00.000Z',
      lastError: null
    }
  ],
  calendars: { total: 0, selected: 0, memryManaged: 0 },
  lastSyncedAt: '2026-04-12T08:00:00.000Z'
}

const ONBOARDING_HEADING = /Which calendar should new memrynote events go to/i

// The renderer tsconfig has no Node types; vitest runs these tests in Node, where unhandled
// rejections reach `process`.
type RejectionListener = (reason: unknown) => void
const nodeProcess = (
  globalThis as unknown as {
    process: {
      on: (event: 'unhandledRejection', listener: RejectionListener) => void
      off: (event: 'unhandledRejection', listener: RejectionListener) => void
    }
  }
).process

let i18nEn: I18nInstance
let unhandled: unknown[]
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason)
}

function renderConnection() {
  return renderWithProviders(
    <I18nextProvider i18n={i18nEn}>
      <GoogleCalendarConnection />
    </I18nextProvider>
  )
}

describe('Google Calendar connection onboarding prompt', () => {
  beforeAll(async () => {
    i18nEn = await createRendererI18n({ locale: 'en' })
  })

  beforeEach(() => {
    mockGetGoogleCalendarStatus.mockReset().mockResolvedValue(CONNECTED_STATUS)
    mockListSources.mockReset().mockResolvedValue({ sources: [] })
    mockLogError.mockReset()
    unhandled = []
    nodeProcess.on('unhandledRejection', onUnhandled)
  })

  afterEach(() => {
    nodeProcess.off('unhandledRejection', onUnhandled)
  })

  it('logs a failed settings read and keeps the dialog closed, with no unhandled rejection', async () => {
    const failure = new Error('settings store unavailable')
    vi.mocked(commands.settingsGetGroup).mockRejectedValue(failure)

    renderConnection()

    await waitFor(() =>
      expect(mockLogError).toHaveBeenCalledWith(
        'Failed to read Google Calendar settings for the onboarding prompt',
        failure
      )
    )
    expect(screen.queryByRole('heading', { name: ONBOARDING_HEADING })).not.toBeInTheDocument()
    // Let any unhandled rejection reach the process listener before asserting.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).toEqual([])
  })

  it('opens the dialog when onboarding is not completed', async () => {
    vi.mocked(commands.settingsGetGroup).mockResolvedValue({
      defaultTargetCalendarId: null,
      onboardingCompleted: false,
      promoteConfirmDismissed: false,
      pushEventsToGoogle: true,
      agentReadEventsConsent: null
    })

    renderConnection()

    expect(await screen.findByRole('heading', { name: ONBOARDING_HEADING })).toBeInTheDocument()
    expect(mockLogError).not.toHaveBeenCalled()
  })
})
