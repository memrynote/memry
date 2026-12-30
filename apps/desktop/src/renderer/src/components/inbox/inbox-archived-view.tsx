import { useEffect, useMemo, useRef, useState, useCallback, memo } from 'react'
import {
  observeElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import { Archive, ArrowTurnBackward, ChevronRight, Loader2, Trash2 } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useTabViewState } from '@/hooks/use-tab-view-state'
import { useTabScrollRestore } from '@/hooks/use-tab-scroll-restore'
import { useResolvedEntityId } from '@/hooks/use-resolved-entity-id'
import {
  INBOX_SCROLL_KEYS,
  INBOX_VIEW_STATE_KEYS,
  parseItemId
} from '@/pages/inbox/inbox-view-state'
import {
  useInboxArchived,
  useInboxItem,
  useUnarchiveInboxItem,
  useDeletePermanentInboxItem
} from '@/hooks/use-inbox'
import { ListTypeIcon } from '@/components/inbox'
import { InboxDetailPanel } from '@/components/inbox-detail'
import {
  groupItemsByTimePeriod,
  formatCompactRelativeTime,
  extractDomain,
  type TimePeriod
} from '@/lib/inbox-utils'
import { DENSITY_CONFIG } from '@/hooks/use-display-density'
import { isInputFocused } from '@/hooks/use-keyboard-shortcuts'
import type { InboxItemListItem } from '@/types'

interface ArchivedInboxItem extends InboxItemListItem {
  archivedAt?: Date | string
}

type ArchivedVirtualRow =
  | {
      kind: 'header'
      period: TimePeriod
      title: string
      count: number
      isCollapsed: boolean
    }
  | {
      kind: 'item'
      item: ArchivedInboxItem
    }

const HEADER_ESTIMATE_PX = 34
const ITEM_ESTIMATE_PX = 34
const VIRTUAL_INITIAL_RECT: Rect = { width: 800, height: 600 }

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

function getArchivedTimestampMs(item: ArchivedInboxItem): number {
  const raw = item.archivedAt ?? item.createdAt
  return raw instanceof Date ? raw.getTime() : new Date(raw).getTime()
}

export interface InboxArchivedViewProps {
  className?: string
  searchQuery?: string
}

const densityConfig = DENSITY_CONFIG.compact

const ArchivedListItem = memo(function ArchivedListItem({
  item,
  onPreview,
  onUnarchive,
  onDelete,
  isFocused,
  isUnarchiving,
  isDeleting,
  measureRef,
  dataIndex,
  style
}: {
  item: ArchivedInboxItem
  onPreview: (id: string) => void
  onUnarchive: (id: string) => void
  onDelete: (id: string) => void
  isFocused: boolean
  isUnarchiving: boolean
  isDeleting: boolean
  measureRef?: (node: HTMLLIElement | null) => void
  dataIndex?: number
  style?: React.CSSProperties
}): React.JSX.Element {
  const { t } = useT('inbox')
  const displayTitle = item.title || t('list.untitled')
  const typeLabels = {
    link: t('type.link'),
    note: t('type.note'),
    image: t('type.image'),
    voice: t('type.voice'),
    video: t('type.video'),
    clip: t('type.clip'),
    pdf: t('type.pdf'),
    social: t('type.social'),
    reminder: t('type.reminder')
  }

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- row click opens preview; keyboard access goes through the list keyboard handler
    <li
      ref={measureRef}
      data-index={dataIndex}
      style={style}
      className={cn(
        'group absolute top-0 start-0 end-0 w-full',
        'flex items-center',
        'gap-2.5',
        densityConfig.itemPadding,
        densityConfig.itemRadius,
        'transition-colors duration-150 ease-out',
        'cursor-pointer',
        'hover:bg-muted/50',
        isFocused && 'bg-muted'
      )}
      aria-label={t('list.itemAria', { type: typeLabels[item.type], title: displayTitle })}
      onClick={() => onPreview(item.id)}
      data-item-id={item.id}
    >
      <div className="flex-shrink-0">
        <ListTypeIcon type={item.type} />
      </div>

      <span
        className={cn(
          'grow shrink min-w-0 truncate font-medium',
          densityConfig.titleSize,
          'text-foreground/90'
        )}
      >
        {displayTitle}
      </span>

      {item.sourceUrl &&
        (item.type === 'link' || item.type === 'social' || item.type === 'clip') && (
          <span className={cn('shrink-0', densityConfig.metaSize, 'text-muted-foreground/60')}>
            {extractDomain(item.sourceUrl)}
          </span>
        )}

      <span
        className={cn(
          'shrink-0 w-9 text-end tabular-nums',
          densityConfig.metaSize,
          'text-muted-foreground/60'
        )}
      >
        {formatCompactRelativeTime(
          item.archivedAt
            ? new Date(item.archivedAt)
            : item.createdAt instanceof Date
              ? item.createdAt
              : new Date(item.createdAt)
        )}
      </span>

      <div className="shrink-0 quick-actions-reveal flex items-center gap-0.5">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onUnarchive(item.id)
          }}
          disabled={isUnarchiving || isDeleting}
          className={cn(
            'p-1.5 rounded-md transition-colors',
            'text-muted-foreground/50 hover:text-foreground hover:bg-muted',
            isUnarchiving && 'animate-spin'
          )}
          title={t('detail.restoreToInbox')}
          aria-label={t('detail.restoreToInbox')}
        >
          {isUnarchiving ? (
            <Loader2 className="size-3.5" />
          ) : (
            <ArrowTurnBackward className="size-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onDelete(item.id)
          }}
          disabled={isUnarchiving || isDeleting}
          className={cn(
            'p-1.5 rounded-md transition-colors',
            'text-muted-foreground/50 hover:text-destructive hover:bg-destructive/10',
            isDeleting && 'animate-spin'
          )}
          title={t('detail.deletePermanently')}
          aria-label={t('detail.deletePermanently')}
        >
          {isDeleting ? <Loader2 className="size-3.5" /> : <Trash2 className="size-3.5" />}
        </button>
      </div>
    </li>
  )
})

export function InboxArchivedView({
  className,
  searchQuery = ''
}: InboxArchivedViewProps): React.JSX.Element {
  const { t } = useT('inbox')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  // The archived pane has its OWN detail panel, independent of the list pane's,
  // so it gets its own key rather than sharing one.
  const [storedDetailItemId, setActiveDetailItemId] = useTabViewState<string | null>({
    key: INBOX_VIEW_STATE_KEYS.archivedDetailItemId,
    defaultValue: null,
    parse: parseItemId
  })
  const scrollRef = useRef<HTMLDivElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null)
  const [collapsedPeriods, setCollapsedPeriods] = useState<Set<TimePeriod>>(() => new Set())

  const togglePeriod = useCallback((period: TimePeriod) => {
    setCollapsedPeriods((prev) => {
      const next = new Set(prev)
      if (next.has(period)) next.delete(period)
      else next.add(period)
      return next
    })
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250)
    return () => clearTimeout(timer)
  }, [searchQuery])

  const { items, hasMore, isLoading, loadMore, isLoadingMore } = useInboxArchived({
    search: debouncedSearch || undefined
  })

  // The first load replaces the whole pane with a spinner, so there is no
  // scroller to restore into yet; enabling on arrival re-runs the restore.
  const hasScroller = !(isLoading && items.length === 0 && !searchQuery)
  useTabScrollRestore({ getScrollElement, key: INBOX_SCROLL_KEYS.archived, enabled: hasScroller })

  const unarchiveMutation = useUnarchiveInboxItem()
  const deleteMutation = useDeletePermanentInboxItem()
  const observerTarget = useRef<HTMLDivElement>(null)

  const sortedItems = useMemo(() => {
    if (!items || items.length === 0) return []

    const archivedItems = items as ArchivedInboxItem[]
    // Fast path: backend returns archived items in descending timestamp order.
    let alreadyDescending = true
    let prevMs = getArchivedTimestampMs(archivedItems[0])
    for (let i = 1; i < archivedItems.length; i++) {
      const curMs = getArchivedTimestampMs(archivedItems[i])
      if (curMs > prevMs) {
        alreadyDescending = false
        break
      }
      prevMs = curMs
    }
    if (alreadyDescending) return archivedItems

    return archivedItems
      .map((item) => ({ item, ms: getArchivedTimestampMs(item) }))
      .toSorted((a, b) => b.ms - a.ms)
      .map((entry) => entry.item)
  }, [items])

  const groupedItems = useMemo(
    () =>
      groupItemsByTimePeriod(sortedItems, (item: ArchivedInboxItem) =>
        item.archivedAt ? new Date(item.archivedAt) : new Date(item.createdAt)
      ),
    [sortedItems]
  )

  const virtualRows = useMemo<ArchivedVirtualRow[]>(() => {
    const rows: ArchivedVirtualRow[] = []
    for (const group of groupedItems) {
      const title =
        group.period === 'TODAY'
          ? t('list.section.today')
          : group.period === 'YESTERDAY'
            ? t('list.section.yesterday')
            : t('list.section.older')
      const isCollapsed = collapsedPeriods.has(group.period)
      rows.push({
        kind: 'header',
        period: group.period,
        title,
        count: group.items.length,
        isCollapsed
      })
      if (!isCollapsed) {
        for (const item of group.items) {
          rows.push({ kind: 'item', item })
        }
      }
    }
    return rows
  }, [groupedItems, collapsedPeriods, t])

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement,
    estimateSize: (index) =>
      virtualRows[index]?.kind === 'header' ? HEADER_ESTIMATE_PX : ITEM_ESTIMATE_PX,
    measureElement: (element, _entry, instance) => {
      const height = element.getBoundingClientRect().height
      if (height > 0) return Math.ceil(height)
      const index = Number(element.getAttribute('data-index'))
      return Number.isFinite(index) ? instance.options.estimateSize(index) : ITEM_ESTIMATE_PX
    },
    getItemKey: (index) => {
      const row = virtualRows[index]
      if (!row) return index
      return row.kind === 'header' ? `header-${row.period}` : row.item.id
    },
    overscan: 8,
    paddingStart: 46,
    scrollPaddingStart: 46,
    initialRect: VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect
  })

  useEffect(() => {
    const currentTarget = observerTarget.current
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoadingMore) {
          loadMore()
        }
      },
      { threshold: 0.1 }
    )

    if (currentTarget) {
      observer.observe(currentTarget)
    }

    return () => {
      if (currentTarget) {
        observer.unobserve(currentTarget)
      }
    }
  }, [hasMore, isLoadingMore, loadMore])

  const handleUnarchive = useCallback(
    (id: string): void => {
      unarchiveMutation.mutate(id)
      if (storedDetailItemId === id) setActiveDetailItemId(null)
    },
    [unarchiveMutation, storedDetailItemId, setActiveDetailItemId]
  )

  const handleDelete = useCallback(
    (id: string): void => {
      deleteMutation.mutate(id)
      if (storedDetailItemId === id) setActiveDetailItemId(null)
    },
    [deleteMutation, storedDetailItemId, setActiveDetailItemId]
  )

  const handlePreview = useCallback(
    (id: string): void => {
      if (storedDetailItemId === id) {
        setActiveDetailItemId(null)
      } else {
        setActiveDetailItemId(id)
        setFocusedItemId(id)
      }
    },
    [storedDetailItemId, setActiveDetailItemId]
  )

  const { item: fullDetailItem, isLoading: isDetailLoading } = useInboxItem(storedDetailItemId)
  const storedDetailItem = useMemo(() => {
    if (!storedDetailItemId) return null
    if (fullDetailItem) return fullDetailItem
    return sortedItems.find((item) => item.id === storedDetailItemId) || null
  }, [storedDetailItemId, fullDetailItem, sortedItems])

  const clearDetailItemId = useCallback(() => setActiveDetailItemId(null), [setActiveDetailItemId])

  // A restored id can name an item that was unarchived or deleted permanently.
  // The panel's close button lives inside its `item ?` branch, so an
  // unresolvable id leaves a blank drawer with no way out.
  const activeDetailItemId = useResolvedEntityId({
    id: storedDetailItemId,
    exists: storedDetailItem !== null,
    ready: !isDetailLoading && !isLoading,
    onMissing: clearDetailItemId
  })
  const activeDetailItem = activeDetailItemId === null ? null : storedDetailItem

  // Open only with something to show, or while genuinely fetching it — the
  // panel's close button lives inside its `item ?` branch, so "open, not
  // loading, no item" is a blank drawer the user cannot dismiss.
  const isDetailPanelOpen =
    activeDetailItemId !== null && (isDetailLoading || storedDetailItem !== null)

  const noopFile = useCallback((): void => {}, [])

  const visibleItemRows = useMemo(() => {
    const entries: Array<{ rowIndex: number; id: string }> = []
    for (let i = 0; i < virtualRows.length; i++) {
      const row = virtualRows[i]
      if (row.kind === 'item') entries.push({ rowIndex: i, id: row.item.id })
    }
    return entries
  }, [virtualRows])

  useEffect(() => {
    if (visibleItemRows.length === 0) return undefined
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (isDetailPanelOpen || isInputFocused()) return
      const currentPos = visibleItemRows.findIndex((entry) => entry.id === focusedItemId)
      let targetPos = -1
      if (e.key === 'ArrowDown' || e.key === 'j') {
        targetPos = currentPos < visibleItemRows.length - 1 ? currentPos + 1 : currentPos
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        targetPos = currentPos > 0 ? currentPos - 1 : 0
      } else if (e.key === 'Home') {
        targetPos = 0
      } else if (e.key === 'End') {
        targetPos = visibleItemRows.length - 1
      } else if ((e.key === 'Enter' || e.key === ' ') && focusedItemId && currentPos >= 0) {
        if (
          e.target instanceof Element &&
          e.target.closest('button, a, [role="button"], input, textarea, select, [contenteditable]')
        ) {
          return
        }
        e.preventDefault()
        handlePreview(focusedItemId)
        return
      } else {
        return
      }
      if (targetPos < 0 || targetPos >= visibleItemRows.length) return
      e.preventDefault()
      const target = visibleItemRows[targetPos]
      setFocusedItemId(target.id)
      // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-ref-to-parent -- scrollRef stays inside this component
      virtualizer.scrollToIndex(target.rowIndex, { align: 'auto' })
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [visibleItemRows, focusedItemId, isDetailPanelOpen, handlePreview, virtualizer])

  if (isLoading && items.length === 0 && !searchQuery) {
    return (
      <div className={cn('flex flex-col items-center justify-center h-64 gap-4', className)}>
        <Loader2 className="size-8 text-muted-foreground/50 animate-spin" />
      </div>
    )
  }

  return (
    <div className={cn('col-span-full grid h-full grid-cols-subgrid overflow-hidden', className)}>
      <div
        ref={scrollRef}
        data-inbox-scroll
        data-archived-loaded-count={sortedItems.length}
        className="flex flex-col flex-1 min-w-0 h-full px-4 lg:px-6 pb-4 lg:pb-6 overflow-y-auto"
      >
        {sortedItems.length === 0 && !isLoading ? (
          <div className="flex flex-col items-center justify-center pt-[46px] py-16 text-center">
            <Archive className="size-6 text-muted-foreground/30 mb-3" strokeWidth={1.5} />
            <p className="text-sm text-muted-foreground/50">
              {searchQuery ? t('empty.archivedNoMatches') : t('empty.archivedNone')}
            </p>
          </div>
        ) : (
          <ul
            className="relative w-full shrink-0"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
            aria-label={t('view.archivedItemsAria')}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = virtualRows[virtualRow.index]
              if (!row) return null

              if (row.kind === 'header') {
                return (
                  <li
                    key={virtualRow.key}
                    role="presentation"
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    className="absolute top-0 start-0 end-0"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <button
                      type="button"
                      onClick={() => togglePeriod(row.period)}
                      aria-expanded={!row.isCollapsed}
                      className="flex items-center gap-1.5 w-full text-start py-2 px-2 cursor-pointer group"
                      id={`archived-section-${row.period.toLowerCase()}`}
                    >
                      <ChevronRight
                        className={cn(
                          'w-2.5 h-2.5 text-muted-foreground/40 transition-transform duration-200',
                          !row.isCollapsed && 'rotate-90'
                        )}
                      />
                      <span className="text-xs font-semibold tracking-[0.02em] text-muted-foreground transition-colors">
                        {row.title}
                      </span>
                      <span className="text-[11px] leading-[14px] text-muted-foreground/50 tabular-nums">
                        {row.count}
                      </span>
                    </button>
                  </li>
                )
              }

              return (
                <ArchivedListItem
                  key={virtualRow.key}
                  item={row.item}
                  measureRef={virtualizer.measureElement}
                  dataIndex={virtualRow.index}
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                  onPreview={handlePreview}
                  onUnarchive={handleUnarchive}
                  onDelete={handleDelete}
                  isFocused={focusedItemId === row.item.id}
                  isUnarchiving={
                    unarchiveMutation.isPending && unarchiveMutation.variables === row.item.id
                  }
                  isDeleting={deleteMutation.isPending && deleteMutation.variables === row.item.id}
                />
              )
            })}
          </ul>
        )}

        {hasMore && (
          <div ref={observerTarget} className="py-6 flex justify-center shrink-0">
            {isLoadingMore && <Loader2 className="size-5 text-muted-foreground/40 animate-spin" />}
          </div>
        )}
      </div>

      <InboxDetailPanel
        isOpen={isDetailPanelOpen}
        item={activeDetailItem}
        isLoading={isDetailLoading}
        readOnly
        onClose={() => setActiveDetailItemId(null)}
        onFile={noopFile}
        onArchive={noopFile}
        onRestore={handleUnarchive}
        onDelete={handleDelete}
      />
    </div>
  )
}
