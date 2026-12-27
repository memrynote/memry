import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  measureElement as defaultMeasureElement,
  observeElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'
import { scrollBehavior } from '@/lib/scroll-behavior'

/** Keep small project lists inline; virtualize once item count exceeds this. */
export const PROJECT_HUB_VIRTUALIZE_THRESHOLD = 40

export const HUB_ROW_ESTIMATE_PX = 34
export const HUB_SECTION_HEADER_ESTIMATE_PX = 34
export const HUB_SECTION_GAP_PX = 16
export const HUB_VIRTUAL_OVERSCAN = 8

const VIRTUAL_INITIAL_RECT: Rect = { width: 800, height: 600 }

function escapeSelectorValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replaceAll(/["\\]/g, '\\$&')
}

export function getRootFontScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1
  const px = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}

/**
 * Resolves the nearest scrollable ancestor (`TabScrollPane`, Home `WidgetFrame`,
 * or any `overflow-y: auto|scroll|overlay` wrapper) so virtualized project lists
 * share their host's scroller without introducing a nested scroll container.
 */
export function findScrollParent(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.hasAttribute('data-scroll-pane')) return node
    const overflowY = window.getComputedStyle(node).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return node
    }
    node = node.parentElement
  }
  return null
}

function observeScrollElementRect<T extends Element>(
  instance: Virtualizer<T, Element>,
  cb: (rect: Rect) => void
): void | (() => void) {
  return observeElementRect(instance, (rect) => {
    if (rect.height === 0 && rect.width === 0) {
      cb(VIRTUAL_INITIAL_RECT)
      return
    }
    cb(rect)
  })
}

export function focusHubRow(container: HTMLElement | null, key: string): boolean {
  if (!container) return false
  const rowEl = container.querySelector<HTMLElement>(
    `[data-hub-row-key="${escapeSelectorValue(key)}"]`
  )
  if (!rowEl) return false
  const target =
    rowEl.querySelector<HTMLElement>('[data-hub-row-open]') ??
    rowEl.querySelector<HTMLElement>('button:not(:disabled)')
  if (!target) return false
  target.focus()
  return document.activeElement === target
}

interface UseProjectHubVirtualizerOptions {
  enabled: boolean
  count: number
  containerRef: RefObject<HTMLDivElement | null>
  estimateSize: (index: number) => number
  getItemKey: (index: number) => string | number
}

export function useProjectHubVirtualizer({
  enabled,
  count,
  containerRef,
  estimateSize,
  getItemKey
}: UseProjectHubVirtualizerOptions): Virtualizer<HTMLElement, Element> {
  const scrollElementRef = useRef<HTMLElement | null>(null)
  const [scrollMargin, setScrollMargin] = useState(0)

  const getScrollElement = useCallback(() => scrollElementRef.current, [])
  const getInitialOffset = useCallback(
    () => (scrollElementRef.current ?? findScrollParent(containerRef.current))?.scrollTop ?? 0,
    [containerRef]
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
      const index = Number(element.getAttribute('data-index'))
      return Number.isFinite(index) ? instance.options.estimateSize(index) : HUB_ROW_ESTIMATE_PX
    },
    []
  )

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns stateful virtualizer methods
  const virtualizer = useVirtualizer({
    enabled,
    count: enabled ? count : 0,
    getScrollElement,
    estimateSize,
    getItemKey,
    measureElement,
    overscan: HUB_VIRTUAL_OVERSCAN,
    scrollMargin,
    initialRect: VIRTUAL_INITIAL_RECT,
    initialOffset: getInitialOffset,
    observeElementRect: observeScrollElementRect
  })

  const measureMargin = useCallback(() => {
    const container = containerRef.current
    const scroller = scrollElementRef.current
    if (!container || !scroller) return
    const containerRect = container.getBoundingClientRect()
    const scrollerRect = scroller.getBoundingClientRect()
    const nextMargin = Math.max(
      0,
      Math.round(containerRect.top - scrollerRect.top + scroller.scrollTop)
    )
    setScrollMargin((prev) => (Math.abs(prev - nextMargin) >= 2 ? nextMargin : prev))
  }, [containerRef])

  useLayoutEffect(() => {
    if (!enabled) {
      scrollElementRef.current = null
      return
    }
    const scroller = findScrollParent(containerRef.current)
    scrollElementRef.current = scroller
    measureMargin()
    // Bind TanStack Virtual to the discovered ancestor scroller immediately after commit.
    virtualizer._willUpdate()
  }, [enabled, containerRef, measureMargin, virtualizer])

  useEffect(() => {
    if (!enabled || typeof ResizeObserver === 'undefined') return undefined
    const container = containerRef.current
    if (!container) return undefined
    const observer = new ResizeObserver(measureMargin)
    const targets = new Set<Element>([container])
    if (container.parentElement) targets.add(container.parentElement)
    const scroller = scrollElementRef.current
    if (scroller) {
      targets.add(scroller)
      if (scroller.firstElementChild) targets.add(scroller.firstElementChild)
    }
    for (const target of targets) observer.observe(target)
    return () => observer.disconnect()
  }, [enabled, containerRef, measureMargin])

  return virtualizer
}

export interface NavigableHubRow {
  key: string
  virtualIndex: number
}

interface UseHubListKeyboardNavOptions {
  containerRef: RefObject<HTMLDivElement | null>
  items: readonly NavigableHubRow[]
  isVirtualized: boolean
  virtualizer: Virtualizer<HTMLElement, Element>
}

export function useHubListKeyboardNav({
  containerRef,
  items,
  isVirtualized,
  virtualizer
}: UseHubListKeyboardNavOptions): void {
  const pendingFocusKeyRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    const pendingKey = pendingFocusKeyRef.current
    if (!pendingKey) return
    const active = document.activeElement
    const container = containerRef.current
    const canRestoreFocus =
      !active || active === document.body || Boolean(container?.contains(active))
    if (!canRestoreFocus) {
      pendingFocusKeyRef.current = null
      return
    }
    if (focusHubRow(container, pendingKey)) {
      pendingFocusKeyRef.current = null
    }
  })

  useEffect(() => {
    if (!isVirtualized) return undefined
    const scroller = findScrollParent(containerRef.current)
    if (!scroller) return undefined
    const clearPending = (): void => {
      pendingFocusKeyRef.current = null
    }
    scroller.addEventListener('wheel', clearPending, { passive: true })
    scroller.addEventListener('pointerdown', clearPending, { passive: true })
    return () => {
      scroller.removeEventListener('wheel', clearPending)
      scroller.removeEventListener('pointerdown', clearPending)
    }
  }, [isVirtualized, containerRef])

  useEffect(() => {
    const container = containerRef.current
    if (!container || items.length === 0) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return
      }

      const currentRowEl =
        event.target instanceof Element ? event.target.closest('[data-hub-row-key]') : null
      const currentKey = currentRowEl?.getAttribute('data-hub-row-key') ?? null
      const currentPos = currentKey ? items.findIndex((entry) => entry.key === currentKey) : -1
      if (currentPos < 0) return

      let nextPos = currentPos
      if (event.key === 'ArrowDown') {
        nextPos = Math.min(items.length - 1, currentPos + 1)
      } else if (event.key === 'ArrowUp') {
        nextPos = Math.max(0, currentPos - 1)
      } else if (event.key === 'Home') {
        nextPos = 0
      } else if (event.key === 'End') {
        nextPos = items.length - 1
      }

      const target = items[nextPos]
      if (!target) return
      event.preventDefault()

      if (isVirtualized) {
        pendingFocusKeyRef.current = target.key
        virtualizer.scrollToIndex(target.virtualIndex, {
          align: 'auto',
          behavior: scrollBehavior()
        })
      }
      if (focusHubRow(containerRef.current, target.key)) {
        pendingFocusKeyRef.current = null
      }
    }

    container.addEventListener('keydown', handleKeyDown)
    return () => container.removeEventListener('keydown', handleKeyDown)
  }, [containerRef, isVirtualized, items, virtualizer])
}
