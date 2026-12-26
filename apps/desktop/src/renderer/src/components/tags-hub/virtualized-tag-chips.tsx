import * as React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import type { TagSchemaSnapshot } from '@memry/contracts/tag-schema-api'
import { tagHasFields } from '@/features/tag-fields/use-tag-schemas'
import { TagChipButton, TagChipItem } from '@/components/tags-hub/tag-chip-item'
import type { HubTag } from '@/hooks/use-tag-categories'

/** Keep small tag lists inline; virtualize once a list exceeds this threshold. */
export const TAG_CHIP_VIRTUALIZE_THRESHOLD = 120

const DEFAULT_CONTAINER_WIDTH = 960
const DEFAULT_VIEWPORT_RECT: Rect = { width: DEFAULT_CONTAINER_WIDTH, height: 800 }
const HORIZONTAL_PAGE_PADDING_PX = 80
const CHIP_ROW_HEIGHT = 36
const CHIP_GAP_PX = 8
const CHIP_BASE_CHROME_PX = 52
const CHIP_CHAR_WIDTH_PX = 8.4
const CHIP_COUNT_CHAR_WIDTH_PX = 7.4
const CHIP_FIELDS_ICON_PX = 18

/**
 * Estimates a chip's rendered width so variable-width chips pack into rows
 * close to `flex-wrap`. Each row still renders with `flex-wrap` and dynamic
 * `measureElement` height tracking, so wider glyphs (CJK/RTL/bold fonts) never
 * overlap or clip.
 */
function estimateChipWidth(tag: HubTag, hasFields: boolean): number {
  const countDigits = String(tag.count).length
  return Math.ceil(
    CHIP_BASE_CHROME_PX +
      tag.tag.length * CHIP_CHAR_WIDTH_PX +
      countDigits * CHIP_COUNT_CHAR_WIDTH_PX +
      (hasFields ? CHIP_FIELDS_ICON_PX : 0)
  )
}

export function packTagRows(
  tags: readonly HubTag[],
  containerWidth: number,
  schemaSnapshot?: TagSchemaSnapshot
): HubTag[][] {
  if (tags.length === 0) return []
  const maxWidth = Math.max(240, containerWidth)
  const rows: HubTag[][] = []
  let currentRow: HubTag[] = []
  let currentWidth = 0

  for (const tag of tags) {
    const chipWidth = estimateChipWidth(tag, tagHasFields(schemaSnapshot, tag.tag))
    const nextWidth = currentRow.length === 0 ? chipWidth : currentWidth + CHIP_GAP_PX + chipWidth
    if (currentRow.length > 0 && nextWidth > maxWidth) {
      rows.push(currentRow)
      currentRow = [tag]
      currentWidth = chipWidth
    } else {
      currentRow.push(tag)
      currentWidth = nextWidth
    }
  }
  if (currentRow.length > 0) rows.push(currentRow)
  return rows
}

/**
 * Wraps `@tanstack/virtual-core`'s `observeElementRect` so zero-sized test
 * environments (jsdom) fall back to a non-empty viewport rect while real
 * browsers observe live container dimensions.
 */
export function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(DEFAULT_VIEWPORT_RECT)
      return
    }
    cb(rect)
  })
}

export interface TagChipGridProps {
  tags: readonly HubTag[]
  categoryId: string | null
  sortable: boolean
  onTagOpen: (tag: string) => void
  schemaSnapshot?: TagSchemaSnapshot
  hasFieldsLabel?: string
  getScrollElement?: () => HTMLElement | null
  activeDragTag?: string | null
  /** Parent virtualizer offset; triggers `scrollMargin` re-measurement when a nested section shifts. */
  layoutOffset?: number
}

function VirtualizedTagChipGrid({
  tags,
  categoryId,
  sortable,
  onTagOpen,
  schemaSnapshot,
  hasFieldsLabel,
  getScrollElement,
  activeDragTag,
  layoutOffset
}: TagChipGridProps & { getScrollElement: () => HTMLElement | null }): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState(() => {
    const viewportWidth = getScrollElement()?.clientWidth ?? 0
    return viewportWidth > HORIZONTAL_PAGE_PADDING_PX
      ? viewportWidth - HORIZONTAL_PAGE_PADDING_PX
      : DEFAULT_CONTAINER_WIDTH
  })
  const [scrollMargin, setScrollMargin] = useState(0)

  const measureLayout = useCallback(() => {
    const container = containerRef.current
    if (!container) return
    const width = container.clientWidth
    if (width > 0) {
      setContainerWidth((prev) => (Math.abs(prev - width) >= 4 ? width : prev))
    }
    const viewport = getScrollElement()
    if (viewport) {
      const containerRect = container.getBoundingClientRect()
      const viewportRect = viewport.getBoundingClientRect()
      const nextMargin = Math.max(
        0,
        Math.round(containerRect.top - viewportRect.top + viewport.scrollTop)
      )
      setScrollMargin((prev) => (Math.abs(prev - nextMargin) >= 2 ? nextMargin : prev))
    }
  }, [getScrollElement])

  useLayoutEffect(() => {
    measureLayout()
  }, [measureLayout, layoutOffset])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => measureLayout())
    const targets = new Set<Element>([container])
    if (container.parentElement) targets.add(container.parentElement)
    const viewportContent = getScrollElement()?.firstElementChild
    if (viewportContent) targets.add(viewportContent)
    for (const target of targets) observer.observe(target)
    return () => observer.disconnect()
  }, [measureLayout, getScrollElement])

  const rows = useMemo(
    () => packTagRows(tags, containerWidth, schemaSnapshot),
    [tags, containerWidth, schemaSnapshot]
  )

  const activeRowIndex = useMemo(() => {
    if (!activeDragTag) return -1
    return rows.findIndex((row) => row.some((entry) => entry.tag === activeDragTag))
  }, [rows, activeDragTag])

  const rangeExtractor = useCallback(
    (range: Range): number[] => {
      const indices = defaultRangeExtractor(range)
      if (activeRowIndex >= 0 && !indices.includes(activeRowIndex)) {
        return [...indices, activeRowIndex].toSorted((a, b) => a - b)
      }
      return indices
    },
    [activeRowIndex]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize: () => CHIP_ROW_HEIGHT,
    measureElement: (element) => {
      const height = element.getBoundingClientRect().height
      return height > 0 ? Math.ceil(height) : CHIP_ROW_HEIGHT
    },
    overscan: 4,
    scrollMargin,
    initialRect: DEFAULT_VIEWPORT_RECT,
    observeElementRect: observeScrollElementRect,
    rangeExtractor
  })

  const virtualRows = virtualizer.getVirtualItems()
  const totalHeight = Math.max(0, virtualizer.getTotalSize() - CHIP_GAP_PX)

  return (
    <div ref={containerRef} className="relative w-full" style={{ height: totalHeight }}>
      {virtualRows.map((virtualRow) => {
        const row = rows[virtualRow.index]
        if (!row) return null
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute start-0 top-0 flex w-full flex-wrap gap-2 pb-2"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            {row.map((tag) => {
              const hasFields =
                hasFieldsLabel !== undefined ? tagHasFields(schemaSnapshot, tag.tag) : undefined
              return sortable ? (
                <TagChipItem
                  key={tag.tag}
                  tag={tag}
                  categoryId={categoryId}
                  onOpen={onTagOpen}
                  hasFields={hasFields}
                  hasFieldsLabel={hasFieldsLabel}
                />
              ) : (
                <TagChipButton
                  key={tag.tag}
                  tag={tag}
                  onOpen={onTagOpen}
                  hasFields={hasFields}
                  hasFieldsLabel={hasFieldsLabel}
                />
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

export function TagChipGrid({
  tags,
  categoryId,
  sortable,
  onTagOpen,
  schemaSnapshot,
  hasFieldsLabel,
  getScrollElement,
  activeDragTag,
  layoutOffset
}: TagChipGridProps): React.JSX.Element {
  if (tags.length > TAG_CHIP_VIRTUALIZE_THRESHOLD && getScrollElement) {
    return (
      <VirtualizedTagChipGrid
        tags={tags}
        categoryId={categoryId}
        sortable={sortable}
        onTagOpen={onTagOpen}
        schemaSnapshot={schemaSnapshot}
        hasFieldsLabel={hasFieldsLabel}
        getScrollElement={getScrollElement}
        activeDragTag={activeDragTag}
        layoutOffset={layoutOffset}
      />
    )
  }

  return (
    <>
      {tags.map((tag) => {
        const hasFields =
          hasFieldsLabel !== undefined ? tagHasFields(schemaSnapshot, tag.tag) : undefined
        return sortable ? (
          <TagChipItem
            key={tag.tag}
            tag={tag}
            categoryId={categoryId}
            onOpen={onTagOpen}
            hasFields={hasFields}
            hasFieldsLabel={hasFieldsLabel}
          />
        ) : (
          <TagChipButton
            key={tag.tag}
            tag={tag}
            onOpen={onTagOpen}
            hasFields={hasFields}
            hasFieldsLabel={hasFieldsLabel}
          />
        )
      })}
    </>
  )
}
