import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Command, useCommandState } from 'cmdk'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { getTagColors } from '@memry/contracts/tag-colors'
import type { TagWithCount } from '@memry/contracts/tags-api'
import { useT } from '@memry/i18n/renderer'
import { tagsService } from '@/services/tags-service'
import { createLogger } from '@/lib/logger'
import { HighlightedText, SearchCount, SearchGroupHeading, SearchRow } from './search-row'

const log = createLogger('SearchTagPicker')

export const SEARCH_TAG_VIRTUALIZE_THRESHOLD = 40
const TAG_ROW_HEIGHT_PX = 34
const TAG_LIST_PADDING_PX = 6
const TAG_GROUP_HEADING_HEIGHT_PX = 28
const TAG_VIRTUAL_OVERSCAN = 4
const TAG_VIRTUAL_INITIAL_RECT: Rect = { width: 600, height: 340 }

function getRootFontScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1
  const px = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(TAG_VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

function resetElementScrollTop(element: HTMLElement | null | undefined): void {
  if (element) element.scrollTop = 0
}

function dispatchCmdkPointerSelect(item: HTMLElement): void {
  const EventCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  item.dispatchEvent(new EventCtor('pointermove', { bubbles: true }))
}

export const tagValue = (name: string): string => `tag:${name}`

/** Every tag with its item count, loaded once per palette session. */
export function useSearchTags(enabled: boolean): TagWithCount[] {
  const [tags, setTags] = useState<TagWithCount[] | null>(null)
  useEffect(() => {
    if (!enabled || tags) return undefined
    let cancelled = false
    tagsService
      .getAllWithCounts()
      .then(({ tags: all }) => {
        if (!cancelled) setTags(all)
      })
      .catch((err: unknown) => log.warn('Failed to load tags for search', err))
    return () => {
      cancelled = true
    }
  }, [enabled, tags])
  return tags ?? []
}

/** Tags matching what was typed after "#", minus the ones already applied. */
export function matchingTags(
  tags: TagWithCount[],
  menuQuery: string,
  active: string[]
): TagWithCount[] {
  const q = menuQuery.trim().toLowerCase()
  const activeSet = active.length > 0 ? new Set(active) : null
  const scored: Array<{ tag: TagWithCount; prefix: number }> = []

  for (const tag of tags) {
    if (activeSet?.has(tag.name)) continue
    if (q.length === 0) {
      scored.push({ tag, prefix: 0 })
      continue
    }
    const lower = tag.name.toLowerCase()
    if (!lower.includes(q)) continue
    scored.push({ tag, prefix: lower.startsWith(q) ? 0 : 1 })
  }

  scored.sort((a, b) => a.prefix - b.prefix || b.tag.count - a.tag.count)
  return scored.map((entry) => entry.tag)
}

interface SearchTagPickerProps {
  tags: TagWithCount[]
  menuQuery: string
  onPick: (name: string) => void
  scrollElementRef?: React.RefObject<HTMLElement | null>
  selectedValue?: string
}

interface VirtualizedTagRowsProps {
  tags: readonly TagWithCount[]
  menuQuery: string
  onPick: (name: string) => void
  scrollElementRef?: React.RefObject<HTMLElement | null>
  groupRef: React.RefObject<HTMLDivElement | null>
  selectedValue?: string
  resetScrollOnMount: boolean
}

function VirtualizedTagRows({
  tags,
  menuQuery,
  onPick,
  scrollElementRef,
  groupRef,
  selectedValue,
  resetScrollOnMount
}: VirtualizedTagRowsProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  // Cache the connected [cmdk-list] element locally: cmdk's Command.List wraps
  // its forwarded ref in an unmemoized composeRefs callback, which transiently
  // nulls scrollElementRef.current during parent commits before child layout
  // effects run, causing @tanstack/virtual-core to tear down and reset scrollTop.
  const resolvedScrollElRef = useRef<HTMLElement | null>(null)
  const [navRequest, setNavRequest] = useState<{ index: number | null; seq: number }>({
    index: null,
    seq: 0
  })

  const rootScale = useMemo(() => getRootFontScale(), [])
  const estimatedRowHeight = Math.round(TAG_ROW_HEIGHT_PX * rootScale)
  const listPaddingPx = Math.round(TAG_LIST_PADDING_PX * rootScale)
  const fallbackScrollMargin = Math.round(
    (TAG_LIST_PADDING_PX + TAG_GROUP_HEADING_HEIGHT_PX) * rootScale
  )
  const [scrollMargin, setScrollMargin] = useState(fallbackScrollMargin)

  const cmdkSelectedValue = useCommandState((state) => state.value)
  const resolvedSelectedValue = selectedValue ?? cmdkSelectedValue ?? ''

  const getScrollElement = useCallback(() => {
    if (resolvedScrollElRef.current?.isConnected) return resolvedScrollElRef.current
    const el =
      containerRef.current?.closest<HTMLElement>('[cmdk-list]') ??
      groupRef.current?.closest<HTMLElement>('[cmdk-list]') ??
      scrollElementRef?.current ??
      null
    resolvedScrollElRef.current = el
    return el
  }, [groupRef, scrollElementRef])

  const measureScrollMargin = useCallback(() => {
    const container = containerRef.current
    const scroller = getScrollElement()
    if (!container || !scroller) return
    const scrollerRect = scroller.getBoundingClientRect()
    if (scrollerRect.height > 0) {
      const containerRect = container.getBoundingClientRect()
      const measured = Math.max(
        0,
        Math.round(containerRect.top - scrollerRect.top + scroller.scrollTop)
      )
      setScrollMargin((prev) => (Math.abs(prev - measured) >= 1 ? measured : prev))
    }
  }, [getScrollElement])

  useLayoutEffect(() => {
    measureScrollMargin()
  }, [measureScrollMargin])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    const container = containerRef.current
    const scroller = getScrollElement()
    if (!container || !scroller) return undefined
    const observer = new ResizeObserver(measureScrollMargin)
    observer.observe(container)
    observer.observe(scroller)
    if (container.parentElement) observer.observe(container.parentElement)
    return () => observer.disconnect()
  }, [getScrollElement, measureScrollMargin])

  const getInitialOffset = useCallback(
    () => (resetScrollOnMount ? 0 : (getScrollElement()?.scrollTop ?? 0)),
    [resetScrollOnMount, getScrollElement]
  )

  const indexByValue = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < tags.length; i++) {
      map.set(tagValue(tags[i].name), i)
    }
    return map
  }, [tags])

  const activeIndex = useMemo(() => {
    const matched = resolvedSelectedValue ? indexByValue.get(resolvedSelectedValue) : undefined
    if (matched !== undefined) return matched
    return tags.length > 0 ? 0 : -1
  }, [indexByValue, resolvedSelectedValue, tags.length])

  // Keep the previously active index mounted for one transition so cmdk's
  // unmount cleanup never sees `aria-selected="true"` on a recycled row and
  // snaps selection back to item 0 via cmdk's internal `W()` reset.
  const [activeTrail, setActiveTrail] = useState<{ current: number; prev: number }>({
    current: activeIndex,
    prev: -1
  })
  if (activeTrail.current !== activeIndex) {
    setActiveTrail({ current: activeIndex, prev: activeTrail.current })
  }

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extras: number[] = []
      if (activeIndex >= 0 && activeIndex < tags.length) extras.push(activeIndex)
      if (
        activeTrail.prev >= 0 &&
        activeTrail.prev < tags.length &&
        activeTrail.prev !== activeIndex
      ) {
        extras.push(activeTrail.prev)
      }
      const pinned = navRequest.index
      if (
        pinned !== null &&
        pinned >= 0 &&
        pinned < tags.length &&
        pinned !== activeIndex &&
        pinned !== activeTrail.prev
      ) {
        extras.push(pinned)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [activeIndex, activeTrail.prev, navRequest.index, tags.length]
  )

  const estimateRowSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const getItemKey = useCallback((index: number) => tags[index]?.name ?? index, [tags])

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
    count: tags.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey,
    measureElement,
    overscan: TAG_VIRTUAL_OVERSCAN,
    rangeExtractor,
    scrollMargin,
    scrollPaddingEnd: listPaddingPx,
    initialRect: TAG_VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeScrollElementRect
  })

  // Keep latest navigation state in a ref so the [cmdk-root] capture listener
  // stays attached once while always reading fresh tags and activeIndex.
  const navRef = useRef({
    tags,
    activeIndex,
    virtualizer
  })
  useEffect(() => {
    navRef.current = { tags, activeIndex, virtualizer }
  })

  // Reset virtualizer scroll position synchronously whenever the filter query
  // changes while remaining virtualized (e.g. 1,000 -> 100 tags).
  const prevQueryRef = useRef(menuQuery)
  useLayoutEffect(() => {
    if (prevQueryRef.current === menuQuery) return
    prevQueryRef.current = menuQuery
    virtualizer.scrollToOffset(0)
  }, [menuQuery, virtualizer])

  // Drive cmdk selection through the mounted target item's pointermove handler
  // (which passes shouldSkipScroll=true, updates selectedItemId / aria-activedescendant,
  // and invokes onValueChange in controlled mode without calling scrollIntoView).
  useLayoutEffect(() => {
    if (navRequest.seq === 0 || navRequest.index === null) return
    const row = containerRef.current?.querySelector<HTMLElement>(
      `[data-index="${navRequest.index}"] [cmdk-item]`
    )
    if (row) {
      dispatchCmdkPointerSelect(row)
    }
  }, [navRequest])

  // cmdk's built-in Arrow/Home/End handler queries only mounted DOM [cmdk-item]
  // nodes, which breaks wraparound and scrolling past overscan in a virtualized
  // list. Intercept on [cmdk-root] in capture phase before cmdk's bubble handler.
  useEffect(() => {
    const rootEl = containerRef.current?.closest<HTMLElement>('[cmdk-root]')
    if (!rootEl) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.key === 'Process') return
      const { tags: list, activeIndex: current, virtualizer: v } = navRef.current
      if (list.length === 0) return

      let nextIndex: number | null = null
      const key = event.key

      if (key === 'ArrowDown' || (event.ctrlKey && (key === 'n' || key === 'j'))) {
        nextIndex = event.metaKey ? list.length - 1 : (current + 1) % list.length
      } else if (key === 'ArrowUp' || (event.ctrlKey && (key === 'p' || key === 'k'))) {
        nextIndex = event.metaKey ? 0 : (current - 1 + list.length) % list.length
      } else if (key === 'Home') {
        nextIndex = 0
      } else if (key === 'End') {
        nextIndex = list.length - 1
      }

      if (nextIndex === null) return

      event.preventDefault()
      if (!list[nextIndex]) return

      v.scrollToIndex(nextIndex, { align: 'auto' })
      setNavRequest((prev) => ({ index: nextIndex, seq: prev.seq + 1 }))
    }

    rootEl.addEventListener('keydown', handleKeyDown, true)
    return () => rootEl.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  return (
    <div
      ref={containerRef}
      data-testid="search-tag-picker-virtual"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const tag = tags[virtualRow.index]
        if (!tag) return null
        return (
          <div
            key={tag.name}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 start-0 end-0"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`
            }}
          >
            <SearchRow
              value={tagValue(tag.name)}
              onSelect={() => onPick(tag.name)}
              ariaSetSize={tags.length}
              ariaPosInSet={virtualRow.index + 1}
              icon={
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: getTagColors(tag.color ?? '', tag.name).background }}
                />
              }
              trailing={<SearchCount value={tag.count} />}
            >
              <span className="text-text-tertiary">{'#'}</span>
              <HighlightedText text={tag.name} query={menuQuery} />
            </SearchRow>
          </div>
        )
      })}
    </div>
  )
}

export function SearchTagPicker({
  tags,
  menuQuery,
  onPick,
  scrollElementRef,
  selectedValue
}: SearchTagPickerProps): React.JSX.Element {
  const { t } = useT('common')
  const groupRef = useRef<HTMLDivElement>(null)
  const prevQueryRef = useRef(menuQuery)

  const isVirtualized = tags.length > SEARCH_TAG_VIRTUALIZE_THRESHOLD
  const [mountMeta, setMountMeta] = useState({
    query: menuQuery,
    wasVirtualized: isVirtualized,
    resetOnVirtualMount: false
  })
  if (mountMeta.query !== menuQuery || mountMeta.wasVirtualized !== isVirtualized) {
    setMountMeta({
      query: menuQuery,
      wasVirtualized: isVirtualized,
      resetOnVirtualMount:
        mountMeta.query !== menuQuery && !mountMeta.wasVirtualized && isVirtualized
    })
  }

  // Reset scroll offset cleanly whenever the filter query changes so narrowing
  // from 1,000 tags to 5 never leaves the list scrolled past the top.
  useLayoutEffect(() => {
    if (prevQueryRef.current === menuQuery) return
    prevQueryRef.current = menuQuery
    resetElementScrollTop(
      scrollElementRef?.current ?? groupRef.current?.closest<HTMLElement>('[cmdk-list]')
    )
  }, [menuQuery, scrollElementRef])

  if (tags.length === 0) {
    return (
      <p className="px-2.5 py-8 text-center text-[13px] text-text-tertiary">
        {t('searchPalette.noTags')}
      </p>
    )
  }

  return (
    <Command.Group
      ref={groupRef}
      heading={
        <SearchGroupHeading
          label={t('searchPalette.tags')}
          trailing={<span>{t('searchPalette.items')}</span>}
        />
      }
    >
      {isVirtualized ? (
        <VirtualizedTagRows
          tags={tags}
          menuQuery={menuQuery}
          onPick={onPick}
          scrollElementRef={scrollElementRef}
          groupRef={groupRef}
          selectedValue={selectedValue}
          resetScrollOnMount={mountMeta.resetOnVirtualMount}
        />
      ) : (
        tags.map((tag) => (
          <SearchRow
            key={tag.name}
            value={tagValue(tag.name)}
            onSelect={() => onPick(tag.name)}
            icon={
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: getTagColors(tag.color ?? '', tag.name).background }}
              />
            }
            trailing={<SearchCount value={tag.count} />}
          >
            <span className="text-text-tertiary">{'#'}</span>
            <HighlightedText text={tag.name} query={menuQuery} />
          </SearchRow>
        ))
      )}
    </Command.Group>
  )
}
