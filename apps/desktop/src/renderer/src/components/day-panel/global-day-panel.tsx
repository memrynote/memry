import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { getI18n } from 'react-i18next'
import { cn } from '@/lib/utils'
import { SidebarTabs } from '@/agent-chat/sidebar-tabs'
import { TabBarAction } from '@/components/tabs/tab-bar-action'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  useDayPanel,
  DAY_PANEL_WIDTH_DEFAULT_PX,
  DAY_PANEL_WIDTH_MIN_PX,
  DAY_PANEL_WIDTH_MAX_PX
} from '@/contexts/day-panel-context'
import { PanelRightIcon } from '@/lib/icons'
import { useTabActions, useActiveTab } from '@/contexts/tabs'
import { useCalendarView } from '@/contexts/calendar-view-context'
import { DatePickerCalendar } from '@/components/tasks/date-picker-calendar'
import { JournalDayPanel } from '@/components/journal'
import { useJournalHeatmap } from '@/hooks/use-journal'
import { useCalendarRange } from '@/hooks/use-calendar-range'
import { useToday } from '@/hooks/use-today'
import {
  useCalendarPreferences,
  resolveDayCellClickBehavior,
  weekStartsOnFromSettings
} from '@/hooks/use-calendar-preferences'
import {
  addLocalDays,
  getMonthGridDays,
  toStartOfLocalDayIso
} from '@/components/calendar/date-utils'
import { CalendarInvitation } from '@/components/calendar/calendar-invitation'
import { dayPanelScope, matchesScope } from '@/components/calendar/calendar-scope'
import { buildDayDots } from '@/components/calendar/day-dots'
import { buildDaySummaries } from '@/components/calendar/day-summary'
import { formatDateToISO, parseISODate, getTodayString } from '@/lib/journal-utils'
import { useT } from '@memry/i18n/renderer'
import { useFeatureFlags } from '@/hooks/use-feature-flags'

interface GlobalDayPanelProps {
  className?: string
}

const LazyAgentPane = lazy(async () => ({
  default: (await import('@/agent-chat/agent-pane')).AgentPane
}))

const DAY_PANEL_KEYBOARD_STEP_PX = 16

function isRtlDirection(): boolean {
  return document.documentElement.dir === 'rtl' || getI18n().dir() === 'rtl'
}

function DayPanelResizeRail() {
  const { t: tPhaseF } = useT('common')
  const { getWidth, setWidth, setIsResizing } = useDayPanel()
  const startXRef = useRef(0)
  const startWidthRef = useRef(0)
  const hasDraggedRef = useRef(false)
  const cleanupResizeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cleanupResizeRef.current?.()
    }
  }, [])

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      cleanupResizeRef.current?.()
      startXRef.current = e.clientX
      startWidthRef.current = getWidth()
      hasDraggedRef.current = false
      setIsResizing(true)

      const sign = isRtlDirection() ? -1 : 1
      let didFinish = false

      function finishResize(): void {
        if (didFinish) return
        didFinish = true
        cleanupResizeRef.current = null
        document.removeEventListener('mousemove', onMouseMove)
        document.removeEventListener('mouseup', onMouseUp)
        window.removeEventListener('blur', onWindowBlur)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        setIsResizing(false)
      }

      const onMouseMove = (moveEvent: MouseEvent): void => {
        const delta = moveEvent.clientX - startXRef.current
        if (Math.abs(delta) > 2) hasDraggedRef.current = true
        const maxWidth = Math.min(DAY_PANEL_WIDTH_MAX_PX, window.innerWidth * 0.5)
        const newWidth = Math.min(
          maxWidth,
          Math.max(DAY_PANEL_WIDTH_MIN_PX, startWidthRef.current - sign * delta)
        )
        setWidth(newWidth)
      }

      const onMouseUp = (): void => {
        finishResize()
      }

      const onWindowBlur = (): void => {
        finishResize()
      }

      cleanupResizeRef.current = finishResize
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      document.addEventListener('mousemove', onMouseMove)
      document.addEventListener('mouseup', onMouseUp)
      window.addEventListener('blur', onWindowBlur)
    },
    [getWidth, setWidth, setIsResizing]
  )

  const handleDoubleClick = useCallback(() => {
    setWidth(DAY_PANEL_WIDTH_DEFAULT_PX)
  }, [setWidth])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Home') {
        e.preventDefault()
        setWidth(DAY_PANEL_WIDTH_DEFAULT_PX)
        return
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      const sign = isRtlDirection() ? -1 : 1
      const delta =
        e.key === 'ArrowRight' ? DAY_PANEL_KEYBOARD_STEP_PX : -DAY_PANEL_KEYBOARD_STEP_PX
      const maxWidth = Math.min(DAY_PANEL_WIDTH_MAX_PX, window.innerWidth * 0.5)
      const nextWidth = Math.min(
        maxWidth,
        Math.max(DAY_PANEL_WIDTH_MIN_PX, getWidth() - sign * delta)
      )
      setWidth(nextWidth)
    },
    [getWidth, setWidth]
  )

  return (
    <button
      type="button"
      aria-label={tPhaseF('phaseF.componentsDayPanelGlobalDayPanel.resizeDayPanel')}
      tabIndex={-1}
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      title={tPhaseF('phaseF.componentsDayPanelGlobalDayPanel.dragToResizeDoubleClickToReset')}
      className="absolute inset-y-0 start-0 z-20 w-4 -translate-x-1/2 rtl:translate-x-1/2 cursor-col-resize after:absolute after:inset-y-0 after:start-1/2 after:w-[2px] hover:after:bg-sidebar-border"
    />
  )
}

export function GlobalDayPanel({ className }: GlobalDayPanelProps) {
  const { isOpen, isResizing, getWidth, subscribeWidth } = useDayPanel()
  const containerRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return undefined
    if (!isOpen) {
      el.style.width = '0px'
      return undefined
    }
    const sync = (width: number): void => {
      el.style.width = `${width}px`
    }
    sync(getWidth())
    return subscribeWidth(sync)
  }, [isOpen, getWidth, subscribeWidth])

  return (
    <div
      ref={containerRef}
      data-slot="day-panel-container"
      style={{ width: isOpen ? `${getWidth()}px` : 0 }}
      className={cn(
        // Pinned inside the workspace card (SidebarInset is `relative` and clips to
        // its radius), not to the window: the card's rounded edge wraps it too.
        'absolute top-0 bottom-0 end-0 z-10',
        !isResizing && 'transition-[width] duration-200 ease-linear',
        'flex flex-col border-s border-border bg-background',
        className
      )}
    >
      {isOpen && <GlobalDayPanelContent />}
    </div>
  )
}

function GlobalDayPanelContent(): React.JSX.Element {
  const { t, i18n } = useT('journal')
  const { t: tCommon } = useT('common')
  const { selectedDate, setDate, toggle, getWidth, subscribeWidth } = useDayPanel()
  const { openTab } = useTabActions()
  const innerRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = innerRef.current
    if (!el) return undefined
    const sync = (width: number): void => {
      el.style.width = `${width}px`
    }
    sync(getWidth())
    return subscribeWidth(sync)
  }, [getWidth, subscribeWidth])
  const activeTab = useActiveTab()
  const { setAnchorDate } = useCalendarView()
  const { settings: calendarPrefs } = useCalendarPreferences()
  const { isEnabled } = useFeatureFlags()
  const isCalendarTabActive = activeTab?.type === 'calendar'

  const viewState = isCalendarTabActive ? activeTab.viewState : undefined
  const scope = useMemo(() => dayPanelScope(viewState), [viewState])

  const [hoveredEvent, setHoveredEvent] = useState<{ date: string; color: string | null }>({
    date: selectedDate,
    color: null
  })
  const hoveredEventColor = hoveredEvent.date === selectedDate ? hoveredEvent.color : null

  const handleHoverColor = useCallback(
    (color: string | null) => {
      setHoveredEvent((prev) => {
        if (prev.date === selectedDate && prev.color === color) return prev
        return { date: selectedDate, color }
      })
    },
    [selectedDate]
  )

  const today = useToday()
  const selectedDateObj = parseISODate(selectedDate)
  const dayPanelLabel =
    selectedDate === today
      ? t('date.relative.today')
      : selectedDateObj.toLocaleDateString(i18n.language, { month: 'short', day: 'numeric' })
  const currentYear = selectedDateObj.getFullYear()
  const { data: heatmapData } = useJournalHeatmap(currentYear)

  const monthRangeInput = useMemo(() => {
    const gridDays = getMonthGridDays(selectedDate)
    const first = gridDays[0]
    const last = gridDays[gridDays.length - 1]
    return {
      startAt: toStartOfLocalDayIso(first),
      endAt: toStartOfLocalDayIso(addLocalDays(last, 1)),
      includeUnselectedSources: !isCalendarTabActive
    }
  }, [selectedDate, isCalendarTabActive])

  const { items } = useCalendarRange(monthRangeInput)
  const eventItems = useMemo(
    () => (scope ? items.filter((item) => matchesScope(item, scope)) : items),
    [items, scope]
  )

  const journalActivityData = useMemo(() => {
    const map: Record<string, number> = {}
    for (const entry of heatmapData) {
      map[entry.date] = entry.level
    }
    return map
  }, [heatmapData])

  const dayDotsData = useMemo(
    () => (isEnabled('calendar') ? buildDayDots(eventItems) : {}),
    [isEnabled, eventItems]
  )

  // Per-day rollup for the day-cell hover summary (notes/journal/tasks/events/reminders).
  const daySummaryData = useMemo(
    () =>
      isEnabled('calendar') ? buildDaySummaries(eventItems, scope ? {} : journalActivityData) : {},
    [isEnabled, eventItems, journalActivityData, scope]
  )

  const navigateToJournal = useCallback(
    (date: string) => {
      openTab({
        type: 'journal',
        title: 'Journal',
        icon: 'book-open',
        path: '/journal',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false,
        viewState: { date }
      })
    },
    [openTab]
  )

  const navigateToCalendar = useCallback(
    (date: string) => {
      setAnchorDate(date)
      if (isCalendarTabActive) return
      openTab({
        type: 'calendar',
        title: 'Calendar',
        icon: 'calendar',
        path: '/calendar',
        isPinned: false,
        isModified: false,
        isPreview: false,
        isDeleted: false
      })
    },
    [isCalendarTabActive, openTab, setAnchorDate]
  )

  const handleDateSelect = useCallback(
    (date: Date | undefined) => {
      if (!date) return
      const iso = formatDateToISO(date)
      setDate(iso)
      const target = resolveDayCellClickBehavior(calendarPrefs, isCalendarTabActive)
      if (target === 'calendar') {
        navigateToCalendar(iso)
        return
      }
      navigateToJournal(iso)
    },
    [calendarPrefs, isCalendarTabActive, setDate, navigateToCalendar, navigateToJournal]
  )

  const handleTodayClick = useCallback(() => {
    const todayString = getTodayString()
    setDate(todayString)
    const target = resolveDayCellClickBehavior(calendarPrefs, isCalendarTabActive)
    if (target === 'calendar') {
      navigateToCalendar(todayString)
      return
    }
    navigateToJournal(todayString)
  }, [calendarPrefs, isCalendarTabActive, setDate, navigateToCalendar, navigateToJournal])

  const endAccessory = useMemo(
    () => (
      <TooltipProvider delayDuration={300}>
        <TabBarAction
          icon={<PanelRightIcon className="w-4 h-4 text-tint transition-colors duration-150" />}
          tooltip={tCommon('phaseF.componentsTabsTabBarWithDrag.dayPanel')}
          onClick={toggle}
          isActive
        />
      </TooltipProvider>
    ),
    [tCommon, toggle]
  )

  return (
    <div
      ref={innerRef}
      data-slot="day-panel-inner"
      style={{ width: `${getWidth()}px` }}
      className={cn('relative flex h-full flex-col', 'transition-opacity duration-200 opacity-100')}
    >
      <DayPanelResizeRail />

      <SidebarTabs dayLabel={dayPanelLabel} endAccessory={endAccessory}>
        {{
          day: (
            <div className="h-full overflow-y-auto pt-4">
              <div className="px-4 pb-4">
                <DatePickerCalendar
                  selected={selectedDateObj}
                  onSelect={handleDateSelect}
                  activityData={isCalendarTabActive ? undefined : journalActivityData}
                  dayDots={dayDotsData}
                  daySummary={daySummaryData}
                  hoveredEventColor={hoveredEventColor}
                  className="w-full"
                  showWeekNumbers
                  weekStartsOn={weekStartsOnFromSettings(calendarPrefs)}
                  onTodayClick={handleTodayClick}
                />
              </div>
              <div className="mx-4 h-px bg-border" />
              <div className="p-4">
                {!isCalendarTabActive && isEnabled('calendar') && <CalendarInvitation compact />}
                <JournalDayPanel
                  date={selectedDate}
                  onHoverColor={handleHoverColor}
                  scope={scope}
                />
              </div>
            </div>
          ),
          agent: (
            <Suspense fallback={null}>
              <LazyAgentPane />
            </Suspense>
          )
        }}
      </SidebarTabs>
    </div>
  )
}

export default GlobalDayPanel
