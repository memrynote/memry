import { BarnesHutQuadtree, GOLDEN_ANGLE, MIN_REPULSION_DIST_SQ } from './graph-physics-quadtree'

export interface GraphPhysicsOptions {
  linkDistance?: number
  chargeStrength?: number
  centeringStrength?: number
  alphaDecay?: number
  velocityDecay?: number
  collidePadding?: number
  /**
   * Energy the simulation starts with. Lower when nodes already start from a
   * saved layout, so reopening does not shake an arrangement that was at rest.
   */
  initialAlpha?: number
}

export type ResolvedPhysicsSettings = Required<GraphPhysicsOptions>

export const DEFAULT_PHYSICS_SETTINGS: ResolvedPhysicsSettings = {
  linkDistance: 45,
  chargeStrength: -220,
  centeringStrength: 0.045,
  // ~300 ticks from alpha 1 down to alphaMin, matching d3-force's feel.
  alphaDecay: 0.0228,
  velocityDecay: 0.38,
  collidePadding: 3,
  initialAlpha: 1
}

/** Start energy for a graph restored from a saved layout: enough to fold in new nodes. */
export const RESTORED_ALPHA = 0.1

export const ALPHA_MIN = 0.001

/** Energy injected when the graph is nudged back to life (filters, focus, reset). */
export const REHEAT_ALPHA = 0.35

/** Alpha the simulation is held at while a node is being dragged, so neighbours keep reacting. */
export const DRAG_ALPHA_TARGET = 0.3

/** Upper bound on a settled layout pass so a huge vault cannot run indefinitely. */
export const SETTLE_TICK_LIMIT = 400

/**
 * Repulsion falls off as 1/d², so past a few link-lengths it is noise. Pruning
 * subtrees beyond this distance matches the original short-range feel while
 * keeping Barnes-Hut traversal fast on large vaults.
 */
const REPULSION_CUTOFF_FACTOR = 6

/** Collision passes per tick — more is stabler, but each one costs a full neighbour sweep. */
const COLLIDE_ITERATIONS = 1

/**
 * Below this node count, exact symmetric pairwise repulsion in flat typed arrays
 * is faster than constructing a quadtree and has zero multipole approximation.
 */
export const EXACT_REPULSION_THRESHOLD = 128

/**
 * Cap per-node collision checks so a pathological pile of thousands of coincident
 * nodes stays O(N) on tick 1 instead of degenerating into O(N²).
 */
const MAX_COLLISION_CHECKS_PER_NODE = 64

/** Diagonal unit component (1 / sqrt(2)) for deterministic coincident collision nudge. */
const INV_SQRT2 = Math.SQRT1_2

export interface PhysicsSettleRequest {
  requestId: number
  nodeCount: number
  x: Float64Array<ArrayBuffer>
  y: Float64Array<ArrayBuffer>
  vx: Float64Array<ArrayBuffer>
  vy: Float64Array<ArrayBuffer>
  fx: Float64Array<ArrayBuffer>
  fy: Float64Array<ArrayBuffer>
  radius: Float64Array<ArrayBuffer>
  linkSource: Int32Array<ArrayBuffer>
  linkTarget: Int32Array<ArrayBuffer>
  linkStrength: Float64Array<ArrayBuffer>
  linkBias: Float64Array<ArrayBuffer>
  alpha: number
  alphaTarget: number
  settings: ResolvedPhysicsSettings
  tickLimit: number
}

export interface PhysicsSettleResponse {
  requestId: number
  x: Float64Array<ArrayBuffer>
  y: Float64Array<ArrayBuffer>
  vx: Float64Array<ArrayBuffer>
  vy: Float64Array<ArrayBuffer>
  alpha: number
  ticks: number
}

export function sanitizeCoordinate(value: number): number {
  return Number.isFinite(value) ? value : 0
}

function nextPowerOfTwo(value: number): number {
  let n = 1
  while (n < value) n <<= 1
  return n
}

function hashCell(cellX: number, cellY: number, mask: number): number {
  return (Math.imul(cellX, 73856093) ^ Math.imul(cellY, 19349663)) & mask
}

/**
 * Pure Structure-of-Arrays (SoA) force simulation kernel backed by flat typed
 * arrays, a cache-packed iterative Barnes-Hut quadtree for repulsion, and a
 * half-neighborhood flat spatial hash table for collision separation.
 *
 * Deliberately free of DOM, React, and graphology imports so it runs identically
 * on the main thread and inside the dedicated settle Web Worker.
 */
export class SoaPhysicsKernel {
  readonly settings: ResolvedPhysicsSettings
  readonly cutoff: number
  readonly cutoffSq: number
  readonly quadtree = new BarnesHutQuadtree()

  nodeCount = 0
  x = new Float64Array(0)
  y = new Float64Array(0)
  vx = new Float64Array(0)
  vy = new Float64Array(0)
  /** Fixed positions; `NaN` means unfixed (free to move). */
  fx = new Float64Array(0)
  fy = new Float64Array(0)
  radius = new Float64Array(0)

  linkCount = 0
  linkSource = new Int32Array(0)
  linkTarget = new Int32Array(0)
  linkStrength = new Float64Array(0)
  linkBias = new Float64Array(0)

  alpha: number
  alphaTarget = 0

  // Reusable flat spatial hash workspace for O(N) collision separation.
  private colHead = new Int32Array(0)
  private colNext = new Int32Array(0)
  private colCellX = new Int32Array(0)
  private colCellY = new Int32Array(0)

  constructor(settings: ResolvedPhysicsSettings) {
    this.settings = settings
    this.cutoff = settings.linkDistance * REPULSION_CUTOFF_FACTOR
    this.cutoffSq = this.cutoff * this.cutoff
    this.alpha = settings.initialAlpha
  }

  static fromSettleRequest(req: PhysicsSettleRequest): SoaPhysicsKernel {
    const kernel = new SoaPhysicsKernel(req.settings)
    kernel.nodeCount = req.nodeCount
    kernel.x = req.x
    kernel.y = req.y
    kernel.vx = req.vx
    kernel.vy = req.vy
    kernel.fx = req.fx
    kernel.fy = req.fy
    kernel.radius = req.radius
    kernel.linkCount = req.linkSource.length
    kernel.linkSource = req.linkSource
    kernel.linkTarget = req.linkTarget
    kernel.linkStrength = req.linkStrength
    kernel.linkBias = req.linkBias
    kernel.alpha = req.alpha
    kernel.alphaTarget = req.alphaTarget
    return kernel
  }

  get isSettled(): boolean {
    return this.nodeCount === 0 || this.alpha < ALPHA_MIN
  }

  get collisionTableLength(): number {
    return this.colHead.length
  }

  tick(): void {
    if (this.nodeCount === 0) return

    this.alpha += (this.alphaTarget - this.alpha) * this.settings.alphaDecay

    this.applyLinks()
    this.applyRepulsion()
    this.applyCentering()
    this.integrate()
    for (let i = 0; i < COLLIDE_ITERATIONS; i++) this.applyCollision()
  }

  settle(limit: number = SETTLE_TICK_LIMIT): number {
    let ticks = 0
    while (ticks < limit && !this.isSettled) {
      this.tick()
      ticks++
    }
    return ticks
  }

  destroy(): void {
    this.nodeCount = 0
    this.linkCount = 0
    this.x = new Float64Array(0)
    this.y = new Float64Array(0)
    this.vx = new Float64Array(0)
    this.vy = new Float64Array(0)
    this.fx = new Float64Array(0)
    this.fy = new Float64Array(0)
    this.radius = new Float64Array(0)
    this.linkSource = new Int32Array(0)
    this.linkTarget = new Int32Array(0)
    this.linkStrength = new Float64Array(0)
    this.linkBias = new Float64Array(0)
    this.quadtree.destroy()

    this.colHead = new Int32Array(0)
    this.colNext = new Int32Array(0)
    this.colCellX = new Int32Array(0)
    this.colCellY = new Int32Array(0)
  }

  /** Springs pulling each linked pair toward `linkDistance`. */
  private applyLinks(): void {
    const linkCount = this.linkCount
    if (linkCount === 0) return

    const nodeCount = this.nodeCount
    const { linkDistance } = this.settings
    const alpha = this.alpha
    const x = this.x
    const y = this.y
    const vx = this.vx
    const vy = this.vy
    const sources = this.linkSource
    const targets = this.linkTarget
    const strengths = this.linkStrength
    const biases = this.linkBias

    for (let i = 0; i < linkCount; i++) {
      const s = sources[i] | 0
      const t = targets[i] | 0
      if (s < 0 || s >= nodeCount || t < 0 || t >= nodeCount) continue
      const dx = x[t] + vx[t] - x[s] - vx[s]
      const dy = y[t] + vy[t] - y[s] - vy[s]
      const distSq = dx * dx + dy * dy
      const distance = distSq > 0 ? Math.sqrt(distSq) : 1e-6
      const push = ((distance - linkDistance) / distance) * alpha * strengths[i]
      const forceX = dx * push
      const forceY = dy * push
      const bias = biases[i]

      vx[t] -= forceX * bias
      vy[t] -= forceY * bias
      vx[s] += forceX * (1 - bias)
      vy[s] += forceY * (1 - bias)
    }
  }

  private applyRepulsion(): void {
    this.quadtree.hasSpatialOrder = false
    if (this.nodeCount <= 1) return
    if (this.nodeCount <= EXACT_REPULSION_THRESHOLD) {
      this.applyExactRepulsion()
    } else {
      this.quadtree.applyRepulsion(
        this.nodeCount,
        this.x,
        this.y,
        this.vx,
        this.vy,
        this.cutoff,
        this.cutoffSq,
        this.settings.chargeStrength,
        this.alpha
      )
    }
  }

  /**
   * Exact symmetric pairwise repulsion for small graphs (`nodeCount <= 128`).
   * Avoids quadtree construction cost and has zero multipole approximation.
   */
  private applyExactRepulsion(): void {
    const n = this.nodeCount
    const x = this.x
    const y = this.y
    const vx = this.vx
    const vy = this.vy
    const cutoffSq = this.cutoffSq
    const alpha = this.alpha
    const chargeAlpha = this.settings.chargeStrength * alpha

    for (let i = 0; i < n; i++) {
      const xi = x[i]
      const yi = y[i]
      let vxi = vx[i]
      let vyi = vy[i]

      for (let j = i + 1; j < n; j++) {
        const dx = x[j] - xi
        const dy = y[j] - yi
        const distSq = dx * dx + dy * dy
        if (distSq > cutoffSq) continue

        if (distSq < 1e-6) {
          const angle = (i * 31 + j) * GOLDEN_ANGLE
          const fx = Math.cos(angle) * alpha
          const fy = Math.sin(angle) * alpha
          vxi -= fx
          vyi -= fy
          vx[j] += fx
          vy[j] += fy
          continue
        }

        const push = chargeAlpha / (distSq < MIN_REPULSION_DIST_SQ ? MIN_REPULSION_DIST_SQ : distSq)
        const fx = dx * push
        const fy = dy * push
        vxi += fx
        vyi += fy
        vx[j] -= fx
        vy[j] -= fy
      }

      vx[i] = vxi
      vy[i] = vyi
    }
  }

  /** Weak pull toward the origin so the graph stays a graph and not a diaspora. */
  private applyCentering(): void {
    const n = this.nodeCount
    const pull = this.settings.centeringStrength * this.alpha
    const x = this.x
    const y = this.y
    const vx = this.vx
    const vy = this.vy

    for (let i = 0; i < n; i++) {
      vx[i] -= x[i] * pull
      vy[i] -= y[i] * pull
    }
  }

  private integrate(): void {
    const n = this.nodeCount
    const friction = 1 - this.settings.velocityDecay
    const x = this.x
    const y = this.y
    const vx = this.vx
    const vy = this.vy
    const fx = this.fx
    const fy = this.fy

    for (let i = 0; i < n; i++) {
      const fxi = fx[i]
      if (fxi === fxi) {
        x[i] = fxi
        vx[i] = 0
      } else {
        const nextVx = vx[i] * friction
        const nextX = x[i] + nextVx
        vx[i] = Number.isFinite(nextVx) ? nextVx : 0
        x[i] = Number.isFinite(nextX) ? nextX : x[i]
      }

      const fyi = fy[i]
      if (fyi === fyi) {
        y[i] = fyi
        vy[i] = 0
      } else {
        const nextVy = vy[i] * friction
        const nextY = y[i] + nextVy
        vy[i] = Number.isFinite(nextVy) ? nextVy : 0
        y[i] = Number.isFinite(nextY) ? nextY : y[i]
      }
    }
  }

  /**
   * Position-based separation so node discs never overlap — half-neighborhood
   * flat spatial hash table visiting each cell pair once without duplicates.
   */
  private applyCollision(): void {
    const n = this.nodeCount
    if (n <= 1) return

    const x = this.x
    const y = this.y
    const fx = this.fx
    const fy = this.fy
    const radius = this.radius

    let maxRadius = 0
    for (let i = 0; i < n; i++) {
      const r = radius[i]
      if (r > maxRadius) maxRadius = r
    }
    const cellSize = Math.max(maxRadius * 2, 1)
    const invCellSize = 1 / cellSize

    const tableSize = nextPowerOfTwo(Math.max(n * 2, 64))
    const mask = tableSize - 1
    if (this.colHead.length < tableSize) {
      this.colHead = new Int32Array(tableSize)
    }
    if (this.colNext.length < n) {
      this.colNext = new Int32Array(n)
      this.colCellX = new Int32Array(n)
      this.colCellY = new Int32Array(n)
    }

    const head = this.colHead
    const next = this.colNext
    const cellXArr = this.colCellX
    const cellYArr = this.colCellY
    head.fill(-1, 0, tableSize)

    for (let i = 0; i < n; i++) {
      const cx = Math.floor(x[i] * invCellSize)
      const cy = Math.floor(y[i] * invCellSize)
      cellXArr[i] = cx
      cellYArr[i] = cy
      const bucket = hashCell(cx, cy, mask)
      next[i] = head[bucket]
      head[bucket] = i
    }

    const order = this.quadtree.order
    const useSpatialOrder = this.quadtree.hasSpatialOrder

    // Half-neighborhood: pass 0 walks same-cell tail (`next[i]`), passes 1..4 walk
    // the 4 forward neighbor cells so every adjacent cell pair is checked exactly once.
    for (let k = 0; k < n; k++) {
      const i = useSpatialOrder ? order[k] : k
      const cx = cellXArr[i]
      const cy = cellYArr[i]
      const ri = radius[i]
      const iFreeX = fx[i] !== fx[i]
      const iFreeY = fy[i] !== fy[i]
      let xi = x[i]
      let yi = y[i]
      let checks = 0

      for (let pass = 0; pass < 5 && checks < MAX_COLLISION_CHECKS_PER_NODE; pass++) {
        const ncx =
          pass === 0 ? cx : pass === 1 ? cx + 1 : pass === 2 ? cx - 1 : pass === 3 ? cx : cx + 1
        const ncy = pass <= 1 ? cy : cy + 1
        let j = pass === 0 ? next[i] : head[hashCell(ncx, ncy, mask)]

        while (j !== -1) {
          if (cellXArr[j] === ncx && cellYArr[j] === ncy) {
            checks++
            const minimum = ri + radius[j]
            const dx = x[j] - xi
            const dy = y[j] - yi
            const distSq = dx * dx + dy * dy

            if (distSq < minimum * minimum) {
              let shiftX: number
              let shiftY: number
              if (distSq < 1e-12) {
                const halfMin = minimum * 0.5
                shiftX = INV_SQRT2 * halfMin
                shiftY = INV_SQRT2 * halfMin
              } else {
                const distance = Math.sqrt(distSq)
                const overlap = ((minimum - distance) / distance) * 0.5
                shiftX = dx * overlap
                shiftY = dy * overlap
              }

              if (fx[j] !== fx[j]) x[j] += shiftX
              if (fy[j] !== fy[j]) y[j] += shiftY
              if (iFreeX) xi -= shiftX
              if (iFreeY) yi -= shiftY
            }
            if (checks >= MAX_COLLISION_CHECKS_PER_NODE) break
          }
          j = next[j]
        }
      }

      x[i] = xi
      y[i] = yi
    }
  }
}
