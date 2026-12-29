import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { useTasksContext } from '@/contexts/tasks'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { useTabViewState } from '@/hooks/use-tab-view-state'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from '@/lib/icons'
import type { ClockFormat } from '@/lib/time-format'
import { cn } from '@/lib/utils'
import type { Project } from '@/data/tasks-data'
import {
  buildAllRows,
  daysLeft,
  sortAllRows,
  type AllRow,
  type AllRowsInput,
  type AllSort,
  type AllSortKey
} from '../all-rows'
import { PROJECT_VIEW_STATE_KEYS, parseAllSort } from '../project-view-state'
import { EventRow } from '../rows/event-row'
import { NoteRow } from '../rows/note-row'
import { TaskRow } from '../rows/task-row'
import type { HubHandlers } from './hub-handlers'
import {
  getRootFontScale,
  HUB_ROW_ESTIMATE_PX,
  PROJECT_HUB_VIRTUALIZE_THRESHOLD,
  useHubListKeyboardNav,
  useProjectHubVirtualizer,
  type NavigableHubRow
} from './hub-virtual'

const DUE_SOON_DAYS = 3

export type AllTabSource = Omit<AllRowsInput, 'now' | 'showDone'>

interface AllTabProps {
  source: AllTabSource
  showDone: boolean
  handlers: HubHandlers
}

const nextSort = (current: AllSort | null, key: AllSortKey): AllSort | null => {
  if (current?.key !== key) return { key, dir: 'asc' }
  return current.dir === 'asc' ? { key, dir: 'desc' } : null
}

const SortButton = ({
  label,
  sortKey,
  sort,
  onSort
}: {
  label: string
  sortKey: AllSortKey
  sort: AllSort | null
  onSort: (key: AllSortKey) => void
}): React.JSX.Element => {
  const active = sort?.key === sortKey
  const Arrow = sort?.dir === 'desc' ? ArrowDown : ArrowUp
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      // oxlint-disable-next-line jsx-a11y/role-supports-aria-props -- aria-sort on sortable header button; no columnheader element in this layout
      aria-sort={active ? (sort?.dir === 'asc' ? 'ascending' : 'descending') : undefined}
      className={cn(
        'flex items-center gap-1 text-xs font-semibold tracking-[0.02em] hover:text-foreground',
        active ? 'text-foreground' : 'text-muted-foreground'
      )}
    >
      {label}
      {active ? <Arrow className="size-3" aria-hidden="true" /> : null}
    </button>
  )
}

const DaysLeft = ({ row, now }: { row: AllRow; now: Date }): React.JSX.Element => {
  const { t } = useT('tasks')
  if (!row.due || row.isDone) return <span aria-hidden="true" />
  const days = daysLeft(row.due, now)
  if (days < 0) {
    return <span className="text-destructive">{t('projectHub.all.overdue', { count: -days })}</span>
  }
  return (
    <span
      className={cn(
        'rounded px-1.5 tabular-nums',
        days <= DUE_SOON_DAYS ? 'bg-tint-light text-tint-ink' : 'text-muted-foreground'
      )}
    >
      {t('projectHub.all.daysLeft', { count: days })}
    </span>
  )
}

interface AllRowItemProps {
  row: AllRow
  isSorted: boolean
  isCollapsed: boolean
  now: Date
  taskProject: Project
  handlers: HubHandlers
  clockFormat: ClockFormat
  ariaSetSize?: number
  ariaPosInSet?: number
  onToggleCollapsed: (noteId: string) => void
}

const AllRowItem = memo(function AllRowItem({
  row,
  isSorted,
  isCollapsed,
  now,
  taskProject,
  handlers,
  clockFormat,
  ariaSetSize,
  ariaPosInSet,
  onToggleCollapsed
}: AllRowItemProps): React.JSX.Element {
  const { t } = useT('tasks')
  const nested = !isSorted && row.parentNoteId !== null
  const hasChildren = !isSorted && row.taskSummary !== null

  return (
    <div
      data-hub-row-key={row.key}
      className="flex items-center rounded-md transition-colors duration-150 hover:bg-muted"
    >
      {!isSorted ? (
        <span
          className={cn(
            'flex w-4 shrink-0 justify-center self-stretch items-center',
            nested && 'ms-8 border-s border-border'
          )}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-expanded={!isCollapsed}
              aria-label={t(isCollapsed ? 'projectHub.all.expand' : 'projectHub.all.collapse', {
                title: row.title
              })}
              onClick={() => onToggleCollapsed(row.id)}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground"
            >
              {isCollapsed ? (
                <ChevronRight className="size-3 rtl:rotate-180" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3" aria-hidden="true" />
              )}
            </button>
          ) : null}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        {row.task ? (
          <TaskRow
            task={row.task}
            project={taskProject}
            onOpen={handlers.onOpenTask}
            onStatusChange={handlers.onStatusChange}
            onPriorityChange={handlers.onPriorityChange}
            showDue={false}
            ariaSetSize={ariaSetSize}
            ariaPosInSet={ariaPosInSet}
          />
        ) : row.note ? (
          <NoteRow
            note={row.note}
            onOpen={handlers.onOpenNote}
            onIconChange={handlers.onNoteIconChange}
            onColorChange={handlers.onNoteIconColorChange}
            ariaSetSize={ariaSetSize}
            ariaPosInSet={ariaPosInSet}
          />
        ) : row.event ? (
          <EventRow
            event={row.event}
            onOpen={handlers.onOpenEvent}
            clockFormat={clockFormat}
            ariaSetSize={ariaSetSize}
            ariaPosInSet={ariaPosInSet}
          />
        ) : null}
      </div>
      <span className="flex w-24 shrink-0 justify-end pe-2 text-[11px] tabular-nums">
        <DaysLeft row={row} now={now} />
      </span>
    </div>
  )
})

/**
 * The project's All tab: notes with their tasks under them, loose tasks and events,
 * in the Overview's own rows so every list in the hub reads the same.
 */
export const AllTab = ({ source, showDone, handlers }: AllTabProps): React.JSX.Element => {
  const { t } = useT('tasks')
  const { projects } = useTasksContext()
  const {
    settings: { clockFormat }
  } = useGeneralSettings()
  const [sort, setSort] = useTabViewState<AllSort | null>({
    key: PROJECT_VIEW_STATE_KEYS.allSort,
    defaultValue: null,
    parse: parseAllSort
  })
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const listRef = useRef<HTMLDivElement>(null)

  const [now] = useState(() => new Date())

  const builtRows = useMemo(
    () => buildAllRows({ ...source, now, showDone }),
    [source, now, showDone]
  )

  const rows = useMemo(() => {
    if (sort) return sortAllRows(builtRows, sort)
    if (collapsed.size === 0) return builtRows
    return builtRows.filter((row) => !row.parentNoteId || !collapsed.has(row.parentNoteId))
  }, [builtRows, sort, collapsed])

  const projectById = useMemo(() => {
    const map = new Map<string, Project>()
    for (const candidate of projects) map.set(candidate.id, candidate)
    return map
  }, [projects])

  const toggleCollapsed = useCallback((noteId: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(noteId)) next.add(noteId)
      return next
    })
  }, [])

  const isVirtualized = builtRows.length > PROJECT_HUB_VIRTUALIZE_THRESHOLD
  const estimatedRowHeight = Math.round(HUB_ROW_ESTIMATE_PX * getRootFontScale())
  const estimateSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows])

  const virtualizer = useProjectHubVirtualizer({
    enabled: isVirtualized,
    count: rows.length,
    containerRef: listRef,
    estimateSize,
    getItemKey
  })

  const navigableRows = useMemo<NavigableHubRow[]>(
    () => rows.map((row, index) => ({ key: row.key, virtualIndex: index })),
    [rows]
  )

  useHubListKeyboardNav({
    containerRef: listRef,
    items: navigableRows,
    isVirtualized,
    virtualizer
  })

  const isSorted = sort !== null

  return (
    <div className="px-4 py-3 pb-6">
      <div className="mb-1 flex items-center rounded-md bg-muted px-2 py-2">
        <div className={cn('flex-1', !isSorted && 'ps-4')}>
          <SortButton
            label={t('projectHub.all.columns.title')}
            sortKey="title"
            sort={sort}
            onSort={(key) => setSort(nextSort(sort, key))}
          />
        </div>
        <div className="flex w-24 shrink-0 justify-end">
          <SortButton
            label={t('projectHub.all.columns.daysLeft')}
            sortKey="due"
            sort={sort}
            onSort={(key) => setSort(nextSort(sort, key))}
          />
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="px-2 py-1.5 text-[13px] text-muted-foreground">{t('projectHub.all.empty')}</p>
      ) : isVirtualized ? (
        <div
          ref={listRef}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role kept to preserve existing layout and styling of the element
          role="list"
          data-virtualized="true"
          className="relative w-full"
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index]
            if (!row) return null
            const taskProject =
              (row.task ? projectById.get(row.task.projectId) : undefined) ?? source.project
            return (
              <div
                key={virtualRow.key}
                role="presentation"
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                className="absolute start-0 top-0 w-full pb-px"
                style={{
                  transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
                }}
              >
                <AllRowItem
                  row={row}
                  isSorted={isSorted}
                  isCollapsed={collapsed.has(row.id)}
                  now={now}
                  taskProject={taskProject}
                  handlers={handlers}
                  clockFormat={clockFormat}
                  ariaSetSize={rows.length}
                  ariaPosInSet={virtualRow.index + 1}
                  onToggleCollapsed={toggleCollapsed}
                />
              </div>
            )
          })}
        </div>
      ) : (
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role kept to preserve existing layout and styling of the element
        <div ref={listRef} role="list" className="space-y-px">
          {rows.map((row) => {
            const taskProject =
              (row.task ? projectById.get(row.task.projectId) : undefined) ?? source.project
            return (
              <AllRowItem
                key={row.key}
                row={row}
                isSorted={isSorted}
                isCollapsed={collapsed.has(row.id)}
                now={now}
                taskProject={taskProject}
                handlers={handlers}
                clockFormat={clockFormat}
                onToggleCollapsed={toggleCollapsed}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
