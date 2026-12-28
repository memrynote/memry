import { foldTag } from '@memry/shared/tag-fold'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'

import { cn } from '@/lib/utils'
import { CheckMark } from '@/components/ui/check-mark'
import { FilterSearchHeader } from '@/components/ui/filter-search-header'
import { FilterFooter } from '@/components/ui/filter-footer'
import { StatusDot } from '@/components/ui/status-dot'
import { getTagColors } from '@/components/note/tags-row'
import { useNoteTagsQuery } from '@/hooks/use-notes-query'
import {
  createObserveScrollElementRect,
  getRootFontScale,
  measureVirtualElement,
  useSearchScrollReset,
  useVirtualFocusRequest,
  useVirtualRowKeyboardNav
} from '@/components/tasks/virtual-picker-utils'
import type { Task } from '@/data/task-model'
import { BackButton } from './priority-panel'
import { useT } from '@memry/i18n/renderer'

export const TAG_PANEL_VIRTUALIZE_THRESHOLD = 30
const TAG_ROW_HEIGHT_PX = 28
const TAG_LIST_PADDING_PX = 4
const TAG_VIRTUAL_OVERSCAN = 4
const TAG_VIRTUAL_INITIAL_RECT: Rect = { width: 212, height: 320 }

const observeTagScrollRect = createObserveScrollElementRect(TAG_VIRTUAL_INITIAL_RECT)

interface TagDefItem {
  tag: string
  color: string
}

interface TagPanelProps {
  searchQuery: string
  onSearchChange: (query: string) => void
  selectedTags: string[]
  onToggleTag: (tag: string) => void
  onClose: () => void
  onGoBack: () => void
  tasks: Task[]
}

interface TagRowButtonProps {
  def: TagDefItem
  checked: boolean
  count: number
  onToggleTag: (tag: string) => void
  virtualized?: boolean
}

function TagRowButton({
  def,
  checked,
  count,
  onToggleTag,
  virtualized = false
}: TagRowButtonProps): React.JSX.Element {
  const colors = getTagColors(def.color, def.tag)
  return (
    <button
      type="button"
      onClick={() => onToggleTag(def.tag)}
      aria-pressed={checked}
      data-tag-key={virtualized ? def.tag : undefined}
      className={cn(
        'flex items-center rounded-[5px] py-1.5 px-2 gap-2 transition-colors',
        virtualized && 'w-full',
        checked ? 'bg-accent' : 'hover:bg-accent'
      )}
    >
      <StatusDot color={colors.text} />
      <span
        className={cn(
          'truncate text-[13px] leading-4',
          checked ? 'text-foreground' : 'text-muted-foreground'
        )}
      >
        {def.tag}
      </span>
      <span
        className={cn(
          'ms-auto text-[11px] leading-3.5 tabular-nums',
          checked ? 'text-text-secondary' : 'text-text-tertiary'
        )}
      >
        {count}
      </span>
      {checked && <CheckMark className="text-foreground" />}
    </button>
  )
}

interface VirtualizedTagPanelRowsProps {
  tags: readonly TagDefItem[]
  searchQuery: string
  selectedFolded: ReadonlySet<string>
  countsByTag: ReadonlyMap<string, number>
  onToggleTag: (tag: string) => void
  scrollRef: React.RefObject<HTMLDivElement | null>
  resetScrollOnMount: boolean
}

function VirtualizedTagPanelRows({
  tags,
  searchQuery,
  selectedFolded,
  countsByTag,
  onToggleTag,
  scrollRef,
  resetScrollOnMount
}: VirtualizedTagPanelRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (scrollRef.current?.scrollTop ?? 0)),
    [resetScrollOnMount, scrollRef]
  )

  const { rowKeys, keyIndexMap } = useMemo(() => {
    const keys: string[] = []
    const byKey = new Map<string, number>()
    for (let i = 0; i < tags.length; i++) {
      const key = tags[i].tag
      keys.push(key)
      byKey.set(key, i)
    }
    return { rowKeys: keys, keyIndexMap: byKey }
  }, [tags])

  const { rowHeightPx, listPaddingPx } = useMemo(() => {
    const scale = getRootFontScale()
    return {
      rowHeightPx: Math.round(TAG_ROW_HEIGHT_PX * scale),
      listPaddingPx: Math.round(TAG_LIST_PADDING_PX * scale)
    }
  }, [])

  const estimateSize = useCallback(() => rowHeightPx, [rowHeightPx])
  const getItemKey = useCallback((index: number) => tags[index]?.tag ?? index, [tags])
  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
    ) => measureVirtualElement(element, entry, instance, () => rowHeightPx),
    [rowHeightPx]
  )

  const [focusRequest, setFocusRequest] = useVirtualFocusRequest(searchQuery)
  const focusedRowIndex = focusRequest.key ? (keyIndexMap.get(focusRequest.key) ?? -1) : -1

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (focusedRowIndex < 0 || focusedRowIndex >= tags.length || base.includes(focusedRowIndex)) {
        return base
      }
      return [...base, focusedRowIndex].toSorted((a, b) => a - b)
    },
    [focusedRowIndex, tags.length]
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: tags.length,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: TAG_VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin: listPaddingPx,
    scrollPaddingStart: listPaddingPx,
    scrollPaddingEnd: listPaddingPx,
    initialRect: TAG_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeTagScrollRect
  })

  useVirtualRowKeyboardNav({
    containerRef,
    scrollRef,
    rowKeys,
    keyIndexMap,
    dataKeyAttr: 'data-tag-key',
    searchQuery,
    virtualizer,
    focusRequest,
    setFocusRequest
  })

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  return (
    <div
      ref={containerRef}
      data-testid="tag-panel-virtual"
      className="relative w-full shrink-0"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const def = tags[virtualRow.index]
        if (!def) return null
        const folded = foldTag(def.tag)
        const checked = selectedFolded.has(folded)
        const count = countsByTag.get(folded) ?? 0
        return (
          <div
            key={def.tag}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <TagRowButton
              def={def}
              checked={checked}
              count={count}
              onToggleTag={onToggleTag}
              virtualized
            />
          </div>
        )
      })}
    </div>
  )
}

export function TagPanel({
  searchQuery,
  onSearchChange,
  selectedTags,
  onToggleTag,
  onClose,
  onGoBack,
  tasks
}: TagPanelProps): React.JSX.Element {
  const { t: tPhaseF } = useT('tasks')
  const { tags: tagDefs } = useNoteTagsQuery()
  const scrollRef = useRef<HTMLDivElement>(null)

  const filteredTags = useMemo(() => {
    if (!searchQuery) return tagDefs
    const q = searchQuery.toLowerCase()
    return tagDefs.filter((def) => def.tag.toLowerCase().includes(q))
  }, [tagDefs, searchQuery])

  const selectedFolded = useMemo(() => {
    const set = new Set<string>()
    for (const tag of selectedTags) {
      set.add(foldTag(tag))
    }
    return set
  }, [selectedTags])

  const countsByTag = useMemo(() => {
    const counts = new Map<string, number>()
    for (const task of tasks) {
      for (const tag of task.tags) {
        const key = foldTag(tag)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    return counts
  }, [tasks])

  const isVirtualized = filteredTags.length >= TAG_PANEL_VIRTUALIZE_THRESHOLD
  const resetScrollOnMount = useSearchScrollReset(scrollRef, searchQuery, isVirtualized)

  return (
    <>
      <div className="flex items-center py-2 px-3 gap-1.5 border-b border-border">
        <BackButton onClick={onGoBack} />
        <svg
          width="13"
          height="13"
          viewBox="0 0 13 13"
          fill="none"
          className="text-muted-foreground"
        >
          <path
            d="M1.5 1.5h4.5l6 6-4.5 4.5-6-6V1.5z"
            stroke="currentColor"
            strokeWidth="1"
            strokeLinejoin="round"
          />
          <circle cx="4" cy="4" r="0.9" fill="currentColor" />
        </svg>
        <span className="text-[13px] text-foreground font-medium leading-4">
          {tPhaseF('phaseF.componentsTasksFiltersFilterPanelsTagPanel.tags')}
        </span>
        <span className="text-[11px] ms-auto text-foreground leading-3.5">
          {tPhaseF('phaseF.componentsTasksFiltersFilterPanelsTagPanel.is')}
        </span>
      </div>
      <FilterSearchHeader
        value={searchQuery}
        onChange={onSearchChange}
        placeholder={tPhaseF('phaseF.componentsTasksFiltersFilterPanelsTagPanel.search')}
        className="py-1.5"
      />
      <div
        ref={scrollRef}
        className="flex max-h-[min(360px,calc(100vh-220px))] flex-col overflow-y-auto overflow-x-hidden p-1"
      >
        {isVirtualized ? (
          <VirtualizedTagPanelRows
            tags={filteredTags}
            searchQuery={searchQuery}
            selectedFolded={selectedFolded}
            countsByTag={countsByTag}
            onToggleTag={onToggleTag}
            scrollRef={scrollRef}
            resetScrollOnMount={resetScrollOnMount}
          />
        ) : (
          filteredTags.map((def) => {
            const folded = foldTag(def.tag)
            const checked = selectedFolded.has(folded)
            const count = countsByTag.get(folded) ?? 0
            return (
              <TagRowButton
                key={def.tag}
                def={def}
                checked={checked}
                count={count}
                onToggleTag={onToggleTag}
              />
            )
          })
        )}
      </div>
      <FilterFooter
        onClear={() => {}}
        onApply={onClose}
        info={
          <span className="text-[11px] text-text-tertiary leading-3.5">
            {selectedTags.length}{' '}
            {tPhaseF('phaseF.componentsTasksFiltersFilterPanelsTagPanel.selected')}
          </span>
        }
        className="py-2 px-3"
      />
    </>
  )
}
