import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CalendarDayView } from './calendar-day-view'
import type { CalendarProjectionItem } from '@/services/calendar-service'

const mocks = vi.hoisted(() => ({
  marquee: {
    selection: null as null | {
      top: number
      height: number
      startAt: string
      endAt: string
      anchorRect: { x: number; y: number; width: number; height: number }
    },
    isDragging: false,
    onMouseDown: vi.fn(),
    onDoubleClick: vi.fn(),
    clearSelection: vi.fn()
  },
  scrollToCurrentTime: vi.fn(),
  dragContext: null as null | { dragState: { isDragging: boolean } },
  chipRenderCounts: new Map<string, number>()
}))

vi.mock('@/contexts/drag-context', () => ({
  useOptionalDragContext: () => mocks.dragContext
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => ({
    settings: { clockFormat: '12h' }
  })
}))

vi.mock('./use-scroll-to-current-time', () => ({
  useScrollToCurrentTime: (...args: unknown[]) => mocks.scrollToCurrentTime(...args)
}))

vi.mock('./use-time-grid-marquee', () => ({
  useTimeGridMarquee: ({ dateForColumn }: { dateForColumn: (columnIndex: number) => string }) => {
    dateForColumn(0)
    return {
      selection: mocks.marquee.selection,
      isDragging: mocks.marquee.isDragging,
      handlers: {
        onMouseDown: mocks.marquee.onMouseDown,
        onDoubleClick: mocks.marquee.onDoubleClick
      },
      clearSelection: mocks.marquee.clearSelection
    }
  }
}))

vi.mock('./marquee-selection-overlay', () => ({
  MarqueeSelectionOverlay: ({ startAt, endAt }: { startAt: string; endAt: string }) => (
    <div data-testid="marquee-selection">
      {startAt} {endAt}
    </div>
  )
}))

vi.mock('./calendar-item-chip', () => ({
  CalendarItemChip: ({
    item,
    isSelected,
    onClick,
    onDeleteItem
  }: {
    item: CalendarProjectionItem
    isSelected: boolean
    onClick?: (item: CalendarProjectionItem, rect: DOMRect) => void
    onDeleteItem?: (item: CalendarProjectionItem) => void
  }) => {
    mocks.chipRenderCounts.set(
      item.projectionId,
      (mocks.chipRenderCounts.get(item.projectionId) ?? 0) + 1
    )
    return (
      <div>
        <button
          type="button"
          data-selected={isSelected ? 'true' : 'false'}
          onClick={() => onClick?.(item, new DOMRect(1, 2, 3, 4))}
        >
          {item.title}
        </button>
        <button type="button" onClick={() => onDeleteItem?.(item)}>
          delete {item.title}
        </button>
      </div>
    )
  }
}))

vi.mock('./calendar-quick-create-dialog', () => ({
  CalendarQuickCreateDialog: ({
    onDismiss,
    onSave,
    startAt,
    endAt,
    isAllDay
  }: {
    onDismiss: () => void
    onSave: (draft: { title: string; startAt: string; endAt: string; isAllDay: boolean }) => void
    startAt: string
    endAt: string
    isAllDay: boolean
  }) => (
    <div data-testid="quick-create-dialog">
      <span>
        {startAt} {endAt} {String(isAllDay)}
      </span>
      <button
        type="button"
        onClick={() => onSave({ title: 'Quick event', startAt, endAt, isAllDay })}
      >
        quick save
      </button>
      <button type="button" onClick={onDismiss}>
        dismiss quick create
      </button>
    </div>
  )
}))

// `timeBehavior`, `hourHeight`, and `dueTime` never reach the DOM — only the wrapper
// div and its children do. A copy-paste bug that forwards the wrong `date` or
// hardcodes `hourHeight` would render identically. Mock useDroppable one level down
// (real CalendarTimedColumnDroppable / CalendarAllDayCell / use-calendar-date-droppable
// still run) so we can assert the real config the day view registers.
const droppableMocks = vi.hoisted(() => ({
  useDroppable: vi.fn((_config: unknown) => ({ setNodeRef: vi.fn(), isOver: false })),
  useDraggable: vi.fn(() => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    isDragging: false
  }))
}))

vi.mock('@dnd-kit/core', () => ({
  useDroppable: droppableMocks.useDroppable,
  useDraggable: droppableMocks.useDraggable
}))

function eventItem(overrides: Partial<CalendarProjectionItem>): CalendarProjectionItem {
  return {
    projectionId: 'projection-1',
    sourceId: 'event-1',
    sourceType: 'event',
    title: 'Planning',
    descriptionPreview: null,
    startAt: '2026-05-14T09:00',
    endAt: '2026-05-14T10:00',
    isAllDay: false,
    color: '#64748b',
    eventType: 'external',
    sourceCalendarId: null,
    sourceCalendarName: null,
    googleHtmlLink: null,
    sourceNoteId: null,
    taskStatus: null,
    taskPriority: null,
    taskDueDate: null,
    taskDueTime: null,
    taskProjectId: null,
    taskProjectName: null,
    reminderId: null,
    inboxItemId: null,
    ...overrides
  } as CalendarProjectionItem
}

describe('CalendarDayView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.marquee.selection = null
    mocks.marquee.isDragging = false
    mocks.dragContext = null
  })

  it('renders all-day and timed items and forwards grid and item actions', () => {
    const allDayItem = eventItem({
      projectionId: 'all-day',
      sourceId: 'event-all-day',
      title: 'All-day offsite',
      isAllDay: true,
      startAt: '2026-05-14',
      endAt: '2026-05-15'
    })
    const timedItem = eventItem({
      projectionId: 'timed',
      sourceId: 'event-timed',
      title: 'Timed sync'
    })
    const onSelectItem = vi.fn()
    const onDeleteItem = vi.fn()

    render(
      <CalendarDayView
        anchorDate="2026-05-14"
        items={[allDayItem, timedItem, eventItem({ startAt: '2026-05-15T09:00' })]}
        selectedItemId="event-timed"
        onSelectItem={onSelectItem}
        onDeleteItem={onDeleteItem}
      />
    )

    expect(screen.getByTestId('day-all-day-strip')).toBeInTheDocument()
    expect(screen.getByText('All-day offsite')).toBeInTheDocument()
    expect(screen.getByText('Timed sync')).toHaveAttribute('data-selected', 'true')
    expect(screen.queryByText('Planning')).not.toBeInTheDocument()

    fireEvent.mouseDown(screen.getByTestId('day-time-grid'))
    fireEvent.doubleClick(screen.getByTestId('day-time-grid'))
    expect(mocks.marquee.onMouseDown).toHaveBeenCalled()
    expect(mocks.marquee.onDoubleClick).toHaveBeenCalled()

    fireEvent.click(screen.getByText('Timed sync'))
    fireEvent.click(screen.getByText('delete Timed sync'))
    expect(onSelectItem).toHaveBeenCalledWith(timedItem, expect.any(DOMRect))
    expect(onDeleteItem).toHaveBeenCalledWith(timedItem)
  })

  it('shows quick create from a settled selection and clears after actions', async () => {
    mocks.marquee.selection = {
      top: 96,
      height: 48,
      startAt: '2026-05-14T11:00',
      endAt: '2026-05-14T12:00',
      anchorRect: { x: 10, y: 20, width: 30, height: 40 }
    }
    const onQuickSave = vi.fn().mockResolvedValue(undefined)

    render(
      <CalendarDayView
        anchorDate="2026-05-14"
        items={[]}
        selectedItemId={null}
        onQuickSave={onQuickSave}
      />
    )

    expect(screen.getByTestId('marquee-selection')).toHaveTextContent('2026-05-14T11:00')
    expect(screen.getByTestId('quick-create-dialog')).toHaveTextContent('false')

    fireEvent.click(screen.getByText('quick save'))
    await waitFor(() =>
      expect(onQuickSave).toHaveBeenCalledWith({
        title: 'Quick event',
        startAt: '2026-05-14T11:00',
        endAt: '2026-05-14T12:00',
        isAllDay: false
      })
    )
    expect(mocks.marquee.clearSelection).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByText('dismiss quick create'))
    expect(mocks.marquee.clearSelection).toHaveBeenCalledTimes(2)
  })

  it('shows the marquee overlay while dragging without opening quick create', () => {
    mocks.marquee.selection = {
      top: 48,
      height: 48,
      startAt: '2026-05-14T10:00',
      endAt: '2026-05-14T11:00',
      anchorRect: { x: 4, y: 8, width: 12, height: 16 }
    }
    mocks.marquee.isDragging = true

    render(
      <CalendarDayView
        anchorDate="2026-05-14"
        items={[]}
        selectedItemId={null}
        onQuickSave={vi.fn()}
      />
    )

    expect(screen.getByTestId('marquee-selection')).toHaveTextContent('2026-05-14T10:00')
    expect(screen.queryByTestId('quick-create-dialog')).not.toBeInTheDocument()
  })
})

describe('CalendarDayView drop target wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.marquee.selection = null
    mocks.marquee.isDragging = false
    mocks.dragContext = null
  })

  it('registers the timed grid as a slot droppable for anchorDate with HOUR_HEIGHT, and the all-day cell with timeBehavior "clear"', () => {
    const allDayItem = eventItem({
      projectionId: 'all-day',
      sourceId: 'event-all-day',
      title: 'All-day offsite',
      isAllDay: true,
      startAt: '2026-05-14',
      endAt: '2026-05-15'
    })
    const timedItem = eventItem({
      projectionId: 'timed',
      sourceId: 'event-timed',
      title: 'Timed sync'
    })

    render(
      <CalendarDayView
        anchorDate="2026-05-14"
        items={[allDayItem, timedItem]}
        selectedItemId={null}
      />
    )

    const calls = droppableMocks.useDroppable.mock.calls.map(
      ([config]) => config as { id: string; data: Record<string, unknown> }
    )

    const timedCall = calls.find(
      (call) => call.data.type === 'date' && call.data.timeBehavior === 'slot'
    )
    expect(timedCall).toBeDefined()
    expect(timedCall?.data.dateKey).toBe('2026-05-14')
    expect(timedCall?.data.hourHeight).toBe(48)
    expect(timedCall?.id).toBe('calendar-timed-column:2026-05-14')

    const allDayCall = calls.find((call) => call.data.type === 'date' && 'dueTime' in call.data)
    expect(allDayCall).toBeDefined()
    expect(allDayCall?.data.dateKey).toBe('2026-05-14')
    expect(allDayCall?.data.dueTime).toBeNull()
    expect(allDayCall?.id).toBe('calendar-date:2026-05-14:clear')
  })
})

describe('CalendarDayView all-day strip reveal during task drag', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.marquee.selection = null
    mocks.marquee.isDragging = false
    mocks.dragContext = null
  })

  const timedItem = eventItem({
    projectionId: 'timed',
    sourceId: 'event-timed',
    title: 'Timed sync'
  })

  it('does not render the all-day strip when idle and there are no all-day items', () => {
    render(<CalendarDayView anchorDate="2026-05-14" items={[timedItem]} selectedItemId={null} />)

    expect(screen.queryByTestId('day-all-day-strip')).not.toBeInTheDocument()
    const calls = droppableMocks.useDroppable.mock.calls.map(
      ([config]) => config as { id: string; data: Record<string, unknown> }
    )
    expect(calls.some((call) => 'dueTime' in call.data)).toBe(false)
  })

  it('reveals the all-day strip with a droppable cell when a task drag is in flight, even with no all-day items', () => {
    mocks.dragContext = { dragState: { isDragging: true } }

    render(<CalendarDayView anchorDate="2026-05-14" items={[timedItem]} selectedItemId={null} />)

    expect(screen.getByTestId('day-all-day-strip')).toBeInTheDocument()

    const calls = droppableMocks.useDroppable.mock.calls.map(
      ([config]) => config as { id: string; data: Record<string, unknown> }
    )
    const allDayCall = calls.find((call) => call.data.type === 'date' && 'dueTime' in call.data)
    expect(allDayCall).toBeDefined()
    expect(allDayCall?.data.dateKey).toBe('2026-05-14')
    expect(allDayCall?.data.dueTime).toBeNull()
  })
})

describe('CalendarDayView overlapping layout, drag memoization, and mid-drag refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.marquee.selection = null
    mocks.marquee.isDragging = false
    mocks.dragContext = null
    mocks.chipRenderCounts.clear()
  })

  const editable = { canMove: true, canResize: true, canEditText: true, canDelete: true }

  it('positions overlapping lanes, skips sibling chip rerenders during drag, and refreshes ghost when items update mid-drag', async () => {
    const overlapA = eventItem({
      projectionId: 'event:a',
      sourceId: 'a',
      title: 'Overlap A',
      startAt: '2026-05-14T09:00:00',
      endAt: '2026-05-14T10:30:00',
      editability: editable
    })
    const overlapB = eventItem({
      projectionId: 'event:b',
      sourceId: 'b',
      title: 'Overlap B',
      startAt: '2026-05-14T09:30:00',
      endAt: '2026-05-14T11:00:00',
      editability: editable
    })
    const soloC = eventItem({
      projectionId: 'event:c',
      sourceId: 'c',
      title: 'Solo C',
      startAt: '2026-05-14T14:00:00',
      endAt: '2026-05-14T15:00:00',
      editability: editable
    })
    const onMoveEvent = vi.fn().mockResolvedValue(undefined)
    const onSelectItem = vi.fn()

    const { container, rerender } = render(
      <CalendarDayView
        anchorDate="2026-05-14"
        items={[overlapA, overlapB, soloC]}
        selectedItemId={null}
        onMoveEvent={onMoveEvent}
        onSelectItem={onSelectItem}
      />
    )

    // Overlapping lanes: A and B share 50% width; C occupies 100%
    const cardA = screen.getByText('Overlap A').closest('.cursor-grab') as HTMLElement
    const cardB = screen.getByText('Overlap B').closest('.cursor-grab') as HTMLElement
    const cardC = screen.getByText('Solo C').closest('.cursor-grab') as HTMLElement
    expect(cardA.style.insetInlineStart).toBe('0%')
    expect(cardA.style.width).toBe('50%')
    expect(cardB.style.insetInlineStart).toBe('50%')
    expect(cardB.style.width).toBe('50%')
    expect(cardC.style.insetInlineStart).toBe('0%')
    expect(cardC.style.width).toBe('100%')

    const siblingRendersBeforeDrag = mocks.chipRenderCounts.get('event:c') ?? 0

    // Drag A down 48px (+60min) in 1px steps
    fireEvent.mouseDown(cardA, { button: 0, clientX: 50, clientY: 100 })
    for (let px = 1; px <= 48; px++) {
      act(() => {
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, clientY: 100 + px }))
      })
    }

    // Unaffected sibling C did not re-render during drag
    expect(mocks.chipRenderCounts.get('event:c')).toBe(siblingRendersBeforeDrag)
    expect(container.querySelector('.pointer-events-none.z-30')).toBeInTheDocument()

    // Mid-drag items refresh updates the ghost and commits the fresh item
    const refreshedA = { ...overlapA, title: 'Overlap A (Updated)' }
    rerender(
      <CalendarDayView
        anchorDate="2026-05-14"
        items={[refreshedA, overlapB, soloC]}
        selectedItemId={null}
        onMoveEvent={onMoveEvent}
        onSelectItem={onSelectItem}
      />
    )
    expect(container.querySelector('.pointer-events-none.z-30')).toHaveTextContent(
      'Overlap A (Updated)'
    )

    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: 50, clientY: 148 }))
    })
    expect(onMoveEvent).toHaveBeenCalledTimes(1)
    expect(onMoveEvent.mock.calls[0][0]).toBe(refreshedA)

    // Trailing click immediately after drag is suppressed; next click selects normally
    fireEvent.click(screen.getByText('Overlap A (Updated)'))
    expect(onSelectItem).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Overlap A (Updated)'))
    expect(onSelectItem).toHaveBeenCalledTimes(1)
  })

  it('does not swallow the next click on a read-only event after Escape or off-chip drop', async () => {
    const movableEvent = eventItem({
      projectionId: 'event:movable',
      sourceId: 'movable',
      title: 'Movable Event',
      startAt: '2026-05-14T09:00:00',
      endAt: '2026-05-14T10:00:00',
      editability: editable
    })
    const readOnlyExternal = eventItem({
      projectionId: 'external:readonly',
      sourceId: 'readonly',
      sourceType: 'external_event',
      title: 'Read-only External',
      startAt: '2026-05-14T13:00:00',
      endAt: '2026-05-14T14:00:00',
      editability: { canMove: false, canResize: false, canEditText: false, canDelete: false }
    })
    const onMoveEvent = vi.fn().mockResolvedValue(undefined)
    const onSelectItem = vi.fn()

    render(
      <CalendarDayView
        anchorDate="2026-05-14"
        items={[movableEvent, readOnlyExternal]}
        selectedItemId={null}
        onMoveEvent={onMoveEvent}
        onSelectItem={onSelectItem}
      />
    )

    const movableCard = screen.getByText('Movable Event').closest('.cursor-grab') as HTMLElement

    // 1. Escape cancel + off-chip mouseup -> next click on read-only chip works on first click
    fireEvent.mouseDown(movableCard, { button: 0, clientX: 50, clientY: 100 })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, clientY: 160 }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: 50, clientY: 160 }))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    fireEvent.click(screen.getByText('Read-only External'))
    expect(onSelectItem).toHaveBeenCalledTimes(1)
    expect(onSelectItem).toHaveBeenLastCalledWith(readOnlyExternal, expect.any(DOMRect))

    // 2. Normal off-chip drop -> next click on read-only chip works on first click
    onSelectItem.mockClear()
    fireEvent.mouseDown(movableCard, { button: 0, clientX: 50, clientY: 100 })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, clientY: 148 }))
    })
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: 50, clientY: 148 }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(onMoveEvent).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByText('Read-only External'))
    expect(onSelectItem).toHaveBeenCalledTimes(1)
    expect(onSelectItem).toHaveBeenLastCalledWith(readOnlyExternal, expect.any(DOMRect))
  })
})
