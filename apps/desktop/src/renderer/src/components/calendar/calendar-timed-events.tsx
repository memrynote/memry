import { memo, useCallback } from 'react'
import type { ClockFormat } from '@/lib/time-format'
import { cn } from '@/lib/utils'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import { CalendarItemChip } from './calendar-item-chip'
import { assignLanes } from './overlap-layout'
import { HOUR_HEIGHT } from './time-grid-constants'
import type { AnchorRect } from './types'
import { isEventMovable, isEventResizable } from './use-event-drag'

export interface PositionedTimedItem {
  item: CalendarProjectionItem
  top: number
  height: number
  leftPct: number
  widthPct: number
  movable: boolean
  resizable: boolean
}

export const EMPTY_POSITIONED_ITEMS: PositionedTimedItem[] = []

export function getEventPosition(
  item: CalendarProjectionItem,
  hourHeight = HOUR_HEIGHT
): { top: number; height: number } {
  const start = new Date(item.startAt)
  const pxPerMinute = hourHeight / 60
  const top = start.getHours() * hourHeight + start.getMinutes() * pxPerMinute
  const endMs = item.endAt ? new Date(item.endAt).getTime() : start.getTime() + 3600000
  const durationMinutes = (endMs - start.getTime()) / 60000
  return { top, height: Math.max(durationMinutes * pxPerMinute, 24) }
}

export function layoutTimedItems(
  items: CalendarProjectionItem[],
  hourHeight = HOUR_HEIGHT
): PositionedTimedItem[] {
  if (items.length === 0) return EMPTY_POSITIONED_ITEMS
  return assignLanes(items).map(({ item, lane, laneCount }) => {
    const pos = getEventPosition(item, hourHeight)
    const widthPct = 100 / laneCount
    return {
      item,
      top: pos.top,
      height: pos.height,
      leftPct: lane * widthPct,
      widthPct,
      movable: isEventMovable(item),
      resizable: isEventResizable(item)
    }
  })
}

interface TimedEventCardProps {
  entry: PositionedTimedItem
  columnIndex: number
  isSelected: boolean
  isDragging: boolean
  clockFormat: ClockFormat
  paddingClassName: string
  onChipClick: (item: CalendarProjectionItem, rect: AnchorRect) => void
  onDeleteItem?: (item: CalendarProjectionItem) => void
  onAddToProject?: (eventId: string) => void
  onStartMove: (e: React.MouseEvent, item: CalendarProjectionItem, columnIndex: number) => void
  onStartResize: (
    e: React.MouseEvent,
    item: CalendarProjectionItem,
    columnIndex: number,
    edge: 'start' | 'end'
  ) => void
}

const TimedEventCard = memo(function TimedEventCard({
  entry,
  columnIndex,
  isSelected,
  isDragging,
  clockFormat,
  paddingClassName,
  onChipClick,
  onDeleteItem,
  onAddToProject,
  onStartMove,
  onStartResize
}: TimedEventCardProps): React.JSX.Element {
  const { item, top, height, leftPct, widthPct, movable, resizable } = entry

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => onStartMove(e, item, columnIndex),
    [onStartMove, item, columnIndex]
  )
  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => onStartResize(e, item, columnIndex, 'start'),
    [onStartResize, item, columnIndex]
  )
  const handleResizeEnd = useCallback(
    (e: React.MouseEvent) => onStartResize(e, item, columnIndex, 'end'),
    [onStartResize, item, columnIndex]
  )

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside
    <div
      className={cn(
        'absolute z-10',
        paddingClassName,
        movable && 'cursor-grab',
        isDragging && 'opacity-40'
      )}
      style={{
        top,
        height,
        insetInlineStart: `${leftPct}%`,
        width: `${widthPct}%`
      }}
      onMouseDown={movable ? handleMouseDown : undefined}
    >
      <CalendarItemChip
        item={item}
        clockFormat={clockFormat}
        layout="block"
        isSelected={isSelected}
        onClick={onChipClick}
        onDeleteItem={onDeleteItem}
        onAddToProject={onAddToProject}
      />
      {resizable && (
        <>
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside */}
          <div
            className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize"
            onMouseDown={handleResizeStart}
          />
          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside */}
          <div
            className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
            onMouseDown={handleResizeEnd}
          />
        </>
      )}
    </div>
  )
})

interface CalendarTimedEventsProps {
  items: PositionedTimedItem[]
  columnIndex: number
  selectedItemId: string | null
  draggingProjectionId: string | null
  clockFormat: ClockFormat
  paddingClassName: string
  onChipClick: (item: CalendarProjectionItem, rect: AnchorRect) => void
  onDeleteItem?: (item: CalendarProjectionItem) => void
  onAddToProject?: (eventId: string) => void
  onStartMove: (e: React.MouseEvent, item: CalendarProjectionItem, columnIndex: number) => void
  onStartResize: (
    e: React.MouseEvent,
    item: CalendarProjectionItem,
    columnIndex: number,
    edge: 'start' | 'end'
  ) => void
}

export const CalendarTimedEvents = memo(function CalendarTimedEvents({
  items,
  columnIndex,
  selectedItemId,
  draggingProjectionId,
  clockFormat,
  paddingClassName,
  onChipClick,
  onDeleteItem,
  onAddToProject,
  onStartMove,
  onStartResize
}: CalendarTimedEventsProps): React.JSX.Element {
  return (
    <>
      {items.map((entry) => (
        <TimedEventCard
          key={entry.item.projectionId}
          entry={entry}
          columnIndex={columnIndex}
          isSelected={entry.item.sourceId === selectedItemId}
          isDragging={draggingProjectionId === entry.item.projectionId}
          clockFormat={clockFormat}
          paddingClassName={paddingClassName}
          onChipClick={onChipClick}
          onDeleteItem={onDeleteItem}
          onAddToProject={onAddToProject}
          onStartMove={onStartMove}
          onStartResize={onStartResize}
        />
      ))}
    </>
  )
})
