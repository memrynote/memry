/**
 * useActiveHeading Hook
 *
 * Tracks scroll position and determines which heading is currently active
 * based on which heading element is closest to the top of the viewport.
 *
 * T078: Simplified implementation - relies on BlockNote's data-id attributes
 * being enabled via setIdAttribute: true
 */

import { useState, useEffect, useCallback, useMemo, useRef, type RefObject } from 'react'

interface HeadingItem {
  id: string
  level: number
  text: string
  position: number
}

interface UseActiveHeadingOptions {
  /** The headings to track */
  headings: HeadingItem[]
  /** Offset from the top of the viewport (in pixels) to consider "active" */
  offset?: number
  /** Throttle interval in ms for scroll events */
  throttleMs?: number
  /** Ref to the scroll container element */
  scrollContainerRef?: RefObject<HTMLElement | null>
}

interface UseActiveHeadingResult {
  /** The ID of the currently active heading */
  activeHeadingId: string | null
  /** Immediately set active heading (e.g. on outline click) — scroll tracking takes over after */
  setActiveHeading: (id: string) => void
}

const COLUMN_LIST_SELECTOR = '.bn-block-column-list, [data-node-type="columnList"]'

/**
 * The editor re-extracts headings 200 ms after every keystroke, so an untouched
 * outline still arrives as a brand-new array. Collapsing equal arrays onto one
 * identity keeps the scroll listeners subscribed instead of churning them.
 */
function headingsSignature(headings: HeadingItem[]): string {
  return headings
    .map((h) => `${h.id}\u0000${h.level}\u0000${h.position}\u0000${h.text}`)
    .join('\u0001')
}

/**
 * Elements inside `display: none` subtrees (folded bullets, collapsed toggles)
 * report an all-zero bounding rect. Skipping them keeps binary search monotonic
 * and prevents hidden headings at `top === 0` from stealing the active state.
 */
function isZeroRect(rect: DOMRect): boolean {
  return (
    rect.top === 0 &&
    rect.bottom === 0 &&
    (rect.height === undefined || rect.height === 0) &&
    (rect.width === undefined || rect.width === 0)
  )
}

function isInColumnList(element: Element): boolean {
  return typeof element.closest === 'function' && element.closest(COLUMN_LIST_SELECTOR) !== null
}

interface CachedHeadingEntry {
  element: Element
  parent: Element | null
  inColumnList: boolean
}

/**
 * Determines the active heading based on scroll position.
 * Returns the heading that is at or just above the viewport top.
 */
export function useActiveHeading({
  headings,
  offset = 120,
  throttleMs = 50,
  scrollContainerRef
}: UseActiveHeadingOptions): UseActiveHeadingResult {
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null)
  const lastScrollTimeRef = useRef(0)
  const rafIdRef = useRef<number | null>(null)
  const headingElementsRef = useRef(new Map<string, CachedHeadingEntry>())

  const signature = useMemo(() => headingsSignature(headings), [headings])
  // oxlint-disable-next-line react/exhaustive-deps
  const stableHeadings = useMemo(() => headings, [signature])

  const resolveHeadingEntry = useCallback(
    (id: string): CachedHeadingEntry | null => {
      const cached = headingElementsRef.current.get(id)
      // A cached node survives scrolling but not a body rewrite: once the editor
      // replaces the block, the old node is detached and its rect reads as zero.
      if (cached?.element.isConnected) {
        if (cached.element.parentElement !== cached.parent) {
          cached.parent = cached.element.parentElement
          cached.inColumnList = isInColumnList(cached.element)
        }
        return cached
      }

      // Scoped to this pane. In split view both panes render the same note's
      // block ids, and a document-wide lookup hands this pane the other one's
      // element — the outline would then highlight against the wrong scroller.
      const root: ParentNode = scrollContainerRef?.current ?? document
      const element = root.querySelector(`[data-id="${id}"]`)
      if (element) {
        const entry: CachedHeadingEntry = {
          element,
          parent: element.parentElement,
          inColumnList: isInColumnList(element)
        }
        headingElementsRef.current.set(id, entry)
        return entry
      }
      headingElementsRef.current.delete(id)
      return null
    },
    [scrollContainerRef]
  )

  const findActiveHeading = useCallback(() => {
    const count = stableHeadings.length
    if (count === 0) {
      setActiveHeadingId(null)
      return
    }

    const container = scrollContainerRef?.current

    // When scrolled to bottom, pick the last visible heading
    if (container) {
      const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 2
      if (atBottom) {
        for (let i = count - 1; i >= 0; i--) {
          const entry = resolveHeadingEntry(stableHeadings[i].id)
          if (!entry) continue
          const rect = entry.element.getBoundingClientRect()
          if (!isZeroRect(rect) && rect.top < window.innerHeight && rect.bottom > 0) {
            setActiveHeadingId(stableHeadings[i].id)
            return
          }
        }
      }
    }

    // Normal block flow guarantees non-decreasing `rect.top` in document order,
    // so binary search finds the last heading with `rect.top <= offset` in
    // O(log H) layout reads. When a probed heading sits inside a multi-column
    // `columnList`, fall back to a column-aware linear scan because side-by-side
    // columns are not vertically monotonic.
    let lo = 0
    let hi = count
    let bestIndex = -1
    let hitColumnList = false
    let firstMeasuredRect: DOMRect | null = null
    let firstMeasuredIndex = -1

    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      let probe = mid
      let measuredEntry: CachedHeadingEntry | null = null
      let measuredRect: DOMRect | null = null

      while (probe >= lo) {
        const entry = resolveHeadingEntry(stableHeadings[probe].id)
        if (entry) {
          const rect = entry.element.getBoundingClientRect()
          if (!isZeroRect(rect)) {
            measuredEntry = entry
            measuredRect = rect
            break
          }
        }
        probe--
      }

      if (!measuredEntry || !measuredRect) {
        // Every heading in [lo..mid] is missing or hidden; search the right half.
        lo = mid + 1
        continue
      }

      if (probe === 0) {
        firstMeasuredIndex = 0
        firstMeasuredRect = measuredRect
      }

      if (measuredEntry.inColumnList) {
        hitColumnList = true
        break
      }

      if (measuredRect.top <= offset) {
        bestIndex = probe
        lo = mid + 1
      } else {
        hi = probe
      }
    }

    let activeId: string | null = null

    if (hitColumnList) {
      for (const heading of stableHeadings) {
        const entry = resolveHeadingEntry(heading.id)
        if (!entry) continue
        const rect = entry.element.getBoundingClientRect()
        if (isZeroRect(rect)) continue
        if (rect.top <= offset) {
          activeId = heading.id
        } else if (!entry.inColumnList) {
          break
        }
      }
    } else if (bestIndex !== -1) {
      activeId = stableHeadings[bestIndex].id
    }

    // If no heading is above threshold, use the first visible heading
    if (!activeId) {
      if (firstMeasuredIndex === 0 && firstMeasuredRect) {
        if (firstMeasuredRect.top < window.innerHeight && firstMeasuredRect.bottom > 0) {
          activeId = stableHeadings[0].id
        }
      } else {
        for (let i = 0; i < count; i++) {
          const entry = resolveHeadingEntry(stableHeadings[i].id)
          if (!entry) continue
          const rect = entry.element.getBoundingClientRect()
          if (isZeroRect(rect)) continue
          if (rect.top < window.innerHeight && rect.bottom > 0) {
            activeId = stableHeadings[i].id
          }
          break
        }
      }
    }

    setActiveHeadingId(activeId)
  }, [stableHeadings, offset, scrollContainerRef, resolveHeadingEntry])

  const handleScroll = useCallback(() => {
    const now = Date.now()

    // Throttle scroll events
    if (now - lastScrollTimeRef.current < throttleMs) {
      // Schedule an update if not already scheduled
      if (!rafIdRef.current) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null
          findActiveHeading()
        })
      }
      return
    }

    lastScrollTimeRef.current = now
    findActiveHeading()
  }, [findActiveHeading, throttleMs])

  useEffect(() => {
    // Drop references to the previous outline's nodes so a long editing session
    // does not retain a detached element for every heading it ever rendered.
    headingElementsRef.current = new Map()

    if (stableHeadings.length === 0) return undefined

    const initialCalculation = requestAnimationFrame(findActiveHeading)

    const target = scrollContainerRef?.current ?? window

    // Add scroll listener
    target.addEventListener('scroll', handleScroll, { passive: true })

    // Also listen to resize events as they may affect heading positions
    window.addEventListener('resize', handleScroll, { passive: true })

    return () => {
      cancelAnimationFrame(initialCalculation)
      target.removeEventListener('scroll', handleScroll)
      window.removeEventListener('resize', handleScroll)

      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
    }
  }, [stableHeadings, handleScroll, findActiveHeading, scrollContainerRef])

  const setActiveHeading = useCallback((id: string) => {
    setActiveHeadingId(id)
  }, [])

  // Derive empty state during render so we don't have to reset in an effect.
  return {
    activeHeadingId: headings.length === 0 ? null : activeHeadingId,
    setActiveHeading
  }
}

export type { HeadingItem, UseActiveHeadingOptions, UseActiveHeadingResult }
