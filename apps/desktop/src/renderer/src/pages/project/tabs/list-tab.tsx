import { useCallback, useMemo, useRef, useState } from 'react'
import { useT } from '@memry/i18n/renderer'
import { InboxListSection } from '@/components/inbox'
import { DENSITY_CONFIG } from '@/hooks/use-display-density'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { ChevronRight } from '@/lib/icons'
import type { TimePeriod } from '@/lib/inbox-utils'
import type { ClockFormat } from '@/lib/time-format'
import { cn } from '@/lib/utils'
import type {
  ProjectLinkedEvent,
  ProjectLinkedFile,
  ProjectLinkedNote
} from '@memry/contracts/tasks-api'
import type { ProjectHubData } from '../use-project-hub'
import { NoteRow } from '../rows/note-row'
import { FileRow } from '../rows/file-row'
import { EventRow } from '../rows/event-row'
import {
  groupEventsByStart,
  groupFilesByModified,
  groupNotesByModified,
  periodLabelKey,
  type EventPeriod
} from '../hub-groups'
import { HubSectionHeader } from './hub-section'
import type { HubHandlers } from './hub-handlers'
import {
  getRootFontScale,
  HUB_ROW_ESTIMATE_PX,
  HUB_SECTION_GAP_PX,
  HUB_SECTION_HEADER_ESTIMATE_PX,
  PROJECT_HUB_VIRTUALIZE_THRESHOLD,
  useHubListKeyboardNav,
  useProjectHubVirtualizer,
  type NavigableHubRow
} from './hub-virtual'

type ListKind = 'notes' | 'files' | 'events'
type ListPeriod = TimePeriod | EventPeriod

/**
 * `InboxListSection` carries the Inbox's multi-select context. The hub does not
 * select rows, so it hands over an empty selection and no-op callbacks rather
 * than forking the component and letting the two headers drift apart.
 */
const NO_SELECTION: Set<string> = new Set()
const noop = (): void => {}

/** The Inbox renders its list at compact density; the hub matches it. */
const SECTION_SPACING = DENSITY_CONFIG.compact.sectionSpacing

const EMPTY_LABEL_KEY: Record<ListKind, string> = {
  notes: 'projectHub.sections.emptyNotes',
  files: 'projectHub.sections.emptyFiles',
  events: 'projectHub.sections.emptyEvents'
}

type ListSectionData =
  | { kind: 'notes'; period: TimePeriod; items: ProjectLinkedNote[] }
  | { kind: 'files'; period: TimePeriod; items: ProjectLinkedFile[] }
  | { kind: 'events'; period: EventPeriod; items: ProjectLinkedEvent[] }

type ListVirtualRow =
  | {
      kind: 'header'
      period: ListPeriod
      title: string
      count: number
      isCollapsed: boolean
    }
  | { kind: 'note'; note: ProjectLinkedNote; key: string; itemIndex: number }
  | { kind: 'file'; file: ProjectLinkedFile; key: string; itemIndex: number }
  | { kind: 'event'; event: ProjectLinkedEvent; key: string; itemIndex: number }

interface ListTabProps {
  kind: ListKind
  hub: ProjectHubData
  handlers: HubHandlers
}

interface ListTabInnerProps extends ListTabProps {
  clockFormat?: ClockFormat
}

function ListTabInner({ kind, hub, handlers, clockFormat }: ListTabInnerProps): React.JSX.Element {
  const { t } = useT('tasks')
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const listRef = useRef<HTMLDivElement>(null)

  const onAdd =
    kind === 'notes'
      ? handlers.onAddNote
      : kind === 'files'
        ? handlers.onAddFile
        : handlers.onAddEvent

  const togglePeriod = useCallback(
    (period: ListPeriod): void => {
      const stateKey = `${kind}:${period}`
      setCollapsedKeys((prev) => {
        const next = new Set(prev)
        if (!next.delete(stateKey)) next.add(stateKey)
        return next
      })
    },
    [kind]
  )

  const sections = useMemo<ListSectionData[]>(() => {
    if (kind === 'notes') {
      return groupNotesByModified(hub.notes).map((group) => ({
        kind: 'notes',
        period: group.period,
        items: group.items
      }))
    }
    if (kind === 'files') {
      return groupFilesByModified(hub.files).map((group) => ({
        kind: 'files',
        period: group.period,
        items: group.items
      }))
    }
    return groupEventsByStart(hub.events).map((group) => ({
      kind: 'events',
      period: group.period,
      items: group.items
    }))
  }, [kind, hub.notes, hub.files, hub.events])

  const totalItemCount = useMemo(
    () => sections.reduce((sum, section) => sum + section.items.length, 0),
    [sections]
  )

  const isVirtualized = totalItemCount > PROJECT_HUB_VIRTUALIZE_THRESHOLD

  const { virtualRows, visibleItemCount, navigableRows } = useMemo(() => {
    const rows: ListVirtualRow[] = []
    const navigable: NavigableHubRow[] = []
    let itemIndex = 0
    for (const section of sections) {
      const isCollapsed = collapsedKeys.has(`${kind}:${section.period}`)
      rows.push({
        kind: 'header',
        period: section.period,
        title: t(periodLabelKey(section.period)),
        count: section.items.length,
        isCollapsed
      })
      if (isCollapsed) continue
      if (section.kind === 'notes') {
        for (const note of section.items) {
          const key = `note:${note.id}`
          navigable.push({ key, virtualIndex: rows.length })
          rows.push({ kind: 'note', note, key, itemIndex })
          itemIndex++
        }
      } else if (section.kind === 'files') {
        for (const file of section.items) {
          const key = `file:${file.id}`
          navigable.push({ key, virtualIndex: rows.length })
          rows.push({ kind: 'file', file, key, itemIndex })
          itemIndex++
        }
      } else {
        for (const event of section.items) {
          const key = `event:${event.id}`
          navigable.push({ key, virtualIndex: rows.length })
          rows.push({ kind: 'event', event, key, itemIndex })
          itemIndex++
        }
      }
    }
    return { virtualRows: rows, visibleItemCount: itemIndex, navigableRows: navigable }
  }, [sections, collapsedKeys, kind, t])

  const fontScale = getRootFontScale()
  const estimatedRowHeight = Math.round(HUB_ROW_ESTIMATE_PX * fontScale)
  const estimatedHeaderHeight = Math.round(HUB_SECTION_HEADER_ESTIMATE_PX * fontScale)
  const estimatedSectionGap = Math.round(HUB_SECTION_GAP_PX * fontScale)

  const estimateSize = useCallback(
    (index: number): number => {
      const row = virtualRows[index]
      if (!row) return estimatedRowHeight
      if (row.kind === 'header') {
        return index === 0 ? estimatedHeaderHeight : estimatedHeaderHeight + estimatedSectionGap
      }
      return estimatedRowHeight
    },
    [virtualRows, estimatedRowHeight, estimatedHeaderHeight, estimatedSectionGap]
  )

  const getItemKey = useCallback(
    (index: number): string | number => {
      const row = virtualRows[index]
      if (!row) return index
      return row.kind === 'header' ? `header:${kind}:${row.period}` : row.key
    },
    [virtualRows, kind]
  )

  const virtualizer = useProjectHubVirtualizer({
    enabled: isVirtualized,
    count: virtualRows.length,
    containerRef: listRef,
    estimateSize,
    getItemKey
  })

  useHubListKeyboardNav({
    containerRef: listRef,
    items: navigableRows,
    isVirtualized,
    virtualizer
  })

  return (
    <div className="px-4 py-3 pb-6">
      <HubSectionHeader
        title={t(`projectHub.tabs.${kind}`)}
        count={hub.counts[kind]}
        onAdd={onAdd}
      />

      {sections.length === 0 ? (
        <p className="px-2 py-1.5 text-[13px] text-muted-foreground">{t(EMPTY_LABEL_KEY[kind])}</p>
      ) : isVirtualized ? (
        <div
          ref={listRef}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA role kept to preserve existing layout and styling of the element
          role="list"
          aria-label={t(`projectHub.tabs.${kind}`)}
          data-virtualized="true"
          className="relative w-full"
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = virtualRows[virtualRow.index]
            if (!row) return null

            if (row.kind === 'header') {
              return (
                <div
                  key={virtualRow.key}
                  role="presentation"
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  className={cn('absolute start-0 top-0 w-full', virtualRow.index > 0 && 'pt-4')}
                  style={{
                    transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
                  }}
                >
                  <button
                    type="button"
                    onClick={() => togglePeriod(row.period)}
                    aria-expanded={!row.isCollapsed}
                    className="group flex w-full cursor-pointer items-center gap-1.5 px-2 py-2 text-start"
                    id={`section-${row.title.toLowerCase().replace(/\s/g, '-')}`}
                  >
                    <ChevronRight
                      className={cn(
                        'h-2.5 w-2.5 text-muted-foreground/40 transition-transform duration-200 rtl:rotate-180',
                        !row.isCollapsed && 'rotate-90 rtl:rotate-90'
                      )}
                      aria-hidden="true"
                    />
                    <span className="text-xs font-semibold tracking-[0.02em] text-muted-foreground transition-colors">
                      {row.title}
                    </span>
                    <span className="text-[11px] leading-[14px] tabular-nums text-muted-foreground/50">
                      {row.count}
                    </span>
                  </button>
                </div>
              )
            }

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
                {row.kind === 'note' ? (
                  <NoteRow
                    note={row.note}
                    onOpen={handlers.onOpenNote}
                    onIconChange={handlers.onNoteIconChange}
                    onColorChange={handlers.onNoteIconColorChange}
                    ariaSetSize={visibleItemCount}
                    ariaPosInSet={row.itemIndex + 1}
                    rowKey={row.key}
                  />
                ) : row.kind === 'file' ? (
                  <FileRow
                    file={row.file}
                    onOpen={handlers.onOpenFile}
                    ariaSetSize={visibleItemCount}
                    ariaPosInSet={row.itemIndex + 1}
                    rowKey={row.key}
                  />
                ) : (
                  <EventRow
                    event={row.event}
                    onOpen={handlers.onOpenEvent}
                    clockFormat={clockFormat}
                    ariaSetSize={visibleItemCount}
                    ariaPosInSet={row.itemIndex + 1}
                    rowKey={row.key}
                  />
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <div ref={listRef} className={SECTION_SPACING}>
          {sections.map((section) => (
            <InboxListSection
              key={section.period}
              title={t(periodLabelKey(section.period))}
              count={section.items.length}
              collapsible
              collapsed={collapsedKeys.has(`${kind}:${section.period}`)}
              onToggleCollapse={() => togglePeriod(section.period)}
              density="compact"
              selectedIds={NO_SELECTION}
              focusedId={null}
              onSelect={noop}
              onFocus={noop}
            >
              {section.kind === 'notes'
                ? section.items.map((note) => (
                    <NoteRow
                      key={note.id}
                      note={note}
                      onOpen={handlers.onOpenNote}
                      onIconChange={handlers.onNoteIconChange}
                      onColorChange={handlers.onNoteIconColorChange}
                      rowKey={`note:${note.id}`}
                    />
                  ))
                : section.kind === 'files'
                  ? section.items.map((file) => (
                      <FileRow
                        key={file.id}
                        file={file}
                        onOpen={handlers.onOpenFile}
                        rowKey={`file:${file.id}`}
                      />
                    ))
                  : section.items.map((event) => (
                      <EventRow
                        key={event.id}
                        event={event}
                        onOpen={handlers.onOpenEvent}
                        clockFormat={clockFormat}
                        rowKey={`event:${event.id}`}
                      />
                    ))}
            </InboxListSection>
          ))}
        </div>
      )}
    </div>
  )
}

function EventsListTab(props: ListTabProps): React.JSX.Element {
  const {
    settings: { clockFormat }
  } = useGeneralSettings()
  return <ListTabInner {...props} clockFormat={clockFormat} />
}

/**
 * The Notes / Files / Events tabs. One component because they differ only in
 * which row renders — splitting them would be three copies of the same shell.
 * Tasks is not here: it keeps the existing virtualized list with its subtasks,
 * drag-and-drop and quick-add.
 *
 * Rows are grouped into the Inbox's time sections. Notes and files use its
 * Today / Yesterday / Older buckets off `modifiedAt`; events use forward-facing
 * ones off `startAt`, because every future event would otherwise read as "Older".
 */
export const ListTab = (props: ListTabProps): React.JSX.Element => {
  if (props.kind === 'events') {
    return <EventsListTab {...props} />
  }
  return <ListTabInner {...props} />
}
