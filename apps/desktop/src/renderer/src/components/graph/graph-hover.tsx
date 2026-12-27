import { useEffect, useRef } from 'react'
import { useSigma } from '@react-sigma/core'
import type Graph from 'graphology'
import { refreshSigmaIfMeasurable } from '@/lib/sigma-refresh'

export const HOVER_FADE_IN_MS = 250
export const HOVER_FADE_OUT_MS = 180

/**
 * Graphs larger than this skip the 15-frame JS fade animation on hover and
 * apply highlight/dimming in a single instant frame, saving >1s of main-thread
 * work per hover cycle on 10k-20k+ node vaults.
 */
export const INSTANT_HOVER_NODE_THRESHOLD = 3000

function easeOutQuad(t: number): number {
  return 1 - (1 - t) * (1 - t)
}

function parseHexChannel(hex: string): [number, number, number] {
  const raw = hex.startsWith('#') ? hex.slice(1) : hex
  if (raw.length === 3) {
    const r = Number.parseInt(raw[0], 16) * 17
    const g = Number.parseInt(raw[1], 16) * 17
    const b = Number.parseInt(raw[2], 16) * 17
    return [Number.isNaN(r) ? 0 : r, Number.isNaN(g) ? 0 : g, Number.isNaN(b) ? 0 : b]
  }
  const r = Number.parseInt(raw.slice(0, 2), 16)
  const g = Number.parseInt(raw.slice(2, 4), 16)
  const b = Number.parseInt(raw.slice(4, 6), 16)
  return [Number.isNaN(r) ? 0 : r, Number.isNaN(g) ? 0 : g, Number.isNaN(b) ? 0 : b]
}

function lerpHexToRgb(from: string, toR: number, toG: number, toB: number, t: number): string {
  const [ar, ag, ab] = parseHexChannel(from)
  const r = Math.round(ar + (toR - ar) * t)
  const g = Math.round(ag + (toG - ag) * t)
  const b = Math.round(ab + (toB - ab) * t)
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

export function lerpColor(from: string, to: string, t: number): string {
  const [br, bg, bb] = parseHexChannel(to)
  return lerpHexToRgb(from, br, bg, bb, t)
}

export interface DimmedColorCache {
  dim: (fromColor: string, dimmedColor: string, fade: number) => string
}

/**
 * Per-frame LUT caching `lerpColor(fromColor, dimmedColor, fade)`.
 * A graph uses ~5-12 distinct palette colors, so caching per `(fade, dimmedColor)`
 * collapses 20,000 hex parses per hover frame down to ~6.
 */
export function createDimmedColorCache(): DimmedColorCache {
  let cachedFade = -1
  let cachedTo = ''
  let toR = 0
  let toG = 0
  let toB = 0
  const lut = new Map<string, string>()

  return {
    dim(fromColor: string, dimmedColor: string, fade: number): string {
      if (fade >= 1) return dimmedColor
      if (fade <= 0) return fromColor

      if (fade !== cachedFade || dimmedColor !== cachedTo) {
        cachedFade = fade
        cachedTo = dimmedColor
        ;[toR, toG, toB] = parseHexChannel(dimmedColor)
        lut.clear()
      }

      const cached = lut.get(fromColor)
      if (cached !== undefined) return cached

      const blended = lerpHexToRgb(fromColor, toR, toG, toB, fade)
      lut.set(fromColor, blended)
      return blended
    }
  }
}

export interface GraphHoverState {
  target: string | null
  /** Precomputed 1-hop neighbors of `target`, rebuilt once on hover enter or topology change. */
  neighbors: Set<string> | null
  fade: number
}

export function createGraphHoverState(): GraphHoverState {
  return { target: null, neighbors: null, fade: 0 }
}

function buildNeighborSet(graph: Graph, nodeId: string): Set<string> | null {
  return graph.hasNode(nodeId) ? new Set(graph.neighbors(nodeId)) : null
}

export function HoverFadeAnimator({
  graph,
  hoveredNode,
  hoverRef,
  reduceMotion = false,
  revision = 0
}: {
  graph: Graph
  hoveredNode: string | null
  hoverRef: React.RefObject<GraphHoverState>
  reduceMotion?: boolean
  revision?: number
}): null {
  const sigma = useSigma()
  const animRef = useRef<number | null>(null)

  // Keep the precomputed neighbor set fresh if a save adds/removes edges while hovered.
  useEffect(() => {
    const target = hoverRef.current.target
    if (!target) return
    hoverRef.current.neighbors = buildNeighborSet(graph, target)
    refreshSigmaIfMeasurable(sigma)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- revision marks an in-place topology patch on the same graph instance
  }, [graph, revision, hoverRef, sigma])

  useEffect(() => {
    const state = hoverRef.current
    if (hoveredNode) {
      state.target = hoveredNode
      state.neighbors = buildNeighborSet(graph, hoveredNode)
    }

    const goal = hoveredNode ? 1 : 0
    const startFade = state.fade
    const instant = reduceMotion || graph.order > INSTANT_HOVER_NODE_THRESHOLD

    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current)
      animRef.current = null
    }

    if (instant || startFade === goal) {
      state.fade = goal
      if (!hoveredNode) {
        state.target = null
        state.neighbors = null
      }
      refreshSigmaIfMeasurable(sigma)
      return undefined
    }

    const startTime = performance.now()
    const duration = hoveredNode ? HOVER_FADE_IN_MS : HOVER_FADE_OUT_MS

    const tick = (now: number): void => {
      const t = Math.min((now - startTime) / duration, 1)
      state.fade = startFade + (goal - startFade) * easeOutQuad(t)
      refreshSigmaIfMeasurable(sigma)

      if (t < 1) {
        animRef.current = requestAnimationFrame(tick)
      } else {
        animRef.current = null
        if (!hoveredNode) {
          state.target = null
          state.neighbors = null
          refreshSigmaIfMeasurable(sigma)
        }
      }
    }

    animRef.current = requestAnimationFrame(tick)

    return () => {
      if (animRef.current !== null) {
        cancelAnimationFrame(animRef.current)
        animRef.current = null
      }
    }
  }, [graph, hoveredNode, sigma, hoverRef, reduceMotion])

  return null
}
