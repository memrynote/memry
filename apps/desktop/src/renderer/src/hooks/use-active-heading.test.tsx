import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useActiveHeading, type HeadingItem } from './use-active-heading'

let rafCallbacks: FrameRequestCallback[] = []

function flushRaf(): void {
  const callbacks = [...rafCallbacks]
  rafCallbacks = []
  callbacks.forEach((callback) => callback(0))
}

/** A scroll container that is nowhere near its bottom. */
function makePane(): HTMLDivElement {
  const pane = document.createElement('div')
  Object.defineProperties(pane, {
    scrollHeight: { value: 5000, configurable: true },
    clientHeight: { value: 800, configurable: true },
    scrollTop: { value: 0, configurable: true, writable: true }
  })
  document.body.append(pane)
  return pane
}

function addHeading(pane: HTMLElement, id: string, top: number): HTMLElement {
  const element = document.createElement('h2')
  element.dataset.id = id
  element.getBoundingClientRect = () => ({ top, bottom: top + 30 }) as DOMRect
  pane.append(element)
  return element
}

function headingItems(ids: string[]): HeadingItem[] {
  return ids.map((id, index) => ({ id, level: 2, text: id, position: index }))
}

describe('useActiveHeading', () => {
  beforeEach(() => {
    rafCallbacks = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      rafCallbacks.push(callback)
      return rafCallbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('resolves headings inside its own pane when the same note is open in split view', () => {
    const paneA = makePane()
    const paneB = makePane()
    // Both panes render the same note, so the block ids are identical and a
    // document-wide lookup hands pane B the element that belongs to pane A.
    addHeading(paneA, 'block-1', 900)
    addHeading(paneA, 'block-2', 960)
    addHeading(paneB, 'block-1', 10)
    addHeading(paneB, 'block-2', 60)
    const scrollContainerRef = { current: paneB }

    const { result } = renderHook(() =>
      useActiveHeading({
        headings: headingItems(['block-1', 'block-2']),
        offset: 120,
        throttleMs: 0,
        scrollContainerRef
      })
    )

    act(flushRaf)

    expect(result.current.activeHeadingId).toBe('block-2')
  })

  it('stops querying the DOM for heading elements once they are resolved', () => {
    const pane = makePane()
    const ids = Array.from({ length: 60 }, (_, index) => `block-${index}`)
    // Every heading sits above the offset line, so the scan walks all 60.
    ids.forEach((id, index) => addHeading(pane, id, index * 10 - 500))
    const scrollContainerRef = { current: pane }

    const documentQuery = vi.spyOn(document, 'querySelector')
    const paneQuery = vi.spyOn(pane, 'querySelector')

    const { result } = renderHook(() =>
      useActiveHeading({
        headings: headingItems(ids),
        offset: 120,
        throttleMs: 0,
        scrollContainerRef
      })
    )

    act(flushRaf)
    expect(result.current.activeHeadingId).toBe('block-59')

    const lookupsToResolve = paneQuery.mock.calls.length
    documentQuery.mockClear()
    paneQuery.mockClear()

    for (let tick = 0; tick < 20; tick++) {
      act(() => {
        pane.dispatchEvent(new Event('scroll'))
      })
    }

    expect(result.current.activeHeadingId).toBe('block-59')
    // Binary search probes O(log H) headings rather than scanning all 60.
    expect(lookupsToResolve).toBeGreaterThan(0)
    expect(lookupsToResolve).toBeLessThanOrEqual(8)
    expect(documentQuery).not.toHaveBeenCalled()
    expect(paneQuery).not.toHaveBeenCalled()
  })

  it('re-resolves a heading whose element the editor replaced', () => {
    const pane = makePane()
    addHeading(pane, 'block-1', -200)
    const stale = addHeading(pane, 'block-2', -100)
    addHeading(pane, 'block-3', 400)
    const scrollContainerRef = { current: pane }
    const headings = headingItems(['block-1', 'block-2', 'block-3'])

    const { result } = renderHook(() =>
      useActiveHeading({ headings, offset: 120, throttleMs: 0, scrollContainerRef })
    )

    act(flushRaf)
    expect(result.current.activeHeadingId).toBe('block-2')

    // A sync update rewrites the body: the old node is detached and a fresh
    // node carrying the same block id lands further down the document.
    stale.remove()
    addHeading(pane, 'block-2', 500)

    act(() => {
      pane.dispatchEvent(new Event('scroll'))
    })

    expect(result.current.activeHeadingId).toBe('block-1')
  })

  it('keeps its scroll subscription when the editor re-emits an identical headings array', () => {
    const pane = makePane()
    addHeading(pane, 'block-1', -100)
    addHeading(pane, 'block-2', 400)
    const scrollContainerRef = { current: pane }

    const addListener = vi.spyOn(pane, 'addEventListener')
    const removeListener = vi.spyOn(pane, 'removeEventListener')

    const { result, rerender } = renderHook(
      (headings: HeadingItem[]) =>
        useActiveHeading({ headings, offset: 120, throttleMs: 0, scrollContainerRef }),
      { initialProps: headingItems(['block-1', 'block-2']) }
    )

    act(flushRaf)
    const subscriptions = addListener.mock.calls.length

    // The editor re-extracts headings 200 ms after every keystroke and hands
    // back a brand-new array even when nothing about the outline changed.
    for (let sync = 0; sync < 5; sync++) {
      rerender(headingItems(['block-1', 'block-2']))
    }

    expect(addListener.mock.calls.length).toBe(subscriptions)
    expect(removeListener).not.toHaveBeenCalled()
    expect(result.current.activeHeadingId).toBe('block-1')
  })

  it('re-runs when a heading is added while the note is scrolled', () => {
    const pane = makePane()
    addHeading(pane, 'block-1', -300)
    addHeading(pane, 'block-2', 400)
    const scrollContainerRef = { current: pane }

    const { result, rerender } = renderHook(
      (headings: HeadingItem[]) =>
        useActiveHeading({ headings, offset: 120, throttleMs: 0, scrollContainerRef }),
      { initialProps: headingItems(['block-1', 'block-2']) }
    )

    act(flushRaf)
    expect(result.current.activeHeadingId).toBe('block-1')

    const inserted = document.createElement('h2')
    inserted.dataset.id = 'block-1a'
    inserted.getBoundingClientRect = () => ({ top: -50, bottom: -20 }) as DOMRect
    pane.insertBefore(inserted, pane.children[1])

    rerender(headingItems(['block-1', 'block-1a', 'block-2']))
    act(flushRaf)

    expect(result.current.activeHeadingId).toBe('block-1a')
  })

  it('matches linear scan parity across 0, 1, 5, 50, and 500 headings with O(log H) layout reads', () => {
    const offset = 120
    const referenceLinear = (tops: number[], atBottom: boolean): string | null => {
      if (tops.length === 0) return null
      if (atBottom) {
        for (let i = tops.length - 1; i >= 0; i--) {
          if (tops[i] < window.innerHeight && tops[i] + 30 > 0) return `h-${i}`
        }
      }
      let active: string | null = null
      for (let i = 0; i < tops.length; i++) {
        if (tops[i] <= offset) active = `h-${i}`
        else break
      }
      if (!active && tops[0] < window.innerHeight && tops[0] + 30 > 0) active = 'h-0'
      return active
    }

    // Empty headings -> null
    const emptyRef = { current: makePane() }
    const emptyHook = renderHook(() =>
      useActiveHeading({ headings: [], offset, throttleMs: 0, scrollContainerRef: emptyRef })
    )
    act(flushRaf)
    expect(emptyHook.result.current.activeHeadingId).toBeNull()
    emptyHook.unmount()

    for (const count of [1, 5, 50, 500]) {
      const pane = makePane()
      const ids = Array.from({ length: count }, (_, i) => `h-${i}`)
      const headings = headingItems(ids)
      let currentTops = ids.map((_, i) => i * 100)
      let rectReads = 0

      ids.forEach((id, i) => {
        const el = document.createElement('h2')
        el.dataset.id = id
        el.getBoundingClientRect = () => {
          rectReads++
          return {
            top: currentTops[i],
            bottom: currentTops[i] + 30,
            height: 30,
            width: 400
          } as DOMRect
        }
        pane.append(el)
      })

      const scrollContainerRef = { current: pane }
      const { result, unmount } = renderHook(() =>
        useActiveHeading({ headings, offset, throttleMs: 0, scrollContainerRef })
      )

      const probes = [
        // All below viewport
        { shift: -2000, atBottom: false },
        // Top of doc, first heading visible below threshold
        { shift: -200, atBottom: false },
        // Exact threshold boundary on heading 0
        { shift: -offset, atBottom: false },
        // Exact threshold boundary on middle heading
        { shift: Math.floor(count / 2) * 100 - offset, atBottom: false },
        // Near bottom (~88%)
        { shift: Math.floor(count * 0.88) * 100 - 100, atBottom: false },
        // All headings above threshold
        { shift: count * 100 + 200, atBottom: false },
        // Scrolled to bottom
        { shift: Math.max(0, (count - 1) * 100 - 300), atBottom: true }
      ]

      for (const { shift, atBottom } of probes) {
        currentTops = ids.map((_, i) => i * 100 - shift)
        pane.scrollTop = atBottom ? 4200 : 0
        rectReads = 0
        act(() => {
          pane.dispatchEvent(new Event('scroll'))
        })
        expect(result.current.activeHeadingId).toBe(referenceLinear(currentTops, atBottom))
        const maxAllowedReads = atBottom ? count : Math.ceil(Math.log2(count + 1)) + 3
        expect(rectReads).toBeLessThanOrEqual(maxAllowedReads)
      }

      unmount()
      pane.remove()
    }
  })

  it('breaks ties at exact offset threshold by selecting the last matching heading', () => {
    const pane = makePane()
    addHeading(pane, 'h-0', 50)
    addHeading(pane, 'h-1', 120)
    addHeading(pane, 'h-2', 120)
    addHeading(pane, 'h-3', 121)
    const scrollContainerRef = { current: pane }

    const { result } = renderHook(() =>
      useActiveHeading({
        headings: headingItems(['h-0', 'h-1', 'h-2', 'h-3']),
        offset: 120,
        throttleMs: 0,
        scrollContainerRef
      })
    )

    act(flushRaf)
    expect(result.current.activeHeadingId).toBe('h-2')
  })

  it('skips hidden zero-rect headings without corrupting binary search or active selection', () => {
    const pane = makePane()
    const zeroRect = () => ({ top: 0, bottom: 0, width: 0, height: 0 }) as DOMRect

    const h0 = document.createElement('h2')
    h0.dataset.id = 'h-0'
    h0.getBoundingClientRect = zeroRect
    pane.append(h0)

    addHeading(pane, 'h-1', -200)

    const h2 = document.createElement('h2')
    h2.dataset.id = 'h-2'
    h2.getBoundingClientRect = zeroRect
    pane.append(h2)

    const h3 = document.createElement('h2')
    h3.dataset.id = 'h-3'
    h3.getBoundingClientRect = zeroRect
    pane.append(h3)

    addHeading(pane, 'h-4', 300)

    const h5 = document.createElement('h2')
    h5.dataset.id = 'h-5'
    h5.getBoundingClientRect = zeroRect
    pane.append(h5)

    const scrollContainerRef = { current: pane }
    const { result, unmount } = renderHook(() =>
      useActiveHeading({
        headings: headingItems(['h-0', 'h-1', 'h-2', 'h-3', 'h-4', 'h-5']),
        offset: 120,
        throttleMs: 0,
        scrollContainerRef
      })
    )

    act(flushRaf)
    expect(result.current.activeHeadingId).toBe('h-1')
    unmount()

    // All headings hidden -> null without hanging
    const hiddenPane = makePane()
    for (const id of ['z-0', 'z-1', 'z-2']) {
      const el = document.createElement('h2')
      el.dataset.id = id
      el.getBoundingClientRect = zeroRect
      hiddenPane.append(el)
    }
    const hiddenRef = { current: hiddenPane }
    const hiddenHook = renderHook(() =>
      useActiveHeading({
        headings: headingItems(['z-0', 'z-1', 'z-2']),
        offset: 120,
        throttleMs: 0,
        scrollContainerRef: hiddenRef
      })
    )
    act(flushRaf)
    expect(hiddenHook.result.current.activeHeadingId).toBeNull()
  })

  it('falls back cleanly for non-monotonic headings inside a multi-column columnList', () => {
    const pane = makePane()
    addHeading(pane, 'before', -300)

    const columnList = document.createElement('div')
    columnList.className = 'bn-block-column-list'
    columnList.dataset.nodeType = 'columnList'
    const col1 = document.createElement('div')
    col1.className = 'bn-block-column'
    const col2 = document.createElement('div')
    col2.className = 'bn-block-column'
    columnList.append(col1, col2)
    pane.append(columnList)

    // Column 1 heading sits below the threshold (220), while Column 2 starts above it (80).
    addHeading(col1, 'col1-h', 220)
    addHeading(col2, 'col2-h', 80)
    addHeading(pane, 'after', 500)

    const scrollContainerRef = { current: pane }
    const { result } = renderHook(() =>
      useActiveHeading({
        headings: headingItems(['before', 'col1-h', 'col2-h', 'after']),
        offset: 120,
        throttleMs: 0,
        scrollContainerRef
      })
    )

    act(flushRaf)
    expect(result.current.activeHeadingId).toBe('col2-h')
  })

  it('tracks live columnList membership when a nested heading grandparent is wrapped or unwrapped', () => {
    const pane = makePane()
    addHeading(pane, 'before', -300)

    // Headings nested inside a block group so their direct parentElement stays constant
    // when an ancestor wraps or unwraps them inside a columnList.
    const group1 = document.createElement('div')
    group1.className = 'bn-block-group'
    const h1 = addHeading(group1, 'nested-1', -100)

    const group2 = document.createElement('div')
    group2.className = 'bn-block-group'
    const h2 = addHeading(group2, 'nested-2', 250)

    pane.append(group1, group2)
    addHeading(pane, 'after', 500)

    const scrollContainerRef = { current: pane }
    const headings = headingItems(['before', 'nested-1', 'nested-2', 'after'])
    const { result } = renderHook(() =>
      useActiveHeading({ headings, offset: 120, throttleMs: 0, scrollContainerRef })
    )

    // Initial monotonic layout resolves and caches nested-1 and nested-2 outside any columnList.
    act(flushRaf)
    expect(result.current.activeHeadingId).toBe('nested-1')

    // Wrap the grandparents into a columnList without changing headings, isConnected, or parentElement.
    const columnList = document.createElement('div')
    columnList.className = 'bn-block-column-list'
    const col1 = document.createElement('div')
    const col2 = document.createElement('div')
    col1.append(group1)
    col2.append(group2)
    columnList.append(col1, col2)
    pane.insertBefore(columnList, pane.lastChild)

    // Side-by-side non-monotonic rects: col1 heading is below offset (220), col2 heading is above offset (80).
    h1.getBoundingClientRect = () => ({ top: 220, bottom: 250, height: 30, width: 200 }) as DOMRect
    h2.getBoundingClientRect = () => ({ top: 80, bottom: 110, height: 30, width: 200 }) as DOMRect

    act(() => {
      pane.dispatchEvent(new Event('scroll'))
    })
    expect(result.current.activeHeadingId).toBe('nested-2')

    // Unwrap grandparents back into normal block flow and confirm binary search resumes cleanly.
    pane.insertBefore(group1, columnList)
    pane.insertBefore(group2, columnList)
    columnList.remove()
    h1.getBoundingClientRect = () => ({ top: 60, bottom: 90, height: 30, width: 400 }) as DOMRect
    h2.getBoundingClientRect = () => ({ top: 300, bottom: 330, height: 30, width: 400 }) as DOMRect

    act(() => {
      pane.dispatchEvent(new Event('scroll'))
    })
    expect(result.current.activeHeadingId).toBe('nested-1')
  })
})
