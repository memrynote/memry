import * as React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'
import type { TagSchemaSnapshot } from '@memry/contracts/tag-schema-api'
import { CategoryBlock } from '@/components/tags-hub/category-block'
import { observeScrollElementRect } from '@/components/tags-hub/virtualized-tag-chips'
import type { HubTag } from '@/hooks/use-tag-categories'

/** Keep small vaults inline; virtualize category sections once total tags exceed this. */
export const TAGS_HUB_SECTION_VIRTUALIZE_THRESHOLD = 120

const DEFAULT_VIEWPORT_RECT = { width: 960, height: 800 }
const SECTION_BASE_HEIGHT = 96
const ESTIMATED_CHIPS_PER_ROW = 8
const CHIP_ROW_HEIGHT = 36

export interface HubSection {
  id: string | null
  name: string
  tags: HubTag[]
}

export interface VirtualizedCategorySectionsProps {
  sections: readonly HubSection[]
  sortable: boolean
  schemaSnapshot?: TagSchemaSnapshot
  hasFieldsLabel: string
  getScrollElement: () => HTMLElement | null
  activeDragCategoryId: string | null
  activeDragTag: string | null
  onTagOpen: (tag: string) => void
  onRenameCategory: (id: string, name: string) => void
  onDeleteCategory: (id: string) => void
}

export function VirtualizedCategorySections({
  sections,
  sortable,
  schemaSnapshot,
  hasFieldsLabel,
  getScrollElement,
  activeDragCategoryId,
  activeDragTag,
  onTagOpen,
  onRenameCategory,
  onDeleteCategory
}: VirtualizedCategorySectionsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)

  const measureMargin = useCallback(() => {
    const container = containerRef.current
    const viewport = getScrollElement()
    if (!container || !viewport) return
    const containerRect = container.getBoundingClientRect()
    const viewportRect = viewport.getBoundingClientRect()
    const nextMargin = Math.max(
      0,
      Math.round(containerRect.top - viewportRect.top + viewport.scrollTop)
    )
    setScrollMargin((prev) => (Math.abs(prev - nextMargin) >= 2 ? nextMargin : prev))
  }, [getScrollElement])

  useLayoutEffect(() => {
    measureMargin()
  }, [measureMargin])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => measureMargin())
    const targets = new Set<Element>([container])
    if (container.parentElement) targets.add(container.parentElement)
    const viewportContent = getScrollElement()?.firstElementChild
    if (viewportContent) targets.add(viewportContent)
    for (const target of targets) observer.observe(target)
    return () => observer.disconnect()
  }, [measureMargin, getScrollElement])

  const pinnedIndex = useMemo(() => {
    if (activeDragCategoryId !== null) {
      return sections.findIndex((section) => section.id === activeDragCategoryId)
    }
    if (activeDragTag !== null) {
      return sections.findIndex((section) =>
        section.tags.some((entry) => entry.tag === activeDragTag)
      )
    }
    return -1
  }, [sections, activeDragCategoryId, activeDragTag])

  const rangeExtractor = useCallback(
    (range: Range): number[] => {
      const indices = defaultRangeExtractor(range)
      if (pinnedIndex >= 0 && !indices.includes(pinnedIndex)) {
        return [...indices, pinnedIndex].toSorted((a, b) => a - b)
      }
      return indices
    },
    [pinnedIndex]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: sections.length,
    getScrollElement,
    getItemKey: (index) => sections[index]?.id ?? '__uncategorized__',
    estimateSize: (index) => {
      const count = sections[index]?.tags.length ?? 0
      const rows = Math.max(1, Math.ceil(count / ESTIMATED_CHIPS_PER_ROW))
      return SECTION_BASE_HEIGHT + rows * CHIP_ROW_HEIGHT
    },
    measureElement: (element, _entry, instance) => {
      const height = element.getBoundingClientRect().height
      if (height > 0) return Math.ceil(height)
      const index = Number(element.getAttribute('data-index'))
      return Number.isFinite(index)
        ? instance.options.estimateSize(index)
        : SECTION_BASE_HEIGHT + CHIP_ROW_HEIGHT
    },
    overscan: 2,
    scrollMargin,
    initialRect: DEFAULT_VIEWPORT_RECT,
    observeElementRect: observeScrollElementRect,
    rangeExtractor
  })

  const virtualItems = virtualizer.getVirtualItems()

  return (
    <div
      ref={containerRef}
      className="relative w-full"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualItems.map((virtualItem) => {
        const section = sections[virtualItem.index]
        if (!section) return null
        const sectionId = section.id
        return (
          <div
            key={virtualItem.key}
            data-index={virtualItem.index}
            ref={virtualizer.measureElement}
            className="absolute start-0 top-0 w-full"
            style={{
              transform: `translateY(${virtualItem.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <CategoryBlock
              id={sectionId}
              name={section.name}
              tags={section.tags}
              isFirst={virtualItem.index === 0}
              sortable={sortable}
              schemaSnapshot={schemaSnapshot}
              hasFieldsLabel={hasFieldsLabel}
              getScrollElement={getScrollElement}
              activeDragTag={activeDragTag}
              layoutOffset={virtualItem.start}
              onTagOpen={onTagOpen}
              onRename={sectionId !== null ? onRenameCategory : undefined}
              onDelete={sectionId !== null ? onDeleteCategory : undefined}
            />
          </div>
        )
      })}
    </div>
  )
}
