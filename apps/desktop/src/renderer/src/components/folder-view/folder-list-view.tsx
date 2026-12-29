/**
 * Folder List View
 *
 * Compact, title-centric single-line list of notes (Linear-vibe). A lighter
 * alternative to the spreadsheet table: title + inline tags + trailing metadata.
 * Virtualized with @tanstack/react-virtual and a single hoisted RowContextMenu.
 */

import { foldTag } from '@memry/shared/tag-fold'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import { FileText } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { scrollBehavior } from '@/lib/scroll-behavior'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { handleMiddleClick } from '@/lib/middle-click'
import { useTabScrollRestore } from '@/hooks/use-tab-scroll-restore'
import type { NoteWithProperties } from '@memry/contracts/folder-view-api'
import { refFromViewRow, startCanvasRowsDrag } from '@/pages/canvas/canvas-bulk-add'
import { FolderViewEmptyState } from './folder-view-empty-state'
import { TagChip } from '@/components/note/tags-row/TagChip'
import {
  toTagChip,
  formatRelative,
  formatWordCount,
  findNoteIdFromTarget,
  focusNoteElement,
  observeElementRectWithFallback,
  VIRTUAL_FALLBACK_RECT,
  NoteCardKindIcon,
  type TagMetaMap
} from './note-card-pieces'
import { RowContextMenu, type RowMenuActions } from './row-context-menu'

const LIST_ROW_HEIGHT_COMPACT = 32
const LIST_ROW_HEIGHT_COMFORTABLE = 40
const LIST_OVERSCAN = 8

export interface FolderListViewProps {
  notes: NoteWithProperties[]
  searchQuery?: string
  density?: 'comfortable' | 'compact'
  tagMetaMap: TagMetaMap
  onNoteOpen: (noteId: string) => void
  /** Middle-click gesture: open the row in a background tab. */
  onOpenInBackgroundTab?: (noteId: string) => void
  onTagClick?: (tag: string) => void
  onCreateNote?: () => void
  onClearAll?: () => void
  /**
   * Right-click actions for each row. Without them a row has no context menu,
   * which is what the Home folder widget wants.
   */
  rowActions?: RowMenuActions
  /**
   * Names this scroller inside the owning tab, turning scroll restore on. Left
   * unset by callers that are not a tab's main content (the Home folder widget),
   * where there is no per-tab offset to restore.
   */
  scrollKey?: string
  hasMore?: boolean
  isLoadingMore?: boolean
  onLoadMore?: () => void
  className?: string
}

export function FolderListView({
  notes,
  searchQuery,
  density = 'comfortable',
  tagMetaMap,
  onNoteOpen,
  onOpenInBackgroundTab,
  onTagClick,
  onCreateNote,
  onClearAll,
  rowActions,
  scrollKey,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  className
}: FolderListViewProps): React.JSX.Element {
  const { t } = useT('notes')
  const q = searchQuery?.trim().toLowerCase() ?? ''
  const visible = useMemo(() => {
    if (!q) return notes
    return notes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) || n.tags.some((tag) => tag.toLowerCase().includes(q))
    )
  }, [notes, q])

  const [contextNoteId, setContextNoteId] = useState<string | null>(null)
  const pendingFocusNoteIdRef = useRef<string | null>(null)

  // Called before the empty-state early return, as hooks must be. The empty
  // state renders no scroller at all, so restore stays off until rows exist —
  // and flipping `enabled` back on is what re-runs it when they arrive.
  const scrollRef = useRef<HTMLMenuElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const estimatedRowHeight =
    density === 'compact' ? LIST_ROW_HEIGHT_COMPACT : LIST_ROW_HEIGHT_COMFORTABLE

  // TanStack Virtual's `useVirtualizer()` returns unstable function refs, a
  // known library limitation the React Compiler can't memoize around.
  // oxlint-disable-next-line react/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement,
    getItemKey: (index) => `${density}:${visible[index]?.id ?? index}`,
    estimateSize: () => estimatedRowHeight,
    initialRect: VIRTUAL_FALLBACK_RECT,
    observeElementRect: observeElementRectWithFallback,
    measureElement:
      typeof window !== 'undefined' && !navigator.userAgent.includes('Firefox')
        ? (element) => {
            const height = element.getBoundingClientRect().height
            return height > 0 ? height : estimatedRowHeight
          }
        : undefined,
    overscan: LIST_OVERSCAN
  })

  useTabScrollRestore({
    getScrollElement,
    virtualizer: rowVirtualizer,
    key: scrollKey,
    enabled: scrollKey !== undefined && visible.length > 0
  })

  const virtualRows = rowVirtualizer.getVirtualItems()
  const totalSize = rowVirtualizer.getTotalSize()

  const hasVisible = visible.length > 0

  useLayoutEffect(() => {
    const pendingId = pendingFocusNoteIdRef.current
    if (!pendingId) return
    const active = document.activeElement
    const scroller = scrollRef.current
    const canRestoreFocus =
      !active || active === document.body || Boolean(scroller?.contains(active))
    if (!canRestoreFocus) {
      pendingFocusNoteIdRef.current = null
      return
    }
    if (focusNoteElement(scroller, pendingId)) {
      pendingFocusNoteIdRef.current = null
    }
  })

  useEffect(() => {
    if (!hasVisible) return undefined
    const el = scrollRef.current
    if (!el) return undefined
    const clearPendingFocus = (): void => {
      pendingFocusNoteIdRef.current = null
    }
    el.addEventListener('wheel', clearPendingFocus, { passive: true })
    el.addEventListener('pointerdown', clearPendingFocus, { passive: true })
    return () => {
      el.removeEventListener('wheel', clearPendingFocus)
      el.removeEventListener('pointerdown', clearPendingFocus)
    }
  }, [hasVisible])

  const handleScroll = useCallback(() => {
    if (!hasMore || isLoadingMore || !onLoadMore) return
    const el = scrollRef.current
    if (!el) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 300) {
      onLoadMore()
    }
  }, [hasMore, isLoadingMore, onLoadMore])

  const visibleCount = visible.length
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !hasMore || isLoadingMore || !onLoadMore) return undefined
    const checkFill = () => {
      if (el.clientHeight > 0 && (visibleCount === 0 || el.scrollHeight <= el.clientHeight + 300)) {
        onLoadMore()
      }
    }
    checkFill()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(checkFill)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, isLoadingMore, onLoadMore, visibleCount])

  const handleTriggerContextMenu = useCallback((e: React.MouseEvent) => {
    const noteId = findNoteIdFromTarget(e.target)
    if (!noteId) {
      e.preventDefault()
      return
    }
    setContextNoteId(noteId)
  }, [])

  const handleRowKeyDown = useCallback(
    (e: React.KeyboardEvent, noteId: string, currentIndex: number) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        onNoteOpen(noteId)
        return
      }
      if (visible.length === 0) return
      let nextIndex: number
      if (e.key === 'Home') {
        nextIndex = 0
      } else if (e.key === 'End') {
        nextIndex = visible.length - 1
      } else if (e.key === 'ArrowDown') {
        nextIndex = Math.min(visible.length - 1, currentIndex + 1)
      } else if (e.key === 'ArrowUp') {
        nextIndex = Math.max(0, currentIndex - 1)
      } else {
        return
      }

      const targetNote = visible[nextIndex]
      if (!targetNote) return
      e.preventDefault()
      pendingFocusNoteIdRef.current = targetNote.id
      rowVirtualizer.scrollToIndex(nextIndex, { align: 'auto', behavior: scrollBehavior() })
      if (focusNoteElement(scrollRef.current, targetNote.id)) {
        pendingFocusNoteIdRef.current = null
      }
    },
    [onNoteOpen, rowVirtualizer, visible]
  )

  const activeContextNote = useMemo(
    () =>
      (contextNoteId
        ? (visible.find((n) => n.id === contextNoteId) ?? notes.find((n) => n.id === contextNoteId))
        : undefined) ?? visible[0],
    [contextNoteId, notes, visible]
  )

  if (visible.length === 0) {
    return (
      <FolderViewEmptyState
        variant={q ? 'no-results' : 'empty'}
        onCreateNote={onCreateNote}
        onClearAll={onClearAll}
        className={cn('h-full', className)}
      />
    )
  }

  const rowH = density === 'compact' ? 'h-8' : 'h-10'

  const list = (
    <menu
      ref={scrollRef}
      onScroll={handleScroll}
      className={cn('@container h-full overflow-auto px-2 py-2', className)}
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized spacer inside <menu>; native <ul>/<li> would nest around TagChip's <li>
        role="list"
        className="relative w-full"
        style={{ height: `${totalSize}px` }}
      >
        {virtualRows.map((virtualRow) => {
          const note = visible[virtualRow.index]
          if (!note) return null
          return (
            <div
              key={note.id}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- TagChip renders <li>; a native <li> here causes invalid nested <li> HTML
              role="listitem"
              aria-setsize={visible.length}
              aria-posinset={virtualRow.index + 1}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              style={{
                transform: `translateY(${virtualRow.start}px)`
              }}
              className="absolute start-0 top-0 w-full"
            >
              <div
                data-note-id={note.id}
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- whole-row card with nested interactive children; a nested <button> would be invalid HTML
                role="button"
                tabIndex={0}
                // Drops onto a canvas as a card; this view has no multi-select.
                draggable
                onDragStart={(e) => {
                  const ref = refFromViewRow(note)
                  startCanvasRowsDrag(e, ref ? [ref] : [])
                }}
                onClick={() => {
                  pendingFocusNoteIdRef.current = null
                  onNoteOpen(note.id)
                }}
                onContextMenu={rowActions ? () => setContextNoteId(note.id) : undefined}
                onMouseDown={(e) => handleMiddleClick(e, () => onOpenInBackgroundTab?.(note.id))}
                onKeyDown={(e) => handleRowKeyDown(e, note.id, virtualRow.index)}
                className={cn(
                  'group flex w-full cursor-pointer items-center gap-2 rounded-md px-2 transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground',
                  rowH
                )}
              >
                <span className="flex w-6 shrink-0 items-center justify-center">
                  {note.emoji ? (
                    <NoteIconDisplay value={note.emoji} badge iconColor={note.iconColor} />
                  ) : (
                    <FileText className="size-[15px] shrink-0 text-muted-foreground" />
                  )}
                </span>
                <span className="flex min-w-16 items-center gap-1 @2xl:w-2/5">
                  <span className="min-w-0 truncate text-[13px] font-medium text-foreground/90">
                    {note.title || t('editor.title.untitled')}
                  </span>
                  <NoteCardKindIcon kind={note.kind} />
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {note.tags.slice(0, 3).map((tag) => (
                    <TagChip
                      key={tag}
                      tag={toTagChip(tag, tagMetaMap.get(foldTag(tag)))}
                      onClick={onTagClick ? () => onTagClick(tag) : undefined}
                    />
                  ))}
                </div>
                <div className="flex-1" />
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                  {formatWordCount(note.wordCount)}
                </span>
                <span className="w-16 shrink-0 text-end text-[11px] tabular-nums text-muted-foreground">
                  {formatRelative(note.modified)}
                </span>
              </div>
            </div>
          )
        })}
      </div>
    </menu>
  )

  return rowActions ? (
    <RowContextMenu
      note={activeContextNote}
      isPartOfSelection={false}
      selectedCount={0}
      selectedNoteIds={[]}
      onNoteOpen={onNoteOpen}
      onTriggerContextMenu={handleTriggerContextMenu}
      {...rowActions}
    >
      {list}
    </RowContextMenu>
  ) : (
    list
  )
}

export default FolderListView
