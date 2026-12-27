import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// oxlint-disable-next-line import/no-named-as-default -- graphology's typings declare Graph only as the default export
import Graph from 'graphology'

const mocks = vi.hoisted(() => ({
  sigma: {
    refresh: vi.fn(),
    getContainer: (): HTMLElement =>
      Object.defineProperty(document.createElement('div'), 'offsetWidth', { value: 800 })
  }
}))

vi.mock('@react-sigma/core', () => ({
  useSigma: () => mocks.sigma
}))

import {
  HoverFadeAnimator,
  INSTANT_HOVER_NODE_THRESHOLD,
  createDimmedColorCache,
  createGraphHoverState,
  lerpColor
} from './graph-hover'

describe('graph-hover color LUT', () => {
  it('matches lerpColor exactly across light and dark palettes and handles theme/fade changes', () => {
    const cache = createDimmedColorCache()
    const palette = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#999']
    const dimmedThemes = ['#e4e4de', '#262624']
    const fades = [0, 0.25, 0.5, 0.75, 1]

    for (const dimmed of dimmedThemes) {
      for (const fade of fades) {
        for (const color of palette) {
          const expected = fade <= 0 ? color : fade >= 1 ? dimmed : lerpColor(color, dimmed, fade)
          expect(cache.dim(color, dimmed, fade)).toBe(expected)
          // Second call hits LUT and returns identical string
          expect(cache.dim(color, dimmed, fade)).toBe(expected)
        }
      }
    }
  })
})

describe('HoverFadeAnimator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function makeGraph(nodeCount: number): Graph {
    const graph = new Graph({ multi: true, type: 'undirected' })
    for (let i = 0; i < nodeCount; i++) {
      graph.addNode(`n${i}`, { x: i, y: i })
    }
    if (nodeCount >= 3) {
      graph.addEdgeWithKey('e0', 'n0', 'n1')
      graph.addEdgeWithKey('e1', 'n0', 'n2')
    }
    return graph
  }

  it('precomputes neighbors and skips RAF animation on large graphs (> 3000 nodes)', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')
    const graph = makeGraph(INSTANT_HOVER_NODE_THRESHOLD + 5)
    const hoverRef = { current: createGraphHoverState() }

    const { rerender } = render(
      <HoverFadeAnimator graph={graph} hoveredNode="n0" hoverRef={hoverRef} />
    )

    expect(rafSpy).not.toHaveBeenCalled()
    expect(hoverRef.current.target).toBe('n0')
    expect(hoverRef.current.fade).toBe(1)
    expect(hoverRef.current.neighbors).toEqual(new Set(['n1', 'n2']))
    expect(mocks.sigma.refresh).toHaveBeenCalledTimes(1)

    mocks.sigma.refresh.mockClear()
    rerender(<HoverFadeAnimator graph={graph} hoveredNode={null} hoverRef={hoverRef} />)

    expect(rafSpy).not.toHaveBeenCalled()
    expect(hoverRef.current.target).toBeNull()
    expect(hoverRef.current.neighbors).toBeNull()
    expect(hoverRef.current.fade).toBe(0)
    expect(mocks.sigma.refresh).toHaveBeenCalledTimes(1)
  })

  it('skips RAF animation when reduceMotion is true even on small graphs', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame')
    const graph = makeGraph(10)
    const hoverRef = { current: createGraphHoverState() }

    const { rerender } = render(
      <HoverFadeAnimator graph={graph} hoveredNode="n0" hoverRef={hoverRef} reduceMotion />
    )

    expect(rafSpy).not.toHaveBeenCalled()
    expect(hoverRef.current.fade).toBe(1)
    expect(hoverRef.current.neighbors).toEqual(new Set(['n1', 'n2']))

    rerender(
      <HoverFadeAnimator graph={graph} hoveredNode={null} hoverRef={hoverRef} reduceMotion />
    )
    expect(rafSpy).not.toHaveBeenCalled()
    expect(hoverRef.current.fade).toBe(0)
    expect(hoverRef.current.target).toBeNull()
  })

  it('refreshes the precomputed neighbor set when revision bumps while hovered', () => {
    const graph = makeGraph(10)
    const hoverRef = { current: createGraphHoverState() }

    const { rerender } = render(
      <HoverFadeAnimator
        graph={graph}
        hoveredNode="n0"
        hoverRef={hoverRef}
        reduceMotion
        revision={0}
      />
    )
    expect(hoverRef.current.neighbors).toEqual(new Set(['n1', 'n2']))
    mocks.sigma.refresh.mockClear()

    graph.addEdgeWithKey('e-new', 'n0', 'n5')
    rerender(
      <HoverFadeAnimator
        graph={graph}
        hoveredNode="n0"
        hoverRef={hoverRef}
        reduceMotion
        revision={1}
      />
    )

    expect(hoverRef.current.neighbors).toEqual(new Set(['n1', 'n2', 'n5']))
    expect(mocks.sigma.refresh).toHaveBeenCalledTimes(1)
  })
})
