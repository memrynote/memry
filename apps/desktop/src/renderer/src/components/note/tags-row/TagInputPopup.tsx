import { foldTag } from '@memry/shared/tag-fold'
import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { FilterSearchHeader } from '@/components/ui/filter-search-header'
import { Picker } from '@/components/ui/picker'
import type { Tag } from './TagChip'
import { TagChip } from './TagChip'
import { defaultTagColorName } from './tag-colors'
import { useT } from '@memry/i18n/renderer'
import { CornerDownLeft, List, Plus } from '@/lib/icons'
import { cn } from '@/lib/utils'
import type { ResolvedTag } from '@memry/contracts/tag-schema'
import { tagDisplayName } from '@/features/tag-fields/tag-display-name'
import { useTagSuggestions } from '@/hooks/use-note-similarity'

export const TAG_INPUT_VIRTUALIZE_THRESHOLD = 30
const TAG_CHIP_ROW_HEIGHT_PX = 30
const TAG_CHIP_GAP_PX = 6
const TAG_VIRTUAL_OVERSCAN = 4
const TAG_VIRTUAL_INITIAL_HEIGHT_PX = 260

function getRootFontScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1
  const px = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}

function estimateChipWidth(tag: Tag, fontScale: number): number {
  const iconWidth = tag.icon ? 18 : 0
  return Math.ceil((22 + iconWidth + tag.name.length * 7.2) * fontScale)
}

interface PackedTagRow {
  items: Array<{ tag: Tag; chipIndex: number }>
}

function packChipRows(
  tags: readonly Tag[],
  availableWidth: number,
  fontScale: number
): { rows: PackedTagRow[]; rowIndexByChipIndex: number[] } {
  const rows: PackedTagRow[] = []
  const rowIndexByChipIndex: number[] = []
  const gap = Math.ceil(TAG_CHIP_GAP_PX * fontScale)
  const maxWidth = Math.max(120, availableWidth)

  let currentItems: Array<{ tag: Tag; chipIndex: number }> = []
  let currentWidth = 0

  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i]
    const width = estimateChipWidth(tag, fontScale)
    const nextWidth = currentItems.length === 0 ? width : currentWidth + gap + width

    if (currentItems.length > 0 && nextWidth > maxWidth) {
      rows.push({ items: currentItems })
      currentItems = [{ tag, chipIndex: i }]
      currentWidth = width
    } else {
      currentItems.push({ tag, chipIndex: i })
      currentWidth = nextWidth
    }
    rowIndexByChipIndex.push(rows.length)
  }

  if (currentItems.length > 0) {
    rows.push({ items: currentItems })
  }

  return { rows, rowIndexByChipIndex }
}

export interface TagFieldHints {
  bodyEmpty: boolean
  tags: Readonly<Record<string, ResolvedTag>>
}

interface TagInputPopupProps {
  availableTags: Tag[]
  recentTags: Tag[]
  currentTagIds: string[]
  onAddTag: (tagId: string) => void
  onCreateTag: (name: string, color: string) => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  fieldHints?: TagFieldHints
  /** Note whose similar notes supply the "Suggested" section. */
  noteId?: string
  children: React.ReactNode
}

export function TagInputPopup({
  availableTags,
  recentTags,
  currentTagIds,
  onAddTag,
  onCreateTag,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  disabled = false,
  fieldHints,
  noteId,
  children
}: TagInputPopupProps) {
  const { t } = useT('notes')
  const [searchQuery, setSearchQuery] = useState('')
  const [focusedIndex, setFocusedIndex] = useState(-1)
  const [internalOpen, setInternalOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const fieldRowsRef = useRef<HTMLDivElement>(null)
  const open = controlledOpen ?? internalOpen

  const currentTagIdSet = useMemo(() => new Set(currentTagIds), [currentTagIds])

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next)
      controlledOnOpenChange?.(next)
      if (!next) {
        setSearchQuery('')
        setFocusedIndex(-1)
      }
    },
    [controlledOnOpenChange, controlledOpen]
  )

  const matchingTags = useMemo(() => {
    const trimmed = searchQuery.trim()
    const lowerQuery = trimmed.toLowerCase()
    const result: Tag[] = []
    for (const tag of availableTags) {
      if (currentTagIdSet.has(tag.id)) continue
      if (trimmed && !tag.name.toLowerCase().includes(lowerQuery)) continue
      result.push(tag)
    }
    return result
  }, [availableTags, searchQuery, currentTagIdSet])

  const fieldRows = useMemo(() => {
    if (!fieldHints || !searchQuery.trim()) return []
    return matchingTags.flatMap((tag) => {
      const resolved = fieldHints.tags[foldTag(tag.name)]
      return resolved?.hasFields ? [{ tag, resolved }] : []
    })
  }, [fieldHints, searchQuery, matchingTags])

  const filteredTags = useMemo(() => {
    if (fieldRows.length === 0) return matchingTags
    const rowIds = new Set(fieldRows.map((row) => row.tag.id))
    return [
      ...fieldRows.map((row) => row.tag),
      ...matchingTags.filter((tag) => !rowIds.has(tag.id))
    ]
  }, [fieldRows, matchingTags])

  const chipTags = useMemo(
    () => (fieldRows.length === 0 ? filteredTags : filteredTags.slice(fieldRows.length)),
    [filteredTags, fieldRows.length]
  )
  const activeIndex = focusedIndex === -1 && fieldRows.length > 0 ? 0 : focusedIndex

  const availableTagNamesFolded = useMemo(() => {
    const set = new Set<string>()
    for (const tag of availableTags) set.add(foldTag(tag.name))
    return set
  }, [availableTags])

  const exactMatchExists = useMemo(() => {
    const query = foldTag(searchQuery.trim())
    return query.length > 0 && availableTagNamesFolded.has(query)
  }, [availableTagNamesFolded, searchQuery])

  const filteredRecentTags = useMemo(
    () => recentTags.filter((tag) => !currentTagIdSet.has(tag.id)),
    [recentTags, currentTagIdSet]
  )

  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value)
    setFocusedIndex(-1)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (filteredTags.length === 0) return
        setFocusedIndex(() => (activeIndex < filteredTags.length - 1 ? activeIndex + 1 : 0))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (filteredTags.length === 0) return
        setFocusedIndex(() => (activeIndex > 0 ? activeIndex - 1 : filteredTags.length - 1))
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (activeIndex >= 0 && activeIndex < filteredTags.length) {
          onAddTag(filteredTags[activeIndex].id)
          handleOpenChange(false)
          return
        }
        const trimmed = searchQuery.trim()
        if (trimmed) {
          if (!exactMatchExists) {
            onCreateTag(trimmed, defaultTagColorName(trimmed))
            handleOpenChange(false)
          } else if (filteredTags.length > 0) {
            onAddTag(filteredTags[0].id)
            handleOpenChange(false)
          }
        }
      }
    },
    [
      searchQuery,
      exactMatchExists,
      onCreateTag,
      filteredTags,
      onAddTag,
      activeIndex,
      handleOpenChange
    ]
  )

  const handleTagClick = useCallback(
    (tag: Tag) => {
      onAddTag(tag.id)
      handleOpenChange(false)
    },
    [onAddTag, handleOpenChange]
  )

  const popupWidth = fieldHints ? 340 : 280
  const isVirtualized = chipTags.length >= TAG_INPUT_VIRTUALIZE_THRESHOLD
  const activeChipIndex = activeIndex >= fieldRows.length ? activeIndex - fieldRows.length : -1

  useLayoutEffect(() => {
    if (activeIndex < 0 || activeIndex >= fieldRows.length) return
    if (activeIndex === 0 && listRef.current) {
      listRef.current.scrollTop = 0
    }
    const rowEl = fieldRowsRef.current?.children[activeIndex]
    if (rowEl instanceof HTMLElement && typeof rowEl.scrollIntoView === 'function') {
      rowEl.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex, fieldRows.length])

  return (
    <Picker open={open} onOpenChange={handleOpenChange} closeOnSelect={false}>
      <Picker.Trigger asChild disabled={disabled}>
        {children}
      </Picker.Trigger>
      <Picker.Content width={popupWidth} align="start" sideOffset={8} onKeyDown={handleKeyDown}>
        <FilterSearchHeader
          value={searchQuery}
          onChange={handleSearchChange}
          placeholder={t('tagsRow.inputPlaceholder')}
        />

        <Picker.List ref={listRef} className="max-h-[260px] gap-1.5">
          {noteId && !searchQuery && open && (
            <SuggestedTags
              noteId={noteId}
              availableTags={availableTags}
              currentTagIdSet={currentTagIdSet}
              onPick={handleTagClick}
            />
          )}

          {filteredRecentTags.length > 0 && !searchQuery && (
            <Picker.Section label={t('tagsRow.recent')}>
              <div className="flex flex-wrap gap-1.5 px-2 pb-1">
                {filteredRecentTags.slice(0, 8).map((tag) => (
                  <TagChip key={tag.id} tag={tag} onClick={() => handleTagClick(tag)} />
                ))}
              </div>
            </Picker.Section>
          )}

          {fieldRows.length > 0 && (
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA widget pattern; native tag would change styling or behavior
            <div ref={fieldRowsRef} className="flex flex-col gap-0.5 px-1 pb-1" role="listbox">
              {fieldRows.map((row, index) => (
                <FieldTagRow
                  key={row.tag.id}
                  tag={row.tag}
                  resolved={row.resolved}
                  bodyEmpty={fieldHints?.bodyEmpty ?? false}
                  active={index === activeIndex}
                  onPick={() => handleTagClick(row.tag)}
                />
              ))}
            </div>
          )}

          {chipTags.length > 0 && (
            <Picker.Section label={searchQuery ? t('tagsRow.matching') : t('tagsRow.all')}>
              {isVirtualized ? (
                <VirtualizedTagChipGrid
                  tags={chipTags}
                  searchQuery={searchQuery}
                  fieldRowsCount={fieldRows.length}
                  recentCount={filteredRecentTags.length}
                  activeIndex={activeIndex}
                  activeChipIndex={activeChipIndex}
                  listRef={listRef}
                  popupWidth={popupWidth}
                  onTagClick={handleTagClick}
                />
              ) : (
                <div className="flex flex-wrap gap-1.5 px-2 pb-1">
                  {chipTags.map((tag, index) => (
                    <TagChip
                      key={tag.id}
                      tag={tag}
                      isFocused={index === activeChipIndex}
                      onClick={() => handleTagClick(tag)}
                    />
                  ))}
                </div>
              )}
            </Picker.Section>
          )}

          {filteredTags.length === 0 && searchQuery && !fieldHints && (
            <Picker.Empty message={t('tagsRow.none')} />
          )}

          {fieldHints && searchQuery.trim() && !exactMatchExists && (
            <button
              type="button"
              className="mx-1 mt-1 flex items-center gap-2 rounded-[5px] border-t border-border/60 px-2 py-1.5 text-start text-[13px] text-foreground hover:bg-accent"
              onClick={() => {
                const trimmed = searchQuery.trim()
                onCreateTag(trimmed, defaultTagColorName(trimmed))
                handleOpenChange(false)
              }}
            >
              <Plus className="size-3.5 text-text-tertiary" aria-hidden="true" />
              {t('tagFields.picker.create', { tag: searchQuery.trim() })}
            </button>
          )}
        </Picker.List>
      </Picker.Content>
    </Picker>
  )
}

interface VirtualizedTagChipGridProps {
  tags: readonly Tag[]
  searchQuery: string
  fieldRowsCount: number
  recentCount: number
  activeIndex: number
  activeChipIndex: number
  listRef: React.RefObject<HTMLDivElement | null>
  popupWidth: number
  onTagClick: (tag: Tag) => void
}

function VirtualizedTagChipGrid({
  tags,
  searchQuery,
  fieldRowsCount,
  recentCount,
  activeIndex,
  activeChipIndex,
  listRef,
  popupWidth,
  onTagClick
}: VirtualizedTagChipGridProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const fontScale = useMemo(() => getRootFontScale(), [])
  const fallbackContentWidth = popupWidth - 24
  const [contentWidth, setContentWidth] = useState(fallbackContentWidth)
  const [scrollMargin, setScrollMargin] = useState(0)

  const measureGeometry = useCallback(() => {
    const container = containerRef.current
    const scroller = listRef.current
    if (!container || !scroller) return
    const containerRect = container.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()
    if (containerRect.width > 0) {
      const innerWidth = Math.max(120, Math.floor(containerRect.width - 16))
      setContentWidth((prev) => (Math.abs(prev - innerWidth) >= 2 ? innerWidth : prev))
    }
    if (scrollerRect.height > 0) {
      const margin = Math.max(
        0,
        Math.round(containerRect.top - scrollerRect.top + scroller.scrollTop)
      )
      setScrollMargin((prev) => (Math.abs(prev - margin) >= 1 ? margin : prev))
    }
  }, [listRef])

  useLayoutEffect(() => {
    measureGeometry()
  }, [measureGeometry, searchQuery, fieldRowsCount, recentCount, tags.length])

  useEffect(() => {
    const container = containerRef.current
    const scroller = listRef.current
    if (!container || !scroller) return undefined

    let resizeObserver: ResizeObserver | null = null
    const observed = new Set<Element>()

    const syncObservedSections = () => {
      if (!resizeObserver) return
      const targets = new Set<Element>([container, scroller])
      for (const child of Array.from(scroller.children)) {
        if (child.contains(container)) break
        targets.add(child)
      }
      for (const el of Array.from(observed)) {
        if (!targets.has(el)) {
          resizeObserver.unobserve(el)
          observed.delete(el)
        }
      }
      for (const el of targets) {
        if (!observed.has(el)) {
          resizeObserver.observe(el)
          observed.add(el)
        }
      }
    }

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(measureGeometry)
      syncObservedSections()
    }

    let mutationObserver: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        syncObservedSections()
        measureGeometry()
      })
      mutationObserver.observe(scroller, { childList: true })
    }

    return () => {
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
    }
  }, [listRef, measureGeometry])

  const { rows, rowIndexByChipIndex } = useMemo(
    () => packChipRows(tags, contentWidth, fontScale),
    [tags, contentWidth, fontScale]
  )

  const activeRowIndex =
    activeChipIndex >= 0 && activeChipIndex < rowIndexByChipIndex.length
      ? rowIndexByChipIndex[activeChipIndex]
      : -1

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      if (activeRowIndex < 0 || activeRowIndex >= rows.length) return base
      if (base.includes(activeRowIndex)) return base
      return [...base, activeRowIndex].toSorted((a, b) => a - b)
    },
    [activeRowIndex, rows.length]
  )

  const estimatedRowHeight = Math.round(TAG_CHIP_ROW_HEIGHT_PX * fontScale)
  const estimateSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const getScrollElement = useCallback(() => listRef.current, [listRef])

  const initialRect = useMemo<Rect>(
    () => ({ width: popupWidth, height: TAG_VIRTUAL_INITIAL_HEIGHT_PX }),
    [popupWidth]
  )

  const observeScrollElementRect = useCallback(
    (instance: Virtualizer<HTMLDivElement, Element>, cb: (rect: Rect) => void) => {
      return observeElementRect(instance, (rect) => {
        if (rect.height === 0 && rect.width === 0) {
          cb(initialRect)
          return
        }
        cb(rect)
      })
    },
    [initialRect]
  )

  const measureElement = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, Element>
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
    count: rows.length,
    getScrollElement,
    estimateSize,
    measureElement,
    overscan: TAG_VIRTUAL_OVERSCAN,
    scrollMargin,
    rangeExtractor,
    initialRect,
    observeElementRect: observeScrollElementRect
  })

  const didMountMeasureRef = useRef(false)
  useLayoutEffect(() => {
    if (!didMountMeasureRef.current) {
      didMountMeasureRef.current = true
      return
    }
    virtualizer.measure()
  }, [contentWidth, rows, virtualizer])

  const prevQueryRef = useRef(searchQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    virtualizer.scrollToOffset(0)
  }, [searchQuery, virtualizer])

  useLayoutEffect(() => {
    if (activeIndex === 0 && fieldRowsCount > 0) {
      virtualizer.scrollToOffset(0)
      return
    }
    if (activeRowIndex >= 0 && activeRowIndex < rows.length) {
      virtualizer.scrollToIndex(activeRowIndex, { align: 'auto' })
    }
  }, [activeIndex, fieldRowsCount, activeRowIndex, rows.length, virtualizer])

  return (
    <div
      ref={containerRef}
      data-testid="tag-input-virtual-list"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index]
        if (!row) return null

        return (
          <div
            key={virtualRow.index}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0 flex flex-wrap gap-1.5 px-2 pb-1.5"
            style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
          >
            {row.items.map(({ tag, chipIndex }) => (
              <TagChip
                key={tag.id}
                tag={tag}
                isFocused={chipIndex === activeChipIndex}
                onClick={() => onTagClick(tag)}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}

/** Tags the note's closest notes share. Shown, never applied until picked. */
function SuggestedTags({
  noteId,
  availableTags,
  currentTagIdSet,
  onPick
}: {
  noteId: string
  availableTags: Tag[]
  currentTagIdSet: ReadonlySet<string>
  onPick: (tag: Tag) => void
}) {
  const { t } = useT('notes')
  const suggestions = useTagSuggestions(noteId)
  const tags = useMemo(() => {
    if (suggestions.length === 0) return []
    const byFoldedName = new Map<string, Tag>()
    for (const candidate of availableTags) {
      const folded = foldTag(candidate.name)
      if (!byFoldedName.has(folded)) byFoldedName.set(folded, candidate)
    }
    return suggestions.flatMap((suggestion) => {
      const tag = byFoldedName.get(foldTag(suggestion.tag))
      return tag && !currentTagIdSet.has(tag.id) ? [{ tag, support: suggestion.support }] : []
    })
  }, [suggestions, availableTags, currentTagIdSet])
  if (tags.length === 0) return null

  return (
    <Picker.Section label={t('tagsRow.suggested')}>
      <div className="flex flex-wrap gap-1.5 px-2 pb-1" data-testid="suggested-tags">
        {tags.map(({ tag, support }) => (
          <span key={tag.id} title={t('suggestedTags.support', { count: support })}>
            <TagChip tag={tag} onClick={() => onPick(tag)} />
          </span>
        ))}
      </div>
    </Picker.Section>
  )
}

function FieldTagRow({
  tag,
  resolved,
  bodyEmpty,
  active,
  onPick
}: {
  tag: Tag
  resolved: ResolvedTag
  bodyEmpty: boolean
  active: boolean
  onPick: () => void
}) {
  const { t } = useT('notes')
  const fills = bodyEmpty && resolved.template?.autofill
  return (
    <button
      type="button"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA widget pattern; native tag would change styling or behavior
      role="option"
      aria-selected={active}
      onClick={onPick}
      className={cn(
        'flex w-full items-start gap-2.5 rounded-[5px] px-2 py-1.5 text-start',
        active ? 'bg-accent' : 'hover:bg-accent/60'
      )}
    >
      <TagChip tag={{ ...tag, icon: resolved.icon ?? tag.icon }} size="sm" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5 text-[12.5px] text-foreground">
          <List className="size-3 shrink-0 text-text-tertiary" aria-hidden="true" />
          <span className="truncate">
            {resolved.effectiveFields.map((field) => field.name).join(', ')}
          </span>
        </span>
        {fills && (
          <span className="text-[12px] text-text-tertiary">
            {t('tagFields.picker.fillsTemplate', { tag: tagDisplayName(resolved.name) })}
          </span>
        )}
      </span>
      {active && (
        <kbd className="flex size-4 shrink-0 items-center justify-center rounded border border-border text-text-tertiary">
          <CornerDownLeft className="size-2.5" aria-hidden="true" />
        </kbd>
      )}
    </button>
  )
}
