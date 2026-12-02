import {
  useState,
  useEffect,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject
} from 'react'
import { findOffsets } from '@/lib/find-text'
import { createLogger } from '@/lib/logger'
import { isShortcutRecording } from './use-keyboard-shortcuts-base'

const log = createLogger('Hook:FindInPage')

/**
 * How long the find bar waits after the last keystroke before searching.
 *
 * One search is a `TreeWalker` over the entire note plus one `Range` per match,
 * so running it per character makes every intermediate prefix — the ones with
 * the most matches, e.g. a bare `a` — the expensive ones, and none of them is
 * ever read. 150 ms swallows a typed burst while staying under the ~200 ms
 * where a UI starts to feel unresponsive.
 *
 * Trailing edge only: there is deliberately no leading-edge call, because the
 * first character is the worst case. The final keystroke always searches — the
 * timer is only ever restarted by another keystroke, or cancelled by `close()`
 * / unmount, and `next()` / `prev()` flush it rather than skip it.
 */
const QUERY_DEBOUNCE_MS = 150

interface FindInPageResult {
  isOpen: boolean
  query: string
  matchCount: number
  currentIndex: number
  open: () => void
  /**
   * Opens the bar on `query` and lands on match `index`. Waits for the document
   * to render that many matches, so it can be called before the editor fills.
   */
  openAt: (query: string, index: number) => void
  close: () => void
  setQuery: (query: string) => void
  next: () => void
  prev: () => void
  inputRef: RefObject<HTMLInputElement | null>
}

function findTextRanges(element: HTMLElement, query: string): Range[] {
  const ranges: Range[] = []
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)

  let node: Node | null
  while ((node = walker.nextNode())) {
    for (const index of findOffsets(node.textContent ?? '', query)) {
      try {
        const range = new Range()
        range.setStart(node, index)
        range.setEnd(node, index + query.length)
        ranges.push(range)
      } catch {
        // Node may have been removed between TreeWalker iteration and Range creation
      }
    }
  }

  return ranges
}

/**
 * The CSS Custom Highlight API that paints matches (`::highlight()` in main.css)
 * arrived in WebKit 17.2. The app's floor still admits older engines: WKWebView on
 * macOS 13 without the Safari 17.2 update, and WebKitGTK before 2.42. Electron never
 * needs this (Chromium 105+ ships the API). Checked once per renderer.
 */
let highlightApi: boolean | undefined

function hasHighlightApi(): boolean {
  if (highlightApi === undefined) {
    highlightApi =
      typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight === 'function'
    if (!highlightApi) {
      log.warn('CSS Custom Highlight API missing; find marks the current match with an overlay')
    }
  }
  return highlightApi
}

// TEMP until #6442: use @/lib/scroll-behavior
function scrollBehavior(): ScrollBehavior {
  const reduce =
    document.documentElement.dataset.reduceMotion === 'on' ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  return reduce ? 'auto' : 'smooth'
}

const CLIPS = new Set(['auto', 'scroll', 'hidden', 'clip'])

/** The part of the viewport `container` shows: every clipping ancestor cuts it down. */
function visibleArea(container: HTMLElement): Pick<DOMRect, 'top' | 'left' | 'bottom' | 'right'> {
  const area = { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth }
  for (let el: HTMLElement | null = container; el; el = el.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(el)
    if (!CLIPS.has(overflowX) && !CLIPS.has(overflowY)) continue
    const rect = el.getBoundingClientRect()
    area.top = Math.max(area.top, rect.top)
    area.left = Math.max(area.left, rect.left)
    area.bottom = Math.min(area.bottom, rect.bottom)
    area.right = Math.min(area.right, rect.right)
  }
  return area
}

/**
 * Marks the current match where the Highlight API is missing: one fixed layer of
 * boxes over the match's client rects, outside the editor's DOM, so neither the
 * editor nor the find MutationObserver sees it. It is not the DOM selection:
 * selecting text inside an editable element makes WebKit focus that element
 * (FrameSelection::setFocusedElementIfNeeded), so the next key meant for the find
 * bar would replace the match in the note.
 */
function paintCurrentMatch(
  layerRef: RefObject<HTMLDivElement | null>,
  range: Range | null,
  container: HTMLElement | null
): void {
  if (!range || !container) {
    layerRef.current?.remove()
    layerRef.current = null
    return
  }
  let layer = layerRef.current
  if (!layer) {
    layer = document.createElement('div')
    layer.setAttribute('aria-hidden', 'true')
    layer.dataset.findCurrentFallback = ''
    Object.assign(layer.style, { position: 'fixed', inset: '0', pointerEvents: 'none' })
    document.body.append(layer)
    layerRef.current = layer
  }
  const area = visibleArea(container)
  const boxes: HTMLDivElement[] = []
  for (const rect of range.getClientRects()) {
    const top = Math.max(rect.top, area.top)
    const left = Math.max(rect.left, area.left)
    const bottom = Math.min(rect.bottom, area.bottom)
    const right = Math.min(rect.right, area.right)
    if (bottom <= top || right <= left) continue
    const box = document.createElement('div')
    // Client rects are physical coordinates, so the box is placed with physical ones.
    Object.assign(box.style, {
      position: 'absolute',
      top: `${top}px`,
      left: `${left}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
      borderRadius: '2px',
      backgroundColor: 'rgba(245, 158, 11, 0.45)'
    })
    boxes.push(box)
  }
  layer.replaceChildren(...boxes)
}

export function useFindInPage(
  containerRef: RefObject<HTMLElement | null>,
  enabled = true
): FindInPageResult {
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQueryState] = useState('')
  const [matchCount, setMatchCount] = useState(0)
  const [currentIndex, setCurrentIndex] = useState(-1)
  const matchesRef = useRef<Range[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)
  // Fallback only: the overlay layer and the match it marks, repainted on scroll.
  const fallbackLayerRef = useRef<HTMLDivElement | null>(null)
  const fallbackRangeRef = useRef<Range | null>(null)

  const paintFallback = useCallback(
    (range: Range | null) => {
      fallbackRangeRef.current = range
      paintCurrentMatch(fallbackLayerRef, range, containerRef.current)
    },
    [containerRef]
  )

  const clearHighlights = useCallback(() => {
    if (!hasHighlightApi()) {
      paintFallback(null)
      return
    }
    CSS.highlights.delete('find-matches')
    CSS.highlights.delete('find-current')
  }, [paintFallback])

  const highlightCurrent = useCallback(
    (index: number, scroll: boolean) => {
      const highlights = hasHighlightApi()
      if (highlights) CSS.highlights.delete('find-current')
      const matches = matchesRef.current
      if (index < 0 || index >= matches.length) {
        if (!highlights) paintFallback(null)
        return
      }
      try {
        if (highlights) CSS.highlights.set('find-current', new Highlight(matches[index]))
        if (scroll) {
          const el = matches[index].startContainer.parentElement
          el?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' })
        }
      } catch {
        // Range may have been invalidated
      }
      // After the scroll call: an instant scroll has already moved the match.
      if (!highlights) paintFallback(matches[index])
    },
    [paintFallback]
  )

  const currentIndexRef = useRef(-1)
  // The match `openAt` asked for, until the document has rendered enough of them.
  const pendingIndexRef = useRef<number | null>(null)
  // True while the bar was opened by `openAt` and the user has not taken it over.
  const [autoClose, setAutoClose] = useState(false)

  /**
   * `keepIndex` marks a refresh after the document changed under the open bar.
   * It keeps the current match and never scrolls, because scrolling itself
   * mutates the editor (hover UI mounts) and would snap the view back (#3508).
   * The one exception is an `openAt` request landing once enough matches exist.
   */
  const performSearch = useCallback(
    (searchQuery: string, keepIndex = false) => {
      clearHighlights()

      if (!searchQuery || !containerRef.current) {
        matchesRef.current = []
        setMatchCount(0)
        setCurrentIndex(-1)
        currentIndexRef.current = -1
        return
      }

      const ranges = findTextRanges(containerRef.current, searchQuery)
      matchesRef.current = ranges
      setMatchCount(ranges.length)

      if (ranges.length > 0) {
        if (hasHighlightApi()) CSS.highlights.set('find-matches', new Highlight(...ranges))
        const pending = pendingIndexRef.current
        let start = keepIndex && currentIndexRef.current >= 0 ? currentIndexRef.current : 0
        let scroll = !keepIndex
        if (pending !== null && pending < ranges.length) {
          start = pending
          scroll = true
          pendingIndexRef.current = null
        }
        if (start >= ranges.length) start = 0
        setCurrentIndex(start)
        currentIndexRef.current = start
        highlightCurrent(start, scroll)
      } else {
        setCurrentIndex(-1)
        currentIndexRef.current = -1
      }
    },
    [containerRef, clearHighlights, highlightCurrent]
  )

  // Pending debounced search. `pendingQueryRef` is the query the timer will run,
  // and is null exactly when no timer is armed. Nothing about the DOM is cached:
  // a flushed search walks the note from scratch, so an edit that lands inside
  // the debounce window can never feed stale ranges into the highlight.
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingQueryRef = useRef<string | null>(null)
  // Frame queued by `open()` to focus the input once the bar is painted
  const focusFrameRef = useRef<number | null>(null)

  const cancelPendingSearch = useCallback(() => {
    if (searchTimeoutRef.current !== null) clearTimeout(searchTimeoutRef.current)
    searchTimeoutRef.current = null
    pendingQueryRef.current = null
  }, [])

  const flushPendingSearch = useCallback(() => {
    const pending = pendingQueryRef.current
    if (pending === null) return
    cancelPendingSearch()
    performSearch(pending)
  }, [cancelPendingSearch, performSearch])

  const rerunSearch = useEffectEvent(() => {
    performSearch(query, true)
  })

  // Re-search when editor DOM mutates while find bar is open
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!isOpen || !query || !container) return undefined

    let timeoutId: ReturnType<typeof setTimeout>
    const observer = new MutationObserver(() => {
      clearTimeout(timeoutId)
      timeoutId = setTimeout(() => rerunSearch(), 300)
    })

    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true
    })

    return () => {
      clearTimeout(timeoutId)
      observer.disconnect()
    }
  }, [isOpen, query, containerRef])

  // The fallback layer is fixed to the viewport, so it follows the match by hand:
  // a scroll anywhere (the editor's scroller, a smooth scroll in flight), a window
  // resize, or a container resize with no scroll: Settings hiding the panes (the
  // container goes 0x0), a pane split, a sidebar toggle.
  useEffect(() => {
    const container = containerRef.current
    if (hasHighlightApi() || !isOpen || !container) return undefined
    let scheduled = false
    let frame = 0
    const repaint = () => {
      if (scheduled) return
      scheduled = true
      frame = requestAnimationFrame(() => {
        scheduled = false
        if (fallbackRangeRef.current) paintFallback(fallbackRangeRef.current)
      })
    }
    window.addEventListener('scroll', repaint, { capture: true, passive: true })
    window.addEventListener('resize', repaint)
    const resizes = new ResizeObserver(repaint)
    resizes.observe(container)
    return () => {
      cancelAnimationFrame(frame)
      resizes.disconnect()
      window.removeEventListener('scroll', repaint, { capture: true })
      window.removeEventListener('resize', repaint)
    }
  }, [isOpen, containerRef, paintFallback])

  const open = useCallback(() => {
    setAutoClose(false)
    setIsOpen(true)
    if (query) {
      performSearch(query)
    }
    if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current)
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      inputRef.current?.focus()
      inputRef.current?.select()
    })
  }, [performSearch, query])

  const openAt = useCallback(
    (searchQuery: string, index: number) => {
      pendingIndexRef.current = index
      setAutoClose(true)
      setIsOpen(true)
      setQueryState(searchQuery)
      cancelPendingSearch()
      performSearch(searchQuery)
      if (focusFrameRef.current !== null) cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null
        inputRef.current?.focus()
      })
    },
    [performSearch, cancelPendingSearch]
  )

  const close = useCallback(() => {
    setIsOpen(false)
    setAutoClose(false)
    pendingIndexRef.current = null
    cancelPendingSearch()
    setQueryState('')
    clearHighlights()
    matchesRef.current = []
    setMatchCount(0)
    setCurrentIndex(-1)
    currentIndexRef.current = -1
  }, [cancelPendingSearch, clearHighlights])

  const setQuery = useCallback(
    (q: string) => {
      setQueryState(q)
      setAutoClose(false)
      if (!isOpen) return
      pendingIndexRef.current = null
      cancelPendingSearch()
      pendingQueryRef.current = q
      searchTimeoutRef.current = setTimeout(() => {
        searchTimeoutRef.current = null
        pendingQueryRef.current = null
        performSearch(q)
      }, QUERY_DEBOUNCE_MS)
    },
    [isOpen, performSearch, cancelPendingSearch]
  )

  const next = useCallback(() => {
    pendingIndexRef.current = null
    flushPendingSearch()
    const len = matchesRef.current.length
    if (len === 0) return
    const newIndex = (currentIndexRef.current + 1) % len
    currentIndexRef.current = newIndex
    setCurrentIndex(newIndex)
    highlightCurrent(newIndex, true)
  }, [flushPendingSearch, highlightCurrent])

  const prev = useCallback(() => {
    pendingIndexRef.current = null
    flushPendingSearch()
    const len = matchesRef.current.length
    if (len === 0) return
    const newIndex = (currentIndexRef.current - 1 + len) % len
    currentIndexRef.current = newIndex
    setCurrentIndex(newIndex)
    highlightCurrent(newIndex, true)
  }, [flushPendingSearch, highlightCurrent])

  // A bar that search opened is only a landing aid: the first click into the
  // document means the user is back to reading or editing, so it gets out of
  // the way. A bar the user opened with Cmd+F stays until they close it.
  useEffect(() => {
    const container = containerRef.current
    if (!isOpen || !autoClose || !container) return undefined
    container.addEventListener('pointerdown', close, { capture: true, once: true })
    return () => container.removeEventListener('pointerdown', close, { capture: true })
  }, [isOpen, autoClose, containerRef, close])

  // Cmd+F / Ctrl+F shortcut
  useEffect(() => {
    if (!enabled) return undefined

    const handler = (e: KeyboardEvent) => {
      if (isShortcutRecording()) return
      const isMac = navigator.platform.toUpperCase().includes('MAC')
      const modifier = isMac ? e.metaKey : e.ctrlKey
      if (modifier && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        e.stopPropagation()
        if (isOpen) {
          inputRef.current?.focus()
          inputRef.current?.select()
        } else {
          open()
        }
      }
    }

    window.addEventListener('keydown', handler, { capture: true })
    return () => window.removeEventListener('keydown', handler, { capture: true })
  }, [enabled, isOpen, open])

  const restoreMarks = useEffectEvent(() => {
    if (isOpen && query) performSearch(query, true)
  })

  // Mount and unmount. Hiding the pane with `<Activity>` (a vault switch) runs the
  // cleanup and keeps the state, so an open bar marks its match again, in place,
  // when the pane comes back.
  useEffect(() => {
    // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-live-state-to-parent -- restoreMarks re-paints this hook's own marks; nothing is passed to a parent
    restoreMarks()
    return () => {
      cancelPendingSearch()
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
        focusFrameRef.current = null
      }
      clearHighlights()
    }
  }, [cancelPendingSearch, clearHighlights])

  return {
    isOpen,
    query,
    matchCount,
    currentIndex,
    open,
    openAt,
    close,
    setQuery,
    next,
    prev,
    inputRef
  }
}
