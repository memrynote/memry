import { useEffect, useRef } from 'react'
import { useSigma } from '@react-sigma/core'
import type Graph from 'graphology'
import type { GraphSettings } from '@memry/contracts/graph-api'
import {
  GraphPhysics,
  SETTLE_TICK_LIMIT,
  type GraphPhysicsOptions,
  type NodePosition
} from '@/lib/graph-physics'
import type { PhysicsSettleResponse } from '@/lib/graph-physics-kernel'
import { refreshSigmaIfMeasurable } from '@/lib/sigma-refresh'

/**
 * Node count at or above which `SettledPhysics` offloads the 400-tick settle
 * pass to a dedicated Web Worker so the main thread stays responsive (0 ms UI
 * block). Below this threshold, synchronous SoA settling finishes in < 3 ms —
 * faster than Worker startup latency — and stays synchronous in jsdom tests.
 */
export const WORKER_SETTLE_NODE_THRESHOLD = 250

/**
 * A physics frame only moves nodes, so this repaints the motion without asking
 * sigma to re-derive what everything looks like.
 *
 * An empty partial graph skips the node and edge reducers — the O(N+E) pass that
 * spreads every attribute map into a fresh object and walks `areNeighbors` /
 * `extremities` — while still running indexation, which re-reads x/y off the
 * graph for every node and re-feeds both the node and the edge programs. Nothing
 * a reducer produces (colour, label, size, visibility, highlight, zIndex) is
 * derived from position, and sigma re-runs them itself on every input that is:
 * `setSetting` with a new reducer identity (filters, focus set, search, theme
 * colours), the hover fade's own full refresh, and graphology's
 * added/dropped/attributes-updated events.
 */
const REPAINT_MOVEMENT_ONLY = { partialGraph: {} }

export interface PhysicsHandle {
  grab: (nodeId: string) => void
  drag: (nodeId: string, x: number, y: number) => void
  release: (nodeId: string) => void
  /** End a drag with the node held where it was dropped. */
  pin: (nodeId: string) => void
  unpin: (nodeId: string) => void
  isPinned: (nodeId: string) => boolean
}

/** Receives every position once the layout comes to rest or a pin changes. */
export type LayoutChangeHandler = (positions: Record<string, NodePosition>) => void

/** Latest callback without restarting the simulation when its identity changes. */
function useLatest<T>(value: T): React.RefObject<T> {
  const ref = useRef(value)
  useEffect(() => {
    ref.current = value
  })
  return ref
}

/**
 * Live force simulation: one tick per animation frame, parked once the graph
 * comes to rest and woken again whenever a node is grabbed.
 */
export function LivePhysics({
  graph,
  handleRef,
  revision = 0,
  options,
  onLayoutChange
}: {
  graph: Graph
  handleRef: React.RefObject<PhysicsHandle | null>
  /** Bumped whenever the graph was patched in place; never remounts the simulation. */
  revision?: number
  options?: GraphPhysicsOptions
  onLayoutChange?: LayoutChangeHandler
}): null {
  const sigma = useSigma()
  const physicsRef = useRef<GraphPhysics | null>(null)
  const wakeRef = useRef<() => void>(() => {})
  const onLayoutChangeRef = useLatest(onLayoutChange)

  useEffect(() => {
    const physics = new GraphPhysics(graph, options)
    physicsRef.current = physics
    let frame: number | null = null

    const step = (): void => {
      physics.tick()
      // SigmaContainer recreates Sigma when `graph` changes and React may hand us
      // the old, killed instance; refreshing that one throws. Same guard as
      // SigmaSettingsSync.
      if (sigma.getGraph() === graph) refreshSigmaIfMeasurable(sigma, REPAINT_MOVEMENT_ONLY)
      if (physics.isSettled) {
        frame = null
        onLayoutChangeRef.current?.(physics.snapshot())
      } else {
        frame = requestAnimationFrame(step)
      }
    }

    const wake = (): void => {
      if (frame === null) frame = requestAnimationFrame(step)
    }
    wakeRef.current = wake

    handleRef.current = {
      grab: (nodeId) => {
        physics.grab(nodeId)
        wake()
      },
      drag: (nodeId, x, y) => {
        physics.dragTo(nodeId, x, y)
        wake()
      },
      release: (nodeId) => {
        physics.release(nodeId)
        wake()
      },
      // Pin changes are saved right away, not at rest: the graph may be closed
      // before the simulation settles.
      pin: (nodeId) => {
        physics.pin(nodeId)
        onLayoutChangeRef.current?.(physics.snapshot())
        wake()
      },
      unpin: (nodeId) => {
        physics.unpin(nodeId)
        onLayoutChangeRef.current?.(physics.snapshot())
        wake()
      },
      isPinned: (nodeId) => physics.isPinned(nodeId)
    }

    frame = requestAnimationFrame(step)

    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      handleRef.current = null
      wakeRef.current = () => {}
      physicsRef.current = null
      physics.destroy()
    }
    // `options` is a static per-call-site literal; re-running on identity would
    // restart the simulation every render.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [graph, sigma, handleRef])

  // A save patched the graph while it stayed mounted. Fold the new nodes and
  // edges into the running simulation and give it just enough energy to absorb
  // them, instead of throwing the layout away and starting over at alpha 1.
  useEffect(() => {
    const physics = physicsRef.current
    if (!physics?.sync()) return
    physics.reheat()
    wakeRef.current()
  }, [revision])

  return null
}

function createSettleWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  try {
    return new Worker(new URL('../../lib/graph-physics.worker.ts', import.meta.url), {
      type: 'module'
    })
  } catch {
    return null
  }
}

/**
 * Same forces, run to rest in one pass — the static arrangement when live
 * motion is off (or reduced motion is enabled). Large graphs settle inside a
 * dedicated Web Worker so the renderer main thread never freezes.
 */
export function SettledPhysics({
  graph,
  handleRef,
  revision = 0,
  options,
  onLayoutChange
}: {
  graph: Graph
  /** Dragging is a live-motion feature; here the handle only reads and clears pins. */
  handleRef?: React.RefObject<PhysicsHandle | null>
  /** Bumped whenever the graph was patched in place; never remounts the simulation. */
  revision?: number
  options?: GraphPhysicsOptions
  onLayoutChange?: LayoutChangeHandler
}): null {
  const sigma = useSigma()
  const physicsRef = useRef<GraphPhysics | null>(null)
  const runSettleRef = useRef<() => void>(() => {})
  const onLayoutChangeRef = useLatest(onLayoutChange)

  useEffect(() => {
    const physics = new GraphPhysics(graph, options)
    physicsRef.current = physics
    let disposed = false
    let activeRequestId = 0
    let activeWorker: Worker | null = null
    let detachWorkerListeners: (() => void) | null = null

    const terminateWorker = (): void => {
      detachWorkerListeners?.()
      detachWorkerListeners = null
      if (!activeWorker) return
      activeWorker.terminate()
      activeWorker = null
    }

    const paintAndNotify = (): void => {
      if (disposed) return
      if (sigma.getGraph() === graph) refreshSigmaIfMeasurable(sigma)
      onLayoutChangeRef.current?.(physics.snapshot())
    }

    const settleSynchronously = (): void => {
      physics.settle(SETTLE_TICK_LIMIT)
      paintAndNotify()
    }

    const settleAndPaint = (): void => {
      if (disposed) return
      const requestId = ++activeRequestId
      terminateWorker()

      if (physics.nodeCount < WORKER_SETTLE_NODE_THRESHOLD || typeof Worker === 'undefined') {
        settleSynchronously()
        return
      }

      const worker = createSettleWorker()
      if (!worker) {
        settleSynchronously()
        return
      }

      activeWorker = worker
      const { request, transfer, nodeIds } = physics.exportSettlePayload(
        requestId,
        SETTLE_TICK_LIMIT
      )

      const handleMessage = (event: MessageEvent<PhysicsSettleResponse>): void => {
        if (disposed || event.data.requestId !== activeRequestId) return
        terminateWorker()
        if (!physics.applySettledResult(event.data, nodeIds)) return
        paintAndNotify()
      }

      const handleError = (event: Event): void => {
        event.preventDefault()
        if (disposed || requestId !== activeRequestId) return
        terminateWorker()
        settleSynchronously()
      }

      worker.addEventListener('message', handleMessage)
      worker.addEventListener('error', handleError)
      worker.addEventListener('messageerror', handleError)
      detachWorkerListeners = () => {
        worker.removeEventListener('message', handleMessage)
        worker.removeEventListener('error', handleError)
        worker.removeEventListener('messageerror', handleError)
      }

      try {
        worker.postMessage(request, transfer)
      } catch {
        if (disposed || requestId !== activeRequestId) return
        terminateWorker()
        settleSynchronously()
      }
    }

    runSettleRef.current = settleAndPaint
    settleAndPaint()

    if (handleRef) {
      handleRef.current = {
        grab: () => {},
        drag: () => {},
        release: () => {},
        pin: () => {},
        unpin: (nodeId) => {
          if (!physics.isPinned(nodeId)) return
          physics.unpin(nodeId)
          settleAndPaint()
        },
        isPinned: (nodeId) => physics.isPinned(nodeId)
      }
    }

    return () => {
      disposed = true
      activeRequestId++
      terminateWorker()
      runSettleRef.current = () => {}
      if (handleRef) handleRef.current = null
      physicsRef.current = null
      physics.destroy()
    }
    // oxlint-disable-next-line react/exhaustive-deps
  }, [graph, sigma, handleRef])

  // Structural change on a patched graph: relax from where the nodes already sit
  // rather than re-deriving the whole arrangement from a cold start.
  useEffect(() => {
    const physics = physicsRef.current
    if (!physics?.sync()) return
    physics.reheat()
    runSettleRef.current()
  }, [revision])

  return null
}

export function LayoutManager({
  layout,
  animate,
  graph,
  revision,
  physicsHandleRef,
  physicsOptions,
  onLayoutChange
}: {
  layout: GraphSettings['layout']
  animate: boolean
  graph: Graph
  revision: number
  physicsHandleRef: React.RefObject<PhysicsHandle | null>
  physicsOptions: GraphPhysicsOptions | undefined
  onLayoutChange: LayoutChangeHandler | undefined
}): React.JSX.Element | null {
  useEffect(() => {
    if (layout === 'circular') {
      applyCircularLayout(graph)
    } else if (layout === 'random') {
      applyRandomLayout(graph)
    }
    // A patch can add nodes the static layouts have never placed.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- revision re-runs the layout when the graph gained nodes
  }, [layout, graph, revision])

  if (layout !== 'forceatlas2') return null

  return animate ? (
    <LivePhysics
      graph={graph}
      handleRef={physicsHandleRef}
      revision={revision}
      options={physicsOptions}
      onLayoutChange={onLayoutChange}
    />
  ) : (
    <SettledPhysics
      graph={graph}
      handleRef={physicsHandleRef}
      revision={revision}
      options={physicsOptions}
      onLayoutChange={onLayoutChange}
    />
  )
}

function applyCircularLayout(graph: Graph): void {
  const nodes = graph.nodes()
  const count = nodes.length
  if (count === 0) return
  const radius = 100 + count * 3
  nodes.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / count
    graph.setNodeAttribute(node, 'x', Math.cos(angle) * radius)
    graph.setNodeAttribute(node, 'y', Math.sin(angle) * radius)
  })
}

function applyRandomLayout(graph: Graph): void {
  graph.forEachNode((node) => {
    graph.setNodeAttribute(node, 'x', (Math.random() - 0.5) * 1000)
    graph.setNodeAttribute(node, 'y', (Math.random() - 0.5) * 1000)
  })
}
