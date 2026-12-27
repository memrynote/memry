import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { ChevronRight, Loader2 } from '@/lib/icons'
import { InboxListItem } from '@/components/inbox'
import { hasRawInboxItemPreview } from '@/components/inbox/inbox-list-utils'
import { type DisplayDensity, DENSITY_CONFIG } from '@/hooks/use-display-density'
import { scrollBehavior } from '@/lib/scroll-behavior'
import { cn } from '@/lib/utils'
import type { TimePeriod } from '@/lib/inbox-utils'
import type { Folder, InboxItemListItem } from '@/types'

type InboxItem = InboxItemListItem

export type InboxVirtualRow =
  | {
      kind: 'header'
      period: TimePeriod
      title: string
      count: number
      isCollapsed: boolean
    }
  | {
      kind: 'item'
      item: InboxItem
      period: TimePeriod
      itemIndex: number
    }

const HEADER_ESTIMATE_PX = 34
const COMFORTABLE_PREVIEW_ESTIMATE_PX = 68
const COMPACT_SECTION_GAP_PX = 16
const COMFORTABLE_SECTION_GAP_PX = 24
const VIRTUAL_OVERSCAN = 8
const LOAD_MORE_THRESHOLD_PX = 300
const FLOATING_TOOLBAR_OFFSET_PX = 46
const VIRTUAL_INITIAL_RECT: Rect = { width: 800, height: 600 }
const EMPTY_FOLDERS: Folder[] = []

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

export interface VirtualizedInboxListProps {
  containerRef: RefObject<HTMLUListElement | null>
  getScrollElement: () => HTMLElement | null
  virtualRows: InboxVirtualRow[]
  visibleItemCount: number
  density: DisplayDensity
  prefersReducedMotion: boolean
  selectedItemIds: Set<string>
  focusedItemId: string | null
  exitingItemIds: Set<string>
  isInBulkMode: boolean
  quickFileItemId: string | null
  quickFileQuery: string
  highlightedIndex: number
  vaultFolders: Folder[]
  renamingItemId: string | null
  activeSnoozeItemId: string | null
  openContextMenuItemId: string | null
  ariaLabel: string
  hasMore: boolean
  isLoadingMore: boolean
  onLoadMore?: () => void
  onTogglePeriod: (period: TimePeriod) => void
  onSelect: (id: string, shiftKey: boolean) => void
  onFocus: (id: string) => void
  onPreview: (id: string) => void
  onArchive: (id: string) => void
  onSnooze?: (id: string, snoozeUntil: string) => void
  onQuickFileQueryChange: (query: string) => void
  onQuickFileSubmit: () => void
  onQuickFileCancel: () => void
  onQuickFileArrowDown: () => void
  onQuickFileArrowUp: () => void
  onQuickFileFolderSelect: (folder: Folder) => void
  onRetryTranscription: (id: string) => void
  onRename: (id: string, title: string) => void
  onStartRename: (id: string) => void
  onCancelRename: () => void
  onSnoozeOpenChange: (id: string, open: boolean) => void
  scrollToRowRef: RefObject<((rowIndex: number) => void) | null>
}

export function VirtualizedInboxList({
  containerRef,
  getScrollElement,
  virtualRows,
  visibleItemCount,
  density,
  prefersReducedMotion,
  selectedItemIds,
  focusedItemId,
  exitingItemIds,
  isInBulkMode,
  quickFileItemId,
  quickFileQuery,
  highlightedIndex,
  vaultFolders,
  renamingItemId,
  activeSnoozeItemId,
  openContextMenuItemId,
  ariaLabel,
  hasMore,
  isLoadingMore,
  onLoadMore,
  onTogglePeriod,
  onSelect,
  onFocus,
  onPreview,
  onArchive,
  onSnooze,
  onQuickFileQueryChange,
  onQuickFileSubmit,
  onQuickFileCancel,
  onQuickFileArrowDown,
  onQuickFileArrowUp,
  onQuickFileFolderSelect,
  onRetryTranscription,
  onRename,
  onStartRename,
  onCancelRename,
  onSnoozeOpenChange,
  scrollToRowRef
}: VirtualizedInboxListProps): React.JSX.Element {
  const sectionGapPx = density === 'compact' ? COMPACT_SECTION_GAP_PX : COMFORTABLE_SECTION_GAP_PX
  const fallbackItemHeight = DENSITY_CONFIG[density].rowHeight
  const [scrollMargin, setScrollMargin] = useState(0)

  const measureScrollMargin = useCallback(() => {
    const listEl = containerRef.current
    if (!listEl) return
    const next = Math.max(0, listEl.offsetTop)
    setScrollMargin((prev) => (prev === next ? prev : next))
  }, [containerRef])

  useLayoutEffect(() => {
    measureScrollMargin()
  }, [measureScrollMargin, isInBulkMode, density])

  const pinnedIndices = useMemo(() => {
    const pinned: number[] = []
    if (!quickFileItemId && !renamingItemId && !activeSnoozeItemId && !openContextMenuItemId) {
      return pinned
    }
    for (let i = 0; i < virtualRows.length; i++) {
      const row = virtualRows[i]
      if (row.kind !== 'item') continue
      const id = row.item.id
      if (
        id === quickFileItemId ||
        id === renamingItemId ||
        id === activeSnoozeItemId ||
        id === openContextMenuItemId
      ) {
        pinned.push(i)
      }
    }
    return pinned
  }, [virtualRows, quickFileItemId, renamingItemId, activeSnoozeItemId, openContextMenuItemId])

  const rangeExtractor = useCallback(
    (range: Range): number[] => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndices.length === 0) return base
      const merged = new Set<number>(base)
      for (const index of pinnedIndices) {
        if (index >= 0 && index < range.count) merged.add(index)
      }
      return Array.from(merged).toSorted((a, b) => a - b)
    },
    [pinnedIndices]
  )

  const estimateSize = useCallback(
    (index: number): number => {
      const row = virtualRows[index]
      if (!row) return fallbackItemHeight
      if (row.kind === 'header') {
        return index === 0 ? HEADER_ESTIMATE_PX : HEADER_ESTIMATE_PX + sectionGapPx
      }
      if (density === 'comfortable' && hasRawInboxItemPreview(row.item)) {
        return COMFORTABLE_PREVIEW_ESTIMATE_PX
      }
      return fallbackItemHeight
    },
    [virtualRows, density, fallbackItemHeight, sectionGapPx]
  )

  const getItemKey = useCallback(
    (index: number): string => {
      const row = virtualRows[index]
      if (!row) return `${density}:${index}`
      return row.kind === 'header' ? `${density}:header:${row.period}` : `${density}:${row.item.id}`
    },
    [virtualRows, density]
  )

  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLElement, Element>
    ): number => {
      const measured = defaultMeasureElement(element, entry, instance)
      if (measured > 0) return measured
      const rectHeight = Math.ceil(element.getBoundingClientRect().height)
      if (rectHeight > 0) return rectHeight
      const index = Number(element.getAttribute('data-index'))
      return Number.isFinite(index) ? instance.options.estimateSize(index) : fallbackItemHeight
    },
    [fallbackItemHeight]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions intentionally unmemoized by React Compiler
  const virtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    rangeExtractor,
    overscan: VIRTUAL_OVERSCAN,
    scrollMargin,
    scrollPaddingStart: isInBulkMode ? 0 : FLOATING_TOOLBAR_OFFSET_PX,
    initialRect: VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect
  })

  // Parent scroll refs attach after child layout effects on initial mount; bind
  // TanStack Virtual's scrollElement + observers and watch scrollMargin once committed.
  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-live-state-to-parent -- binds TanStack Virtual to the parent's scrollRef after commit; does not lift state
    virtualizer._willUpdate()
    if (typeof ResizeObserver === 'undefined') return undefined
    const listEl = containerRef.current
    const scroller = getScrollElement()
    if (!listEl && !scroller) return undefined
    const observer = new ResizeObserver(measureScrollMargin)
    if (scroller) observer.observe(scroller)
    if (listEl) observer.observe(listEl)
    return () => observer.disconnect()
  }, [containerRef, getScrollElement, measureScrollMargin, virtualizer])

  useEffect(() => {
    scrollToRowRef.current = (rowIndex: number) => {
      virtualizer.scrollToIndex(rowIndex, { align: 'auto', behavior: scrollBehavior() })
    }
    return () => {
      scrollToRowRef.current = null
    }
  }, [scrollToRowRef, virtualizer])

  const virtualItems = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()

  // Trigger infinite pagination once per loaded page on scroll near bottom or
  // when the viewport grows taller than the loaded rows.
  useEffect(() => {
    if (!hasMore || isLoadingMore || !onLoadMore) return undefined
    const el = getScrollElement()
    if (!el) return undefined

    let requested = false
    const maybeLoadMore = (): void => {
      if (requested || el.clientHeight <= 0) return
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - LOAD_MORE_THRESHOLD_PX) {
        requested = true
        onLoadMore()
      }
    }

    maybeLoadMore()
    el.addEventListener('scroll', maybeLoadMore, { passive: true })
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(maybeLoadMore)
      observer.observe(el)
    }

    return () => {
      el.removeEventListener('scroll', maybeLoadMore)
      observer?.disconnect()
    }
  }, [hasMore, isLoadingMore, onLoadMore, getScrollElement, totalSize])

  const headerTopSpacing = density === 'compact' ? 'pt-4' : 'pt-6'

  return (
    <>
      <ul
        ref={containerRef}
        className="relative w-full shrink-0"
        style={{ height: `${totalSize}px` }}
        aria-label={ariaLabel}
      >
        {virtualItems.map((virtualRow) => {
          const row = virtualRows[virtualRow.index]
          if (!row) return null

          if (row.kind === 'header') {
            return (
              <li
                key={virtualRow.key}
                role="presentation"
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                className={cn(
                  'absolute top-0 start-0 end-0',
                  virtualRow.index > 0 && headerTopSpacing
                )}
                style={{
                  transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
                }}
              >
                <button
                  type="button"
                  onClick={() => onTogglePeriod(row.period)}
                  aria-expanded={!row.isCollapsed}
                  className="flex items-center gap-1.5 w-full text-start py-2 px-2 cursor-pointer group"
                  id={`section-${row.title.toLowerCase().replace(/\s/g, '-')}`}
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

          const { item, period, itemIndex } = row
          const isQuickFileActive = quickFileItemId === item.id

          return (
            <li
              key={virtualRow.key}
              role="presentation"
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className={cn('absolute top-0 start-0 end-0 pb-px', isQuickFileActive && 'z-20')}
              style={{
                transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
              }}
            >
              <InboxListItem
                item={item}
                period={period}
                isSelected={selectedItemIds.has(item.id)}
                isFocused={focusedItemId === item.id}
                isInBulkMode={isInBulkMode}
                density={density}
                prefersReducedMotion={prefersReducedMotion}
                onSelect={onSelect}
                onFocus={onFocus}
                useHoistedContextMenu
                isContextMenuOpen={openContextMenuItemId === item.id}
                isRenaming={renamingItemId === item.id}
                onStartRename={onStartRename}
                onCancelRename={onCancelRename}
                onSnoozeOpenChange={onSnoozeOpenChange}
                ariaSetSize={visibleItemCount}
                ariaPosInSet={itemIndex + 1}
                isExiting={exitingItemIds.has(item.id)}
                isQuickFileActive={isQuickFileActive}
                quickFileQuery={isQuickFileActive ? quickFileQuery : ''}
                quickFileHighlightedIndex={isQuickFileActive ? highlightedIndex : 0}
                folders={isQuickFileActive ? vaultFolders : EMPTY_FOLDERS}
                onPreview={onPreview}
                onArchive={onArchive}
                onSnooze={onSnooze}
                onQuickFileQueryChange={onQuickFileQueryChange}
                onQuickFileSubmit={onQuickFileSubmit}
                onQuickFileCancel={onQuickFileCancel}
                onQuickFileArrowDown={onQuickFileArrowDown}
                onQuickFileArrowUp={onQuickFileArrowUp}
                onQuickFileFolderSelect={onQuickFileFolderSelect}
                onRetryTranscription={onRetryTranscription}
                onRename={onRename}
              />
            </li>
          )
        })}
      </ul>

      {hasMore && isLoadingMore && (
        <div className="py-4 flex justify-center shrink-0">
          <Loader2 className="size-5 text-muted-foreground/40 animate-spin" />
        </div>
      )}
    </>
  )
}
