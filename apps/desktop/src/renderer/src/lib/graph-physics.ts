import type Graph from 'graphology'
import {
  DEFAULT_PHYSICS_SETTINGS,
  DRAG_ALPHA_TARGET,
  REHEAT_ALPHA,
  RESTORED_ALPHA,
  SETTLE_TICK_LIMIT,
  SoaPhysicsKernel,
  sanitizeCoordinate,
  type GraphPhysicsOptions,
  type PhysicsSettleRequest,
  type PhysicsSettleResponse
} from './graph-physics-kernel'

export { REHEAT_ALPHA, RESTORED_ALPHA, SETTLE_TICK_LIMIT, type GraphPhysicsOptions }

/** Graph attribute that marks a node the user pinned; shared with the renderer's pin markers. */
export const PINNED_ATTRIBUTE = 'pinned'

export interface NodePosition {
  x: number
  y: number
  pinned?: boolean
}

export interface SettleTransferPayload {
  request: PhysicsSettleRequest
  transfer: Transferable[]
  nodeIds: string[]
}

function readAttrNumber(attrs: Record<string, unknown>, key: string, fallback: number): number {
  const value = attrs[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function computeNodeRadius(attrs: Record<string, unknown>, collidePadding: number): number {
  const size = readAttrNumber(attrs, 'size', 4)
  const radius = size * 1.2 + collidePadding
  return radius > 0 ? radius : 1
}

/**
 * A continuously-running force simulation bound to a graphology graph.
 *
 * Backed by a Structure-of-Arrays typed-array kernel (`SoaPhysicsKernel`) with
 * a flat Barnes-Hut quadtree for repulsion and a flat spatial hash table for
 * collision separation. The caller owns the clock — call `tick()` once per
 * animation frame and render, or export a settle payload to the physics worker.
 */
export class GraphPhysics {
  private readonly graph: Graph
  private readonly kernel: SoaPhysicsKernel
  private nodeIds: string[] = []
  private nodeAttrs: Array<Record<string, unknown>> = []
  private readonly nodeIndexById = new Map<string, number>()
  private pinnedFlags = new Uint8Array(0)
  /** Edge keys currently modelled, so `sync` can tell a rewire from a no-op. */
  private linkKeys = new Set<string>()
  private destroyed = false

  constructor(graph: Graph, options: GraphPhysicsOptions = {}) {
    this.graph = graph
    const settings = { ...DEFAULT_PHYSICS_SETTINGS, ...options }
    this.kernel = new SoaPhysicsKernel(settings)

    const count = graph.order
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    const vx = new Float64Array(count)
    const vy = new Float64Array(count)
    const fx = new Float64Array(count)
    const fy = new Float64Array(count)
    const radius = new Float64Array(count)
    const pinnedFlags = new Uint8Array(count)
    const nodeIds: string[] = []
    const nodeAttrs: Array<Record<string, unknown>> = []

    let idx = 0
    graph.forEachNode((id, attrs) => {
      const nx = readAttrNumber(attrs, 'x', 0)
      const ny = readAttrNumber(attrs, 'y', 0)
      const isPinned = attrs[PINNED_ATTRIBUTE] === true
      nodeIds.push(id)
      nodeAttrs.push(attrs)
      this.nodeIndexById.set(id, idx)
      x[idx] = nx
      y[idx] = ny
      fx[idx] = isPinned ? nx : Number.NaN
      fy[idx] = isPinned ? ny : Number.NaN
      radius[idx] = computeNodeRadius(attrs, settings.collidePadding)
      pinnedFlags[idx] = isPinned ? 1 : 0
      idx++
    })

    this.nodeIds = nodeIds
    this.nodeAttrs = nodeAttrs
    this.pinnedFlags = pinnedFlags
    this.kernel.nodeCount = idx
    this.kernel.x = x
    this.kernel.y = y
    this.kernel.vx = vx
    this.kernel.vy = vy
    this.kernel.fx = fx
    this.kernel.fy = fy
    this.kernel.radius = radius

    this.rebuildLinks()
  }

  get alpha(): number {
    return this.kernel.alpha
  }

  get nodeCount(): number {
    return this.kernel.nodeCount
  }

  get isSettled(): boolean {
    if (this.destroyed) return true
    return this.kernel.isSettled
  }

  /** Advance one step and publish the new positions to the graph. */
  tick(): void {
    if (this.destroyed || this.kernel.nodeCount === 0) return
    this.kernel.tick()
    this.syncPositions()
  }

  /**
   * Run up to `limit` ticks synchronously until settled, publishing positions
   * to the graph once at the end.
   */
  settle(limit: number = SETTLE_TICK_LIMIT): number {
    if (this.destroyed || this.kernel.nodeCount === 0) return 0
    const ticks = this.kernel.settle(limit)
    this.syncPositions()
    return ticks
  }

  /**
   * Snapshot the simulation's typed arrays for off-thread settling in a Web
   * Worker. Buffers are copied so transferring them never detaches the live
   * instance's state.
   */
  exportSettlePayload(
    requestId: number,
    tickLimit: number = SETTLE_TICK_LIMIT
  ): SettleTransferPayload {
    const k = this.kernel
    const n = k.nodeCount
    const m = k.linkCount

    const x = k.x.slice(0, n)
    const y = k.y.slice(0, n)
    const vx = k.vx.slice(0, n)
    const vy = k.vy.slice(0, n)
    const fx = k.fx.slice(0, n)
    const fy = k.fy.slice(0, n)
    const radius = k.radius.slice(0, n)
    const linkSource = k.linkSource.slice(0, m)
    const linkTarget = k.linkTarget.slice(0, m)
    const linkStrength = k.linkStrength.slice(0, m)
    const linkBias = k.linkBias.slice(0, m)

    const request: PhysicsSettleRequest = {
      requestId,
      nodeCount: n,
      x,
      y,
      vx,
      vy,
      fx,
      fy,
      radius,
      linkSource,
      linkTarget,
      linkStrength,
      linkBias,
      alpha: k.alpha,
      alphaTarget: k.alphaTarget,
      settings: k.settings,
      tickLimit
    }

    const transfer: Transferable[] = [
      x.buffer,
      y.buffer,
      vx.buffer,
      vy.buffer,
      fx.buffer,
      fy.buffer,
      radius.buffer,
      linkSource.buffer,
      linkTarget.buffer,
      linkStrength.buffer,
      linkBias.buffer
    ]

    return { request, transfer, nodeIds: this.nodeIds.slice() }
  }

  /**
   * Apply positions returned from the settle worker back into the kernel and
   * publish them to the graph. Skips nodes dropped or pinned since the snapshot.
   */
  applySettledResult(result: PhysicsSettleResponse, expectedNodeIds: readonly string[]): boolean {
    if (this.destroyed) return false

    const k = this.kernel
    const count = Math.min(expectedNodeIds.length, result.x.length, result.y.length)
    for (let i = 0; i < count; i++) {
      const id = expectedNodeIds[i]
      const currentIdx = this.nodeIndexById.get(id)
      if (currentIdx === undefined) continue
      if (this.pinnedFlags[currentIdx] === 1) continue

      const nextX = result.x[i]
      const nextY = result.y[i]
      if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) continue

      k.x[currentIdx] = nextX
      k.y[currentIdx] = nextY
      k.vx[currentIdx] = Number.isFinite(result.vx[i]) ? result.vx[i] : 0
      k.vy[currentIdx] = Number.isFinite(result.vy[i]) ? result.vy[i] : 0
    }

    if (Number.isFinite(result.alpha)) {
      k.alpha = result.alpha
    }
    this.syncPositions()
    return true
  }

  /**
   * Reconcile with a graph that was patched in place: nodes that survived keep
   * their position and velocity, new ones join where the builder seeded them,
   * dropped ones are forgotten. Returns whether the node or link set actually
   * moved — an attribute-only refresh is not a reason to reheat.
   */
  sync(): boolean {
    if (this.destroyed) return false

    const prevCount = this.kernel.nodeCount
    const prevX = this.kernel.x
    const prevY = this.kernel.y
    const prevVx = this.kernel.vx
    const prevVy = this.kernel.vy
    const prevFx = this.kernel.fx
    const prevFy = this.kernel.fy
    const prevPinned = this.pinnedFlags
    const prevIndexById = new Map(this.nodeIndexById)

    const nextCount = this.graph.order
    const x = new Float64Array(nextCount)
    const y = new Float64Array(nextCount)
    const vx = new Float64Array(nextCount)
    const vy = new Float64Array(nextCount)
    const fx = new Float64Array(nextCount)
    const fy = new Float64Array(nextCount)
    const radius = new Float64Array(nextCount)
    const pinnedFlags = new Uint8Array(nextCount)
    const nextIds: string[] = []
    const nextAttrs: Array<Record<string, unknown>> = []
    this.nodeIndexById.clear()

    let structureChanged = false
    let idx = 0
    const collidePadding = this.kernel.settings.collidePadding

    this.graph.forEachNode((id, attrs) => {
      const prevIdx = prevIndexById.get(id)
      nextIds.push(id)
      nextAttrs.push(attrs)
      this.nodeIndexById.set(id, idx)

      if (prevIdx !== undefined) {
        x[idx] = prevX[prevIdx]
        y[idx] = prevY[prevIdx]
        vx[idx] = prevVx[prevIdx]
        vy[idx] = prevVy[prevIdx]
        fx[idx] = prevFx[prevIdx]
        fy[idx] = prevFy[prevIdx]
        pinnedFlags[idx] = prevPinned[prevIdx]
      } else {
        const nx = readAttrNumber(attrs, 'x', 0)
        const ny = readAttrNumber(attrs, 'y', 0)
        const isPinned = attrs[PINNED_ATTRIBUTE] === true
        x[idx] = nx
        y[idx] = ny
        fx[idx] = isPinned ? nx : Number.NaN
        fy[idx] = isPinned ? ny : Number.NaN
        pinnedFlags[idx] = isPinned ? 1 : 0
        structureChanged = true
      }

      radius[idx] = computeNodeRadius(attrs, collidePadding)
      idx++
    })

    if (idx !== prevCount) structureChanged = true

    this.nodeIds = nextIds
    this.nodeAttrs = nextAttrs
    this.pinnedFlags = pinnedFlags
    this.kernel.nodeCount = idx
    this.kernel.x = x
    this.kernel.y = y
    this.kernel.vx = vx
    this.kernel.vy = vy
    this.kernel.fx = fx
    this.kernel.fy = fy
    this.kernel.radius = radius

    const previousLinkKeys = this.linkKeys
    this.rebuildLinks()

    if (this.linkKeys.size !== previousLinkKeys.size) return true
    if (structureChanged) return true
    for (const key of this.linkKeys) {
      if (!previousLinkKeys.has(key)) return true
    }
    return false
  }

  reheat(alpha: number = REHEAT_ALPHA): void {
    if (this.destroyed) return
    if (this.kernel.alpha < alpha) this.kernel.alpha = alpha
  }

  /** Fix a node at its current position and keep the simulation warm while it is held. */
  grab(nodeId: string): void {
    const idx = this.nodeIndexById.get(nodeId)
    if (idx === undefined || this.destroyed) return
    this.kernel.fx[idx] = this.kernel.x[idx]
    this.kernel.fy[idx] = this.kernel.y[idx]
    this.kernel.alphaTarget = DRAG_ALPHA_TARGET
    this.reheat(DRAG_ALPHA_TARGET)
  }

  dragTo(nodeId: string, x: number, y: number): void {
    const idx = this.nodeIndexById.get(nodeId)
    if (idx === undefined || this.destroyed) return
    this.kernel.fx[idx] = sanitizeCoordinate(x)
    this.kernel.fy[idx] = sanitizeCoordinate(y)
  }

  /**
   * Release a held node. An unpinned node relaxes back into the layout; a pinned
   * one stays where it is, so a click on a pinned node does not free it.
   */
  release(nodeId: string): void {
    const idx = this.nodeIndexById.get(nodeId)
    if (idx === undefined || this.destroyed) return
    if (this.pinnedFlags[idx] === 0) {
      this.kernel.fx[idx] = Number.NaN
      this.kernel.fy[idx] = Number.NaN
    }
    this.kernel.alphaTarget = 0
  }

  /** End a drag with the node fixed where it was dropped. */
  pin(nodeId: string): void {
    const idx = this.nodeIndexById.get(nodeId)
    if (idx === undefined || this.destroyed) return
    const k = this.kernel
    const px = Number.isNaN(k.fx[idx]) ? k.x[idx] : k.fx[idx]
    const py = Number.isNaN(k.fy[idx]) ? k.y[idx] : k.fy[idx]
    this.pinnedFlags[idx] = 1
    k.fx[idx] = px
    k.fy[idx] = py
    k.x[idx] = px
    k.y[idx] = py
    k.vx[idx] = 0
    k.vy[idx] = 0
    k.alphaTarget = 0
    this.setPinnedAttribute(nodeId, true)
  }

  unpin(nodeId: string): void {
    const idx = this.nodeIndexById.get(nodeId)
    if (idx === undefined || this.destroyed || this.pinnedFlags[idx] === 0) return
    this.pinnedFlags[idx] = 0
    this.kernel.fx[idx] = Number.NaN
    this.kernel.fy[idx] = Number.NaN
    this.setPinnedAttribute(nodeId, false)
    this.reheat()
  }

  /** Current positions, for saving. Pinned nodes report their held spot. */
  snapshot(): Record<string, NodePosition> {
    const positions: Record<string, NodePosition> = {}
    const k = this.kernel
    const n = k.nodeCount
    for (let i = 0; i < n; i++) {
      const nx = k.x[i]
      const ny = k.y[i]
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue
      const id = this.nodeIds[i]
      positions[id] = this.pinnedFlags[i] === 1 ? { x: nx, y: ny, pinned: true } : { x: nx, y: ny }
    }
    return positions
  }

  isPinned(nodeId: string): boolean {
    const idx = this.nodeIndexById.get(nodeId)
    return idx !== undefined && this.pinnedFlags[idx] === 1
  }

  private setPinnedAttribute(nodeId: string, pinned: boolean): void {
    if (!this.graph.hasNode(nodeId)) return
    if (pinned) this.graph.setNodeAttribute(nodeId, PINNED_ATTRIBUTE, true)
    else this.graph.removeNodeAttribute(nodeId, PINNED_ATTRIBUTE)
  }

  destroy(): void {
    this.destroyed = true
    this.nodeIds = []
    this.nodeAttrs = []
    this.nodeIndexById.clear()
    this.pinnedFlags = new Uint8Array(0)
    this.linkKeys.clear()
    this.kernel.destroy()
  }

  /** Rederive every spring from the graph's current edges. */
  private rebuildLinks(): void {
    const n = this.kernel.nodeCount
    const degrees = new Int32Array(n)
    const maxEdges = this.graph.size
    const sources = new Int32Array(maxEdges)
    const targets = new Int32Array(maxEdges)
    this.linkKeys = new Set<string>()

    let linkCount = 0
    this.graph.forEachEdge((edge) => {
      const sourceId = this.graph.source(edge)
      const targetId = this.graph.target(edge)
      // Self-loops collapse to a zero-length spring and blow the solver up.
      if (sourceId === targetId) return
      const s = this.nodeIndexById.get(sourceId)
      const t = this.nodeIndexById.get(targetId)
      if (s === undefined || t === undefined) return
      degrees[s]++
      degrees[t]++
      this.linkKeys.add(edge)
      sources[linkCount] = s
      targets[linkCount] = t
      linkCount++
    })

    const linkSource = linkCount === maxEdges ? sources : sources.subarray(0, linkCount)
    const linkTarget = linkCount === maxEdges ? targets : targets.subarray(0, linkCount)
    const linkStrength = new Float64Array(linkCount)
    const linkBias = new Float64Array(linkCount)

    for (let i = 0; i < linkCount; i++) {
      const ds = degrees[linkSource[i]]
      const dt = degrees[linkTarget[i]]
      const total = ds + dt
      linkStrength[i] = 1 / (ds < dt ? ds : dt)
      linkBias[i] = total === 0 ? 0.5 : ds / total
    }

    this.kernel.linkCount = linkCount
    this.kernel.linkSource = linkSource
    this.kernel.linkTarget = linkTarget
    this.kernel.linkStrength = linkStrength
    this.kernel.linkBias = linkBias
  }

  /**
   * Publish this tick's positions onto the graph, without announcing them.
   *
   * Writing into each node's live attribute object skips `setNodeAttribute`'s
   * per-axis `nodeAttributesUpdated` events (2N events/frame) while keeping the
   * values readable via `getNodeAttribute` and Sigma's indexation pass.
   */
  private syncPositions(): void {
    const graph = this.graph
    const ids = this.nodeIds
    const x = this.kernel.x
    const y = this.kernel.y
    const n = this.kernel.nodeCount

    // For small graphs (e.g. LocalGraphPanel, which calls `replaceNodeAttributes`
    // on attribute-only refetches), look up live attribute objects directly.
    if (n <= 256) {
      for (let i = 0; i < n; i++) {
        const id = ids[i]
        if (!graph.hasNode(id)) continue
        const attributes = graph.getNodeAttributes(id)
        attributes.x = x[i]
        attributes.y = y[i]
      }
      return
    }

    // For large graphs, write directly into cached live attribute references.
    // Canary on node 0 catches bulk attribute replacements if any caller ever swaps them.
    const nodeAttrs = this.nodeAttrs
    if (graph.hasNode(ids[0]) && graph.getNodeAttributes(ids[0]) !== nodeAttrs[0]) {
      for (let i = 0; i < n; i++) {
        const id = ids[i]
        if (graph.hasNode(id)) nodeAttrs[i] = graph.getNodeAttributes(id)
      }
    }

    for (let i = 0; i < n; i++) {
      const attributes = nodeAttrs[i]
      attributes.x = x[i]
      attributes.y = y[i]
    }
  }
}
