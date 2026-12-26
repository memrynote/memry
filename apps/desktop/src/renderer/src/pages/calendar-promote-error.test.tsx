import { commands } from '../../../generated/bindings'
import { DndContext } from '@dnd-kit/core'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { renderWithProviders, userEvent } from '@tests/utils/render'
import { CalendarPage } from '@/pages/calendar'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import type * as UseCalendarRangeModule from '@/hooks/use-calendar-range'

// The app root's DragProvider supplies this; the page's useDndMonitor throws without it.
const CalendarPageInDndContext = () => (
  <DndContext sensors={[]}>
    <CalendarPage />
  </DndContext>
)

const { mockUseCalendarRange, mockListSources, mockPromote } = vi.hoisted(() => ({
  mockUseCalendarRange: vi.fn(),
  mockListSources: vi.fn(),
  mockPromote: vi.fn()
}))

vi.mock('@/hooks/use-calendar-range', async (importOriginal) => ({
  ...(await importOriginal<typeof UseCalendarRangeModule>()),
  useCalendarRange: mockUseCalendarRange
}))

vi.mock('@/contexts/tabs', () => ({
  useActiveTab: () => null,
  useTabActions: () => ({ openTab: vi.fn() }),
  useTabActionsOptional: () => null
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: {
    listSources: mockListSources,
    getEvent: vi.fn(async () => null)
  },
  onCalendarChanged: vi.fn(() => () => {}),
  listGoogleCalendars: vi.fn(async () => ({
    calendars: [],
    primary: null,
    currentDefaultId: null
  })),
  promoteExternalCalendarEvent: mockPromote,
  setDefaultGoogleCalendar: vi.fn(async () => ({ success: true }))
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() }
}))

function todayAt(hours: number): string {
  const date = new Date()
  date.setHours(hours, 0, 0, 0)
  return date.toISOString()
}

const googleMeeting: CalendarProjectionItem = {
  projectionId: 'external_event:external-1',
  sourceType: 'external_event',
  sourceId: 'external-1',
  title: 'Google meeting',
  descriptionPreview: null,
  startAt: todayAt(10),
  endAt: todayAt(11),
  isAllDay: false,
  timezone: 'UTC',
  visualType: 'external_event',
  editability: { canMove: true, canResize: true, canEditText: true, canDelete: true },
  source: {
    provider: 'google',
    calendarSourceId: null,
    title: 'Work',
    color: null,
    kind: 'calendar',
    isMemryManaged: false
  },
  binding: null,
  snoozeOffsetMinutes: null
}

function googleSettings(promoteConfirmDismissed: boolean): void {
  const getGroup = vi.mocked(commands.settingsGetGroup)
  const defaultGet = getGroup.getMockImplementation()
  if (!defaultGet) throw new Error('Missing settings group mock')
  getGroup.mockImplementation(async (group) =>
    group === 'calendar.google'
      ? {
          defaultTargetCalendarId: null,
          onboardingCompleted: true,
          promoteConfirmDismissed,
          agentReadEventsConsent: true
        }
      : defaultGet(group)
  )
}

async function clickMeeting(): Promise<void> {
  const user = userEvent.setup()
  renderWithProviders(<CalendarPageInDndContext />)
  await user.click(await screen.findByRole('button', { name: /Google meeting/ }))
}

describe('CalendarPage promote failure', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    localStorage.setItem('calendar-view', 'day')
    mockListSources.mockResolvedValue({ sources: [] })
    mockUseCalendarRange.mockReturnValue({
      data: { items: [googleMeeting] },
      items: [googleMeeting],
      isLoading: false,
      isFetching: false,
      error: null
    })
  })

  // With "don't ask again" ticked no dialog is open, so the error it would show
  // inline has nowhere to render: it must reach the user as a toast.
  it('toasts the error when "don\'t ask again" skipped the dialog', async () => {
    googleSettings(true)
    mockPromote.mockResolvedValue({ success: false, error: 'Promote denied' })

    await clickMeeting()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Promote denied'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('toasts the translated fallback when the failure carries no message', async () => {
    googleSettings(true)
    mockPromote.mockResolvedValue({ success: false })

    await clickMeeting()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not edit this event. Try again.')
    )
  })

  it('shows the error inside the open dialog without a toast', async () => {
    googleSettings(false)
    mockPromote.mockResolvedValue({ success: false })

    await clickMeeting()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Edit in memrynote' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not edit this event. Try again.'
    )
    expect(toast.error).not.toHaveBeenCalled()
  })
})
