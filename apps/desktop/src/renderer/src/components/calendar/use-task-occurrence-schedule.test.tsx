import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { DragEndEvent } from '@dnd-kit/core'
import { useTaskOccurrenceMoves } from './use-task-occurrence-schedule'
import type { CalendarProjectionItem } from '@/services/calendar-service'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  registerUndo: vi.fn(),
  toastError: vi.fn(),
  onDragEnd: null as null | ((event: DragEndEvent) => void)
}))

vi.mock('@dnd-kit/core', () => ({
  useDndMonitor: (listeners: { onDragEnd: (event: DragEndEvent) => void }) => {
    mocks.onDragEnd = listeners.onDragEnd
  }
}))
vi.mock('@/services/tasks-service', () => ({ tasksService: { update: mocks.update } }))
vi.mock('@/hooks/use-undo', () => ({
  useUndoTracker: () => ({ registerUndo: mocks.registerUndo })
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

const local = (hours: number, minutes = 0, day = 16): string =>
  new Date(2026, 6, day, hours, minutes).toISOString()

const READ_ONLY = { canMove: false, canResize: false, canEditText: false, canDelete: false }

const item = (overrides: Partial<CalendarProjectionItem> = {}): CalendarProjectionItem =>
  ({
    projectionId: 'task:series-1:2026-07-16',
    sourceType: 'task',
    sourceId: 'series-1',
    title: 'Water plants',
    startAt: local(9),
    endAt: local(10),
    isAllDay: false,
    isOccurrence: true,
    visualType: 'task',
    editability: READ_ONLY,
    ...overrides
  }) as CalendarProjectionItem

const dropEvent = (
  calendarItem: CalendarProjectionItem,
  overData: Record<string, unknown>
): DragEndEvent =>
  ({
    active: { data: { current: { type: 'calendar-task-occurrence', calendarItem } } },
    over: { data: { current: overData } }
  }) as unknown as DragEndEvent

function setup(onMoveEvent = vi.fn()) {
  const client = new QueryClient()
  const hook = renderHook(() => useTaskOccurrenceMoves(onMoveEvent), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  })
  return { ...hook, onMoveEvent }
}

describe('useTaskOccurrenceMoves', () => {
  beforeEach(() => {
    mocks.update.mockReset().mockResolvedValue({ success: true })
    mocks.registerUndo.mockReset()
    mocks.toastError.mockReset()
  })

  it('writes a time-grid move to the series time and keeps its date', async () => {
    const { result, onMoveEvent } = setup()
    await result.current(item(), local(14, 30, 22), local(15, 30, 22))
    expect(mocks.update).toHaveBeenCalledWith({
      id: 'series-1',
      dueTime: '14:30',
      durationMinutes: 60
    })
    expect(mocks.update.mock.calls[0][0]).not.toHaveProperty('dueDate')
    expect(onMoveEvent).not.toHaveBeenCalled()
  })

  it('writes a resize to the series duration', async () => {
    const { result } = setup()
    await result.current(item(), local(9), local(11))
    expect(mocks.update).toHaveBeenCalledWith({
      id: 'series-1',
      dueTime: '09:00',
      durationMinutes: 120
    })
  })

  it('registers an undo that restores the previous time and duration', async () => {
    const { result } = setup()
    await result.current(item(), local(14), local(16))
    expect(mocks.registerUndo).toHaveBeenCalledTimes(1)
    mocks.registerUndo.mock.calls[0][1]()
    await waitFor(() =>
      expect(mocks.update).toHaveBeenLastCalledWith({
        id: 'series-1',
        dueTime: '09:00',
        durationMinutes: 60
      })
    )
  })

  it('hands every other item to the event move handler', async () => {
    const { result, onMoveEvent } = setup()
    const real = item({ isOccurrence: false, editability: { ...READ_ONLY, canMove: true } })
    await result.current(real, local(14), local(15))
    expect(onMoveEvent).toHaveBeenCalledWith(real, local(14), local(15))
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('sets the series time when an all-day chip drops on a timed slot', async () => {
    setup()
    const allDay = item({ startAt: local(0), endAt: null, isAllDay: true })
    mocks.onDragEnd?.(
      dropEvent(allDay, {
        type: 'date',
        timeBehavior: 'slot',
        hourHeight: 48,
        durationIfUntimed: 60,
        getSlotOffsetY: () => 48 * 11
      })
    )
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({
        id: 'series-1',
        dueTime: '11:00',
        durationMinutes: 60
      })
    )
  })

  it('clears the series time when a timed occurrence drops on the all-day row', async () => {
    setup()
    mocks.onDragEnd?.(dropEvent(item(), { type: 'date', dueTime: null }))
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith({ id: 'series-1', dueTime: null })
    )
  })

  it('ignores a drop on a month cell and a drag that is not an occurrence', async () => {
    setup()
    mocks.onDragEnd?.(dropEvent(item(), { type: 'date' }))
    mocks.onDragEnd?.({
      active: { data: { current: { type: 'calendar-task', taskId: 'series-1' } } },
      over: { data: { current: { type: 'date', dueTime: null } } }
    } as unknown as DragEndEvent)
    await Promise.resolve()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('writes nothing for a drop on a task-list target', async () => {
    setup()
    for (const target of [
      { type: 'project', projectId: 'p-2' },
      { type: 'section', sectionId: 'tomorrow', date: new Date(2026, 6, 17) },
      { type: 'trash' }
    ]) {
      mocks.onDragEnd?.(dropEvent(item(), target))
    }
    await Promise.resolve()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('shows a refusal and registers no undo', async () => {
    mocks.update.mockResolvedValue({ success: false, error: 'Series is archived' })
    const { result } = setup()
    await result.current(item(), local(14), local(15))
    expect(mocks.toastError).toHaveBeenCalledWith('Series is archived')
    expect(mocks.registerUndo).not.toHaveBeenCalled()
  })

  it('shows a rejected write with a translated fallback', async () => {
    mocks.update.mockRejectedValue(new Error('boom'))
    const { result } = setup()
    await result.current(item(), local(14), local(15))
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.registerUndo).not.toHaveBeenCalled()
  })
})
