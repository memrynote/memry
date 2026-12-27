import { describe, expect, it, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { RefObject } from 'react'
import {
  snapMinutes,
  clampStartWithinDay,
  isoFromDayMinutes,
  computeMovedTimes,
  computeResizedTimes,
  isEventMovable,
  isEventResizable,
  useEventDrag,
  MINUTES_IN_DAY
} from './use-event-drag'
import type { CalendarProjectionItem } from '@/services/calendar-service'

const SNAP = 15

function makeEvent(overrides: Partial<CalendarProjectionItem> = {}): CalendarProjectionItem {
  return {
    projectionId: 'event:e1',
    sourceType: 'event',
    sourceId: 'e1',
    title: 'Standup',
    descriptionPreview: null,
    startAt: '2026-04-14T09:00:00.000Z',
    endAt: '2026-04-14T10:00:00.000Z',
    isAllDay: false,
    timezone: 'UTC',
    visualType: 'event',
    editability: { canMove: true, canResize: true, canEditText: true, canDelete: true },
    source: { provider: null, isMemryManaged: true, calendarSourceId: null } as never,
    binding: null,
    snoozeOffsetMinutes: null,
    ...overrides
  }
}

function minutesLocal(iso: string): number {
  const d = new Date(iso)
  return d.getHours() * 60 + d.getMinutes()
}

describe('snapMinutes', () => {
  it('rounds to nearest snap increment', () => {
    expect(snapMinutes(0, SNAP)).toBe(0)
    expect(snapMinutes(7, SNAP)).toBe(0)
    expect(snapMinutes(8, SNAP)).toBe(15)
    expect(snapMinutes(98, SNAP)).toBe(105)
  })
})

describe('clampStartWithinDay', () => {
  it('keeps the event inside the day', () => {
    expect(clampStartWithinDay(-30, 60)).toBe(0)
    expect(clampStartWithinDay(1400, 60)).toBe(MINUTES_IN_DAY - 60) // 1380
    expect(clampStartWithinDay(600, 60)).toBe(600)
  })
})

describe('isoFromDayMinutes', () => {
  it('round-trips a local time of day', () => {
    expect(minutesLocal(isoFromDayMinutes('2026-04-14', 540))).toBe(540) // 09:00
  })

  it('rolls a full day (1440) into next-day midnight', () => {
    const iso = isoFromDayMinutes('2026-04-14', MINUTES_IN_DAY)
    const d = new Date(iso)
    expect(d.getHours()).toBe(0)
    expect(d.getDate()).toBe(15)
  })
})

describe('computeMovedTimes', () => {
  it('shifts start by snapped delta, preserving duration', () => {
    // start 540 (09:00), 60min duration, +35min drag → snaps to +30 → 570 (09:30)
    const r = computeMovedTimes(540, 60, 35, SNAP, '2026-04-14')
    expect(r.startMin).toBe(570)
    expect(r.endMin).toBe(630)
  })

  it('clamps so the event cannot spill past midnight', () => {
    const r = computeMovedTimes(1380, 60, 120, SNAP, '2026-04-14') // would be 25:00
    expect(r.startMin).toBe(MINUTES_IN_DAY - 60)
    expect(r.endMin).toBe(MINUTES_IN_DAY)
  })

  it('moves to the target date for cross-day drags', () => {
    const r = computeMovedTimes(540, 60, 0, SNAP, '2026-04-16')
    expect(new Date(r.startAt).getDate()).toBe(16)
    expect(minutesLocal(r.startAt)).toBe(540)
  })
})

describe('computeResizedTimes', () => {
  it('moves the start edge but never within 15min of the end', () => {
    const r = computeResizedTimes(540, 600, 90, 'start', SNAP, '2026-04-14') // pushed past end
    expect(r.startMin).toBe(600 - SNAP)
    expect(r.endMin).toBe(600)
  })

  it('moves the end edge but never within 15min of the start', () => {
    const r = computeResizedTimes(540, 600, -120, 'end', SNAP, '2026-04-14') // pulled past start
    expect(r.endMin).toBe(540 + SNAP)
    expect(r.startMin).toBe(540)
  })

  it('extends the end edge by snapped delta', () => {
    const r = computeResizedTimes(540, 600, 40, 'end', SNAP, '2026-04-14')
    expect(r.endMin).toBe(645) // 600 + snapped(40)=45
  })
})

describe('eligibility guards', () => {
  it('native timed events are movable/resizable; timed tasks are movable but not resizable', () => {
    expect(isEventMovable(makeEvent())).toBe(true)
    expect(isEventResizable(makeEvent())).toBe(true)
    expect(isEventMovable(makeEvent({ isAllDay: true }))).toBe(false)
    expect(isEventMovable(makeEvent({ sourceType: 'task', visualType: 'task' }))).toBe(true)
    expect(
      isEventResizable(
        makeEvent({
          editability: { canMove: true, canResize: false, canEditText: true, canDelete: true }
        })
      )
    ).toBe(false)
  })
})

describe('isEventMovable with tasks', () => {
  const base = {
    projectionId: 'task:task-1',
    sourceId: 'task-1',
    title: 'Write the spec',
    startAt: '2026-07-15T09:00:00.000Z',
    endAt: '2026-07-15T10:00:00.000Z',
    isAllDay: false,
    visualType: 'task',
    editability: { canMove: true, canResize: false, canEditText: true, canDelete: true }
  }

  it('allows moving a timed task chip', () => {
    expect(isEventMovable({ ...base, sourceType: 'task' } as CalendarProjectionItem)).toBe(true)
  })

  it('does not allow moving an all-day task chip (dnd-kit owns those)', () => {
    expect(
      isEventMovable({ ...base, sourceType: 'task', isAllDay: true } as CalendarProjectionItem)
    ).toBe(false)
  })

  it('still refuses read-only projections such as notes', () => {
    expect(
      isEventMovable({
        ...base,
        sourceType: 'note_date',
        editability: { canMove: false, canResize: false, canEditText: false, canDelete: false }
      } as CalendarProjectionItem)
    ).toBe(false)
  })

  it('does not make tasks resizable', () => {
    expect(isEventResizable({ ...base, sourceType: 'task' } as CalendarProjectionItem)).toBe(false)
  })
})

function mockGridRef(): RefObject<HTMLDivElement | null> {
  const el = {
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 700, height: 1152 }) as DOMRect
  } as unknown as HTMLDivElement
  return { current: el }
}

describe('useEventDrag', () => {
  it('ignores non-event chips and never commits', () => {
    const onCommit = vi.fn()
    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 10,
          clientY: 10,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent({ sourceType: 'task', visualType: 'task' }),
        0
      )
    })
    expect(result.current.drag).toBeNull()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('commits new times after a move drag and suppresses the trailing click', async () => {
    const onCommit = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    // Drag down 48px = +60min, past the 4px threshold.
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 148 }))
    })
    expect(result.current.drag).not.toBeNull()
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(result.current.wasDragged()).toBe(true)
    // read-and-clear
    expect(result.current.wasDragged()).toBe(false)
  })

  it('treats a click without movement as a plain click (no commit, no suppression, no rerenders)', () => {
    const onCommit = vi.fn()
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    })
    const initialRenders = renders
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(renders).toBe(initialRenders)
    expect(onCommit).not.toHaveBeenCalled()
    expect(result.current.wasDragged()).toBe(false)
  })

  it('dedupes drag state updates when mousemove stays in the same snapped slot', async () => {
    const onCommit = vi.fn().mockResolvedValue(undefined)
    let renders = 0
    const { result } = renderHook(() => {
      renders++
      return useEventDrag({
        gridRef: mockGridRef(),
        dateForColumn: () => '2026-04-14',
        onCommit
      })
    })

    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })

    const rendersBeforeMove = renders
    // 120 1px steps at 48px/hr (12px per 15-min snap) = 10 snapped positions
    for (let px = 1; px <= 120; px++) {
      act(() => {
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 100 + px }))
      })
    }
    const rendersDuringMove = renders - rendersBeforeMove
    expect(rendersDuringMove).toBeLessThanOrEqual(11)
    expect(result.current.drag).toEqual({
      projectionId: 'event:e1',
      columnIndex: 0,
      top: (minutesLocal('2026-04-14T09:00:00.000Z') + 150) * (48 / 60),
      height: 48
    })

    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(onCommit).toHaveBeenCalledTimes(1)
    const [, startAt, endAt] = onCommit.mock.calls[0]
    expect(minutesLocal(startAt)).toBe(minutesLocal('2026-04-14T09:00:00.000Z') + 150)
    expect(minutesLocal(endAt)).toBe(minutesLocal('2026-04-14T10:00:00.000Z') + 150)
  })

  it('updates drag column and commits target date on column-crossing drag', async () => {
    const onCommit = vi.fn().mockResolvedValue(undefined)
    const dates = ['2026-04-14', '2026-04-15', '2026-04-16']
    const { result } = renderHook(() =>
      useEventDrag({
        gridRef: mockGridRef(),
        dateForColumn: (col) => dates[col] ?? dates[0],
        columnIndexAtClientX: (x) => (x < 200 ? 0 : x < 350 ? 1 : 2),
        onCommit
      })
    )

    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })

    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 400, clientY: 148 }))
    })
    expect(result.current.drag?.columnIndex).toBe(2)

    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(onCommit).toHaveBeenCalledTimes(1)
    const [, startAt] = onCommit.mock.calls[0]
    expect(new Date(startAt).getDate()).toBe(16)
    expect(minutesLocal(startAt)).toBe(minutesLocal('2026-04-14T09:00:00.000Z') + 60)
  })

  it('resizes start and end edges with min-duration clamping and deduped renders at clamp', async () => {
    const onCommit = vi.fn().mockResolvedValue(undefined)
    let renders = 0
    const item = makeEvent()
    const baseStart = minutesLocal(item.startAt)
    const baseEnd = minutesLocal(item.endAt!)

    const { result } = renderHook(() => {
      renders++
      return useEventDrag({
        gridRef: mockGridRef(),
        dateForColumn: () => '2026-04-14',
        onCommit
      })
    })

    // Top edge pushed far past end -> clamps to end - 15m (height 12px)
    act(() => {
      result.current.startResize(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        item,
        0,
        'start'
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 220 }))
    })
    expect(result.current.drag?.height).toBe(12)
    const rendersAtClamp = renders
    // Further moves past the clamp produce zero extra renders
    for (let px = 1; px <= 20; px++) {
      act(() => {
        document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 220 + px }))
      })
    }
    expect(renders).toBe(rendersAtClamp)
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(minutesLocal(onCommit.mock.calls[0][1])).toBe(baseEnd - SNAP)
    expect(minutesLocal(onCommit.mock.calls[0][2])).toBe(baseEnd)

    // Bottom edge pulled past start -> clamps to start + 15m
    onCommit.mockClear()
    act(() => {
      result.current.startResize(
        {
          button: 0,
          clientX: 100,
          clientY: 148,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        item,
        0,
        'end'
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 20 }))
    })
    expect(result.current.drag?.height).toBe(12)
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(minutesLocal(onCommit.mock.calls[0][1])).toBe(baseStart)
    expect(minutesLocal(onCommit.mock.calls[0][2])).toBe(baseStart + SNAP)
  })

  it('cancels an active drag on Escape without committing', () => {
    const onCommit = vi.fn()
    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )

    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 160 }))
    })
    expect(result.current.drag).not.toBeNull()

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(result.current.drag).toBeNull()

    // Subsequent mouse moves and mouseup do not revive or commit the cancelled drag
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 220 }))
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(result.current.drag).toBeNull()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('suppresses synchronous trailing click after Escape on-chip release, and clears after off-chip release', async () => {
    const onCommit = vi.fn()
    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )

    // (a) Escape + synchronous trailing click on same chip
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 160 }))
    })
    const movedEscape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    act(() => {
      document.dispatchEvent(movedEscape)
    })
    expect(movedEscape.defaultPrevented).toBe(true)
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    // Immediate trailing click is suppressed, then cleared
    expect(result.current.wasDragged()).toBe(true)
    expect(result.current.wasDragged()).toBe(false)

    // (b) Escape + off-chip release (no immediate chip click): resets on next macrotask
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 160 }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(result.current.wasDragged()).toBe(false)

    // (c) Escape before threshold does not preventDefault (lets dialogs handle Escape)
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    const idleEscape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    act(() => {
      document.dispatchEvent(idleEscape)
    })
    expect(idleEscape.defaultPrevented).toBe(false)
    expect(result.current.wasDragged()).toBe(false)
  })

  it('resets wasDragged after an off-chip drop so the next click is not swallowed', async () => {
    const onCommit = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )

    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 148 }))
    })
    await act(async () => {
      document.dispatchEvent(new MouseEvent('mouseup'))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(result.current.wasDragged()).toBe(false)
  })

  it('clears the drag ghost if onCommit throws synchronously', () => {
    const onCommit = vi.fn(() => {
      throw new Error('commit failed')
    })
    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )

    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 148 }))
    })
    expect(result.current.drag).not.toBeNull()

    let caught: unknown = null
    const onWindowError = (ev: ErrorEvent): void => {
      caught = ev.error
      ev.preventDefault()
    }
    window.addEventListener('error', onWindowError)
    try {
      act(() => {
        document.dispatchEvent(new MouseEvent('mouseup'))
      })
    } finally {
      window.removeEventListener('error', onWindowError)
    }

    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(caught).toBeInstanceOf(Error)
    expect(result.current.drag).toBeNull()
  })

  it('does not let an earlier overlapping async commit clear a newer drag ghost', async () => {
    let resolveFirst!: () => void
    let resolveSecond!: () => void
    const firstPromise = new Promise<void>((r) => {
      resolveFirst = r
    })
    const secondPromise = new Promise<void>((r) => {
      resolveSecond = r
    })
    const onCommit = vi.fn().mockReturnValueOnce(firstPromise).mockReturnValueOnce(secondPromise)

    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )

    // Drag 1 drops while commit stays pending
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent({ projectionId: 'event:e1', sourceId: 'e1' }),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 148 }))
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(result.current.drag?.projectionId).toBe('event:e1')

    // Drag 2 starts and drops before Drag 1's commit settles
    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent({ projectionId: 'event:e2', sourceId: 'e2' }),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 196 }))
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(result.current.drag?.projectionId).toBe('event:e2')

    // Drag 1 settles -> must NOT clear Drag 2's ghost
    await act(async () => {
      resolveFirst()
      await firstPromise
    })
    expect(result.current.drag?.projectionId).toBe('event:e2')

    // Drag 2 settles -> clears ghost
    await act(async () => {
      resolveSecond()
      await secondPromise
    })
    expect(result.current.drag).toBeNull()
  })

  it('cancels an active drag and detaches listeners on window blur', () => {
    const onCommit = vi.fn()
    const { result } = renderHook(() =>
      useEventDrag({ gridRef: mockGridRef(), dateForColumn: () => '2026-04-14', onCommit })
    )

    act(() => {
      result.current.startMove(
        {
          button: 0,
          clientX: 100,
          clientY: 100,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn()
        } as never,
        makeEvent(),
        0
      )
    })
    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 148 }))
    })
    expect(result.current.drag).not.toBeNull()

    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(result.current.drag).toBeNull()
    expect(result.current.wasDragged()).toBe(false)

    act(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 220 }))
      document.dispatchEvent(new MouseEvent('mouseup'))
    })
    expect(result.current.drag).toBeNull()
    expect(onCommit).not.toHaveBeenCalled()
  })
})
