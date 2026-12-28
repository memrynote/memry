import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useCommandState } from 'cmdk'
import {
  defaultRangeExtractor,
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'

export const CMDK_VIRTUALIZE_THRESHOLD = 40
const DEFAULT_OVERSCAN = 4

export function getRootFontScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1
  const px = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}

export function createObserveScrollElementRect(
  fallbackRect: Rect
): <T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
) => void | (() => void) {
  return (instance, cb) =>
    observeElementRect(instance, (rect) => {
      if (rect.height === 0 && rect.width === 0) {
        cb(fallbackRect)
        return
      }
      cb(rect)
    })
}

export function resetElementScrollTop(element: HTMLElement | null | undefined): void {
  if (!element) return
  if (typeof element.scrollTo === 'function') {
    element.scrollTo({ top: 0 })
  }
  element.scrollTop = 0
}

function dispatchCmdkPointerSelect(item: HTMLElement): void {
  const EventCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  item.dispatchEvent(new EventCtor('pointermove', { bubbles: true }))
}

function findCmdkItemByValue(root: HTMLElement, value: string): HTMLElement | null {
  const items = root.querySelectorAll<HTMLElement>('[cmdk-item]')
  for (const item of items) {
    if (item.getAttribute('data-value') === value) return item
  }
  return null
}

export interface UseVirtualizedCmdkListOptions<T> {
  items: readonly T[]
  getItemValue: (item: T) => string
  getItemKey: (item: T, index: number) => string | number
  /** Static non-virtualized cmdk item values that precede this virtualized group. */
  leadingValues?: readonly string[]
  rowHeightPx: number
  listPaddingPx: number
  fallbackScrollMarginPx: number
  initialRect: Rect
  overscan?: number
  loop?: boolean
  resetKey: string
  resetScrollOnMount?: boolean
  selectedValue?: string
  groupRef?: React.RefObject<HTMLDivElement | null>
  scrollElementRef?: React.RefObject<HTMLElement | null>
}

export interface UseVirtualizedCmdkListResult {
  containerRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Virtualizer<HTMLElement, Element>
}

const EMPTY_LEADING_VALUES: readonly string[] = []

/**
 * Virtualizes a `cmdk` item group inside `[cmdk-list]` with `@tanstack/react-virtual`.
 *
 * Mirrors the proven `SearchTagPicker` (#8235) pattern:
 * - caches the connected `[cmdk-list]` element across `cmdk`'s `composeRefs` churn
 * - dynamically measures `scrollMargin` so preceding groups and headings clear the fold
 * - pins active + previously active + target indices so `cmdk` never resets selection on unmount
 * - intercepts `ArrowUp`/`ArrowDown`/`Home`/`End` (+ `Ctrl+n/j/p/k`, `Meta`/`Alt` jumps) in
 *   capture phase on `[cmdk-root]` so keyboard nav reaches off-screen items seamlessly.
 */
export function useVirtualizedCmdkList<T>({
  items,
  getItemValue,
  getItemKey,
  leadingValues = EMPTY_LEADING_VALUES,
  rowHeightPx,
  listPaddingPx,
  fallbackScrollMarginPx,
  initialRect,
  overscan = DEFAULT_OVERSCAN,
  loop = false,
  resetKey,
  resetScrollOnMount = false,
  selectedValue,
  groupRef,
  scrollElementRef
}: UseVirtualizedCmdkListOptions<T>): UseVirtualizedCmdkListResult {
  const containerRef = useRef<HTMLDivElement>(null)
  const resolvedScrollElRef = useRef<HTMLElement | null>(null)
  const [navRequest, setNavRequest] = useState<{
    index: number | null
    seq: number
    resetKey: string
  }>({
    index: null,
    seq: 0,
    resetKey
  })
  if (navRequest.resetKey !== resetKey) {
    setNavRequest({ index: null, seq: 0, resetKey })
  }

  const rootScale = useMemo(() => getRootFontScale(), [])
  const estimatedRowHeight = Math.round(rowHeightPx * rootScale)
  const scaledListPadding = Math.round(listPaddingPx * rootScale)
  const fallbackScrollMargin = Math.round(fallbackScrollMarginPx * rootScale)
  const [scrollMargin, setScrollMargin] = useState(fallbackScrollMargin)

  const cmdkSelectedValue = useCommandState((state) => state.value) ?? ''
  const resolvedSelectedValue = selectedValue ?? cmdkSelectedValue

  const getScrollElement = useCallback(() => {
    if (resolvedScrollElRef.current?.isConnected) return resolvedScrollElRef.current
    const el =
      containerRef.current?.closest<HTMLElement>('[cmdk-list]') ??
      groupRef?.current?.closest<HTMLElement>('[cmdk-list]') ??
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

  const normalizedLeading = useMemo(
    () => leadingValues.map((value) => value.trim()),
    [leadingValues]
  )

  const indexByValue = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < items.length; i++) {
      map.set(getItemValue(items[i]).trim(), i)
    }
    return map
  }, [items, getItemValue])

  const activeUnifiedIndex = useMemo(() => {
    const normalized = resolvedSelectedValue.trim()
    if (normalized) {
      const leadingIdx = normalizedLeading.indexOf(normalized)
      if (leadingIdx !== -1) return leadingIdx
      const virtualIdx = indexByValue.get(normalized)
      if (virtualIdx !== undefined) return normalizedLeading.length + virtualIdx
    }
    return normalizedLeading.length + items.length > 0 ? 0 : -1
  }, [resolvedSelectedValue, indexByValue, items.length, normalizedLeading])

  const activeVirtualIndex =
    activeUnifiedIndex >= normalizedLeading.length
      ? activeUnifiedIndex - normalizedLeading.length
      : -1

  // Keep the previously active virtual row mounted across one transition so
  // cmdk's item unmount cleanup never sees `aria-selected="true"` disappear and
  // reset selection back to the first mounted row. Clear the trail when
  // `resetKey` changes so a stale off-screen index is never pinned after filtering.
  const [activeTrail, setActiveTrail] = useState<{
    current: number
    prev: number
    resetKey: string
  }>({
    current: activeVirtualIndex,
    prev: -1,
    resetKey
  })
  if (activeTrail.resetKey !== resetKey) {
    setActiveTrail({ current: activeVirtualIndex, prev: -1, resetKey })
  } else if (activeTrail.current !== activeVirtualIndex) {
    setActiveTrail({ current: activeVirtualIndex, prev: activeTrail.current, resetKey })
  }

  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range)
      const extras: number[] = []
      if (activeVirtualIndex >= 0 && activeVirtualIndex < items.length) {
        extras.push(activeVirtualIndex)
      }
      if (
        activeTrail.prev >= 0 &&
        activeTrail.prev < items.length &&
        activeTrail.prev !== activeVirtualIndex
      ) {
        extras.push(activeTrail.prev)
      }
      const pinned = navRequest.index
      if (
        pinned !== null &&
        pinned >= 0 &&
        pinned < items.length &&
        pinned !== activeVirtualIndex &&
        pinned !== activeTrail.prev
      ) {
        extras.push(pinned)
      }
      if (extras.length === 0) return base
      const merged = new Set(base)
      for (const idx of extras) merged.add(idx)
      return [...merged].toSorted((a, b) => a - b)
    },
    [activeVirtualIndex, activeTrail.prev, navRequest.index, items.length]
  )

  const estimateRowSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight])
  const resolveItemKey = useCallback(
    (index: number) => {
      const item = items[index]
      return item !== undefined ? getItemKey(item, index) : index
    },
    [items, getItemKey]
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

  const observeRect = useMemo(() => createObserveScrollElementRect(initialRect), [initialRect])

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    getItemKey: resolveItemKey,
    measureElement,
    overscan,
    rangeExtractor,
    scrollMargin,
    scrollPaddingEnd: scaledListPadding,
    initialRect,
    initialOffset: getInitialOffset,
    observeElementRect: observeRect
  })

  const navRef = useRef({
    itemCount: items.length,
    leading: normalizedLeading,
    activeUnifiedIndex,
    loop,
    virtualizer,
    getScrollElement
  })
  useLayoutEffect(() => {
    navRef.current = {
      itemCount: items.length,
      leading: normalizedLeading,
      activeUnifiedIndex,
      loop,
      virtualizer,
      getScrollElement
    }
  })

  const prevResetKeyRef = useRef(resetKey)
  useLayoutEffect(() => {
    if (prevResetKeyRef.current === resetKey) return
    prevResetKeyRef.current = resetKey
    virtualizer.scrollToOffset(0)
    resetElementScrollTop(getScrollElement())
  }, [resetKey, virtualizer, getScrollElement])

  useLayoutEffect(() => {
    if (navRequest.seq === 0 || navRequest.index === null) return
    const row = containerRef.current?.querySelector<HTMLElement>(
      `[data-index="${navRequest.index}"] [cmdk-item]`
    )
    if (row) {
      dispatchCmdkPointerSelect(row)
    }
  }, [navRequest])

  useEffect(() => {
    const rootEl = containerRef.current?.closest<HTMLElement>('[cmdk-root]')
    if (!rootEl) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.key === 'Process') return
      const {
        itemCount,
        leading,
        activeUnifiedIndex: current,
        loop: shouldLoop,
        virtualizer: v,
        getScrollElement: resolveScroller
      } = navRef.current
      const total = leading.length + itemCount
      if (total === 0) return

      let nextUnified: number | null = null
      const { key } = event

      if (key === 'ArrowDown' || (event.ctrlKey && (key === 'n' || key === 'j'))) {
        if (event.metaKey) {
          nextUnified = total - 1
        } else if (event.altKey && leading.length > 0 && current < leading.length) {
          nextUnified = leading.length
        } else {
          nextUnified = shouldLoop ? (current + 1) % total : Math.min(total - 1, current + 1)
        }
      } else if (key === 'ArrowUp' || (event.ctrlKey && (key === 'p' || key === 'k'))) {
        if (event.metaKey) {
          nextUnified = 0
        } else if (event.altKey && leading.length > 0 && current >= leading.length) {
          nextUnified = 0
        } else {
          nextUnified = shouldLoop ? (current - 1 + total) % total : Math.max(0, current - 1)
        }
      } else if (key === 'Home') {
        nextUnified = 0
      } else if (key === 'End') {
        nextUnified = total - 1
      }

      if (nextUnified === null) return

      event.preventDefault()

      if (nextUnified < leading.length) {
        v.scrollToOffset(0)
        const scroller = resolveScroller()
        resetElementScrollTop(scroller)
        const leadingValue = leading[nextUnified]
        const leadingEl = findCmdkItemByValue(rootEl, leadingValue)
        if (leadingEl) {
          dispatchCmdkPointerSelect(leadingEl)
        }
        setNavRequest((prev) => ({ index: null, seq: prev.seq + 1, resetKey: prev.resetKey }))
        return
      }

      const nextVirtual = nextUnified - leading.length
      if (nextVirtual < 0 || nextVirtual >= itemCount) return

      v.scrollToIndex(nextVirtual, { align: 'auto' })
      setNavRequest((prev) => ({ index: nextVirtual, seq: prev.seq + 1, resetKey: prev.resetKey }))
    }

    rootEl.addEventListener('keydown', handleKeyDown, true)
    return () => rootEl.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  return { containerRef, virtualizer }
}
