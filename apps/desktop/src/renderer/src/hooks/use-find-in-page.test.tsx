import { act, renderHook, type RenderHookResult } from '@testing-library/react'
import { Activity, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFindInPage } from './use-find-in-page'

const warn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() })
}))

/**
 * Counters for the DOM work one search costs. `findTextRanges` walks the whole
 * container with a `TreeWalker` and allocates one `Range` per match, so these
 * three numbers are the entire per-search cost and they are what the debounce
 * has to hold down while the user is typing.
 */
let treeWalks = 0
let textNodesVisited = 0
let rangesAllocated = 0

/** Captured once: re-reading `globalThis.Range` per test would nest the counter. */
const NativeRange = globalThis.Range

/** Typing burst: how long a fast typist leaves between two characters. */
const KEYSTROKE_GAP_MS = 30
/** The longest a user should wait after the last keystroke before results land. */
const RESULTS_DEADLINE_MS = 200

type Hook = Pick<RenderHookResult<ReturnType<typeof useFindInPage>, unknown>, 'result'>

/** `node.textContent[start-end]` for every highlighted range, in document order. */
function describeRanges(value: unknown): string[] {
  const ranges = (value as { ranges?: Range[] } | undefined)?.ranges ?? []
  return ranges.map((r) => `${r.startContainer.textContent}[${r.startOffset}-${r.endOffset}]`)
}

describe('useFindInPage', () => {
  let container: HTMLDivElement
  let ref: { current: HTMLElement | null }
  let highlights: Map<string, unknown>

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement('div')
    container.innerHTML = '<p>Alpha beta alpha</p><p>Beta</p>'
    document.body.append(container)
    ref = { current: container }
    highlights = new Map()

    treeWalks = 0
    textNodesVisited = 0
    rangesAllocated = 0

    const createTreeWalker = document.createTreeWalker.bind(document)
    vi.spyOn(document, 'createTreeWalker').mockImplementation((root, whatToShow, filter) => {
      treeWalks += 1
      const walker = createTreeWalker(root, whatToShow, filter)
      const nextNode = walker.nextNode.bind(walker)
      walker.nextNode = () => {
        const node = nextNode()
        if (node) textNodesVisited += 1
        return node
      }
      return walker
    })

    Object.defineProperty(globalThis, 'Range', {
      configurable: true,
      writable: true,
      value: class CountingRange extends NativeRange {
        constructor() {
          super()
          rangesAllocated += 1
        }
      }
    })

    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      value: {
        highlights: {
          set: vi.fn((key: string, value: unknown) => highlights.set(key, value)),
          delete: vi.fn((key: string) => highlights.delete(key))
        }
      }
    })
    Object.defineProperty(globalThis, 'Highlight', {
      configurable: true,
      value: vi.fn(function MockHighlight(...ranges: Range[]) {
        return { ranges }
      })
    })
    Element.prototype.scrollIntoView = vi.fn()
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      callback(0)
      return 0
    }
  })

  afterEach(() => {
    document.body.innerHTML = ''
    Object.defineProperty(globalThis, 'Range', {
      configurable: true,
      writable: true,
      value: NativeRange
    })
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** Type a query and wait long enough that the user would expect results. */
  function typeQuery(hook: Hook, query: string): void {
    act(() => {
      hook.result.current.setQuery(query)
      vi.advanceTimersByTime(RESULTS_DEADLINE_MS)
    })
  }

  it('opens, searches text ranges, navigates matches, and closes cleanly', () => {
    const hook = renderHook(() => useFindInPage(ref))
    const { result, unmount } = hook
    const input = document.createElement('input')
    result.current.inputRef.current = input
    vi.spyOn(input, 'focus')
    vi.spyOn(input, 'select')

    act(() => result.current.open())
    expect(result.current.isOpen).toBe(true)
    expect(input.focus).toHaveBeenCalled()
    expect(input.select).toHaveBeenCalled()

    typeQuery(hook, 'alpha')
    expect(result.current.query).toBe('alpha')
    expect(result.current.matchCount).toBe(2)
    expect(result.current.currentIndex).toBe(0)
    expect(CSS.highlights.set).toHaveBeenCalledWith('find-matches', expect.anything())

    act(() => result.current.next())
    expect(result.current.currentIndex).toBe(1)
    act(() => result.current.next())
    expect(result.current.currentIndex).toBe(0)
    act(() => result.current.prev())
    expect(result.current.currentIndex).toBe(1)

    typeQuery(hook, 'missing')
    expect(result.current.matchCount).toBe(0)
    expect(result.current.currentIndex).toBe(-1)

    act(() => result.current.close())
    expect(result.current.isOpen).toBe(false)
    expect(result.current.query).toBe('')
    expect(result.current.matchCount).toBe(0)

    unmount()
    expect(CSS.highlights.delete).toHaveBeenCalledWith('find-matches')
  })

  it('handles keyboard shortcut, disabled mode, DOM mutations, and missing containers', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    const hook = renderHook(({ enabled }) => useFindInPage(ref, enabled), {
      initialProps: { enabled: true }
    })
    const { result, rerender } = hook

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))
    })
    expect(result.current.isOpen).toBe(true)

    typeQuery(hook, 'beta')
    expect(result.current.matchCount).toBe(2)

    await act(async () => {
      container.append(document.createTextNode(' beta'))
      await Promise.resolve()
      vi.advanceTimersByTime(300)
    })
    expect(result.current.matchCount).toBe(3)

    act(() => result.current.close())
    rerender({ enabled: false })
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))
    })
    expect(result.current.isOpen).toBe(false)

    ref.current = null
    rerender({ enabled: true })
    act(() => {
      result.current.open()
      result.current.setQuery('alpha')
      vi.advanceTimersByTime(RESULTS_DEADLINE_MS)
    })
    expect(result.current.matchCount).toBe(0)
  })

  describe('openAt', () => {
    it('opens on the requested match instead of the first', () => {
      const { result } = renderHook(() => useFindInPage(ref))

      act(() => result.current.openAt('beta', 1))

      expect(result.current.isOpen).toBe(true)
      expect(result.current.query).toBe('beta')
      expect(result.current.matchCount).toBe(2)
      expect(result.current.currentIndex).toBe(1)
    })

    it('waits for the document to render that many matches before landing', async () => {
      container.innerHTML = '<p>alpha</p>'
      const { result } = renderHook(() => useFindInPage(ref))

      act(() => result.current.openAt('alpha', 2))
      expect(result.current.currentIndex).toBe(0)

      await act(async () => {
        container.append(document.createTextNode(' alpha alpha'))
        await Promise.resolve()
        vi.advanceTimersByTime(300)
      })

      expect(result.current.matchCount).toBe(3)
      expect(result.current.currentIndex).toBe(2)
    })

    it('stays on the match when an edit re-runs the search', async () => {
      const { result } = renderHook(() => useFindInPage(ref))
      act(() => result.current.openAt('beta', 1))

      await act(async () => {
        container.append(document.createTextNode(' gamma'))
        await Promise.resolve()
        vi.advanceTimersByTime(300)
      })

      expect(result.current.currentIndex).toBe(1)
    })

    it('closes on the first click into the document when search opened it', () => {
      const { result } = renderHook(() => useFindInPage(ref))
      act(() => result.current.openAt('beta', 0))

      act(() => {
        container.dispatchEvent(new Event('pointerdown'))
      })

      expect(result.current.isOpen).toBe(false)
      expect(result.current.matchCount).toBe(0)
    })

    it('stays open on a click when the user opened it with the shortcut', () => {
      const { result } = renderHook(() => useFindInPage(ref))
      act(() => result.current.open())
      typeQuery({ result }, 'beta')

      act(() => {
        container.dispatchEvent(new Event('pointerdown'))
      })

      expect(result.current.isOpen).toBe(true)
    })

    it('stays open on a click once the user has edited the query', () => {
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.openAt('beta', 0))
      typeQuery(hook, 'alpha')

      act(() => {
        container.dispatchEvent(new Event('pointerdown'))
      })

      expect(hook.result.current.isOpen).toBe(true)
    })

    it('forgets an unmet request once the user moves on', async () => {
      container.innerHTML = '<p>alpha alpha</p>'
      const { result } = renderHook(() => useFindInPage(ref))
      act(() => result.current.openAt('alpha', 5))

      act(() => result.current.next())
      await act(async () => {
        container.append(document.createTextNode(' alpha alpha alpha alpha'))
        await Promise.resolve()
        vi.advanceTimersByTime(300)
      })

      expect(result.current.currentIndex).toBe(1)
    })
  })

  describe('query debounce', () => {
    it('costs one whole-container walk for a typed burst, not one per keystroke', () => {
      // 200 paragraphs, each `alpha beta gamma alpha`: 200 text nodes, and 'a'
      // alone matches 7 times per paragraph.
      container.innerHTML = '<p>alpha beta gamma alpha</p>'.repeat(200)

      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())

      const prefixes = ['a', 'al', 'alp', 'alph', 'alpha']
      for (const prefix of prefixes) {
        act(() => {
          hook.result.current.setQuery(prefix)
          vi.advanceTimersByTime(KEYSTROKE_GAP_MS)
        })
      }

      // Mid-burst: every intermediate prefix was skipped entirely.
      expect(treeWalks).toBe(0)
      expect(textNodesVisited).toBe(0)
      expect(rangesAllocated).toBe(0)
      expect(hook.result.current.query).toBe('alpha')

      // Trailing edge: the last keystroke always lands, and within the deadline.
      act(() => {
        vi.advanceTimersByTime(RESULTS_DEADLINE_MS - KEYSTROKE_GAP_MS)
      })

      expect(treeWalks).toBe(1)
      expect(textNodesVisited).toBe(200)
      expect(rangesAllocated).toBe(400)
      expect(hook.result.current.matchCount).toBe(400)
      expect(hook.result.current.currentIndex).toBe(0)
      expect(describeRanges(highlights.get('find-matches'))).toHaveLength(400)
    })

    it('pins the exact match set produced by the trailing keystroke', () => {
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())

      act(() => {
        hook.result.current.setQuery('alph')
        vi.advanceTimersByTime(KEYSTROKE_GAP_MS)
        hook.result.current.setQuery('alpha')
        vi.advanceTimersByTime(KEYSTROKE_GAP_MS)
      })
      expect(treeWalks).toBe(0)
      expect(hook.result.current.matchCount).toBe(0)

      act(() => {
        vi.advanceTimersByTime(RESULTS_DEADLINE_MS - KEYSTROKE_GAP_MS)
      })

      expect(treeWalks).toBe(1)
      expect(hook.result.current.matchCount).toBe(2)
      expect(describeRanges(highlights.get('find-matches'))).toEqual([
        'Alpha beta alpha[0-5]',
        'Alpha beta alpha[11-16]'
      ])
      expect(describeRanges(highlights.get('find-current'))).toEqual(['Alpha beta alpha[0-5]'])
    })

    it('cancels the pending search when the bar is closed', () => {
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())

      act(() => {
        hook.result.current.setQuery('alpha')
        vi.advanceTimersByTime(KEYSTROKE_GAP_MS)
      })
      act(() => hook.result.current.close())
      act(() => {
        vi.advanceTimersByTime(5000)
      })

      expect(treeWalks).toBe(0)
      expect(hook.result.current.matchCount).toBe(0)
      expect(hook.result.current.query).toBe('')
      expect(highlights.has('find-matches')).toBe(false)

      // Reopening starts clean rather than resurrecting the cancelled search.
      act(() => hook.result.current.open())
      act(() => {
        vi.advanceTimersByTime(5000)
      })
      expect(treeWalks).toBe(0)
      expect(hook.result.current.matchCount).toBe(0)
    })

    it('flushes the pending search before next/prev so navigation uses the current query', () => {
      container.innerHTML = '<p>one two two three three three</p>'
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())

      typeQuery(hook, 'two')
      expect(hook.result.current.matchCount).toBe(2)
      expect(treeWalks).toBe(1)

      // Enter pressed inside the debounce window: the stale 'two' match set must
      // not be what gets navigated.
      act(() => {
        hook.result.current.setQuery('three')
        vi.advanceTimersByTime(KEYSTROKE_GAP_MS)
      })
      act(() => hook.result.current.next())

      expect(treeWalks).toBe(2)
      expect(hook.result.current.matchCount).toBe(3)
      expect(hook.result.current.currentIndex).toBe(1)
      expect(describeRanges(highlights.get('find-current'))).toEqual([
        'one two two three three three[18-23]'
      ])

      // The flush consumed the pending search; the timer must not fire again.
      act(() => {
        vi.advanceTimersByTime(5000)
      })
      expect(treeWalks).toBe(2)

      act(() => hook.result.current.prev())
      expect(hook.result.current.currentIndex).toBe(0)
      expect(describeRanges(highlights.get('find-current'))).toEqual([
        'one two two three three three[12-17]'
      ])

      // Same again but with Shift+Enter as the first navigation after a change:
      // prev() must flush too, or it walks backwards through the 'three' set.
      act(() => {
        hook.result.current.setQuery('two')
        vi.advanceTimersByTime(KEYSTROKE_GAP_MS)
      })
      act(() => hook.result.current.prev())

      expect(treeWalks).toBe(3)
      expect(hook.result.current.matchCount).toBe(2)
      expect(hook.result.current.currentIndex).toBe(1)
      expect(describeRanges(highlights.get('find-current'))).toEqual([
        'one two two three three three[8-11]'
      ])
    })

    it('re-runs the search when the note is edited or swapped under an open bar', async () => {
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())
      typeQuery(hook, 'alpha')
      expect(hook.result.current.matchCount).toBe(2)

      // Edit while the bar is open.
      await act(async () => {
        container.querySelector('p')?.append(document.createTextNode(' alpha'))
        await Promise.resolve()
        vi.advanceTimersByTime(300)
      })
      expect(hook.result.current.matchCount).toBe(3)
      expect(describeRanges(highlights.get('find-matches'))).toEqual([
        'Alpha beta alpha[0-5]',
        'Alpha beta alpha[11-16]',
        ' alpha[1-6]'
      ])

      // Note switched under the open bar: the container's content is replaced.
      await act(async () => {
        container.innerHTML = '<p>alpha</p>'
        await Promise.resolve()
        vi.advanceTimersByTime(300)
      })
      expect(hook.result.current.matchCount).toBe(1)
      expect(describeRanges(highlights.get('find-matches'))).toEqual(['alpha[0-5]'])
    })

    it('leaves the viewport alone when a DOM mutation re-runs the search', async () => {
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())
      typeQuery(hook, 'alpha')
      act(() => hook.result.current.next())
      expect(hook.result.current.currentIndex).toBe(1)
      const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView)
      scrollIntoView.mockClear()

      // Scrolling moves content under the pointer, and hover UI (a code block
      // toolbar) mounts inside the editor container.
      await act(async () => {
        container.append(document.createElement('div'))
        await Promise.resolve()
        vi.advanceTimersByTime(300)
      })
      expect(scrollIntoView).not.toHaveBeenCalled()
      expect(hook.result.current.currentIndex).toBe(1)
      expect(describeRanges(highlights.get('find-current'))).toEqual(['Alpha beta alpha[11-16]'])

      // An edit that removes the current match moves the current index, still in place.
      await act(async () => {
        container.innerHTML = '<p>alpha</p>'
        await Promise.resolve()
        vi.advanceTimersByTime(300)
      })
      expect(scrollIntoView).not.toHaveBeenCalled()
      expect(hook.result.current.currentIndex).toBe(0)
      expect(describeRanges(highlights.get('find-current'))).toEqual(['alpha[0-5]'])

      // Navigating is what scrolls.
      act(() => hook.result.current.next())
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
    })

    it('cancels the pending search on unmount', () => {
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())
      act(() => {
        hook.result.current.setQuery('alpha')
        vi.advanceTimersByTime(KEYSTROKE_GAP_MS)
      })

      hook.unmount()
      act(() => {
        vi.advanceTimersByTime(5000)
      })

      expect(treeWalks).toBe(0)
    })
  })

  describe('scroll motion', () => {
    function navigatedScroll(): ScrollIntoViewOptions | undefined {
      const hook = renderHook(() => useFindInPage(ref))
      act(() => hook.result.current.open())
      typeQuery(hook, 'alpha')
      const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView)
      return scrollIntoView.mock.lastCall?.[0] as ScrollIntoViewOptions | undefined
    }

    const setupMatchMedia = window.matchMedia
    afterEach(() => {
      delete document.documentElement.dataset.reduceMotion
      window.matchMedia = setupMatchMedia
    })

    it('scrolls smoothly by default', () => {
      expect(navigatedScroll()).toEqual({ behavior: 'smooth', block: 'center' })
    })

    it('jumps when the OS asks for reduced motion', () => {
      window.matchMedia = vi.fn((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)'
      })) as unknown as typeof window.matchMedia
      expect(navigatedScroll()).toEqual({ behavior: 'auto', block: 'center' })
    })

    it('jumps when the app setting turns reduced motion on', () => {
      document.documentElement.dataset.reduceMotion = 'on'
      expect(navigatedScroll()).toEqual({ behavior: 'auto', block: 'center' })
    })
  })
})

/**
 * WebKit before 17.2 (WKWebView on macOS 13, WebKitGTK before 2.42) has no
 * `CSS.highlights` and no `Highlight`. The detection is cached per module, so
 * every test loads a fresh copy of the hook.
 */
describe('useFindInPage without the CSS Custom Highlight API', () => {
  let useFallbackFind: typeof useFindInPage
  let container: HTMLDivElement
  let ref: { current: HTMLElement | null }
  let input: HTMLInputElement
  /** How far the editor has scrolled: every match box moves up by this much. */
  let scrolled = 0
  /** How far the editor has moved right (a pane split, a sidebar toggle). */
  let shifted = 0
  /** The pane is `display: none`: a range in it has no client rects. */
  let paneHidden = false
  /** The match wraps onto a second line. */
  let wrapped = false
  /** Callbacks of the ResizeObservers watching the container; `resize()` fires them. */
  let resizeCallbacks: ResizeObserverCallback[] = []
  const SetupResizeObserver = globalThis.ResizeObserver

  function resize(): void {
    act(() => {
      for (const callback of resizeCallbacks) callback([], {} as ResizeObserver)
    })
  }
  const nativeGetClientRects = Object.getOwnPropertyDescriptor(
    NativeRange.prototype,
    'getClientRects'
  )

  function overlayBoxes(): { top: string; left: string; width: string }[] {
    const layer = document.querySelector<HTMLElement>('[data-find-current-fallback]')
    return Array.from(layer?.children ?? [], (box) => {
      const { top, left, width } = (box as HTMLElement).style
      return { top, left, width }
    })
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    warn.mockClear()
    Reflect.deleteProperty(globalThis, 'CSS')
    Reflect.deleteProperty(globalThis, 'Highlight')
    vi.resetModules()
    ;({ useFindInPage: useFallbackFind } = await import('./use-find-in-page'))

    container = document.createElement('div')
    container.innerHTML = '<p>Alpha beta alpha</p><p>Beta</p>'
    input = document.createElement('input')
    document.body.append(input, container)
    ref = { current: container }
    scrolled = 0
    shifted = 0
    paneHidden = false
    wrapped = false
    resizeCallbacks = []
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        if (target === container) resizeCallbacks.push(this.callback)
      }
      unobserve = vi.fn()
      disconnect(): void {
        resizeCallbacks = []
      }
    }
    // jsdom lays nothing out: a match sits 10px per character from the left of a 16px row at y=10.
    Object.defineProperty(NativeRange.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range) {
        if (paneHidden) return []
        const line = {
          top: 10 - scrolled,
          bottom: 26 - scrolled,
          left: shifted + this.startOffset * 10,
          right: shifted + this.endOffset * 10
        }
        if (!wrapped) return [line]
        return [
          line,
          { top: line.bottom, bottom: line.bottom + 16, left: shifted, right: shifted + 20 }
        ]
      }
    })
    Element.prototype.scrollIntoView = vi.fn()
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      callback(0)
      return 0
    }
  })

  afterEach(() => {
    document.body.innerHTML = ''
    globalThis.ResizeObserver = SetupResizeObserver
    if (nativeGetClientRects) {
      Object.defineProperty(NativeRange.prototype, 'getClientRects', nativeGetClientRects)
    } else {
      Reflect.deleteProperty(NativeRange.prototype, 'getClientRects')
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('marks the current match with an overlay and leaves focus in the find bar', () => {
    const hook = renderHook(() => useFallbackFind(ref))
    hook.result.current.inputRef.current = input
    act(() => hook.result.current.open())
    expect(document.activeElement).toBe(input)

    act(() => {
      hook.result.current.setQuery('alpha')
      vi.advanceTimersByTime(RESULTS_DEADLINE_MS)
    })
    expect(hook.result.current.matchCount).toBe(2)
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '0px', width: '50px' }])
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
    const layer = document.querySelector<HTMLElement>('[data-find-current-fallback]')
    expect(layer?.getAttribute('aria-hidden')).toBe('true')
    expect(layer?.style.pointerEvents).toBe('none')

    act(() => hook.result.current.next())
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '110px', width: '50px' }])
    // The match is painted, not selected: typing still goes to the find bar.
    expect(document.activeElement).toBe(input)
    expect(container.contains(window.getSelection()?.anchorNode ?? null)).toBe(false)

    act(() => hook.result.current.close())
    expect(document.querySelector('[data-find-current-fallback]')).toBeNull()

    // One log for the renderer, however many find bars mount.
    renderHook(() => useFallbackFind(ref))
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('removes the overlay when the query stops matching or the bar unmounts', () => {
    const hook = renderHook(() => useFallbackFind(ref))
    act(() => hook.result.current.openAt('beta', 1))
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '0px', width: '40px' }])

    act(() => {
      hook.result.current.setQuery('missing')
      vi.advanceTimersByTime(RESULTS_DEADLINE_MS)
    })
    expect(document.querySelector('[data-find-current-fallback]')).toBeNull()

    act(() => {
      hook.result.current.setQuery('beta')
      vi.advanceTimersByTime(RESULTS_DEADLINE_MS)
    })
    expect(overlayBoxes()).toHaveLength(1)
    hook.unmount()
    expect(document.querySelector('[data-find-current-fallback]')).toBeNull()
  })

  it('follows the match as the editor scrolls and hides what the scroller clips', () => {
    container.style.overflowY = 'auto'
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      bottom: 100,
      right: 500
    } as DOMRect)
    const hook = renderHook(() => useFallbackFind(ref))
    act(() => hook.result.current.openAt('alpha', 0))
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '0px', width: '50px' }])

    scrolled = -40
    act(() => {
      container.dispatchEvent(new Event('scroll'))
    })
    expect(overlayBoxes()).toEqual([{ top: '50px', left: '0px', width: '50px' }])

    // Scrolled above the scroller's top edge: nothing is painted over the UI above it.
    scrolled = 30
    act(() => {
      container.dispatchEvent(new Event('scroll'))
    })
    expect(overlayBoxes()).toEqual([])

    // Closed: scrolling no longer repaints.
    act(() => hook.result.current.close())
    scrolled = 0
    act(() => {
      container.dispatchEvent(new Event('scroll'))
    })
    expect(document.querySelector('[data-find-current-fallback]')).toBeNull()
  })

  it('paints one box per line of a match that wraps', () => {
    wrapped = true
    const hook = renderHook(() => useFallbackFind(ref))
    act(() => hook.result.current.openAt('alpha', 0))
    expect(overlayBoxes()).toEqual([
      { top: '10px', left: '0px', width: '50px' },
      { top: '26px', left: '0px', width: '20px' }
    ])
  })

  it('follows the container when the layout changes without a scroll', () => {
    const hook = renderHook(() => useFallbackFind(ref))
    act(() => hook.result.current.openAt('alpha', 1))
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '110px', width: '50px' }])

    // Settings hides the panes: the container goes 0x0, nothing scrolls.
    paneHidden = true
    resize()
    expect(overlayBoxes()).toEqual([])

    // Back, and a sidebar opened meanwhile: the editor sits 200px further right.
    paneHidden = false
    shifted = 200
    resize()
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '310px', width: '50px' }])

    // Closed: the observer is gone.
    act(() => hook.result.current.close())
    expect(resizeCallbacks).toEqual([])
  })

  it('marks the match again when an <Activity> pane comes back with the bar open', () => {
    let mode: 'visible' | 'hidden' = 'visible'
    const Pane = ({ children }: { children: ReactNode }) => (
      <Activity mode={mode}>{children}</Activity>
    )
    const hook = renderHook(() => useFallbackFind(ref), { wrapper: Pane })
    act(() => hook.result.current.openAt('alpha', 1))
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '110px', width: '50px' }])
    vi.mocked(Element.prototype.scrollIntoView).mockClear()

    // A vault switch hides the pane: its effects clean up, its state stays.
    mode = 'hidden'
    hook.rerender()
    expect(document.querySelector('[data-find-current-fallback]')).toBeNull()

    mode = 'visible'
    hook.rerender()
    expect(hook.result.current.isOpen).toBe(true)
    expect(hook.result.current.currentIndex).toBe(1)
    expect(overlayBoxes()).toEqual([{ top: '10px', left: '110px', width: '50px' }])
    // Marked in place: coming back does not move the view.
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  })
})
