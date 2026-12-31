import { useCallback, useMemo, useRef, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { CalendarAllDayCell } from './calendar-allday-cell'
import { CalendarItemChip } from './calendar-item-chip'
import { CalendarTimedColumnDroppable } from './calendar-timed-column-droppable'
import { DraggableTaskChip } from './draggable-task-chip'
import { getSpanBounds, isToday, parseLocalDate } from './date-utils'
import { CalendarTimedEvents, layoutTimedItems } from './calendar-timed-events'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { formatHour } from '@/lib/time-format'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import { useTimeGridMarquee } from './use-time-grid-marquee'
import { useEventDrag } from './use-event-drag'
import { MarqueeSelectionOverlay } from './marquee-selection-overlay'
import { CalendarQuickCreateDialog } from './calendar-quick-create-dialog'
import { useScrollToCurrentTime } from './use-scroll-to-current-time'
import { useTabScrollRestore } from '@/hooks/use-tab-scroll-restore'
import { CALENDAR_SCROLL_KEYS } from '@/pages/calendar-view-state'
import { useOptionalDragContext } from '@/contexts/drag-context'
import type { AnchorRect, CalendarEventDraft } from './types'
import { HOUR_HEIGHT } from './time-grid-constants'

const HOURS = Array.from({ length: 24 }, (_, i) => i)
const GRID_LINE_BG =
  'repeating-linear-gradient(to bottom, transparent, transparent 47px, var(--grid-line-color) 47px, var(--grid-line-color) 48px)'

interface CalendarDayViewProps {
  anchorDate: string
  items: CalendarProjectionItem[]
  selectedItemId: string | null
  onSelectItem?: (item: CalendarProjectionItem, rect: AnchorRect) => void
  onDeleteItem?: (item: CalendarProjectionItem) => void
  onAddToProject?: (eventId: string) => void
  onMoveEvent?: (
    item: CalendarProjectionItem,
    startAt: string,
    endAt: string
  ) => void | Promise<void>
  onQuickSave?: (draft: CalendarEventDraft) => void | Promise<void>
}

export function CalendarDayView({
  anchorDate,
  items,
  selectedItemId,
  onSelectItem,
  onDeleteItem,
  onAddToProject,
  onMoveEvent,
  onQuickSave
}: CalendarDayViewProps): React.JSX.Element {
  const {
    settings: { clockFormat }
  } = useGeneralSettings()
  const { t, i18n } = useT('calendar')
  const day = parseLocalDate(anchorDate)
  const isTaskDragInFlight = useOptionalDragContext()?.dragState.isDragging ?? false
  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const getScrollEl = useCallback(() => scrollRef.current, [])
  const dateForColumn = useCallback(() => anchorDate, [anchorDate])
  const { selection, isDragging, handlers, clearSelection } = useTimeGridMarquee({
    gridRef,
    scrollRef,
    dateForColumn
  })
  // A span covering this day belongs here even when it started days ago, and it
  // shows in the all-day strip rather than as a huge block in the time grid.
  const { positionedTimedItems, allDayItems, itemsById } = useMemo(() => {
    const timed: CalendarProjectionItem[] = []
    const allDay: CalendarProjectionItem[] = []
    const byId = new Map<string, CalendarProjectionItem>()
    for (const item of items) {
      byId.set(item.projectionId, item)
      const { startKey, endKey, isMultiDay } = getSpanBounds(item)
      if (anchorDate < startKey || anchorDate > endKey) continue
      if (item.isAllDay || isMultiDay) {
        allDay.push(item)
      } else {
        timed.push(item)
      }
    }
    return {
      positionedTimedItems: layoutTimedItems(timed, HOUR_HEIGHT),
      allDayItems: allDay,
      itemsById: byId
    }
  }, [items, anchorDate])

  const handleCommitMove = useCallback(
    (item: CalendarProjectionItem, startAt: string, endAt: string) =>
      onMoveEvent?.(itemsById.get(item.projectionId) ?? item, startAt, endAt),
    [itemsById, onMoveEvent]
  )

  const { drag, startMove, startResize, wasDragged } = useEventDrag({
    gridRef,
    dateForColumn,
    onCommit: handleCommitMove
  })
  const handleChipClick = useCallback(
    (item: CalendarProjectionItem, rect: AnchorRect) => {
      if (wasDragged()) return
      onSelectItem?.(item, rect)
    },
    [onSelectItem, wasDragged]
  )
  const today = isToday(anchorDate)
  useScrollToCurrentTime(scrollRef, today, CALENDAR_SCROLL_KEYS.day)
  // Deliberately NOT date-keyed: the offset here is a time of day, and the hour
  // the user reads at is the same hour whatever day they move to.
  useTabScrollRestore({ getScrollElement: getScrollEl, key: CALENDAR_SCROLL_KEYS.day })

  const [currentTimeOffset] = useState(() => {
    const now = new Date()
    return now.getHours() * HOUR_HEIGHT + now.getMinutes() * (HOUR_HEIGHT / 60)
  })

  return (
    <div className="flex h-full flex-col" data-testid="calendar-view" data-view="day">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b ps-12 text-xs font-medium text-muted-foreground @xl:ps-[72px]">
        {day.toLocaleDateString(i18n?.language, { weekday: 'long' })}
        <span
          className={
            today
              ? 'inline-flex size-6 items-center justify-center rounded-full bg-tint font-semibold text-tint-foreground'
              : 'font-semibold text-foreground'
          }
        >
          {day.getDate()}
        </span>
      </div>
      {(allDayItems.length > 0 || isTaskDragInFlight) && (
        <div
          data-testid="day-all-day-strip"
          className="flex shrink-0 items-center border-b border-border pe-3 py-2"
        >
          <span className="w-[48px] shrink-0 text-xs font-medium text-muted-foreground @xl:w-[72px] pe-3 text-end">
            {t('time.all-day')}
          </span>
          <CalendarAllDayCell date={anchorDate} className="flex flex-1 flex-wrap gap-1.5">
            {allDayItems.map((item) => (
              <div key={item.projectionId} className="min-w-[140px]">
                <DraggableTaskChip
                  item={item}
                  allowOccurrenceDrag
                  isSelected={item.sourceId === selectedItemId}
                  onClick={onSelectItem}
                  onDeleteItem={onDeleteItem}
                  onAddToProject={onAddToProject}
                />
              </div>
            ))}
          </CalendarAllDayCell>
        </div>
      )}
      <div ref={scrollRef} data-calendar-scroll className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div
          className="relative flex [--grid-line-color:var(--border)]"
          style={{ height: HOUR_HEIGHT * 24 }}
        >
          <div className="w-[48px] shrink-0 @xl:w-[72px]">
            {HOURS.map((hour) => (
              <div
                key={hour}
                className="flex items-start justify-end pe-3"
                style={{ height: HOUR_HEIGHT }}
              >
                <span className="text-xs font-medium text-muted-foreground -translate-y-1/2">
                  {formatHour(hour, clockFormat)}
                </span>
              </div>
            ))}
          </div>

          {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside */}
          <div
            ref={gridRef}
            data-testid="day-time-grid"
            className="relative flex-1"
            style={{ backgroundImage: GRID_LINE_BG }}
            onMouseDown={(e) => handlers.onMouseDown(e, 0)}
            onDoubleClick={(e) => handlers.onDoubleClick(e, 0)}
          >
            <CalendarTimedColumnDroppable date={anchorDate} hourHeight={HOUR_HEIGHT}>
              <CalendarTimedEvents
                items={positionedTimedItems}
                columnIndex={0}
                selectedItemId={selectedItemId}
                draggingProjectionId={drag?.projectionId ?? null}
                clockFormat={clockFormat}
                paddingClassName="px-0.5 @xl:px-1"
                onChipClick={handleChipClick}
                onDeleteItem={onDeleteItem}
                onAddToProject={onAddToProject}
                onStartMove={startMove}
                onStartResize={startResize}
              />

              {drag &&
                (() => {
                  const draggedItem = itemsById.get(drag.projectionId)
                  if (!draggedItem) return null
                  return (
                    <div
                      className="pointer-events-none absolute inset-x-0 z-30 px-0.5 @xl:px-1"
                      style={{ top: drag.top, height: drag.height }}
                    >
                      <CalendarItemChip
                        item={draggedItem}
                        clockFormat={clockFormat}
                        layout="block"
                        isSelected
                      />
                    </div>
                  )
                })()}

              {today && (
                <div
                  className="pointer-events-none absolute start-0 end-0 z-20 flex items-center"
                  style={{ top: currentTimeOffset }}
                >
                  <div className="size-2 rounded-full bg-tint shadow-[0_0_6px] shadow-tint/60" />
                  <div className="h-0.5 flex-1 bg-tint" />
                </div>
              )}

              {isDragging && selection && (
                <MarqueeSelectionOverlay
                  top={selection.top}
                  height={selection.height}
                  startAt={selection.startAt}
                  endAt={selection.endAt}
                  clockFormat={clockFormat}
                />
              )}

              {selection && !isDragging && (
                <>
                  <MarqueeSelectionOverlay
                    top={selection.top}
                    height={selection.height}
                    startAt={selection.startAt}
                    endAt={selection.endAt}
                    clockFormat={clockFormat}
                  />
                  <CalendarQuickCreateDialog
                    anchorRect={selection.anchorRect}
                    startAt={selection.startAt}
                    endAt={selection.endAt}
                    isAllDay={false}
                    onSave={async (draft) => {
                      await onQuickSave?.(draft)
                      clearSelection()
                    }}
                    onDismiss={clearSelection}
                  />
                </>
              )}
            </CalendarTimedColumnDroppable>
          </div>
        </div>
      </div>
    </div>
  )
}

export default CalendarDayView
