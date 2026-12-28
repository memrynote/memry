/**
 * SidebarBookmarkList Component
 * Displays a list of bookmarked items in the sidebar.
 * Clicking a bookmark navigates directly to that item.
 */

import * as React from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { Star, MoreHorizontal, Trash2 } from '@/lib/icons'

import { cn } from '@/lib/utils'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { SidebarMenuItem, SidebarMenuButton, SidebarMenuAction } from '@/components/ui/sidebar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useDndMonitor } from '@dnd-kit/core'
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable'
import type { SidebarSortMode } from '@memry/contracts/sidebar-sort'
import { SortableBookmarkItem } from '@/components/sidebar/sortable-bookmark-item'
import { BOOKMARK_SORT_DRAG_TYPE } from '@/components/sidebar/sidebar-drag-types'
import { compareListItems, isReorderable } from '@/components/sidebar/sidebar-list-sort'
import { OpenTargetMenuItems } from '@/components/sidebar/open-target-menu-items'
import { useOpenTarget } from '@/hooks/use-open-target'
import { createTabFromSidebarItem } from '@/contexts/tabs/helpers'
import { BookmarkItemTypes } from '@memry/contracts/bookmarks-api'
import { useBookmarks, type BookmarkWithItem } from '@/hooks/use-bookmarks'
import { useSidebarNavigation } from '@/hooks/use-sidebar-navigation'
import { useIsItemActive } from '@/hooks/use-is-item-active'
import { bookmarkIcon, bookmarkSidebarItem } from '@/lib/bookmark-items'
import type { SidebarItem } from '@/contexts/tabs/types'
import { useT } from '@memry/i18n/renderer'

export const BOOKMARK_VIRTUALIZE_THRESHOLD = 40
const BOOKMARK_ROW_HEIGHT_PX = 29
const BOOKMARK_VIRTUAL_OVERSCAN = 6
const BOOKMARK_VIRTUAL_INITIAL_RECT: Rect = { width: 220, height: 320 }

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(BOOKMARK_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

interface BookmarkRowLabels {
  untitled: string
  moreOptions: string
  remove: string
}

interface BookmarkContextMenuBodyProps {
  sidebarItem: SidebarItem
}

/**
 * Built lazily inside Radix `<ContextMenuContent>` so closed rows pay zero cost
 * and closing menus keep their items mounted through Radix's exit animation.
 */
function BookmarkContextMenuBody({ sidebarItem }: BookmarkContextMenuBodyProps): React.JSX.Element {
  return <OpenTargetMenuItems tab={createTabFromSidebarItem(sidebarItem)} />
}

interface BookmarkDropdownMenuBodyProps {
  bookmarkId: string
  sidebarItem: SidebarItem
  removeLabel: string
  onRemove: (bookmarkId: string, event: React.MouseEvent) => void
}

/**
 * Built lazily inside Radix `<DropdownMenuContent>` so closed rows pay zero cost
 * and closing menus keep their items mounted through Radix's exit animation.
 */
function BookmarkDropdownMenuBody({
  bookmarkId,
  sidebarItem,
  removeLabel,
  onRemove
}: BookmarkDropdownMenuBodyProps): React.JSX.Element {
  return (
    <>
      <OpenTargetMenuItems
        tab={createTabFromSidebarItem(sidebarItem)}
        component={DropdownMenuItem}
      />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={(event) => onRemove(bookmarkId, event)}
        className="text-destructive focus:text-destructive"
      >
        <Trash2 className="size-4 me-2" />
        {removeLabel}
      </DropdownMenuItem>
    </>
  )
}

interface BookmarkRowProps {
  bookmark: BookmarkWithItem
  isActive: boolean
  reorderable: boolean
  labels: BookmarkRowLabels
  onOpen: (item: SidebarItem, event: React.MouseEvent) => void
  onMiddleClick: (item: SidebarItem, event: React.MouseEvent) => void
  onRemove: (bookmarkId: string, event: React.MouseEvent) => void
  onOverlayOpenChange?: (bookmarkId: string, open: boolean) => void
}

const BookmarkRow = React.memo(function BookmarkRow({
  bookmark,
  isActive,
  reorderable,
  labels,
  onOpen,
  onMiddleClick,
  onRemove,
  onOverlayOpenChange
}: BookmarkRowProps): React.JSX.Element {
  const overlayRef = React.useRef({ context: false, dropdown: false })
  const onOverlayOpenChangeRef = React.useRef(onOverlayOpenChange)
  React.useEffect(() => {
    onOverlayOpenChangeRef.current = onOverlayOpenChange
  }, [onOverlayOpenChange])

  // Clear pinned row state if a virtualized row unmounts while a menu is open.
  React.useEffect(() => {
    const id = bookmark.id
    return () => {
      const current = overlayRef.current
      if (current.context || current.dropdown) {
        overlayRef.current = { context: false, dropdown: false }
        onOverlayOpenChangeRef.current?.(id, false)
      }
    }
  }, [bookmark.id])

  const updateOverlay = React.useCallback(
    (field: 'context' | 'dropdown', open: boolean) => {
      const prev = overlayRef.current
      const wasOpen = prev.context || prev.dropdown
      const next = { ...prev, [field]: open }
      overlayRef.current = next
      const isOpen = next.context || next.dropdown
      if (wasOpen !== isOpen) {
        onOverlayOpenChange?.(bookmark.id, isOpen)
      }
    },
    [bookmark.id, onOverlayOpenChange]
  )

  const handleContextOpenChange = React.useCallback(
    (open: boolean) => updateOverlay('context', open),
    [updateOverlay]
  )

  const handleDropdownOpenChange = React.useCallback(
    (open: boolean) => updateOverlay('dropdown', open),
    [updateOverlay]
  )

  const sidebarItem = React.useMemo(
    () => bookmarkSidebarItem(bookmark, labels.untitled),
    [bookmark, labels.untitled]
  )
  const { title, emoji, iconColor } = sidebarItem
  const isBadgeBookmark =
    bookmark.itemType === BookmarkItemTypes.NOTE ||
    bookmark.itemType === BookmarkItemTypes.FOLDER ||
    bookmark.itemType === BookmarkItemTypes.CANVAS

  return (
    <SortableBookmarkItem id={bookmark.id} disabled={!reorderable}>
      <ContextMenu onOpenChange={handleContextOpenChange}>
        <ContextMenuTrigger asChild>
          <SidebarMenuButton
            tooltip={title}
            onClick={(event) => onOpen(sidebarItem, event)}
            onMouseDown={(event) => onMiddleClick(sidebarItem, event)}
            isActive={isActive}
            className="group h-7 gap-1.5 rounded-[5px] py-0 ps-1 pe-8"
          >
            {/* Leading block mirrors the notes tree: expander slot + icon slot */}
            <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
              <span className="size-4" />
              <span className="flex size-5 items-center justify-center text-base leading-none">
                {emoji ? (
                  <NoteIconDisplay
                    value={emoji}
                    badge={isBadgeBookmark}
                    iconColor={isBadgeBookmark ? iconColor : undefined}
                    className={isBadgeBookmark ? undefined : 'shrink-0'}
                  />
                ) : (
                  React.createElement(bookmarkIcon(bookmark.itemType), {
                    className: 'size-4 shrink-0 text-sidebar-foreground'
                  })
                )}
              </span>
            </span>

            <span className="sidebar-label-fade flex-1 text-[13px] text-sidebar-text-folder font-medium">
              {title}
            </span>
          </SidebarMenuButton>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          <BookmarkContextMenuBody sidebarItem={sidebarItem} />
        </ContextMenuContent>
      </ContextMenu>

      {/* Actions dropdown */}
      <DropdownMenu onOpenChange={handleDropdownOpenChange}>
        <DropdownMenuTrigger asChild>
          <SidebarMenuAction
            className="top-1 opacity-0 group-hover/menu-item:opacity-100 group-focus-within/menu-item:opacity-100 data-[state=open]:opacity-100 transition-opacity"
            showOnHover
          >
            <MoreHorizontal className="size-4" />
            <span className="sr-only">{labels.moreOptions}</span>
          </SidebarMenuAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <BookmarkDropdownMenuBody
            bookmarkId={bookmark.id}
            sidebarItem={sidebarItem}
            removeLabel={labels.remove}
            onRemove={onRemove}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </SortableBookmarkItem>
  )
})

interface VirtualizedBookmarkRowsProps {
  bookmarks: readonly BookmarkWithItem[]
  reorderable: boolean
  activeDragId: string | null
  labels: BookmarkRowLabels
  isActiveItem: (item: SidebarItem) => boolean
  onOpen: (item: SidebarItem, event: React.MouseEvent) => void
  onMiddleClick: (item: SidebarItem, event: React.MouseEvent) => void
  onRemove: (bookmarkId: string, event: React.MouseEvent) => void
}

function VirtualizedBookmarkRows({
  bookmarks,
  reorderable,
  activeDragId,
  labels,
  isActiveItem,
  onOpen,
  onMiddleClick,
  onRemove
}: VirtualizedBookmarkRowsProps): React.JSX.Element {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const [openOverlayId, setOpenOverlayId] = React.useState<string | null>(null)
  const getScrollElement = React.useCallback(() => scrollRef.current, [])

  const handleOverlayOpenChange = React.useCallback((bookmarkId: string, open: boolean) => {
    setOpenOverlayId((current) => {
      if (open) return bookmarkId
      return current === bookmarkId ? null : current
    })
  }, [])

  const pinnedIndices = React.useMemo(() => {
    const pinned: number[] = []
    if (openOverlayId !== null) {
      const idx = bookmarks.findIndex((b) => b.id === openOverlayId)
      if (idx !== -1) pinned.push(idx)
    }
    if (activeDragId !== null && activeDragId !== openOverlayId) {
      const idx = bookmarks.findIndex((b) => b.id === activeDragId)
      if (idx !== -1) pinned.push(idx)
    }
    return pinned
  }, [bookmarks, openOverlayId, activeDragId])

  const rangeExtractor = React.useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (pinnedIndices.length === 0) return base
      const merged = new Set(base)
      for (const idx of pinnedIndices) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [pinnedIndices]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns functions that are intentionally not memoized by React Compiler
  const virtualizer = useVirtualizer({
    count: bookmarks.length,
    getScrollElement,
    estimateSize: () => BOOKMARK_ROW_HEIGHT_PX,
    getItemKey: (index) => bookmarks[index]?.id ?? index,
    overscan: BOOKMARK_VIRTUAL_OVERSCAN,
    rangeExtractor,
    initialRect: BOOKMARK_VIRTUAL_INITIAL_RECT,
    observeElementRect: observeScrollElementRect,
    measureElement: (element, entry, instance) => {
      const measured = defaultMeasureElement(element, entry, instance)
      return measured > 0 ? measured : BOOKMARK_ROW_HEIGHT_PX
    }
  })

  return (
    <div
      ref={scrollRef}
      data-testid="bookmark-list-virtual-scroll"
      className="max-h-[40vh] overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized spacer; SortableBookmarkItem renders <li>
        role="list"
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const bookmark = bookmarks[virtualRow.index]
          if (!bookmark) return null
          const isActive = isActiveItem(bookmarkSidebarItem(bookmark, labels.untitled))
          return (
            <div
              key={bookmark.id}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized row wrapper; SortableBookmarkItem renders <li>
              role="listitem"
              aria-setsize={bookmarks.length}
              aria-posinset={virtualRow.index + 1}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className={cn('absolute top-0 start-0 end-0', activeDragId === bookmark.id && 'z-10')}
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              <BookmarkRow
                bookmark={bookmark}
                isActive={isActive}
                reorderable={reorderable}
                labels={labels}
                onOpen={onOpen}
                onMiddleClick={onMiddleClick}
                onRemove={onRemove}
                onOverlayOpenChange={handleOverlayOpenChange}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface SidebarBookmarkListProps {
  /** Maximum number of bookmarks to show before "Show more" */
  maxVisible?: number
  /** Custom class name */
  className?: string
  /** Which order to show them in; only 'manual' allows drag-to-reorder. */
  sortMode?: SidebarSortMode
}

export function SidebarBookmarkList({
  maxVisible = 8,
  className,
  sortMode = 'manual'
}: SidebarBookmarkListProps): React.JSX.Element {
  const { t: tPhaseF } = useT('notes')
  const { t } = useT('common')
  const { bookmarks, isLoading, error, removeBookmark, reorderBookmarks } = useBookmarks({
    sortBy: 'position',
    sortOrder: 'asc'
  })
  const { openSidebarItem } = useSidebarNavigation()
  const isActiveItem = useIsItemActive()
  const { openInNewTab } = useOpenTarget()
  const [showAll, setShowAll] = React.useState(false)
  const [activeDragId, setActiveDragId] = React.useState<string | null>(null)

  const reorderable = isReorderable(sortMode)

  const labels = React.useMemo<BookmarkRowLabels>(
    () => ({
      untitled: t('home.widget.untitled'),
      moreOptions: tPhaseF('phaseF.componentsSidebarSidebarBookmarkList.moreOptions'),
      remove: tPhaseF('phaseF.componentsSidebarSidebarBookmarkList.remove')
    }),
    [t, tPhaseF]
  )

  // Filter to only existing items
  const validBookmarks = React.useMemo(() => {
    return bookmarks
      .filter((b) => b.itemExists)
      .map((bookmark) => ({
        bookmark,
        name: bookmark.itemTitle ?? '',
        position: bookmark.position,
        created: Date.parse(bookmark.createdAt)
      }))
      .toSorted(compareListItems(sortMode))
      .map((entry) => entry.bookmark)
  }, [bookmarks, sortMode])

  // Clear any active drag pin if hidden inside React <Activity mode="hidden"> mid-drag.
  React.useEffect(() => () => setActiveDragId(null), [])

  // REQUIRES a surrounding DndContext — useDndMonitor throws without one. The
  // app's DragProvider wraps the whole tree, so the sidebar's single call site
  // always satisfies this; any new call site (or test) must provide one too.
  // Ids here are bookmark ids; a drag that started anywhere else is ignored.
  useDndMonitor({
    onDragStart: ({ active }) => {
      if (!reorderable) return
      if (active.data.current?.type !== BOOKMARK_SORT_DRAG_TYPE) return
      setActiveDragId(String(active.id))
    },
    onDragCancel: () => {
      setActiveDragId(null)
    },
    onDragEnd: ({ active, over }) => {
      setActiveDragId(null)
      if (!reorderable || !over || active.id === over.id) return
      if (active.data.current?.type !== BOOKMARK_SORT_DRAG_TYPE) return
      const from = validBookmarks.findIndex((b) => b.id === active.id)
      const to = validBookmarks.findIndex((b) => b.id === over.id)
      if (from === -1 || to === -1) return
      const next = arrayMove(validBookmarks, from, to)
      void reorderBookmarks(next.map((b) => b.id))
    }
  })

  const visibleBookmarks = React.useMemo(
    () => (showAll ? validBookmarks : validBookmarks.slice(0, maxVisible)),
    [showAll, validBookmarks, maxVisible]
  )
  const sortableItemIds = React.useMemo(() => visibleBookmarks.map((b) => b.id), [visibleBookmarks])
  const hasMore = validBookmarks.length > maxVisible
  const isVirtualized = visibleBookmarks.length > BOOKMARK_VIRTUALIZE_THRESHOLD

  const handleBookmarkClick = React.useCallback(
    (item: SidebarItem, e: React.MouseEvent) => {
      e.preventDefault()
      openSidebarItem(item)
    },
    [openSidebarItem]
  )

  // Middle-click opens the bookmarked item in a background tab — the same tab
  // the row's "Open in New Tab" menu command builds. Read on mousedown because
  // a middle click never produces `click`.
  const handleBookmarkMiddleClick = React.useCallback(
    (item: SidebarItem, e: React.MouseEvent) => {
      if (e.button !== 1) return
      e.preventDefault()
      openInNewTab(createTabFromSidebarItem(item), { background: true })
    },
    [openInNewTab]
  )

  const handleRemoveBookmark = React.useCallback(
    (bookmarkId: string, e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      void removeBookmark(bookmarkId)
    },
    [removeBookmark]
  )

  if (isLoading) {
    return (
      <div className={cn('px-2 py-1.5', className)}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Star className="size-3 animate-pulse" />
          <span>{tPhaseF('phaseF.componentsSidebarSidebarBookmarkList.loadingBookmarks')}</span>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className={cn('px-2 py-1.5', className)}>
        <span className="text-xs text-destructive">
          {tPhaseF('phaseF.componentsSidebarSidebarBookmarkList.failedToLoadBookmarks')}
        </span>
      </div>
    )
  }

  if (validBookmarks.length === 0) {
    return (
      <div className={cn('px-2 py-1.5', className)}>
        <span className="text-xs text-muted-foreground">
          {tPhaseF('phaseF.componentsSidebarSidebarBookmarkList.noBookmarksYet')}
        </span>
      </div>
    )
  }

  return (
    <div className={className}>
      <SortableContext items={sortableItemIds} strategy={verticalListSortingStrategy}>
        {isVirtualized ? (
          <VirtualizedBookmarkRows
            bookmarks={visibleBookmarks}
            reorderable={reorderable}
            activeDragId={activeDragId}
            labels={labels}
            isActiveItem={isActiveItem}
            onOpen={handleBookmarkClick}
            onMiddleClick={handleBookmarkMiddleClick}
            onRemove={handleRemoveBookmark}
          />
        ) : (
          visibleBookmarks.map((bookmark) => (
            <BookmarkRow
              key={bookmark.id}
              bookmark={bookmark}
              isActive={isActiveItem(bookmarkSidebarItem(bookmark, labels.untitled))}
              reorderable={reorderable}
              labels={labels}
              onOpen={handleBookmarkClick}
              onMiddleClick={handleBookmarkMiddleClick}
              onRemove={handleRemoveBookmark}
            />
          ))
        )}
      </SortableContext>

      {/* Show more/less button */}
      {hasMore && (
        <SidebarMenuItem>
          <SidebarMenuButton
            onClick={() => setShowAll(!showAll)}
            className="text-muted-foreground hover:text-foreground"
          >
            <Star className="size-3.5 opacity-50" />
            <span className="text-xs">
              {showAll ? 'Show less' : `+${validBookmarks.length - maxVisible} more`}
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
    </div>
  )
}

export default SidebarBookmarkList
