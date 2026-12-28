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
  key: string | null
  seq: number
}

export const INITIAL_FOCUS_REQUEST: VirtualFocusRequest = { key: null, seq: 0 }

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
  dataKeyAttr: string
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
  dataKeyAttr,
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

  const navRef = useRef({ rowKeys, keyIndexMap, virtualizer })
  useEffect(() => {
    navRef.current = { rowKeys, keyIndexMap, virtualizer }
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
      if (event.defaultPrevented) return
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return
      }
      if (ownsArrowKeys(event.target)) return

      const { rowKeys: keys, keyIndexMap: indexByKey, virtualizer: v } = navRef.current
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

      v.scrollToIndex(nextPos, { align: 'auto' })
      setFocusRequest((prev) => ({ key: targetKey, seq: prev.seq + 1 }))
    }

    targetEl.addEventListener('keydown', handleKeyDown, true)
    return () => targetEl.removeEventListener('keydown', handleKeyDown, true)
  }, [dataKeyAttr, findKeyTarget, setFocusRequest])
}
