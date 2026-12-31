import { useCallback, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Calendar2, ChevronDown, Folder, RefreshCw } from '@/lib/icons'
import {
  CalendarViewPicker,
  CalendarFilters,
  CalendarNoMatches,
  ListFilter
} from './calendar-view-picker'
import { CalendarDayView } from './calendar-day-view'
import { CalendarEventPopover, type CalendarEventReadOnlyMetadata } from './calendar-event-popover'
import { CalendarInboxSnoozePopover } from './calendar-inbox-snooze-popover'
import { CalendarNotePopover } from './calendar-note-popover'
import { CalendarMonthView } from './calendar-month-view'
import { CalendarTimelineView } from './calendar-timeline-view'
import { TimelineDisplayPopover, TimelineZoomControl } from './timeline-controls'
import { DEFAULT_TIMELINE_SETTINGS, type TimelineSettings } from './timeline-model'
import { CalendarToolbar, type CalendarWorkspaceView } from './calendar-toolbar'
import { CalendarWeekView } from './calendar-week-view'
import { CalendarYearView } from './calendar-year-view'
import type { AnchorRect, CalendarEventDraft } from './types'
import {
  refreshGoogleCalendarProvider,
  type CalendarProjectionItem,
  type CalendarProjectionVisualType,
  type CalendarSourceRecord
} from '@/services/calendar-service'
import { VISUAL_TYPE_META, VISUAL_TYPE_ORDER } from './visual-type-meta'
import { createLogger } from '@/lib/logger'
import { groupSourcesByProvider } from '@/lib/calendar-source-groups'
import { useProviderGroupLabel } from './use-provider-group-label'

const log = createLogger('CalendarShell')

const ignoreTimelineSettings = (): void => {}

interface CalendarShellProps {
  view: CalendarWorkspaceView
  anchorDate: string
  items: CalendarProjectionItem[]
  importedSources: CalendarSourceRecord[]
  isLoading: boolean
  showMemryItems: boolean
  showImportedCalendars: boolean
  selectedImportedSourceIds: string[]
  selectedVisualTypes: CalendarProjectionVisualType[]
  selectedItemId: string | null
  popoverState: {
    mode: 'create' | 'edit'
    eventId?: string | null
    draft: CalendarEventDraft
    anchorRect: AnchorRect
    /** M5: rich read-only metadata surfaced below the editor in edit mode. */
    readOnlyMetadata?: CalendarEventReadOnlyMetadata
  } | null
  inboxSnoozePopoverState: {
    item: CalendarProjectionItem
    anchorRect: AnchorRect
  } | null
  onInboxSnoozeOpenInInbox: (itemId: string) => void
  onInboxSnoozeUnsnooze: (itemId: string) => void | Promise<void>
  onInboxSnoozeReschedule: (itemId: string, snoozeUntil: string) => void | Promise<void>
  onInboxSnoozePopoverDismiss: () => void
  notePopoverState: {
    item: CalendarProjectionItem
    anchorRect: AnchorRect
  } | null
  onNoteOpen: (noteId: string, anchorId?: string | null) => void
  onNotePopoverDismiss: () => void
  isSaving: boolean
  onViewChange: (view: CalendarWorkspaceView) => void
  onPrevious: () => void
  onNext: () => void
  onToday: () => void
  todayRequestKey?: number
  onCreateEvent: (anchorRect: AnchorRect) => void
  onSearchJump: (item: CalendarProjectionItem) => void
  onToggleMemryItems: () => void
  onToggleImportedCalendars: () => void
  onToggleImportedSource: (sourceId: string) => void
  onToggleVisualType: (visualType: CalendarProjectionVisualType) => void
  onSelectItem: (item: CalendarProjectionItem, rect: AnchorRect) => void
  onSelectTask?: (taskId: string, rect: AnchorRect) => void
  weekStartsOn?: 0 | 1
  timelineSettings?: TimelineSettings
  onTimelineSettingsChange?: (
    next: TimelineSettings | ((previous: TimelineSettings) => TimelineSettings)
  ) => void
  onDeleteItem?: (item: CalendarProjectionItem) => void
  onAddToProject?: (eventId: string) => void
  onMoveEvent?: (
    item: CalendarProjectionItem,
    startAt: string,
    endAt: string
  ) => void | Promise<void>
  onPopoverDismiss: () => void
  onPopoverDraftChange: (draft: CalendarEventDraft) => void
  onPopoverSave: () => void | Promise<void>
  onAnchorChange?: (date: string) => void
  onWeekVisibleRangeChange?: (startDate: string) => void
  onQuickSave?: (draft: CalendarEventDraft) => void | Promise<void>
  invitation?: React.ReactNode
}

// One key per rendered period: prev/next remounts the grid. Week is keyed on
// view only — its infinite scroller handles anchor changes itself.
const PERIOD_KEY: Record<CalendarWorkspaceView, (anchorDate: string) => string> = {
  day: (anchorDate) => `day:${anchorDate}`,
  week: () => 'week',
  month: (anchorDate) => `month:${anchorDate.slice(0, 7)}`,
  year: (anchorDate) => `year:${anchorDate.slice(0, 4)}`,
  // Timeline scrolls continuously and slides its own window, like week.
  timeline: () => 'timeline'
}

function RefreshCalendarButton() {
  const [isRefreshing, setIsRefreshing] = useState(false)
  const { t } = useT('calendar')
  const handleRefreshGoogle = async (): Promise<void> => {
    if (isRefreshing) return
    setIsRefreshing(true)
    try {
      const result = await refreshGoogleCalendarProvider()
      if (!result.success && result.error) {
        log.warn('Google Calendar refresh failed', { error: result.error })
      }
    } catch (error) {
      log.warn('Google Calendar refresh threw', { error })
    } finally {
      setIsRefreshing(false)
    }
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-9 rounded-lg"
      aria-label={t('filter.refresh-google-calendars')}
      disabled={isRefreshing}
      onClick={() => {
        void handleRefreshGoogle()
      }}
    >
      <RefreshCw className={`size-5${isRefreshing ? ' animate-spin' : ''}`} />
    </Button>
  )
}

export function CalendarShell({
  view,
  anchorDate,
  items,
  importedSources,
  isLoading,
  showMemryItems,
  showImportedCalendars,
  selectedImportedSourceIds,
  selectedVisualTypes,
  selectedItemId,
  popoverState,
  inboxSnoozePopoverState,
  onInboxSnoozeOpenInInbox,
  onInboxSnoozeUnsnooze,
  onInboxSnoozeReschedule,
  onInboxSnoozePopoverDismiss,
  notePopoverState,
  onNoteOpen,
  onNotePopoverDismiss,
  isSaving,
  onViewChange,
  onPrevious,
  onNext,
  onToday,
  todayRequestKey,
  onCreateEvent,
  onSearchJump,
  onToggleMemryItems,
  onToggleImportedCalendars,
  onToggleImportedSource,
  onToggleVisualType,
  onSelectItem,
  onSelectTask,
  weekStartsOn = 1,
  timelineSettings = DEFAULT_TIMELINE_SETTINGS,
  onTimelineSettingsChange = ignoreTimelineSettings,
  onDeleteItem,
  onAddToProject,
  onMoveEvent,
  onPopoverDismiss,
  onPopoverDraftChange,
  onPopoverSave,
  onAnchorChange,
  onWeekVisibleRangeChange,
  onQuickSave,
  invitation
}: CalendarShellProps): React.JSX.Element {
  const viewProps = { anchorDate, items, selectedItemId, onSelectItem }
  const chipViewProps = { ...viewProps, onDeleteItem, onAddToProject }
  const { t } = useT('calendar')
  const groupLabel = useProviderGroupLabel()

  // Scroll-edge state for the floating chrome: true once content is beneath it.
  // Views own their scroll containers (marked data-calendar-scroll); capture-phase
  // listening reaches them all without prop drilling.
  const [isScrolled, setIsScrolled] = useState(false)
  const handleScrollCapture = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const target = e.target
    if (!(target instanceof HTMLElement) || !target.hasAttribute('data-calendar-scroll')) return
    setIsScrolled(target.scrollTop > 0)
  }, [])

  const viewKey = PERIOD_KEY[view](anchorDate)
  const [renderedKey, setRenderedKey] = useState(viewKey)
  if (renderedKey !== viewKey) {
    // New period/view mounts unscrolled — drop the chrome edge with it
    setIsScrolled(false)
    setRenderedKey(viewKey)
  }

  const [filterOpen, setFilterOpen] = useState(false)
  const [editName, setEditName] = useState<string>()
  const edit = (name?: string) => {
    setEditName(name)
    setFilterOpen(true)
  }
  const filterPopover = (
    <Popover
      open={filterOpen}
      onOpenChange={(value) => {
        setEditName(undefined)
        setFilterOpen(value)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-9 rounded-lg"
          aria-label={t('filter.filter-calendars')}
        >
          <ListFilter />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-[min(80vh,var(--radix-popover-content-available-height))] w-96 overflow-y-auto rounded-xl p-5"
      >
        <CalendarFilters initialName={editName} close={() => setFilterOpen(false)}>
          <div className="text-sm">
            <details className="border-b">
              <summary className="flex cursor-pointer items-center gap-2 py-2">
                <Folder className="size-4" />
                <span>{t('filter.sources')}</span>
                <span className="ms-auto text-tint">
                  {showMemryItems &&
                  showImportedCalendars &&
                  importedSources.length === selectedImportedSourceIds.length
                    ? t('scope.any')
                    : Number(showMemryItems) +
                      (showImportedCalendars ? selectedImportedSourceIds.length : 0)}
                </span>
                <ChevronDown className="size-3" />
              </summary>
              <div className="space-y-3 pb-3">
                <div className="space-y-3">
                  <label className="flex items-center justify-between gap-3 text-sm text-foreground">
                    <span>{t('filter.memry-items')}</span>
                    <Checkbox
                      aria-label={t('filter.memry-items')}
                      checked={showMemryItems}
                      onCheckedChange={onToggleMemryItems}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 text-sm text-foreground">
                    <span>{t('filter.imported-calendars')}</span>
                    <Checkbox
                      aria-label={t('filter.imported-calendars')}
                      checked={showImportedCalendars}
                      onCheckedChange={onToggleImportedCalendars}
                    />
                  </label>
                </div>

                {groupSourcesByProvider(importedSources).map((group) => (
                  <div
                    key={group.provider}
                    className="space-y-3"
                    data-testid={`calendar-filter-provider-${group.provider}`}
                  >
                    <h3 className="text-xs font-medium text-muted-foreground">
                      {groupLabel(group.provider)}
                    </h3>
                    {group.sources.map((source) => (
                      <label
                        key={source.id}
                        data-testid={`calendar-filter-source-${source.id}`}
                        className="flex items-center justify-between gap-3 text-sm text-foreground"
                      >
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate">{source.title}</span>
                          {!source.isSelected && (
                            <span className="text-xs text-muted-foreground">
                              {t('filter.not-syncing')}
                            </span>
                          )}
                        </span>
                        <Checkbox
                          className="shrink-0"
                          aria-label={source.title}
                          checked={selectedImportedSourceIds.includes(source.id)}
                          disabled={!showImportedCalendars}
                          onCheckedChange={() => onToggleImportedSource(source.id)}
                        />
                      </label>
                    ))}
                  </div>
                ))}
              </div>
            </details>
            <details>
              <summary className="flex cursor-pointer items-center gap-2 py-2">
                <Calendar2 className="size-4" />
                {t('filter.event-types')}
                <span className="ms-auto text-tint">
                  {selectedVisualTypes.length === VISUAL_TYPE_ORDER.length
                    ? t('scope.any')
                    : selectedVisualTypes.length}
                </span>
                <ChevronDown className="size-3" />
              </summary>
              <div className="space-y-3">
                {VISUAL_TYPE_ORDER.map((visualType) => {
                  const meta = VISUAL_TYPE_META[visualType]
                  const label = t(meta.labelKey)
                  return (
                    <label
                      key={visualType}
                      className="flex items-center justify-between gap-3 text-sm text-foreground"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="size-3 rounded-full ring-1 ring-border"
                          style={meta.swatchStyle}
                        />
                        {label}
                      </span>
                      <Checkbox
                        aria-label={label}
                        checked={selectedVisualTypes.includes(visualType)}
                        onCheckedChange={() => onToggleVisualType(visualType)}
                      />
                    </label>
                  )
                })}
              </div>
            </details>
          </div>
        </CalendarFilters>
      </PopoverContent>
    </Popover>
  )

  const toolbarActions = (
    <>
      {view !== 'timeline' && importedSources.length > 0 && <RefreshCalendarButton />}
      {filterPopover}
    </>
  )

  const viewElements: Record<CalendarWorkspaceView, React.JSX.Element> = {
    day: <CalendarDayView {...chipViewProps} onMoveEvent={onMoveEvent} onQuickSave={onQuickSave} />,
    week: (
      <CalendarWeekView
        {...chipViewProps}
        onMoveEvent={onMoveEvent}
        todayRequestKey={todayRequestKey}
        weekStartsOn={weekStartsOn}
        onQuickSave={onQuickSave}
        onVisibleDayStartChange={(_, startDate) => onWeekVisibleRangeChange?.(startDate)}
      />
    ),
    month: <CalendarMonthView {...chipViewProps} onQuickSave={onQuickSave} />,
    year: (
      <CalendarYearView
        {...viewProps}
        onViewChange={onViewChange}
        onAnchorChange={onAnchorChange}
      />
    ),
    timeline: (
      <CalendarTimelineView
        anchorDate={anchorDate}
        weekStartsOn={weekStartsOn}
        settings={timelineSettings}
        items={items}
        openItemId={selectedItemId}
        todayRequestKey={todayRequestKey}
        onAnchorChange={onAnchorChange}
        onSettingsChange={onTimelineSettingsChange}
        onOpenTask={onSelectTask}
        onOpenEvent={onSelectItem}
      />
    )
  }

  return (
    <div
      className="@container relative flex h-full min-h-0 flex-col bg-background"
      data-testid="calendar-page"
      onScrollCapture={handleScrollCapture}
    >
      {/* Floating chrome — translucent material; the year grid scrolls beneath it */}
      <div
        data-scrolled={isScrolled || undefined}
        className="page-chrome absolute inset-x-0 top-0 z-30"
      >
        <CalendarToolbar
          view={view}
          anchorDate={anchorDate}
          onViewChange={onViewChange}
          onPrevious={onPrevious}
          onNext={onNext}
          onToday={onToday}
          onCreateEvent={onCreateEvent}
          onSearchJump={onSearchJump}
          leadingActions={<CalendarViewPicker edit={edit} />}
          extraActions={toolbarActions}
        />
      </div>

      {!isLoading && !items.length && view !== 'timeline' && <CalendarNoMatches edit={edit} />}
      {/* Year owns its offset inside the scroller so months pass under the chrome */}
      <div className={cn('min-h-0 flex-1 overflow-x-clip', view !== 'year' && 'pt-12')}>
        {isLoading ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            {t('state.loading-calendar')}
          </div>
        ) : (
          <div key={viewKey} className="flex h-full min-h-0 flex-col">
            {view === 'timeline' && (
              <div className="flex h-12 shrink-0 items-center justify-between border-y px-6">
                <TimelineZoomControl
                  zoom={timelineSettings.zoom}
                  onChange={(zoom) => onTimelineSettingsChange((current) => ({ ...current, zoom }))}
                />
                <TimelineDisplayPopover
                  settings={timelineSettings}
                  onChange={onTimelineSettingsChange}
                />
              </div>
            )}
            <div className="min-h-0 flex-1">{viewElements[view]}</div>
          </div>
        )}
      </div>

      {!isLoading && !popoverState && importedSources.length === 0 && invitation}

      {popoverState && (
        <CalendarEventPopover
          anchorRect={popoverState.anchorRect}
          mode={popoverState.mode}
          eventId={popoverState.eventId}
          draft={popoverState.draft}
          isSaving={isSaving}
          onDraftChange={onPopoverDraftChange}
          onSave={onPopoverSave}
          onDismiss={onPopoverDismiss}
          readOnlyMetadata={popoverState.readOnlyMetadata}
          onOpenNote={onNoteOpen}
        />
      )}

      {inboxSnoozePopoverState && (
        <CalendarInboxSnoozePopover
          item={inboxSnoozePopoverState.item}
          anchorRect={inboxSnoozePopoverState.anchorRect}
          onOpenInInbox={onInboxSnoozeOpenInInbox}
          onUnsnooze={onInboxSnoozeUnsnooze}
          onReschedule={onInboxSnoozeReschedule}
          onDismiss={onInboxSnoozePopoverDismiss}
        />
      )}

      {notePopoverState && (
        <CalendarNotePopover
          item={notePopoverState.item}
          anchorRect={notePopoverState.anchorRect}
          onOpenNote={onNoteOpen}
          onDismiss={onNotePopoverDismiss}
        />
      )}
    </div>
  )
}

export default CalendarShell
