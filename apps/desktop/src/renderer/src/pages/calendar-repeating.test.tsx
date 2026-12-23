import { DndContext } from '@dnd-kit/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CalendarPage } from './calendar'
import type { CalendarProjectionItem } from '@/services/calendar-service'

// Which repeating-item operation each calendar gesture reaches (#7731). The
// operations themselves are covered against SQLite in main's event-series tests.

const rect = { x: 10, y: 20, width: 120, height: 40 }

const series = {
  seriesId: 'series-1',
  originalStartTime: '2026-05-12T09:00:00.000Z',
  rrule: 'FREQ=WEEKLY;BYDAY=TU'
}

const base = (overrides: Partial<CalendarProjectionItem>): CalendarProjectionItem => ({
  projectionId: 'event:series-1:2026-05-12T09:00:00.000Z',
  sourceType: 'event',
  sourceId: 'series-1',
  title: 'Standup',
  descriptionPreview: null,
  startAt: '2026-05-12T09:00:00.000Z',
  endAt: '2026-05-12T10:00:00.000Z',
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
  snoozeOffsetMinutes: null,
  ...overrides
})

const occurrence = base({ recurrence: series })
const taskOccurrence = base({
  projectionId: 'task:task-1:2026-05-14',
  sourceType: 'task',
  sourceId: 'task-1',
  visualType: 'task',
  isOccurrence: true,
  startAt: '2026-05-14T09:00:00.000Z',
  endAt: '2026-05-14T09:30:00.000Z'
})

const mocks = vi.hoisted(() => ({
  shell: null as null | Record<string, any>,
  updateEventOccurrence: vi.fn(),
  deleteEventOccurrence: vi.fn(),
  getEventSeriesScopes: vi.fn(),
  updateEvent: vi.fn(),
  getEvent: vi.fn(),
  taskUpdate: vi.fn(),
  invalidateQueries: vi.fn()
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { sources: [] }, isLoading: false }),
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useMutation: () => ({ mutate: vi.fn() })
}))

vi.mock('@/components/calendar', () => ({
  CalendarShell: (props: Record<string, any>) => {
    mocks.shell = props
    return null
  }
}))

vi.mock('@/hooks/use-calendar-range', () => ({
  useCalendarRange: () => ({ items: [occurrence, taskOccurrence], isLoading: false })
}))

vi.mock('@/hooks/use-calendar-mutations', () => ({
  useDeleteCalendarEvent: () => ({ mutateAsync: vi.fn() })
}))

vi.mock('@/components/calendar/calendar-task-popover', () => ({
  CalendarTaskPopover: () => null
}))

vi.mock('@/contexts/calendar-view-context', () => ({
  useCalendarView: () => ({ anchorDate: '2026-05-12', setAnchorDate: vi.fn() })
}))

vi.mock('@/contexts/day-panel-context', () => ({
  useDayPanel: () => ({ closeForDayView: vi.fn(), openForDayView: vi.fn(), setDate: vi.fn() })
}))

vi.mock('@/contexts/tabs', () => ({
  useActiveTab: () => null,
  useTabActions: () => ({ openTab: vi.fn() }),
  useTabActionsOptional: () => null
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: {
    getEvent: mocks.getEvent,
    listSources: vi.fn(),
    updateEvent: mocks.updateEvent,
    updateEventOccurrence: mocks.updateEventOccurrence,
    deleteEventOccurrence: mocks.deleteEventOccurrence,
    getEventSeriesScopes: mocks.getEventSeriesScopes
  },
  promoteExternalCalendarEvent: vi.fn()
}))

vi.mock('@/services/tasks-service', () => ({
  tasksService: { update: mocks.taskUpdate }
}))

function renderPage(): void {
  render(
    <DndContext sensors={[]}>
      <CalendarPage />
    </DndContext>
  )
}

async function chooseScope(label: string, confirm: string | RegExp = 'OK'): Promise<void> {
  const dialog = await screen.findByTestId('event-scope-dialog')
  fireEvent.click(screen.getByRole('radio', { name: label }))
  fireEvent.click(screen.getByRole('button', { name: confirm }))
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mocks.updateEventOccurrence.mockResolvedValue({ success: true, event: null })
  mocks.deleteEventOccurrence.mockResolvedValue({ success: true })
  mocks.getEventSeriesScopes.mockResolvedValue({ editThisBlockedBy: null })
  mocks.taskUpdate.mockResolvedValue({ success: true, task: null })
  mocks.getEvent.mockResolvedValue(null)
})

describe('repeating items in the calendar page', () => {
  it('moves a repeating task to the dropped time of day and keeps its date', async () => {
    renderPage()
    // Dropped a day later at 14:30 for 45 minutes.
    const startAt = new Date(2026, 4, 15, 14, 30).toISOString()
    const endAt = new Date(2026, 4, 15, 15, 15).toISOString()

    await act(() => mocks.shell!.onMoveEvent(taskOccurrence, startAt, endAt))

    expect(mocks.taskUpdate).toHaveBeenCalledWith({
      id: 'task-1',
      dueTime: '14:30',
      durationMinutes: 45
    })
  })

  it('moves an event occurrence with the scope the user picks', async () => {
    renderPage()
    let moved: Promise<void> | undefined
    act(() => {
      moved = mocks.shell!.onMoveEvent(
        occurrence,
        '2026-05-12T11:00:00.000Z',
        '2026-05-12T12:00:00.000Z'
      )
    })

    await chooseScope('This and following events')
    await act(() => moved!)

    expect(mocks.updateEventOccurrence).toHaveBeenCalledWith(
      expect.objectContaining({
        seriesId: 'series-1',
        originalStartTime: series.originalStartTime,
        scope: 'following',
        startAt: '2026-05-12T11:00:00.000Z',
        endAt: '2026-05-12T12:00:00.000Z'
      })
    )
    expect(mocks.updateEvent).not.toHaveBeenCalled()
  })

  it('leaves the event alone when the scope dialog is cancelled', async () => {
    renderPage()
    let moved: Promise<void> | undefined
    act(() => {
      moved = mocks.shell!.onMoveEvent(occurrence, occurrence.startAt, occurrence.endAt)
    })
    await screen.findByTestId('event-scope-dialog')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(() => moved!)

    expect(mocks.updateEventOccurrence).not.toHaveBeenCalled()
  })

  it('deletes one occurrence through the scope dialog', async () => {
    renderPage()
    await act(async () => {
      mocks.shell!.onDeleteItem(occurrence)
    })

    await chooseScope('This event', 'Delete')

    await waitFor(() =>
      expect(mocks.deleteEventOccurrence).toHaveBeenCalledWith({
        seriesId: 'series-1',
        originalStartTime: series.originalStartTime,
        scope: 'this'
      })
    )
  })

  it('keeps a one-occurrence move off a series Google gets, and says why', async () => {
    mocks.getEventSeriesScopes.mockResolvedValue({ editThisBlockedBy: 'google' })
    renderPage()
    let moved: Promise<void> | undefined
    act(() => {
      moved = mocks.shell!.onMoveEvent(
        occurrence,
        '2026-05-12T11:00:00.000Z',
        '2026-05-12T12:00:00.000Z'
      )
    })

    await screen.findByTestId('event-scope-dialog')
    expect(mocks.getEventSeriesScopes).toHaveBeenCalledWith({ seriesId: 'series-1' })
    expect(screen.getByRole('radio', { name: 'This event' })).toBeDisabled()
    expect(screen.getByTestId('event-scope-this-unavailable')).toHaveTextContent('Google Calendar')
    expect(screen.getByRole('radio', { name: 'This and following events' })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await act(() => moved!)

    expect(mocks.updateEventOccurrence).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'following' })
    )
  })

  it('still deletes one occurrence of a series Google gets', async () => {
    mocks.getEventSeriesScopes.mockResolvedValue({ editThisBlockedBy: 'google' })
    renderPage()
    await act(async () => {
      mocks.shell!.onDeleteItem(occurrence)
    })

    await screen.findByTestId('event-scope-dialog')
    expect(screen.getByRole('radio', { name: 'This event' })).toBeEnabled()
    await chooseScope('This event', 'Delete')

    await waitFor(() =>
      expect(mocks.deleteEventOccurrence).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'this' })
      )
    )
    expect(mocks.getEventSeriesScopes).not.toHaveBeenCalled()
  })

  it('offers no single-occurrence scope for a save that changes the repeat rule', async () => {
    renderPage()
    await act(() => mocks.shell!.onSelectItem(occurrence, rect))
    await act(async () => {
      mocks.shell!.onPopoverDraftChange({
        ...mocks.shell!.popoverState.draft,
        rrule: 'FREQ=WEEKLY;BYDAY=TH'
      })
    })
    await act(async () => {
      mocks.shell!.onPopoverSave()
    })

    await screen.findByTestId('event-scope-dialog')
    expect(screen.queryByRole('radio', { name: 'This event' })).toBeNull()
    await chooseScope('All events')

    await waitFor(() =>
      expect(mocks.updateEventOccurrence).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: 'all',
          recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TH' }
        })
      )
    )
  })

  it('reads a cleared repeat, stored as an empty rule, as Does not repeat', async () => {
    mocks.getEvent.mockResolvedValue({
      id: 'event-1',
      title: 'Standup',
      startAt: '2026-05-12T09:00:00.000Z',
      endAt: '2026-05-12T10:00:00.000Z',
      timezone: 'UTC',
      isAllDay: false,
      recurrenceRule: {},
      recurrenceExceptions: [],
      parentEventId: null
    })
    renderPage()
    await act(() =>
      mocks.shell!.onSelectItem(base({ projectionId: 'event:event-1', sourceId: 'event-1' }), rect)
    )

    await waitFor(() => expect(mocks.shell!.popoverState.draft.rrule).toBeNull())
  })

  it('sends no rule when an occurrence is saved with its repeat unchanged', async () => {
    renderPage()
    await act(() => mocks.shell!.onSelectItem(occurrence, rect))
    await act(async () => {
      mocks.shell!.onPopoverDraftChange({ ...mocks.shell!.popoverState.draft, title: 'Sync' })
    })
    await act(async () => {
      mocks.shell!.onPopoverSave()
    })

    await chooseScope('This event')

    await waitFor(() => expect(mocks.updateEventOccurrence).toHaveBeenCalled())
    const [input] = mocks.updateEventOccurrence.mock.calls[0]
    expect(input).toMatchObject({ scope: 'this', title: 'Sync' })
    expect(input).not.toHaveProperty('recurrenceRule')
  })
})
