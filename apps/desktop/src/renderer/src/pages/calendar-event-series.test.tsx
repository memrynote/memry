import { DndContext } from '@dnd-kit/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CalendarPage } from './calendar'
import type { CalendarProjectionItem } from '@/services/calendar-service'

// #7731: an occurrence of a repeating event asks for its scope before every edit, move and
// delete, and the write names the series and the occurrence's original start.

const CalendarPageInDndContext = () => (
  <DndContext sensors={[]}>
    <CalendarPage />
  </DndContext>
)

const rect = { x: 10, y: 20, width: 120, height: 40 }
const ORIGINAL = '2026-05-12T09:00:00.000Z'

const occurrence: CalendarProjectionItem = {
  projectionId: `event:series-1:${ORIGINAL}`,
  sourceType: 'event',
  sourceId: 'series-1',
  title: 'Standup',
  descriptionPreview: null,
  startAt: ORIGINAL,
  endAt: '2026-05-12T09:30:00.000Z',
  isAllDay: false,
  timezone: 'Europe/Istanbul',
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
  eventOccurrence: { seriesId: 'series-1', originalStartTime: ORIGINAL, writesToProvider: false }
}

const onGoogle: CalendarProjectionItem = {
  ...occurrence,
  eventOccurrence: { seriesId: 'series-1', originalStartTime: ORIGINAL, writesToProvider: true }
}

const mocks = vi.hoisted(() => ({
  items: [] as CalendarProjectionItem[],
  draftRule: null as string | null,
  draftTimes: null as { startAt: string; endAt: string } | null,
  deleteMutateAsync: vi.fn(),
  deleteOccurrence: vi.fn(),
  getEvent: vi.fn(),
  invalidateQueries: vi.fn(),
  toastError: vi.fn(),
  setEventTags: vi.fn(),
  updateEvent: vi.fn(),
  updateOccurrence: vi.fn()
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { sources: [] }, isLoading: false }),
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useMutation: () => ({ mutate: vi.fn() })
}))

vi.mock('@/components/calendar', () => ({
  CalendarShell: (props: Record<string, any>) => (
    <div>
      <button type="button" onClick={() => props.onSelectItem(mocks.items[0], rect)}>
        select occurrence
      </button>
      <button
        type="button"
        onClick={() =>
          props.onPopoverDraftChange({
            ...props.popoverState.draft,
            title: 'Renamed',
            recurrenceRule: mocks.draftRule,
            ...mocks.draftTimes
          })
        }
      >
        edit draft
      </button>
      <button
        type="button"
        onClick={() =>
          props.onPopoverDraftChange({
            ...props.popoverState.draft,
            tags: ['family'],
            tagsChanged: true
          })
        }
      >
        tag event
      </button>
      <button type="button" onClick={() => void props.onPopoverSave()}>
        save popover
      </button>
      <button
        type="button"
        onClick={() =>
          props.onMoveEvent(mocks.items[0], '2026-05-13T10:00:00.000Z', '2026-05-13T10:30:00.000Z')
        }
      >
        move occurrence
      </button>
      <button type="button" onClick={() => props.onDeleteItem(mocks.items[0])}>
        delete occurrence
      </button>
      {props.popoverState && <div data-testid="popover-open" />}
    </div>
  )
}))

vi.mock('@/hooks/use-calendar-range', () => ({
  useCalendarRange: () => ({ items: mocks.items, isLoading: false })
}))

vi.mock('@/hooks/use-calendar-mutations', () => ({
  useDeleteCalendarEvent: () => ({ mutateAsync: mocks.deleteMutateAsync })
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
    createEvent: vi.fn(),
    getEvent: mocks.getEvent,
    listSources: vi.fn(),
    setEventTags: mocks.setEventTags,
    updateEvent: mocks.updateEvent
  },
  updateCalendarOccurrence: mocks.updateOccurrence,
  deleteCalendarOccurrence: mocks.deleteOccurrence,
  promoteExternalCalendarEvent: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError, success: vi.fn() } }))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })
}))

const thisRadio = (): HTMLElement =>
  within(screen.getByTestId('event-series-scope-this')).getByRole('radio')

function pickScope(scope: 'this' | 'following' | 'all'): void {
  fireEvent.click(screen.getByTestId(`event-series-scope-${scope}`))
  fireEvent.click(screen.getByTestId('event-series-scope-confirm'))
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  mocks.items = [occurrence]
  mocks.draftRule = 'FREQ=WEEKLY;BYDAY=TU'
  mocks.draftTimes = null
  mocks.getEvent.mockResolvedValue({
    id: 'series-1',
    recurrenceRule: { rrule: 'FREQ=WEEKLY;BYDAY=TU' },
    attendees: null,
    reminders: null,
    visibility: null,
    conferenceData: null
  })
  mocks.updateOccurrence.mockResolvedValue({ success: true, event: { id: 'series-1' } })
  mocks.deleteOccurrence.mockResolvedValue({ success: true })
})

describe('calendar page: repeating event occurrences', () => {
  it('moves an occurrence in the scope picked, keeping the series zone', async () => {
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('move occurrence'))
    pickScope('following')
    await waitFor(() => expect(mocks.updateOccurrence).toHaveBeenCalledTimes(1))
    const [input, target] = mocks.updateOccurrence.mock.calls[0]
    expect(input).toEqual({
      id: 'series-1',
      startAt: '2026-05-13T10:00:00.000Z',
      endAt: '2026-05-13T10:30:00.000Z',
      isAllDay: false
    })
    expect(target).toEqual({ originalStartTime: ORIGINAL, scope: 'following' })
    expect(mocks.updateEvent).not.toHaveBeenCalled()
  })

  it('writes nothing when the scope is cancelled', async () => {
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('move occurrence'))
    fireEvent.keyDown(screen.getByTestId('event-series-scope-dialog'), { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByTestId('event-series-scope-dialog')).not.toBeInTheDocument()
    )
    expect(mocks.updateOccurrence).not.toHaveBeenCalled()
  })

  it('deletes one occurrence through the scope dialog, not the plain delete', async () => {
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('delete occurrence'))
    pickScope('this')
    await waitFor(() =>
      expect(mocks.deleteOccurrence).toHaveBeenCalledWith('series-1', {
        originalStartTime: ORIGINAL,
        scope: 'this'
      })
    )
    expect(mocks.deleteMutateAsync).not.toHaveBeenCalled()
  })

  it('saves an editor change to all events without touching the repeat', async () => {
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('select occurrence'))
    await screen.findByTestId('popover-open')
    fireEvent.click(screen.getByText('edit draft'))
    fireEvent.click(screen.getByText('save popover'))
    expect(screen.getByTestId('event-series-scope-this')).toBeInTheDocument()
    pickScope('all')
    await waitFor(() => expect(mocks.updateOccurrence).toHaveBeenCalledTimes(1))
    const [input, target] = mocks.updateOccurrence.mock.calls[0]
    expect(input).toMatchObject({ id: 'series-1', title: 'Renamed' })
    expect(input).not.toHaveProperty('recurrenceRule')
    expect(input).not.toHaveProperty('timezone')
    expect(target).toEqual({ originalStartTime: ORIGINAL, scope: 'all' })
  })

  it('tags only the new occurrence when editing this event and its tags together', async () => {
    mocks.updateOccurrence.mockResolvedValue({ success: true, event: { id: 'override' } })
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('select occurrence'))
    await screen.findByTestId('popover-open')
    fireEvent.click(screen.getByText('edit draft'))
    fireEvent.click(screen.getByText('tag event'))
    fireEvent.click(screen.getByText('save popover'))
    pickScope('this')
    await waitFor(() =>
      expect(mocks.updateOccurrence).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Renamed' }),
        { originalStartTime: ORIGINAL, scope: 'this', tags: ['family'] }
      )
    )
    expect(mocks.setEventTags).not.toHaveBeenCalled()
  })

  it('asks before tagging a recurring provider event without sending an event edit', async () => {
    mocks.items = [onGoogle]
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('select occurrence'))
    await screen.findByTestId('popover-open')
    fireEvent.click(screen.getByText('tag event'))
    fireEvent.click(screen.getByText('save popover'))
    expect(thisRadio()).toBeDisabled()
    pickScope('all')
    await waitFor(() =>
      expect(mocks.setEventTags).toHaveBeenCalledWith('series-1', false, ['family'])
    )
    expect(mocks.updateOccurrence).not.toHaveBeenCalled()
  })

  it('turns "This event" off, saying why, when the repeat itself changed', async () => {
    mocks.draftRule = 'FREQ=DAILY'
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('select occurrence'))
    await screen.findByTestId('popover-open')
    fireEvent.click(screen.getByText('edit draft'))
    fireEvent.click(screen.getByText('save popover'))
    expect(thisRadio()).toBeDisabled()
    expect(screen.getByTestId('event-series-scope-this-unavailable')).toHaveTextContent(
      'A new repeat applies to this and following events'
    )
    pickScope('following')
    await waitFor(() => expect(mocks.updateOccurrence).toHaveBeenCalledTimes(1))
    expect(mocks.updateOccurrence.mock.calls[0][0]).toMatchObject({
      recurrenceRule: { rrule: 'FREQ=DAILY' }
    })
  })

  it('sends the edited times with "Does not repeat" saved to all events', async () => {
    mocks.draftRule = null
    mocks.draftTimes = { startAt: '2026-05-12T14:00', endAt: '2026-05-12T15:30' }
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('select occurrence'))
    await screen.findByTestId('popover-open')
    fireEvent.click(screen.getByText('edit draft'))
    fireEvent.click(screen.getByText('save popover'))
    expect(thisRadio()).toBeDisabled()
    pickScope('all')
    await waitFor(() => expect(mocks.updateOccurrence).toHaveBeenCalledTimes(1))
    const [input, target] = mocks.updateOccurrence.mock.calls[0]
    // The core places the one event left at these times, not at the series' first date.
    expect(input).toMatchObject({
      recurrenceRule: null,
      startAt: new Date('2026-05-12T14:00').toISOString(),
      endAt: new Date('2026-05-12T15:30').toISOString()
    })
    expect(target).toEqual({ originalStartTime: ORIGINAL, scope: 'all' })
  })

  it('sends the occurrence\'s own times with "Does not repeat" and no time change', async () => {
    mocks.draftRule = null
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('select occurrence'))
    await screen.findByTestId('popover-open')
    fireEvent.click(screen.getByText('edit draft'))
    fireEvent.click(screen.getByText('save popover'))
    pickScope('all')
    await waitFor(() => expect(mocks.updateOccurrence).toHaveBeenCalledTimes(1))
    expect(mocks.updateOccurrence.mock.calls[0][0]).toMatchObject({
      recurrenceRule: null,
      startAt: ORIGINAL,
      endAt: occurrence.endAt
    })
  })

  it('moves an occurrence on a Google or CalDAV calendar only as a series', async () => {
    mocks.items = [onGoogle]
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('move occurrence'))
    expect(thisRadio()).toBeDisabled()
    expect(screen.getByTestId('event-series-scope-this-unavailable')).toHaveTextContent(
      'This event is in a Google or CalDAV calendar'
    )
    // The pick starts on the first scope the series allows.
    fireEvent.click(screen.getByTestId('event-series-scope-confirm'))
    await waitFor(() => expect(mocks.updateOccurrence).toHaveBeenCalledTimes(1))
    expect(mocks.updateOccurrence.mock.calls[0][1]).toEqual({
      originalStartTime: ORIGINAL,
      scope: 'following'
    })
  })

  it('still deletes one occurrence of a Google or CalDAV series', async () => {
    mocks.items = [onGoogle]
    render(<CalendarPageInDndContext />)
    fireEvent.click(screen.getByText('delete occurrence'))
    expect(thisRadio()).toBeEnabled()
    expect(screen.queryByTestId('event-series-scope-this-unavailable')).not.toBeInTheDocument()
    pickScope('this')
    await waitFor(() =>
      expect(mocks.deleteOccurrence).toHaveBeenCalledWith('series-1', {
        originalStartTime: ORIGINAL,
        scope: 'this'
      })
    )
  })
})
