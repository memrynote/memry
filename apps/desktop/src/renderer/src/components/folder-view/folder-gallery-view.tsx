/**
 * Folder Gallery (Grid) View
 *
 * Notes as cards with a tinted cover (theme-aware --card-* pastels), large emoji,
 * title, tags, and folder + modified metadata. Row-virtualized with
 * @tanstack/react-virtual using responsive ResizeObserver column count and a
 * single hoisted RowContextMenu.
 */

import { foldTag } from '@memry/shared/tag-fold'
import {
  coverWashForSeed,
  coverWashGradient,
  parseCoverValue,
  type CoverValue
} from '@memry/shared/cover-image'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useT } from '@memry/i18n/renderer'
import { useVault } from '@/hooks/use-vault'
import { toWebviewUrl } from '@/lib/memry-file-url'
import { resolveNoteRelativeUrl } from '@/lib/resolve-note-relative-url'
import { Folder } from '@/lib/icons'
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
  pastelFor,
  formatRelative,
  findNoteIdFromTarget,
  focusNoteElement,
  observeElementRectWithFallback,
  VIRTUAL_FALLBACK_RECT,
  NoteCardKindIcon,
  type TagMetaMap
} from './note-card-pieces'
import { RowContextMenu, type RowMenuActions } from './row-context-menu'
import { folderLabel } from './property-cell'

export const GALLERY_CARD_WIDTH = 272
export const GALLERY_CARD_GAP = 16
const GALLERY_ROW_ESTIMATE = 204
const GALLERY_OVERSCAN = 3
const DEFAULT_GALLERY_COLUMNS = 3

export function computeGalleryColumnCount(contentWidth: number): number {
  if (contentWidth <= 0) return DEFAULT_GALLERY_COLUMNS
  return Math.max(
    1,
    Math.floor((contentWidth + GALLERY_CARD_GAP) / (GALLERY_CARD_WIDTH + GALLERY_CARD_GAP))
  )
}

export interface FolderGalleryViewProps {
  notes: NoteWithProperties[]
  searchQuery?: string
  tagMetaMap: TagMetaMap
  onNoteOpen: (noteId: string) => void
  /** Middle-click gesture: open the card in a background tab. */
  onOpenInBackgroundTab?: (noteId: string) => void
  onTagClick?: (tag: string) => void
  onCreateNote?: () => void
  onClearAll?: () => void
  /**
   * Right-click actions for each card. Without them a card has no context
   * menu, which is what the Home folder widget wants.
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

interface GalleryCardCoverProps {
  cover: CoverValue
  note: NoteWithProperties
  vaultPath: string | null
}

/**
 * The note's own cover in the card band. A photo that fails to load falls back
 * to the wash keyed off the note id, as the note's cover band does.
 */
function GalleryCardCover({ cover, note, vaultPath }: GalleryCardCoverProps): React.JSX.Element {
  const { t } = useT('notes')
  const src =
    cover.kind === 'image' ? resolveNoteRelativeUrl(cover.ref, note.path, vaultPath, note.id) : null
  const [failedSrc, setFailedSrc] = useState<string | null>(null)

  if (src === null || failedSrc === src) {
    const washId = cover.kind === 'wash' ? cover.id : coverWashForSeed(note.id)
    return (
      <div
        data-testid="gallery-card-cover-wash"
        className="h-[90px]"
        style={{ backgroundImage: coverWashGradient(washId) }}
      />
    )
  }
  return (
    <img
      src={toWebviewUrl(src)}
      alt={t('cover.alt')}
      draggable={false}
      loading="lazy"
      onError={() => setFailedSrc(src)}
      data-testid="gallery-card-cover-image"
      className="h-[90px] w-full bg-muted object-cover"
    />
  )
}

export function FolderGalleryView({
  notes,
  searchQuery,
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
}: FolderGalleryViewProps): React.JSX.Element {
  const { t } = useT('notes')
  const { status } = useVault()
  const vaultPath = status?.path ?? null
  const q = searchQuery?.trim().toLowerCase() ?? ''
  const visible = useMemo(() => {
    if (!q) return notes
    return notes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) || n.tags.some((tag) => tag.toLowerCase().includes(q))
    )
  }, [notes, q])

  const [columns, setColumns] = useState(DEFAULT_GALLERY_COLUMNS)
  const [contextNoteId, setContextNoteId] = useState<string | null>(null)
  const pendingFocusNoteIdRef = useRef<string | null>(null)

  // Called before the empty-state early return, as hooks must be. The empty
  // state renders no scroller at all, so restore stays off until cards exist —
  // and flipping `enabled` back on is what re-runs it when they arrive.
  const scrollRef = useRef<HTMLDivElement>(null)
  const getScrollElement = useCallback(() => scrollRef.current, [])
  const hasVisible = visible.length > 0

  useLayoutEffect(() => {
    if (!hasVisible) return undefined
    const el = scrollRef.current
    if (!el) return undefined

    const readContentWidth = (): number => {
      const style = window.getComputedStyle(el)
      const padX =
        (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
      const rawWidth = el.clientWidth > 0 ? el.clientWidth : el.offsetWidth
      return Math.max(0, rawWidth - padX)
    }

    const syncColumns = (width: number): void => {
      if (width <= 0) return
      const nextCols = computeGalleryColumnCount(width)
      setColumns((prev) => (prev === nextCols ? prev : nextCols))
    }

    syncColumns(readContentWidth())

    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      const boxSize = entry?.contentBoxSize?.[0]?.inlineSize
      const nextWidth =
        boxSize !== undefined && boxSize > 0
          ? boxSize
          : entry?.contentRect.width && entry.contentRect.width > 0
            ? entry.contentRect.width
            : readContentWidth()
      syncColumns(nextWidth)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasVisible])

  const rowCount = Math.ceil(visible.length / columns)
  // TanStack Virtual's `useVirtualizer()` returns unstable function refs, a
  // known library limitation the React Compiler can't memoize around.
  // oxlint-disable-next-line react/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement,
    getItemKey: (index) => `${columns}:${index}`,
    estimateSize: () => GALLERY_ROW_ESTIMATE,
    gap: GALLERY_CARD_GAP,
    initialRect: VIRTUAL_FALLBACK_RECT,
    observeElementRect: observeElementRectWithFallback,
    measureElement:
      typeof window !== 'undefined' && !navigator.userAgent.includes('Firefox')
        ? (element) => {
            const height = element.getBoundingClientRect().height
            return height > 0 ? height : GALLERY_ROW_ESTIMATE
          }
        : undefined,
    overscan: GALLERY_OVERSCAN
  })

  useTabScrollRestore({
    getScrollElement,
    virtualizer: rowVirtualizer,
    key: scrollKey,
    enabled: scrollKey !== undefined && hasVisible
  })

  const virtualRows = rowVirtualizer.getVirtualItems()
  const totalSize = rowVirtualizer.getTotalSize()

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
  }, [hasMore, isLoadingMore, onLoadMore, visibleCount, rowCount])

  const handleTriggerContextMenu = useCallback((e: React.MouseEvent) => {
    const noteId = findNoteIdFromTarget(e.target)
    if (!noteId) {
      e.preventDefault()
      return
    }
    setContextNoteId(noteId)
  }, [])

  const handleCardKeyDown = useCallback(
    (e: React.KeyboardEvent, noteId: string, currentIndex: number) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        onNoteOpen(noteId)
        return
      }
      if (visible.length === 0) return

      const dir =
        scrollRef.current && typeof window !== 'undefined'
          ? window.getComputedStyle(scrollRef.current).direction
          : 'ltr'
      const isRtl = dir === 'rtl' || document.documentElement.dir === 'rtl'

      let nextIndex: number
      if (e.key === 'Home') {
        nextIndex = 0
      } else if (e.key === 'End') {
        nextIndex = visible.length - 1
      } else if (e.key === 'ArrowRight') {
        nextIndex = Math.min(visible.length - 1, Math.max(0, currentIndex + (isRtl ? -1 : 1)))
      } else if (e.key === 'ArrowLeft') {
        nextIndex = Math.min(visible.length - 1, Math.max(0, currentIndex + (isRtl ? 1 : -1)))
      } else if (e.key === 'ArrowDown') {
        nextIndex = Math.min(visible.length - 1, currentIndex + columns)
      } else if (e.key === 'ArrowUp') {
        nextIndex = Math.max(0, currentIndex - columns)
      } else {
        return
      }

      const targetNote = visible[nextIndex]
      if (!targetNote) return
      e.preventDefault()
      pendingFocusNoteIdRef.current = targetNote.id
      rowVirtualizer.scrollToIndex(Math.floor(nextIndex / columns), {
        align: 'auto',
        behavior: scrollBehavior()
      })
      if (focusNoteElement(scrollRef.current, targetNote.id)) {
        pendingFocusNoteIdRef.current = null
      }
    },
    [columns, onNoteOpen, rowVirtualizer, visible]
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

  const gallery = (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className={cn('h-full overflow-auto p-4', className)}
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- virtualized spacer; native <ul>/<li> would nest around TagChip's <li>
        role="list"
        className="relative w-full"
        style={{ height: `${totalSize}px` }}
      >
        {virtualRows.map((virtualRow) => {
          const startIndex = virtualRow.index * columns
          const endIndex = Math.min(startIndex + columns, visible.length)
          return (
            <div
              key={virtualRow.key}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- TagChip renders <li>; a native <li> here causes invalid nested <li> HTML
              role="listitem"
              aria-setsize={rowCount}
              aria-posinset={virtualRow.index + 1}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              className="absolute start-0 top-0 grid w-full"
              style={{
                gap: `${GALLERY_CARD_GAP}px`,
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                transform: `translateY(${virtualRow.start}px)`
              }}
            >
              {visible.slice(startIndex, endIndex).map((note, colOffset) => {
                const noteIndex = startIndex + colOffset
                const cover = parseCoverValue(note.cover)
                return (
                  <div
                    key={note.id}
                    data-note-id={note.id}
                    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- whole-card target with nested interactive children; a nested <button> would be invalid HTML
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
                    onMouseDown={(e) =>
                      handleMiddleClick(e, () => onOpenInBackgroundTab?.(note.id))
                    }
                    onKeyDown={(e) => handleCardKeyDown(e, note.id, noteIndex)}
                    className="flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-lg border border-border bg-card transition-shadow hover:shadow-sm focus-visible:ring-2 focus-visible:ring-foreground"
                  >
                    {cover ? (
                      <GalleryCardCover cover={cover} note={note} vaultPath={vaultPath} />
                    ) : (
                      <div
                        className={cn(
                          'flex h-[90px] items-center justify-center',
                          pastelFor(note.emoji || note.title || note.id)
                        )}
                      >
                        {note.emoji ? (
                          <NoteIconDisplay
                            value={note.emoji}
                            badge
                            iconColor={note.iconColor}
                            badgeClassName="size-12 rounded-xl text-[26px]"
                          />
                        ) : (
                          <span className="text-[34px] leading-none">📄</span>
                        )}
                      </div>
                    )}
                    <div className="flex flex-1 flex-col gap-2 p-3">
                      {note.kind === 'task' || note.kind === 'inbox' ? (
                        <div className="flex items-center gap-1.5">
                          <NoteCardKindIcon kind={note.kind} />
                          <span className="line-clamp-2 text-[13px] font-semibold leading-[17px] text-foreground">
                            {note.title || t('editor.title.untitled')}
                          </span>
                        </div>
                      ) : (
                        <span className="line-clamp-2 text-[13px] font-semibold leading-[17px] text-foreground">
                          {note.title || t('editor.title.untitled')}
                        </span>
                      )}
                      {note.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {note.tags.slice(0, 3).map((tag) => (
                            <TagChip
                              key={tag}
                              tag={toTagChip(tag, tagMetaMap.get(foldTag(tag)))}
                              onClick={onTagClick ? () => onTagClick(tag) : undefined}
                            />
                          ))}
                        </div>
                      )}
                      <div className="mt-auto flex items-center gap-1.5 pt-1 text-[11px] text-muted-foreground">
                        <Folder className="size-3 shrink-0" />
                        <span className="truncate">
                          {folderLabel(note.folder, note.path)?.replace(/^\//, '') ?? '—'}
                        </span>
                        <div className="flex-1" />
                        <span className="tabular-nums">{formatRelative(note.modified)}</span>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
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
      {gallery}
    </RowContextMenu>
  ) : (
    gallery
  )
}

export default FolderGalleryView
