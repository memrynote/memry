import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  measureElement as defaultMeasureElement,
  observeElementRect,
  type Rect,
  type Virtualizer
} from '@tanstack/react-virtual'

export interface VirtualFocusRequest {
  query: string
  key: string | null
  seq: number
}

export function useVirtualFocusRequest(
  searchQuery: string
): [VirtualFocusRequest, Dispatch<SetStateAction<VirtualFocusRequest>>] {
  const [focusRequest, setFocusRequest] = useState<VirtualFocusRequest>({
    query: searchQuery,
    key: null,
    seq: 0
  })

  if (focusRequest.query !== searchQuery && (focusRequest.key !== null || focusRequest.seq !== 0)) {
    const reset: VirtualFocusRequest = { query: searchQuery, key: null, seq: 0 }
    setFocusRequest(reset)
    return [reset, setFocusRequest]
  }

  return [focusRequest, setFocusRequest]
}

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

export function ownsArrowKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export function measureVirtualElement(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLDivElement, Element>,
  fallbackHeight: (index: number) => number
): number {
  const measured = defaultMeasureElement(element, entry, instance)
  if (measured > 0) return measured
  const rectHeight = Math.ceil(element.getBoundingClientRect().height)
  if (rectHeight > 0) return rectHeight
  const idxAttr = element.getAttribute('data-index')
  const idx = idxAttr !== null ? Number(idxAttr) : -1
  return fallbackHeight(idx)
}

/**
 * Tracks whether a search query change crossed into virtualized mode so the
 * newly mounted virtualizer starts at scroll offset 0, and resets the scroll
 * container synchronously whenever the query changes.
 */
export function useSearchScrollReset(
  scrollRef: RefObject<HTMLDivElement | null>,
  searchQuery: string,
  isVirtualized: boolean
): boolean {
  const prevQueryRef = useRef(searchQuery)

  useLayoutEffect(() => {
    if (prevQueryRef.current === searchQuery) return
    prevQueryRef.current = searchQuery
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [searchQuery, scrollRef])

  const [mountMeta, setMountMeta] = useState({
    query: searchQuery,
    wasVirtualized: isVirtualized,
    resetOnVirtualMount: false
  })
  if (mountMeta.query !== searchQuery || mountMeta.wasVirtualized !== isVirtualized) {
    setMountMeta({
      query: searchQuery,
      wasVirtualized: isVirtualized,
      resetOnVirtualMount:
        mountMeta.query !== searchQuery && !mountMeta.wasVirtualized && isVirtualized
    })
  }

  return mountMeta.resetOnVirtualMount
}

interface UseVirtualRowKeyboardNavOptions {
  containerRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
  rowKeys: readonly string[]
  keyIndexMap: ReadonlyMap<string, number>
  /** Optional map from selectable row key to its index in the virtualizer (when non-selectable headers are interleaved). */
  virtualIndexByKey?: ReadonlyMap<string, number>
  dataKeyAttr: string
  searchQuery: string
  virtualizer: Virtualizer<HTMLDivElement, Element>
  focusRequest: VirtualFocusRequest
  setFocusRequest: Dispatch<SetStateAction<VirtualFocusRequest>>
}

/**
 * Capture-phase ArrowDown/ArrowUp/Home/End keyboard navigation for virtualized
 * picker/panel lists. Moves DOM focus to the pinned row once rendered.
 */
export function useVirtualRowKeyboardNav({
  containerRef,
  scrollRef,
  rowKeys,
  keyIndexMap,
  virtualIndexByKey,
  dataKeyAttr,
  searchQuery,
  virtualizer,
  focusRequest,
  setFocusRequest
}: UseVirtualRowKeyboardNavOptions): void {
  useLayoutEffect(() => {
    if (focusRequest.seq === 0 || !focusRequest.key) return
    const listEl = containerRef.current
    if (!listEl) return
    const buttons = listEl.querySelectorAll<HTMLButtonElement>(`button[${dataKeyAttr}]`)
    for (const button of buttons) {
      if (button.getAttribute(dataKeyAttr) === focusRequest.key) {
        button.focus()
        return
      }
    }
  }, [containerRef, dataKeyAttr, focusRequest])

  const navRef = useRef({ rowKeys, keyIndexMap, virtualIndexByKey, searchQuery, virtualizer })
  useLayoutEffect(() => {
    navRef.current = { rowKeys, keyIndexMap, virtualIndexByKey, searchQuery, virtualizer }
  })

  const findKeyTarget = useCallback((): HTMLElement | null => {
    return (
      containerRef.current?.closest<HTMLElement>('[data-slot="picker-content"]') ??
      scrollRef.current
    )
  }, [containerRef, scrollRef])

  useEffect(() => {
    const targetEl = findKeyTarget()
    if (!targetEl) return undefined

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.key === 'Process' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return
      }
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return
      }
      if (ownsArrowKeys(event.target)) return
      if (
        event.key === 'ArrowDown' &&
        event.target instanceof HTMLElement &&
        event.target.closest('[aria-haspopup="menu"]')
      ) {
        return
      }

      const {
        rowKeys: keys,
        keyIndexMap: indexByKey,
        virtualIndexByKey: virtualByKey,
        searchQuery: currentQuery,
        virtualizer: v
      } = navRef.current
      if (keys.length === 0) return

      event.preventDefault()

      const active = document.activeElement
      const activeRowEl =
        active instanceof HTMLElement ? active.closest<HTMLElement>(`[${dataKeyAttr}]`) : null
      const activeKey = activeRowEl ? activeRowEl.getAttribute(dataKeyAttr) : null
      const currentPos = activeKey ? (indexByKey.get(activeKey) ?? -1) : -1

      let nextPos: number
      if (event.key === 'Home') {
        nextPos = 0
      } else if (event.key === 'End') {
        nextPos = keys.length - 1
      } else {
        const step = event.key === 'ArrowDown' ? 1 : -1
        nextPos =
          currentPos === -1
            ? step === 1
              ? 0
              : keys.length - 1
            : (currentPos + step + keys.length) % keys.length
      }

      const targetKey = keys[nextPos]
      if (!targetKey) return

      if (nextPos === 0) {
        v.scrollToOffset(0)
      } else {
        const targetVirtualIndex = virtualByKey?.get(targetKey) ?? nextPos
        v.scrollToIndex(targetVirtualIndex, { align: 'auto' })
      }
      setFocusRequest((prev) => ({ query: currentQuery, key: targetKey, seq: prev.seq + 1 }))
    }

    targetEl.addEventListener('keydown', handleKeyDown, true)
    return () => targetEl.removeEventListener('keydown', handleKeyDown, true)
  }, [dataKeyAttr, findKeyTarget, setFocusRequest])
}
