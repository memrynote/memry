/**
 * Virtualized and regular folder row rendering for MoveToFolderDialog.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Folder } from '@/lib/icons'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement
} from '@/components/tasks/virtual-picker-utils'
import { cn } from '@/lib/utils'

export const MOVE_TO_FOLDER_VIRTUALIZE_THRESHOLD = 30
const MOVE_FOLDER_ROW_HEIGHT_PX = 36
const MOVE_FOLDER_VIRTUAL_OVERSCAN = 5
const MOVE_FOLDER_INITIAL_RECT: Rect = { width: 416, height: 300 }

const observeMoveFolderScrollRect = createObserveScrollElementRect(MOVE_FOLDER_INITIAL_RECT)

export interface MoveFolderItem {
  path: string
  displayName: string
  /** Custom folder icon (raw emoji or "icon:Name"); falls back to the default glyph */
  icon?: string | null
  /** Pastel badge color ID for custom folder icon */
  iconColor?: string | null
  isRoot?: boolean
  isSuggestion?: boolean
  confidence?: number
  reason?: string
}

/** Highlight matching text in a string. */
export function highlightMatch(text: string, query: string): React.ReactNode {
  if (!query) return text

  const lowerText = text.toLowerCase()
  const lowerQuery = query.toLowerCase()
  const index = lowerText.indexOf(lowerQuery)

  if (index === -1) return text

  return (
    <>
      {text.slice(0, index)}
      <mark className="bg-yellow-200 dark:bg-yellow-500/30 text-inherit rounded-sm px-0.5">
        {text.slice(index, index + query.length)}
      </mark>
      {text.slice(index + query.length)}
    </>
  )
}

interface RegularFolderButtonProps {
  item: MoveFolderItem
  isSelected: boolean
  isCurrent: boolean
  searchQuery: string
  currentFolderBadge: string
  onSelect: (path: string) => void
}

export function RegularFolderButton({
  item,
  isSelected,
  isCurrent,
  searchQuery,
  currentFolderBadge,
  onSelect
}: RegularFolderButtonProps): React.JSX.Element {
  return (
    <button
      type="button"
      data-selected={isSelected}
      disabled={isCurrent}
      onClick={() => !isCurrent && onSelect(item.path)}
      className={cn(
        'w-full flex items-center gap-2 px-2 py-2 rounded-md text-start',
        'transition-colors',
        isSelected && !isCurrent && 'bg-accent',
        isCurrent && 'opacity-50 cursor-not-allowed',
        !isSelected && !isCurrent && 'hover:bg-muted/50'
      )}
    >
      {item.icon ? (
        <NoteIconDisplay value={item.icon} badge iconColor={item.iconColor} />
      ) : (
        <Folder className="h-4 w-4 text-muted-foreground flex-shrink-0" />
      )}
      <span className="flex-1 truncate">
        {searchQuery ? highlightMatch(item.displayName, searchQuery) : item.displayName}
      </span>
      {isCurrent && <span className="text-xs text-muted-foreground">{currentFolderBadge}</span>}
    </button>
  )
}

interface VirtualizedRegularFoldersProps {
  items: readonly MoveFolderItem[]
  regularStartIndex: number
  selectedIndex: number
  currentFolder: string | undefined
  searchQuery: string
  currentFolderBadge: string
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
  onSelect: (path: string) => void
}

export function VirtualizedRegularFolders({
  items,
  regularStartIndex,
  selectedIndex,
  currentFolder,
  searchQuery,
  currentFolderBadge,
  scrollRef,
  resetScrollOnMount,
  onSelect
}: VirtualizedRegularFoldersProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)

  const measureScrollMargin = useCallback(() => {
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return
    const scrollerRect = scroller.getBoundingClientRect()
    if (scrollerRect.height > 0) {
      const containerRect = container.getBoundingClientRect()
      const margin = Math.max(
        0,
        Math.round(containerRect.top - scrollerRect.top + scroller.scrollTop)
      )
      setScrollMargin((prev) => (Math.abs(prev - margin) >= 1 ? margin : prev))
    }
  }, [scrollRef])

  useLayoutEffect(() => {
    measureScrollMargin()
  }, [measureScrollMargin, searchQuery, regularStartIndex, items.length])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    const container = containerRef.current
    const scroller = scrollRef.current
    if (!container || !scroller) return undefined
    const observer = new ResizeObserver(measureScrollMargin)
    observer.observe(container)
    observer.observe(scroller)
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild)
    if (container.parentElement) observer.observe(container.parentElement)
    return () => observer.disconnect()
  }, [scrollRef, measureScrollMargin])

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const activeRegularIndex =
    selectedIndex >= regularStartIndex && selectedIndex < regularStartIndex + items.length
      ? selectedIndex - regularStartIndex
      : -1

  const rowHeightPx = useMemo(() => Math.round(MOVE_FOLDER_ROW_HEIGHT_PX * getRootFontScale()), [])
  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback(
    (index: number) => `folder-${items[index]?.path ?? index}`,
    [items]
  )
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => rowHeightPx),
    [rowHeightPx]
  )

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (
        activeRegularIndex < 0 ||
        activeRegularIndex >= items.length ||
        base.includes(activeRegularIndex)
      ) {
        return base
      }
      return [...base, activeRegularIndex].toSorted((a, b) => a - b)
    },
    [activeRegularIndex, items.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: MOVE_FOLDER_VIRTUAL_OVERSCAN,
    scrollMargin,
    rangeExtractor,
    initialRect: MOVE_FOLDER_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeMoveFolderScrollRect
  })

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  const prevSelectedIndexRef = useRef(selectedIndex)
  useLayoutEffect(() => {
    if (prevSelectedIndexRef.current === selectedIndex) return
    prevSelectedIndexRef.current = selectedIndex
    if (activeRegularIndex >= 0) {
      if (activeRegularIndex === 0 && regularStartIndex === 0) {
        virtualizer.scrollToOffset(0)
      } else {
        virtualizer.scrollToIndex(activeRegularIndex, { align: 'auto' })
      }
    } else if (selectedIndex < regularStartIndex) {
      virtualizer.scrollToOffset(0)
      if (scrollRef.current) scrollRef.current.scrollTop = 0
    }
  }, [selectedIndex, activeRegularIndex, regularStartIndex, virtualizer, scrollRef])

  return (
    <div
      ref={containerRef}
      data-testid="move-to-folder-virtual-list"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const item = items[virtualRow.index]
        if (!item) return null
        const actualIndex = regularStartIndex + virtualRow.index

        return (
          <div
            key={`folder-${item.path}`}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
          >
            <RegularFolderButton
              item={item}
              isSelected={selectedIndex === actualIndex}
              isCurrent={item.path === currentFolder}
              searchQuery={searchQuery}
              currentFolderBadge={currentFolderBadge}
              onSelect={onSelect}
            />
          </div>
        )
      })}
    </div>
  )
}
