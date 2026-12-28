import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import type { VaultAttachmentEntry } from '@memry/contracts/notes-api'
import { useT } from '@memry/i18n/renderer'
import { toMemryFileUrl, toWebviewUrl } from '@/lib/memry-file-url'
import { Loader2 } from '@/lib/icons'
import { cn } from '@/lib/utils'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  resetElementScrollTop
} from '@/components/ui/use-virtualized-cmdk'
import { attachmentKey } from './content-area/attachment-picker-dialog'

export const FROM_NOTE_COLUMNS = 3
export const FROM_NOTE_VIRTUALIZE_THRESHOLD = 12

const ESTIMATED_ROW_HEIGHT_PX = 110
const PANEL_PADDING_PX = 8
const ROW_OVERSCAN = 2
const INITIAL_PANEL_RECT: Rect = { width: 528, height: 320 }
const observePanelRect = createObserveScrollElementRect(INITIAL_PANEL_RECT)

/**
 * Where a listed vault attachment's bytes sit, as a URL the picker can show.
 * The layout is the one `saveAttachment` writes: `attachments/<owner>/<file>`.
 */
function vaultAttachmentUrl(entry: VaultAttachmentEntry, vaultPath: string | null): string | null {
  if (!vaultPath) return null
  return toWebviewUrl(
    toMemryFileUrl(`${vaultPath}/attachments/${entry.ownerNoteId}/${entry.filename}`)
  )
}

interface FromNoteTileProps {
  entry: VaultAttachmentEntry
  vaultPath: string | null
  isSelected: boolean
  onSelect: (entry: VaultAttachmentEntry) => void
}

function FromNoteTile({ entry, vaultPath, isSelected, onSelect }: FromNoteTileProps) {
  const caption = entry.ownerNoteTitle ?? entry.displayName
  return (
    <button
      type="button"
      onClick={() => onSelect(entry)}
      // oxlint-disable-next-line jsx-a11y/role-supports-aria-props -- aria attribute is valid for this widget pattern; lint role inference is incomplete
      aria-selected={isSelected}
      className={cn(
        'flex flex-col gap-1 rounded-lg p-0.5 text-start',
        'focus-visible:outline-none',
        isSelected && 'ring-2 ring-ring'
      )}
      data-testid="cover-picker-row"
    >
      <img
        src={vaultAttachmentUrl(entry, vaultPath) ?? undefined}
        alt=""
        loading="lazy"
        className="h-[76px] w-full rounded-md bg-muted object-cover"
      />
      <span className="truncate px-1 pb-0.5 text-[11px] text-muted-foreground" title={caption}>
        {caption}
      </span>
    </button>
  )
}

interface VirtualizedFromNoteGridProps {
  entries: readonly VaultAttachmentEntry[]
  query: string
  activeIndex: number
  vaultPath: string | null
  scrollElementRef: React.RefObject<HTMLDivElement | null>
  onSelect: (entry: VaultAttachmentEntry) => void
}

function VirtualizedFromNoteGrid({
  entries,
  query,
  activeIndex,
  vaultPath,
  scrollElementRef,
  onSelect
}: VirtualizedFromNoteGridProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const resolvedScrollElRef = useRef<HTMLElement | null>(null)

  const rowCount = Math.ceil(entries.length / FROM_NOTE_COLUMNS)
  const activeRow = activeIndex >= 0 ? Math.floor(activeIndex / FROM_NOTE_COLUMNS) : -1

  const rootScale = useMemo(() => getRootFontScale(), [])
  const estimatedRowHeight = Math.round(ESTIMATED_ROW_HEIGHT_PX * rootScale)
  const paddingPx = Math.round(PANEL_PADDING_PX * rootScale)

  const getScrollElement = useCallback(() => {
    if (resolvedScrollElRef.current?.isConnected) return resolvedScrollElRef.current
    const el =
      scrollElementRef.current ??
      containerRef.current?.closest<HTMLElement>('[data-testid="cover-picker-panel"]') ??
      null
    resolvedScrollElRef.current = el
    return el
  }, [scrollElementRef])

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (activeRow < 0 || activeRow >= rowCount || base.includes(activeRow)) {
        return base
      }
      return [...base, activeRow].toSorted((a, b) => a - b)
    },
    [activeRow, rowCount]
  )

  const estimateRowSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const getItemKey = useCallback(
    (rowIndex: number) => {
      const first = entries[rowIndex * FROM_NOTE_COLUMNS]
      return first ? `${rowIndex}:${attachmentKey(first)}` : rowIndex
    },
    [entries]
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
      return estimatedRowHeight
    },
    [estimatedRowHeight]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey,
    measureElement,
    overscan: ROW_OVERSCAN,
    rangeExtractor,
    scrollPaddingStart: paddingPx,
    scrollPaddingEnd: paddingPx,
    initialRect: INITIAL_PANEL_RECT,
    observeElementRect: observePanelRect
  })

  const prevQueryRef = useRef(query)
  useLayoutEffect(() => {
    if (prevQueryRef.current === query) return
    prevQueryRef.current = query
    virtualizer.scrollToOffset(0)
    resetElementScrollTop(getScrollElement())
  }, [query, virtualizer, getScrollElement])

  const prevActiveIndexRef = useRef(activeIndex)
  useLayoutEffect(() => {
    if (prevActiveIndexRef.current === activeIndex) return
    prevActiveIndexRef.current = activeIndex
    if (activeRow >= 0 && activeRow < rowCount) {
      virtualizer.scrollToIndex(activeRow, { align: 'auto' })
    }
  }, [activeIndex, activeRow, rowCount, virtualizer])

  return (
    <div
      ref={containerRef}
      data-testid="cover-picker-from-note-virtual"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const start = virtualRow.index * FROM_NOTE_COLUMNS
        const rowEntries = entries.slice(start, start + FROM_NOTE_COLUMNS)
        const isLastRow = virtualRow.index === rowCount - 1
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className={cn(
              'absolute top-0 start-0 end-0 grid grid-cols-3 gap-2',
              !isLastRow && 'pb-2'
            )}
            style={{ transform: `translateY(${virtualRow.start}px)` }}
          >
            {rowEntries.map((entry, colIndex) => {
              const index = start + colIndex
              return (
                <FromNoteTile
                  key={attachmentKey(entry)}
                  entry={entry}
                  vaultPath={vaultPath}
                  isSelected={index === activeIndex}
                  onSelect={onSelect}
                />
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

export interface FromNoteCoverTabProps {
  entries: readonly VaultAttachmentEntry[]
  loading: boolean
  query: string
  activeIndex: number
  vaultPath: string | null
  scrollElementRef: React.RefObject<HTMLDivElement | null>
  onSelect: (entry: VaultAttachmentEntry) => void
}

export function FromNoteCoverTab({
  entries,
  loading,
  query,
  activeIndex,
  vaultPath,
  scrollElementRef,
  onSelect
}: FromNoteCoverTabProps) {
  const { t } = useT('notes')
  const prevQueryRef = useRef(query)

  useLayoutEffect(() => {
    if (prevQueryRef.current === query) return
    prevQueryRef.current = query
    resetElementScrollTop(scrollElementRef.current)
  }, [query, scrollElementRef])

  if (loading && entries.length === 0) {
    return (
      <div
        className="flex h-full items-center justify-center text-muted-foreground"
        data-testid="cover-picker-from-note-loading"
      >
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    )
  }

  if (entries.length === 0) {
    return (
      <div className="grid grid-cols-3 gap-2">
        <p
          className="col-span-3 px-2 py-5 text-center text-sm text-muted-foreground"
          data-testid="cover-picker-empty"
        >
          {query ? t('cover.picker.noMatches') : t('cover.picker.empty')}
        </p>
      </div>
    )
  }

  if (entries.length > FROM_NOTE_VIRTUALIZE_THRESHOLD) {
    return (
      <VirtualizedFromNoteGrid
        entries={entries}
        query={query}
        activeIndex={activeIndex}
        vaultPath={vaultPath}
        scrollElementRef={scrollElementRef}
        onSelect={onSelect}
      />
    )
  }

  return (
    <div className="grid grid-cols-3 gap-2">
      {entries.map((entry, index) => (
        <FromNoteTile
          key={attachmentKey(entry)}
          entry={entry}
          vaultPath={vaultPath}
          isSelected={index === activeIndex}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}
