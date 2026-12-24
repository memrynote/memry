import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  listeners: new Set<(event: { canvas: { id: string; updatedAt: number } }) => void>()
}))

vi.mock('@/services/canvas-service', () => ({
  canvasService: { get: (id: string) => mocks.get(id) },
  onCanvasUpdated: (listener: (event: { canvas: { id: string; updatedAt: number } }) => void) => {
    mocks.listeners.add(listener)
    return () => mocks.listeners.delete(listener)
  }
}))

import {
  getLiveCanvas,
  registerLiveCanvas,
  unregisterLiveCanvas,
  type LiveCanvasHandle
} from './canvas-live-registry'

const makeHandle = (): LiveCanvasHandle => ({
  getElements: () => [],
  updateScene: () => {},
  flush: async () => {},
  catchUp: vi.fn(async () => {})
})

const announce = (id: string, updatedAt: number): void => {
  for (const listener of mocks.listeners) listener({ canvas: { id, updatedAt } })
}

describe('renderer live canvas registry', () => {
  it('returns a registered handle and null after unregister', () => {
    const handle = makeHandle()
    registerLiveCanvas('c1', handle)
    expect(getLiveCanvas('c1')).toBe(handle)

    unregisterLiveCanvas('c1')
    expect(getLiveCanvas('c1')).toBeNull()
  })

  it('unregister by a stale owner does not clear a newer handle', () => {
    const first = makeHandle()
    const second = makeHandle()
    registerLiveCanvas('c2', first)
    registerLiveCanvas('c2', second)

    // StrictMode: the FIRST mount's cleanup runs after the second registered.
    unregisterLiveCanvas('c2', first)

    expect(getLiveCanvas('c2')).toBe(second)
    unregisterLiveCanvas('c2', second)
  })

  it('keeps every other mount live when one of several unmounts, in either order', () => {
    // Its tab, an editing board in a note, and a split pane: three mounts of one canvas.
    const tab = makeHandle()
    const board = makeHandle()
    const pane = makeHandle()
    registerLiveCanvas('c3', tab)
    registerLiveCanvas('c3', board)
    registerLiveCanvas('c3', pane)

    unregisterLiveCanvas('c3', board)
    expect(getLiveCanvas('c3')).toBe(pane)
    unregisterLiveCanvas('c3', pane)
    expect(getLiveCanvas('c3')).toBe(tab)
    unregisterLiveCanvas('c3', tab)
    expect(getLiveCanvas('c3')).toBeNull()
  })

  it('hands every editor of a saved canvas one read, and stops listening with none mounted', async () => {
    const stored = { id: 'c4', updatedAt: 7 }
    mocks.get.mockResolvedValue(stored)
    const tab = makeHandle()
    const pane = makeHandle()
    const other = makeHandle()
    // Each editor asks for the read; the window reads the canvas once.
    const reading = (handle: LiveCanvasHandle): void => {
      vi.mocked(handle.catchUp).mockImplementation(async (_at, read) => {
        expect(await read()).toBe(stored)
      })
    }
    reading(tab)
    reading(pane)
    registerLiveCanvas('c4', tab)
    registerLiveCanvas('c4', pane)
    registerLiveCanvas('c5', other)
    expect(mocks.listeners.size).toBe(1)

    announce('c4', 7)
    await vi.waitFor(() => expect(pane.catchUp).toHaveBeenCalledOnce())
    expect(tab.catchUp).toHaveBeenCalledWith(7, expect.any(Function))
    expect(other.catchUp).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(mocks.get).toHaveBeenCalledOnce())

    unregisterLiveCanvas('c4', tab)
    unregisterLiveCanvas('c4', pane)
    expect(mocks.listeners.size).toBe(1)
    unregisterLiveCanvas('c5', other)
    expect(mocks.listeners.size).toBe(0)
  })
})
