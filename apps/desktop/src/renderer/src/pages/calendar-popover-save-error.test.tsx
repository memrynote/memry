import { DndContext } from '@dnd-kit/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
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

const { mockUseCalendarRange, mockListSources, mockCreateEvent, mockUpdateEvent, mockGetEvent } =
  vi.hoisted(() => ({
    mockUseCalendarRange: vi.fn(),
    mockListSources: vi.fn(),
    mockCreateEvent: vi.fn(),
    mockUpdateEvent: vi.fn(),
    mockGetEvent: vi.fn()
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
    createEvent: mockCreateEvent,
    updateEvent: mockUpdateEvent,
    getEvent: mockGetEvent
  },
  onCalendarChanged: vi.fn(() => () => {}),
  listGoogleCalendars: vi.fn(async () => ({
    calendars: [],
    primary: null,
    currentDefaultId: null
  })),
  promoteExternalCalendarEvent: vi.fn(),
  setDefaultGoogleCalendar: vi.fn(async () => ({ success: true }))
}))

function todayAt(hours: number): string {
  const date = new Date()
  date.setHours(hours, 0, 0, 0)
  return date.toISOString()
}

const standup: CalendarProjectionItem = {
  projectionId: 'event:event-1',
  sourceType: 'event',
  sourceId: 'event-1',
  title: 'Standup',
  descriptionPreview: null,
  startAt: todayAt(10),
  endAt: todayAt(11),
  isAllDay: false,
  timezone: 'UTC',
  visualType: 'event',
  editability: { canMove: true, canResize: true, canEditText: true, canDelete: true },
  source: {
    provider: null,
    calendarSourceId: null,
    title: 'memrynote',
    color: null,
    kind: null,
    isMemryManaged: true
  },
  binding: null,
  snoozeOffsetMinutes: null
}

function occurrence(hour: number): CalendarProjectionItem {
  const startAt = todayAt(hour)
  return {
    ...standup,
    projectionId: `event:event-1:${startAt}`,
    startAt,
    endAt: todayAt(hour + 1),
    eventOccurrence: {
      seriesId: standup.sourceId,
      originalStartTime: startAt,
      writesToProvider: false
    }
  }
}

function showItems(items: CalendarProjectionItem[]): void {
  mockUseCalendarRange.mockReturnValue({
    data: { items },
    items,
    isLoading: false,
    isFetching: false,
    error: null
  })
}

describe('CalendarPage event popover', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
    mockListSources.mockResolvedValue({ sources: [] })
    mockGetEvent.mockResolvedValue(null)
    localStorage.setItem('calendar-view', 'day')
    showItems([])
  })

  it('shows the create error in the open form', async () => {
    mockCreateEvent.mockResolvedValue({ success: false, error: 'boom' })
    const user = userEvent.setup()
    renderWithProviders(<CalendarPageInDndContext />)
    await user.click(await screen.findByRole('button', { name: 'Create event' }))
    await screen.findByTestId('event-edit-popover')

    await user.type(screen.getByPlaceholderText('New Event'), 'Kickoff')
    await user.click(screen.getByTestId('event-edit-save'))

    expect(await screen.findByText('boom')).toBeInTheDocument()
    expect(screen.getByTestId('event-edit-popover')).toBeInTheDocument()
    expect(screen.getByTestId('event-edit-save')).toBeEnabled()
  })

  it('keeps reminder changes through dismissal and a failed save', async () => {
    mockGetEvent.mockResolvedValue({
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] }
    })
    const update = Promise.withResolvers<{ success: false; error: string }>()
    mockUpdateEvent.mockReturnValueOnce(update.promise)
    showItems([standup])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPageInDndContext />)
    await user.click(await screen.findByRole('button', { name: /Standup/ }))
    await user.click(await screen.findByRole('button', { name: 'Add reminder' }))
    await user.keyboard('{Escape}')

    const prompt = await screen.findByRole('alertdialog')
    await user.click(within(prompt).getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByText('15 minutes before')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save' })
    )

    await waitFor(() => expect(screen.getByTestId('event-edit-save')).toBeDisabled())
    update.resolve({ success: false, error: 'Could not update reminders' })
    expect(await screen.findByText('Could not update reminders')).toBeVisible()
    await waitFor(() => expect(screen.getByPlaceholderText('New Event')).toHaveFocus())
    expect(screen.getByText('15 minutes before')).toBeVisible()
    expect(screen.getByText('Unsaved changes')).toBeVisible()
  })

  it('does not treat a second occurrence loading as an edit', async () => {
    const first = Promise.withResolvers<null>()
    const second = Promise.withResolvers<null>()
    mockGetEvent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    showItems([occurrence(10), { ...occurrence(14), title: 'Later standup' }])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPageInDndContext />)
    await user.click(await screen.findByRole('button', { name: /Standup/ }))
    await user.click(screen.getByRole('button', { name: /Later standup/ }))
    first.resolve(null)
    await screen.findByDisplayValue('Standup')
    second.resolve(null)
    await screen.findByDisplayValue('Later standup')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('event-edit-popover')).not.toBeInTheDocument()
  })

  it('returns focus to the draft after cancelling the repeat scope', async () => {
    showItems([occurrence(10)])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPageInDndContext />)
    await user.click(await screen.findByRole('button', { name: /Standup/ }))
    const title = await screen.findByPlaceholderText('New Event')
    await user.type(title, '!')
    await user.keyboard('{Escape}')
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save' })
    )
    const scope = await screen.findByTestId('event-series-scope-dialog')
    await user.click(within(scope).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(title).toHaveFocus())
    expect(title).toHaveValue('Standup!')
  })

  it('closes without asking after the last edit is undone', async () => {
    showItems([standup])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPageInDndContext />)
    await user.click(await screen.findByRole('button', { name: /Standup/ }))
    const title = await screen.findByPlaceholderText('New Event')
    await user.type(title, '!')
    expect(screen.getByText('Unsaved changes')).toBeVisible()
    await user.keyboard('{Backspace}{Escape}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('event-edit-popover')).not.toBeInTheDocument()
  })

  it('shows the update error in the open form', async () => {
    mockUpdateEvent.mockResolvedValue({ success: false, error: 'update boom' })
    showItems([standup])
    const user = userEvent.setup()
    renderWithProviders(<CalendarPageInDndContext />)

    await user.click(await screen.findByRole('button', { name: /Standup/ }))
    await screen.findByTestId('event-edit-popover')
    await user.click(screen.getByTestId('event-edit-save'))

    expect(await screen.findByText('update boom')).toBeInTheDocument()
    expect(screen.getByTestId('event-edit-popover')).toBeInTheDocument()
  })
})
