import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { CalendarAllDayCell } from './calendar-allday-cell'
import { CalendarItemChip } from './calendar-item-chip'
import { CalendarTimedColumnDroppable } from './calendar-timed-column-droppable'
import { DraggableTaskChip } from './draggable-task-chip'
import {
  dateFromDayIndex,
  dayIndexFromDate,
  getWeekViewStart,
  isMultiDaySpan,
  isToday,
  isWeekend,
  parseLocalDate,
  spanEndDateKey,
  spanStartDateKey,
  toLocalDateKey
} from './date-utils'
import { MarqueeSelectionOverlay } from './marquee-selection-overlay'
import { CalendarQuickCreateDialog } from './calendar-quick-create-dialog'
import { assignLanes } from './overlap-layout'
import { useTimeGridMarquee } from './use-time-grid-marquee'
import { useEventDrag, isEventMovable, isEventResizable } from './use-event-drag'
import { useScrollToCurrentTime } from './use-scroll-to-current-time'
import { useTabScrollRestore } from '@/hooks/use-tab-scroll-restore'
import { CALENDAR_SCROLL_KEYS } from '@/pages/calendar-view-state'
import { useWeekInfiniteScroll } from './use-week-infinite-scroll'
import { useOptionalDragContext } from '@/contexts/drag-context'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { formatHour } from '@/lib/time-format'
import { cn } from '@/lib/utils'
import type { CalendarProjectionItem } from '@/services/calendar-service'
import type { AnchorRect, CalendarEventDraft } from './types'
import { HOUR_HEIGHT } from './time-grid-constants'

const HEADER_HEIGHT = 40
const GUTTER_WIDTH = 48
const ALL_DAY_ROW_MIN_HEIGHT = 28
const ALL_DAY_CHIP_HEIGHT = 22
const ALL_DAY_CHIP_GAP = 2
const ALL_DAY_ROW_PADDING = 8
const HOURS = Array.from({ length: 24 }, (_, i) => i)
const GRID_LINE_BG =
  'repeating-linear-gradient(to bottom, transparent, transparent 47px, var(--grid-line-color) 47px, var(--grid-line-color) 48px)'
const SUNDAY_START = new Date(2020, 5, 7)

function getEventPosition(item: CalendarProjectionItem): { top: number; height: number } {
  const start = new Date(item.startAt)
  const top = start.getHours() * HOUR_HEIGHT + start.getMinutes() * (HOUR_HEIGHT / 60)
  const endMs = item.endAt ? new Date(item.endAt).getTime() : start.getTime() + 3600000
  const durationMinutes = (endMs - start.getTime()) / 60000
  return { top, height: Math.max(durationMinutes * (HOUR_HEIGHT / 60), 24) }
}

function getWeekdayLabels(locale: string, weekday: 'short' | 'narrow'): string[] {
  const formatter = new Intl.DateTimeFormat(locale, { weekday })
  return Array.from({ length: 7 }, (_, i) =>
    formatter.format(new Date(SUNDAY_START.getFullYear(), SUNDAY_START.getMonth(), 7 + i))
  )
}

interface CalendarWeekViewProps {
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
  onVisibleDayStartChange?: (dayIndex: number, startDate: string) => void
  todayRequestKey?: number
  weekStartsOn?: 0 | 1
}

export function CalendarWeekView({
  anchorDate,
  items,
  selectedItemId,
  onSelectItem,
  onDeleteItem,
  onAddToProject,
  onMoveEvent,
  onQuickSave,
  onVisibleDayStartChange,
  todayRequestKey,
  weekStartsOn = 1
}: CalendarWeekViewProps): React.JSX.Element {
  const {
    settings: { clockFormat }
  } = useGeneralSettings()
  const { t, i18n } = useT('calendar')
  const isTaskDragInFlight = useOptionalDragContext()?.dragState.isDragging ?? false

  const gridRef = useRef<HTMLDivElement>(null)
  const timeColumnRef = useRef<HTMLDivElement>(null)
  const headerScrollRef = useRef<HTMLDivElement>(null)
  const allDayScrollRef = useRef<HTMLDivElement>(null)
  const lastEmittedAnchorRef = useRef(anchorDate)
  const lastTodayRequestKeyRef = useRef(todayRequestKey)
  const lastWeekStartsOnRef = useRef(weekStartsOn)
  const weekStart = getWeekViewStart(anchorDate, weekStartsOn)

  const notifyVisibleStart = useCallback(
    (dayIndex: number) => {
      const startDate = dateFromDayIndex(dayIndex)
      lastEmittedAnchorRef.current = startDate
      onVisibleDayStartChange?.(dayIndex, startDate)
    },
    [onVisibleDayStartChange]
  )

  const { scrollContainerRef, virtualizer, visibleDayStart, scrollToDate, dateForDayIndex } =
    useWeekInfiniteScroll({
      initialDate: weekStart,
      onVisibleDayStartChange: notifyVisibleStart
    })
  const getScrollEl = useCallback(() => scrollContainerRef.current, [scrollContainerRef])

  // A new anchor (Next, Previous, a date picked elsewhere) or a new Week Starts On lands the view
  // on a whole week. The anchor this view emitted while the user scrolls freely is left alone.
  useEffect(() => {
    const weekStartsOnChanged = weekStartsOn !== lastWeekStartsOnRef.current
    lastWeekStartsOnRef.current = weekStartsOn
    if (anchorDate === lastEmittedAnchorRef.current && !weekStartsOnChanged) return undefined
    if (dayIndexFromDate(weekStart) === visibleDayStart) return undefined
    scrollToDate(weekStart, { smooth: true })
    return () => {}
  }, [anchorDate, weekStart, weekStartsOn, visibleDayStart, scrollToDate])

  useEffect(() => {
    if (todayRequestKey === lastTodayRequestKeyRef.current) return undefined
    lastTodayRequestKeyRef.current = todayRequestKey
    scrollToDate(weekStart, { smooth: false })
    return () => {}
  }, [weekStart, scrollToDate, todayRequestKey])

  useEffect(() => {
    const body = scrollContainerRef.current
    if (!body) return undefined
    const sync = (): void => {
      if (headerScrollRef.current) {
        headerScrollRef.current.scrollLeft = body.scrollLeft
      }
      if (allDayScrollRef.current) {
        allDayScrollRef.current.scrollLeft = body.scrollLeft
      }
      if (timeColumnRef.current) {
        timeColumnRef.current.scrollTop = body.scrollTop
      }
    }
    body.addEventListener('scroll', sync, { passive: true })
    sync()
    return () => body.removeEventListener('scroll', sync)
  }, [scrollContainerRef])

  const virtualItems = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()
  // Laid-out columns keyed by their local day, so span bars can be positioned
  // from dates instead of the scroller's internal index space.
  const renderedColumns = virtualItems.map((vi) => ({
    date: dateForDayIndex(vi.index),
    start: vi.start,
    size: vi.size
  }))
  const dayNames = useMemo(() => getWeekdayLabels(i18n.language, 'short'), [i18n.language])
  const dayNamesShort = useMemo(() => getWeekdayLabels(i18n.language, 'narrow'), [i18n.language])

  const getColumnElement = useCallback((dayIndex: number): HTMLElement | null => {
    const grid = gridRef.current
    if (!grid) return null
    return grid.querySelector<HTMLElement>(`[data-day-index="${dayIndex}"]`)
  }, [])

  const dateForColumn = useCallback(
    (columnIndex: number) => dateForDayIndex(columnIndex),
    [dateForDayIndex]
  )

  const { selection, isDragging, handlers, clearSelection } = useTimeGridMarquee({
    gridRef,
    scrollRef: scrollContainerRef,
    dateForColumn,
    columnCount: virtualizer.options.count,
    getColumnElement
  })

  const columnIndexAtClientX = useCallback(
    (clientX: number): number | null => {
      const grid = gridRef.current
      if (!grid) return null
      const x = clientX - grid.getBoundingClientRect().left
      for (const vi of virtualizer.getVirtualItems()) {
        if (x >= vi.start && x < vi.start + vi.size) return vi.index
      }
      return null
    },
    [virtualizer]
  )

  const { drag, startMove, startResize, wasDragged } = useEventDrag({
    gridRef,
    dateForColumn,
    columnIndexAtClientX,
    onCommit: (item, startAt, endAt) => onMoveEvent?.(item, startAt, endAt)
  })

  const handleChipClick = useCallback(
    (item: CalendarProjectionItem, rect: AnchorRect) => {
      if (wasDragged()) return
      onSelectItem?.(item, rect)
    },
    [onSelectItem, wasDragged]
  )

  const weekContainsToday = useMemo(() => {
    for (let i = 0; i < 7; i++) {
      if (isToday(dateFromDayIndex(visibleDayStart + i))) return true
    }
    return false
  }, [visibleDayStart])

  useScrollToCurrentTime(scrollContainerRef, weekContainsToday, CALENDAR_SCROLL_KEYS.week)
  // Vertical only, and no virtualizer: this container is virtualized
  // HORIZONTALLY, so its virtualizer drives scrollLeft — handing it to the
  // restore would apply a saved hour-of-day offset as a day index. The
  // horizontal position is restored by the anchor date instead, which is what
  // `useWeekInfiniteScroll` already positions from on first layout.
  useTabScrollRestore({ getScrollElement: getScrollEl, key: CALENDAR_SCROLL_KEYS.week })

  // Multi-day items leave the per-day buckets entirely: they render as one bar
  // across the columns they cover, in lanes stacked above the single-day chips.
  const { timedByDate, allDayByDate, maxAllDayPerDay, spanBars, spanLaneCount } = useMemo(() => {
    const timed = new Map<string, CalendarProjectionItem[]>()
    const allDay = new Map<string, CalendarProjectionItem[]>()
    const bars: {
      item: CalendarProjectionItem
      startDate: string
      endDate: string
      dayCount: number
      lane: number
    }[] = []
    const laneEndDate: string[] = []

    const spans = items.flatMap((item) =>
      isMultiDaySpan(item)
        ? [{ item, startDate: spanStartDateKey(item), endDate: spanEndDateKey(item) }]
        : []
    )
    spans.sort(
      (a, b) => a.startDate.localeCompare(b.startDate) || b.endDate.localeCompare(a.endDate)
    )

    for (const span of spans) {
      let lane = laneEndDate.findIndex((end) => end < span.startDate)
      if (lane === -1) lane = laneEndDate.length
      laneEndDate[lane] = span.endDate
      bars.push({
        ...span,
        dayCount: dayIndexFromDate(span.endDate) - dayIndexFromDate(span.startDate) + 1,
        lane
      })
    }

    for (const item of items) {
      if (isMultiDaySpan(item)) continue
      const dateKey = toLocalDateKey(item.startAt)
      const target = item.isAllDay ? allDay : timed
      const bucket = target.get(dateKey)
      if (bucket) {
        bucket.push(item)
      } else {
        target.set(dateKey, [item])
      }
    }
    let maxCount = 0
    for (const bucket of allDay.values()) {
      if (bucket.length > maxCount) maxCount = bucket.length
    }
    return {
      timedByDate: timed,
      allDayByDate: allDay,
      maxAllDayPerDay: maxCount,
      spanBars: bars,
      spanLaneCount: laneEndDate.length
    }
  }, [items])

  const allDayRowCount = maxAllDayPerDay + spanLaneCount
  const spanLanesHeight = spanLaneCount * (ALL_DAY_CHIP_HEIGHT + ALL_DAY_CHIP_GAP)

  const emptyAllDayRowHeight = isTaskDragInFlight ? ALL_DAY_ROW_MIN_HEIGHT : 0
  const allDayRowHeight =
    allDayRowCount === 0
      ? emptyAllDayRowHeight
      : Math.max(
          ALL_DAY_ROW_MIN_HEIGHT,
          allDayRowCount * ALL_DAY_CHIP_HEIGHT +
            Math.max(0, allDayRowCount - 1) * ALL_DAY_CHIP_GAP +
            ALL_DAY_ROW_PADDING
        )

  const [currentTimeOffset] = useState(() => {
    const now = new Date()
    return now.getHours() * HOUR_HEIGHT + now.getMinutes() * (HOUR_HEIGHT / 60)
  })

  return (
    <div
      className="flex h-full min-h-0 flex-col [--grid-line-color:var(--border)]"
      data-testid="calendar-view"
      data-view="week"
      data-anchor-date={anchorDate}
      data-visible-day-start={visibleDayStart}
    >
      <div className="flex border-b border-border">
        <div
          className="shrink-0 bg-background"
          style={{ width: GUTTER_WIDTH, height: HEADER_HEIGHT }}
        />
        <div
          ref={headerScrollRef}
          className="min-w-0 flex-1 overflow-hidden"
          style={{ height: HEADER_HEIGHT }}
        >
          <div className="relative" style={{ width: totalSize, height: HEADER_HEIGHT }}>
            {virtualItems.map((vi) => {
              const date = dateForDayIndex(vi.index)
              const isCurrent = isToday(date)
              const dayNum = parseInt(date.slice(-2), 10)
              const dayOfWeek = parseLocalDate(date).getDay()
              return (
                <div
                  key={vi.key}
                  className={cn(
                    'absolute top-0 flex items-center justify-center gap-1 bg-background',
                    isWeekend(date) && 'bg-muted/30'
                  )}
                  style={{
                    left: vi.start,
                    width: vi.size,
                    height: HEADER_HEIGHT
                  }}
                >
                  <span className="text-xs font-medium text-muted-foreground">
                    <span className="hidden @xl:inline">{dayNames[dayOfWeek]}</span>
                    <span className="@xl:hidden">{dayNamesShort[dayOfWeek]}</span>
                  </span>
                  {isCurrent ? (
                    <span className="inline-flex size-6 items-center justify-center rounded-full bg-tint text-xs font-semibold text-tint-foreground">
                      {dayNum}
                    </span>
                  ) : (
                    <span className="text-xs font-semibold text-foreground">{dayNum}</span>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {(allDayRowCount > 0 || isTaskDragInFlight) && (
        <div
          className="flex shrink-0 bg-background"
          data-testid="week-all-day-strip"
          style={{ height: allDayRowHeight }}
        >
          <div
            className="flex shrink-0 items-center justify-end border-b border-border pe-1 text-xs font-medium text-muted-foreground"
            style={{ width: GUTTER_WIDTH, height: allDayRowHeight }}
          >
            {t('time.all-day-lower')}
          </div>
          <div
            ref={allDayScrollRef}
            className="min-w-0 flex-1 overflow-hidden"
            style={{ height: allDayRowHeight }}
          >
            <div className="relative" style={{ width: totalSize, height: allDayRowHeight }}>
              {virtualItems.map((vi) => {
                const date = dateForDayIndex(vi.index)
                const dayAllDay = allDayByDate.get(date) ?? []
                return (
                  <div
                    key={vi.key}
                    data-day-index={vi.index}
                    data-date={date}
                    className={cn(
                      'absolute top-0 border-b border-e border-border bg-background',
                      isWeekend(date) && 'bg-muted/30'
                    )}
                    style={{ left: vi.start, width: vi.size, height: allDayRowHeight }}
                  >
                    <CalendarAllDayCell
                      date={date}
                      className="flex h-full flex-col gap-[2px] px-0.5 py-1"
                    >
                      {spanLanesHeight > 0 && (
                        <div aria-hidden style={{ height: spanLanesHeight }} className="shrink-0" />
                      )}
                      {dayAllDay.map((item) => (
                        <div key={item.projectionId} style={{ height: ALL_DAY_CHIP_HEIGHT }}>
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
                )
              })}

              {spanBars.map((bar) => {
                // Clip to the rendered window by date, not by day index: only
                // laid-out columns have a real x, and the virtualizer's index
                // space is an implementation detail of the scroller.
                const startColumn = renderedColumns.findIndex(
                  (column) => column.date >= bar.startDate
                )
                const endColumn = renderedColumns.findLastIndex(
                  (column) => column.date <= bar.endDate
                )
                if (startColumn === -1 || endColumn === -1 || endColumn < startColumn) return null
                const first = renderedColumns[startColumn]
                const last = renderedColumns[endColumn]
                const left = first.start
                const width = last.start + last.size - first.start
                const continuesBefore = bar.startDate < first.date
                const continuesAfter = bar.endDate > last.date
                return (
                  <div
                    key={bar.item.projectionId}
                    data-testid="calendar-span-bar"
                    data-span-days={bar.dayCount}
                    className={cn(
                      'pointer-events-auto absolute px-0.5',
                      continuesBefore && 'ps-0',
                      continuesAfter && 'pe-0'
                    )}
                    style={{
                      left,
                      width,
                      top: 4 + bar.lane * (ALL_DAY_CHIP_HEIGHT + ALL_DAY_CHIP_GAP),
                      height: ALL_DAY_CHIP_HEIGHT
                    }}
                  >
                    <CalendarItemChip
                      item={bar.item}
                      clockFormat={clockFormat}
                      isSelected={bar.item.sourceId === selectedItemId}
                      onClick={onSelectItem}
                      onDeleteItem={onDeleteItem}
                      onAddToProject={onAddToProject}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div
          ref={timeColumnRef}
          className="shrink-0 overflow-hidden bg-background"
          style={{ width: GUTTER_WIDTH }}
        >
          <div style={{ height: HOUR_HEIGHT * 24 }}>
            {HOURS.map((hour) => (
              <div
                key={hour}
                className="flex items-start justify-end pe-1"
                style={{ height: HOUR_HEIGHT }}
              >
                <span className="-translate-y-1/2 text-xs font-medium text-muted-foreground">
                  {formatHour(hour, clockFormat)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div
          ref={scrollContainerRef}
          data-calendar-scroll
          className="scrollbar-none relative min-w-0 flex-1 overflow-auto"
          data-testid="calendar-week-scroll"
        >
          <div
            ref={gridRef}
            className="relative"
            style={{ width: totalSize, height: HOUR_HEIGHT * 24 }}
          >
            {virtualItems.map((vi) => {
              const date = dateForDayIndex(vi.index)
              const dayItems = timedByDate.get(date) ?? []
              const today = isToday(date)

              return (
                // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside
                <div
                  key={vi.key}
                  data-day-index={vi.index}
                  data-date={date}
                  className={cn(
                    'absolute top-0 border-e border-border bg-background',
                    isWeekend(date) && 'bg-muted/30'
                  )}
                  style={{
                    left: vi.start,
                    width: vi.size,
                    height: HOUR_HEIGHT * 24,
                    backgroundImage: GRID_LINE_BG
                  }}
                  onMouseDown={(e) => handlers.onMouseDown(e, vi.index)}
                  onDoubleClick={(e) => handlers.onDoubleClick(e, vi.index)}
                >
                  <CalendarTimedColumnDroppable date={date} hourHeight={HOUR_HEIGHT}>
                    {assignLanes(dayItems).map(({ item, lane, laneCount }) => {
                      const pos = getEventPosition(item)
                      const widthPct = 100 / laneCount
                      const leftPct = lane * widthPct
                      const movable = isEventMovable(item)
                      const resizable = isEventResizable(item)
                      const isDraggingThis = drag?.projectionId === item.projectionId
                      return (
                        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside
                        <div
                          key={item.projectionId}
                          className={cn(
                            'absolute z-10 px-0.5',
                            movable && 'cursor-grab',
                            isDraggingThis && 'opacity-40'
                          )}
                          style={{
                            top: pos.top,
                            height: pos.height,
                            left: `${leftPct}%`,
                            width: `${widthPct}%`
                          }}
                          onMouseDown={movable ? (e) => startMove(e, item, vi.index) : undefined}
                        >
                          <CalendarItemChip
                            item={item}
                            clockFormat={clockFormat}
                            layout="block"
                            isSelected={item.sourceId === selectedItemId}
                            onClick={handleChipClick}
                            onDeleteItem={onDeleteItem}
                            onAddToProject={onAddToProject}
                          />
                          {resizable && (
                            <>
                              {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside */}
                              <div
                                className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize"
                                onMouseDown={(e) => startResize(e, item, vi.index, 'start')}
                              />
                              {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only gesture or key-interception wrapper; not itself a control, keyboard paths live on the controls inside */}
                              <div
                                className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
                                onMouseDown={(e) => startResize(e, item, vi.index, 'end')}
                              />
                            </>
                          )}
                        </div>
                      )
                    })}

                    {today && (
                      <div
                        className="pointer-events-none absolute start-0 end-0 z-20 flex items-center"
                        style={{ top: currentTimeOffset }}
                      >
                        <div className="size-2 rounded-full bg-tint shadow-[0_0_6px] shadow-tint/60" />
                        <div className="h-0.5 flex-1 bg-tint" />
                      </div>
                    )}

                    {isDragging && selection && selection.columnIndex === vi.index && (
                      <MarqueeSelectionOverlay
                        top={selection.top}
                        height={selection.height}
                        startAt={selection.startAt}
                        endAt={selection.endAt}
                        clockFormat={clockFormat}
                      />
                    )}

                    {selection && !isDragging && selection.columnIndex === vi.index && (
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
              )
            })}

            {drag &&
              (() => {
                const targetColumn = virtualItems.find((v) => v.index === drag.columnIndex)
                const draggedItem = items.find((it) => it.projectionId === drag.projectionId)
                if (!targetColumn || !draggedItem) return null
                return (
                  <div
                    className="pointer-events-none absolute z-30 px-0.5"
                    style={{
                      left: targetColumn.start,
                      width: targetColumn.size,
                      top: drag.top,
                      height: drag.height
                    }}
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
          </div>
        </div>
      </div>
    </div>
  )
}

export default CalendarWeekView
