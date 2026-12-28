import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'

import { MIND_MAP_HREF_KEY } from '@/components/note/mind-map/mind-map-hover'
import { CanvasNodeLinkLayer } from './canvas-node-link-overlay'

const viewportSpy = vi.hoisted(() =>
  vi.fn(({ clientX, clientY }: { clientX: number; clientY: number }) => ({
    x: clientX,
    y: clientY
  }))
)

vi.mock('@excalidraw/excalidraw', () => ({
  viewportCoordsToSceneCoords: (
    pointer: { clientX: number; clientY: number },
    appState: { scrollX: number; scrollY: number; zoom: { value: number } }
  ) => {
    viewportSpy(pointer)
    const zoom = appState.zoom.value || 1
    return {
      x: pointer.clientX / zoom - appState.scrollX,
      y: pointer.clientY / zoom - appState.scrollY
    }
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key
  })
}))

interface TestElement {
  id: string
  x: number
  y: number
  width: number
  height: number
  isDeleted?: boolean
  link?: string | null
  customData?: Record<string, unknown> | null
}

function mindBox(id: string, x: number, y: number, href: string): TestElement {
  return {
    id,
    x,
    y,
    width: 120,
    height: 40,
    customData: { [MIND_MAP_HREF_KEY]: href }
  }
}

function makeFakeApi(initial: TestElement[]) {
  const listeners = new Set<() => void>()
  let elements: readonly TestElement[] = initial
  const appState = {
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 },
    activeTool: { type: 'selection' },
    selectedElementsAreBeingDragged: false,
    resizingElement: null as unknown
  }
  const getAppState = vi.fn(() => appState)
  const api = {
    getSceneElements: () => elements,
    getAppState,
    onChange: (cb: () => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  } as unknown as ExcalidrawImperativeAPI

  return {
    api,
    appState,
    getAppState,
    setElements(next: TestElement[]) {
      elements = next
    },
    fireChange() {
      for (const listener of listeners) listener()
    }
  }
}

function Harness({
  api,
  onOpen = vi.fn()
}: {
  api: ExcalidrawImperativeAPI
  onOpen?: (href: string) => void
}) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={wrapperRef} data-testid="wrapper">
      <CanvasNodeLinkLayer excalidrawAPI={api} wrapperRef={wrapperRef} onOpen={onOpen} />
    </div>
  )
}

describe('CanvasNodeLinkLayer', () => {
  let frames: Map<number, FrameRequestCallback>
  let nextFrameId: number
  let cancelledIds: number[]

  function flushFrames(): void {
    const pending = [...frames.values()]
    frames = new Map()
    for (const cb of pending) cb(0)
  }

  beforeEach(() => {
    viewportSpy.mockClear()
    frames = new Map()
    nextFrameId = 1
    cancelledIds = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId
      nextFrameId += 1
      frames.set(id, cb)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      cancelledIds.push(id)
      frames.delete(id)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the hover card immediately on pointermove and opens the href on click', () => {
    const href = 'memry://note/n1?label=Roadmap+%E2%86%92+Risks#Risks'
    const { api } = makeFakeApi([mindBox('b1', 100, 100, href)])
    const onOpen = vi.fn()
    render(<Harness api={api} onOpen={onOpen} />)

    fireEvent.pointerMove(screen.getByTestId('wrapper'), { clientX: 150, clientY: 120 })
    const card = screen.getByTestId('canvas-node-link-card')
    expect(card).toHaveTextContent('Roadmap → Risks')
    expect(card).toHaveStyle({ left: '160px', top: '140px' })

    fireEvent.click(card)
    expect(onOpen).toHaveBeenCalledWith(href)
  })

  it('short-circuits pointermove in O(1) when the scene has no mind-map boxes', () => {
    const plain = Array.from({ length: 200 }, (_, i) => ({
      id: `r-${i}`,
      x: i * 10,
      y: 0,
      width: 50,
      height: 50
    }))
    const { api, getAppState, fireChange } = makeFakeApi(plain)
    render(<Harness api={api} />)

    const wrapper = screen.getByTestId('wrapper')
    for (let i = 0; i < 60; i += 1) {
      fireEvent.pointerMove(wrapper, { clientX: i * 5, clientY: 20 })
    }
    fireChange()

    expect(getAppState).not.toHaveBeenCalled()
    expect(viewportSpy).not.toHaveBeenCalled()
    expect(frames.size).toBe(0)
    expect(screen.queryByTestId('canvas-node-link-card')).toBeNull()
  })

  it('invalidates the cached mind-map box slice when the elements array reference changes', () => {
    const { api, setElements } = makeFakeApi([{ id: 'plain', x: 0, y: 0, width: 50, height: 50 }])
    render(<Harness api={api} />)

    const wrapper = screen.getByTestId('wrapper')
    fireEvent.pointerMove(wrapper, { clientX: 150, clientY: 120 })
    expect(screen.queryByTestId('canvas-node-link-card')).toBeNull()

    setElements([mindBox('b1', 100, 100, 'memry://note/n2?label=Added')])
    fireEvent.pointerMove(wrapper, { clientX: 150, clientY: 120 })
    expect(screen.getByTestId('canvas-node-link-card')).toHaveTextContent('Added')
  })

  it('reflects in-place drag, delete, and link mutations without replacing the elements array', () => {
    const box = mindBox('b1', 100, 100, 'memry://note/n1?label=Node')
    const { api } = makeFakeApi([box])
    render(<Harness api={api} />)
    const wrapper = screen.getByTestId('wrapper')

    fireEvent.pointerMove(wrapper, { clientX: 150, clientY: 120 })
    expect(screen.getByTestId('canvas-node-link-card')).toBeInTheDocument()
    act(flushFrames)

    // In-place move (Excalidraw drag)
    box.x = 400
    fireEvent.pointerMove(wrapper, { clientX: 450, clientY: 120 })
    expect(screen.getByTestId('canvas-node-link-card')).toHaveStyle({ left: '460px', top: '140px' })
    act(flushFrames)

    // Attaching a native Excalidraw link yields to Excalidraw's glyph
    box.link = 'https://example.com'
    fireEvent.pointerMove(wrapper, { clientX: 450, clientY: 120 })
    expect(screen.queryByTestId('canvas-node-link-card')).toBeNull()
    act(flushFrames)

    // Removing the native link restores hover, then in-place delete hides it
    box.link = null
    fireEvent.pointerMove(wrapper, { clientX: 450, clientY: 120 })
    expect(screen.getByTestId('canvas-node-link-card')).toBeInTheDocument()
    act(flushFrames)

    box.isDeleted = true
    fireEvent.pointerMove(wrapper, { clientX: 450, clientY: 120 })
    expect(screen.queryByTestId('canvas-node-link-card')).toBeNull()
  })

  it('coalesces a burst of pointermove events onto one trailing rAF at the latest position', () => {
    const { api } = makeFakeApi([
      mindBox('b1', 100, 100, 'memry://note/n1?label=First'),
      mindBox('b2', 300, 100, 'memry://note/n2?label=Second')
    ])
    render(<Harness api={api} />)
    const wrapper = screen.getByTestId('wrapper')

    // First move hits b1 on the leading edge and opens the frame window.
    fireEvent.pointerMove(wrapper, { clientX: 150, clientY: 120 })
    expect(screen.getByTestId('canvas-node-link-card')).toHaveTextContent('First')
    expect(viewportSpy).toHaveBeenCalledTimes(1)

    // 10 rapid moves within the same frame coalesce without extra hit tests.
    for (let i = 0; i < 9; i += 1) {
      fireEvent.pointerMove(wrapper, { clientX: 160 + i * 10, clientY: 120 })
    }
    fireEvent.pointerMove(wrapper, { clientX: 350, clientY: 120 })
    expect(viewportSpy).toHaveBeenCalledTimes(1)
    expect(frames.size).toBe(1)

    // One trailing rAF resolves the latest pointer position (b2).
    act(flushFrames)
    expect(viewportSpy).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('canvas-node-link-card')).toHaveTextContent('Second')
  })

  it('cancels pending rAF and clears hover on pointerleave and unmount', () => {
    const { api } = makeFakeApi([mindBox('b1', 100, 100, 'memry://note/n1?label=First')])
    const { unmount } = render(<Harness api={api} />)
    const wrapper = screen.getByTestId('wrapper')

    fireEvent.pointerMove(wrapper, { clientX: 150, clientY: 120 })
    expect(frames.size).toBe(1)
    expect(screen.getByTestId('canvas-node-link-card')).toBeInTheDocument()

    fireEvent.pointerLeave(wrapper)
    expect(cancelledIds).toEqual([1])
    expect(frames.size).toBe(0)
    expect(screen.queryByTestId('canvas-node-link-card')).toBeNull()

    // Schedule another rAF and unmount before it fires.
    fireEvent.pointerMove(wrapper, { clientX: 150, clientY: 120 })
    expect(frames.size).toBe(1)
    const callsBeforeUnmount = viewportSpy.mock.calls.length

    unmount()
    expect(cancelledIds).toContain(2)
    expect(frames.size).toBe(0)
    act(flushFrames)
    expect(viewportSpy).toHaveBeenCalledTimes(callsBeforeUnmount)
  })
})
