/** Barnes-Hut opening criterion: cellWidth / distance < theta uses aggregate CoM. */
const BH_THETA_SQ = 0.9 * 0.9
const INV_BH_THETA_SQ = 1 / BH_THETA_SQ

/** Minimum squared distance for repulsion softening to prevent near-coincident velocity spikes. */
export const MIN_REPULSION_DIST_SQ = 1

/** Golden angle (radians) for deterministic radial separation of coincident nodes. */
export const GOLDEN_ANGLE = 2.399963229728653

/** Hard depth and size caps prevent runaway subdivision on coincident or extreme coordinates. */
const MAX_QT_DEPTH = 32
const MIN_QT_HALF = 1e-6

const QT_EMPTY = -1
const QT_INTERNAL = -2
const QT_MULTI_LEAF = -3

/**
 * Reusable flat typed-array Barnes-Hut quadtree for short-range 2D repulsion.
 *
 * Hot traversal data (`[comX, comY, bhThreshSq, strength]`) is stored separately
 * from cold cell geometry (`[cx, cy, half, cutoffLimit]`) so multipole-accepted
 * internal nodes (~75%+ of visits) touch only a single 32-byte slice.
 *
 * Zero DOM, React, or graphology dependencies so it runs identically on the
 * main thread and inside the physics settle Web Worker.
 */
export class BarnesHutQuadtree {
  private capacity = 0
  private count = 0
  /** Interleaved [comX, comY, bhThreshSq, strength] per cell (stride 4). */
  private hot = new Float64Array(0)
  /** Interleaved [cx, cy, half, cutoffLimit] per cell (stride 4). */
  private geo = new Float64Array(0)
  private mass = new Int32Array(0)
  private child = new Int32Array(0)
  private body = new Int32Array(0)
  private stack = new Int32Array(256)

  /** DFS leaf visitation order populated by `applyRepulsion` for cache-coherent passes. */
  order = new Int32Array(0)
  hasSpatialOrder = false

  get nodeCapacity(): number {
    return this.capacity
  }

  get cellCount(): number {
    return this.count
  }

  destroy(): void {
    this.capacity = 0
    this.count = 0
    this.hot = new Float64Array(0)
    this.geo = new Float64Array(0)
    this.mass = new Int32Array(0)
    this.child = new Int32Array(0)
    this.body = new Int32Array(0)
    this.stack = new Int32Array(0)
    this.order = new Int32Array(0)
    this.hasSpatialOrder = false
  }

  private ensureCapacity(minCapacity: number): void {
    if (this.capacity >= minCapacity) return
    const nextCap = Math.max(minCapacity, this.capacity * 2, 256)

    const nextHot = new Float64Array(nextCap << 2)
    nextHot.set(this.hot)
    this.hot = nextHot

    const nextGeo = new Float64Array(nextCap << 2)
    nextGeo.set(this.geo)
    this.geo = nextGeo

    const nextMass = new Int32Array(nextCap)
    nextMass.set(this.mass)
    this.mass = nextMass

    const nextChild = new Int32Array(nextCap << 2)
    nextChild.set(this.child)
    this.child = nextChild

    const nextBody = new Int32Array(nextCap)
    nextBody.set(this.body)
    this.body = nextBody

    this.capacity = nextCap
  }

  private allocCell(cx: number, cy: number, half: number, cutoff: number): number {
    const q = this.count
    if (q >= this.capacity) {
      this.ensureCapacity(q + 1)
    }
    this.count = q + 1
    const base = q << 2
    const width = half * 2
    const hot = this.hot
    hot[base] = 0
    hot[base + 1] = 0
    hot[base + 2] = width * width * INV_BH_THETA_SQ
    hot[base + 3] = 0
    const geo = this.geo
    geo[base] = cx
    geo[base + 1] = cy
    geo[base + 2] = half
    geo[base + 3] = half + cutoff
    this.mass[q] = 0
    this.body[q] = QT_EMPTY
    const child = this.child
    child[base] = -1
    child[base + 1] = -1
    child[base + 2] = -1
    child[base + 3] = -1
    return q
  }

  applyRepulsion(
    n: number,
    x: Float64Array,
    y: Float64Array,
    vx: Float64Array,
    vy: Float64Array,
    cutoff: number,
    cutoffSq: number,
    chargeStrength: number,
    alpha: number
  ): void {
    this.hasSpatialOrder = false

    let minX = x[0]
    let maxX = minX
    let minY = y[0]
    let maxY = minY
    for (let i = 1; i < n; i++) {
      const xi = x[i]
      const yi = y[i]
      if (xi < minX) minX = xi
      else if (xi > maxX) maxX = xi
      if (yi < minY) minY = yi
      else if (yi > maxY) maxY = yi
    }

    const rootCx = (minX + maxX) * 0.5
    const rootCy = (minY + maxY) * 0.5
    const span = Math.max(maxX - minX, maxY - minY)
    const rootHalf = span > 0 ? span * 0.5 + 1e-3 : 1

    this.ensureCapacity(Math.max(n * 2 + 16, 256))
    this.count = 0
    this.allocCell(rootCx, rootCy, rootHalf, cutoff)

    // Iterative insertion with hard depth & minimum cell size caps.
    for (let i = 0; i < n; i++) {
      const bx = x[i]
      const by = y[i]
      let q = 0
      let depth = 0

      for (;;) {
        const b = this.body[q]
        const base = q << 2
        if (b === QT_EMPTY) {
          this.body[q] = i
          this.mass[q] = 1
          this.hot[base] = bx
          this.hot[base + 1] = by
          break
        }

        if (b === QT_MULTI_LEAF) {
          this.mass[q] += 1
          this.hot[base] += bx
          this.hot[base + 1] += by
          break
        }

        const half = this.geo[base + 2]
        if (b >= 0) {
          if (depth >= MAX_QT_DEPTH || half <= MIN_QT_HALF) {
            this.body[q] = QT_MULTI_LEAF
            this.mass[q] += 1
            this.hot[base] += bx
            this.hot[base + 1] += by
            break
          }

          // Convert single-body leaf into an internal node and push existing body down one level.
          const existing = b
          const cx = this.geo[base]
          const cy = this.geo[base + 1]
          const ex = this.hot[base]
          const ey = this.hot[base + 1]
          const childHalf = half * 0.5
          this.body[q] = QT_INTERNAL

          const eQuad = (ex >= cx ? 1 : 0) | (ey >= cy ? 2 : 0)
          const eChild = this.allocCell(
            cx + (eQuad & 1 ? childHalf : -childHalf),
            cy + (eQuad & 2 ? childHalf : -childHalf),
            childHalf,
            cutoff
          )
          this.child[(q << 2) + eQuad] = eChild
          this.body[eChild] = existing
          this.mass[eChild] = 1
          const eBase = eChild << 2
          this.hot[eBase] = ex
          this.hot[eBase + 1] = ey
        }

        const qBase = q << 2
        this.mass[q] += 1
        const cx = this.geo[qBase]
        const cy = this.geo[qBase + 1]
        this.hot[qBase] += bx
        this.hot[qBase + 1] += by

        const quad = (bx >= cx ? 1 : 0) | (by >= cy ? 2 : 0)
        const slot = qBase + quad
        let nextQ = this.child[slot]
        if (nextQ === -1) {
          const childHalf = half * 0.5
          nextQ = this.allocCell(
            cx + (quad & 1 ? childHalf : -childHalf),
            cy + (quad & 2 ? childHalf : -childHalf),
            childHalf,
            cutoff
          )
          this.child[slot] = nextQ
          this.body[nextQ] = i
          this.mass[nextQ] = 1
          const cBase = nextQ << 2
          this.hot[cBase] = bx
          this.hot[cBase + 1] = by
          break
        }

        q = nextQ
        depth++
      }
    }

    // Normalize weighted sums into centers of mass and precompute `chargeAlpha * mass`.
    const cellCount = this.count
    const hot = this.hot
    const geo = this.geo
    const mass = this.mass
    const child = this.child
    const body = this.body
    const chargeAlpha = chargeStrength * alpha

    for (let q = 0; q < cellCount; q++) {
      const m = mass[q]
      const base = q << 2
      hot[base + 3] = chargeAlpha * m
      if (m > 1) {
        const inv = 1 / m
        hot[base] *= inv
        hot[base + 1] *= inv
      }
    }

    // Collect single-body leaves in DFS spatial order for cache-coherent traversal.
    if (this.stack.length < 256) this.stack = new Int32Array(256)
    if (this.order.length < n) this.order = new Int32Array(n)
    const stack = this.stack
    const order = this.order
    let orderLen = 0
    let hasMultiLeaf = false
    stack[0] = 0
    let sp = 1
    while (sp > 0) {
      const q = stack[--sp]
      const b = body[q]
      if (b >= 0) {
        order[orderLen++] = b
      } else if (b === QT_MULTI_LEAF) {
        hasMultiLeaf = true
      } else if (b === QT_INTERNAL) {
        const base = q << 2
        const c0 = child[base]
        const c1 = child[base + 1]
        const c2 = child[base + 2]
        const c3 = child[base + 3]
        if (c3 !== -1) stack[sp++] = c3
        if (c2 !== -1) stack[sp++] = c2
        if (c1 !== -1) stack[sp++] = c1
        if (c0 !== -1) stack[sp++] = c0
      }
    }

    const useSpatialOrder = !hasMultiLeaf && orderLen === n
    this.hasSpatialOrder = useSpatialOrder

    // Iterative force traversal: test Barnes-Hut criterion first so multipole-accepted
    // internal nodes never load cell geometry (`geo`) or child pointers (`child`).
    for (let k = 0; k < n; k++) {
      const i = useSpatialOrder ? order[k] : k
      const xi = x[i]
      const yi = y[i]
      let vxi = vx[i]
      let vyi = vy[i]
      stack[0] = 0
      sp = 1

      while (sp > 0) {
        const q = stack[--sp]
        const b = body[q]
        const base = q << 2
        const dx = hot[base] - xi
        const dy = hot[base + 1] - yi
        const distSq = dx * dx + dy * dy

        if (b === QT_INTERNAL) {
          if (hot[base + 2] < distSq) {
            if (distSq <= cutoffSq) {
              const push =
                hot[base + 3] / (distSq < MIN_REPULSION_DIST_SQ ? MIN_REPULSION_DIST_SQ : distSq)
              vxi += dx * push
              vyi += dy * push
            }
            continue
          }

          const limit = geo[base + 3]
          const ox = xi - geo[base]
          if (ox > limit || ox < -limit) continue
          const oy = yi - geo[base + 1]
          if (oy > limit || oy < -limit) continue

          const c0 = child[base]
          const c1 = child[base + 1]
          const c2 = child[base + 2]
          const c3 = child[base + 3]
          if (c0 !== -1) stack[sp++] = c0
          if (c1 !== -1) stack[sp++] = c1
          if (c2 !== -1) stack[sp++] = c2
          if (c3 !== -1) stack[sp++] = c3
          continue
        }

        if (b >= 0) {
          if (b === i || distSq > cutoffSq) continue
          if (distSq < 1e-6) {
            const angle = (i * 31 + b) * GOLDEN_ANGLE
            vxi -= Math.cos(angle) * alpha
            vyi -= Math.sin(angle) * alpha
          } else {
            const push =
              chargeAlpha / (distSq < MIN_REPULSION_DIST_SQ ? MIN_REPULSION_DIST_SQ : distSq)
            vxi += dx * push
            vyi += dy * push
          }
          continue
        }

        // QT_MULTI_LEAF: max-depth / coincident bucket.
        if (distSq > cutoffSq) continue
        const half = geo[base + 2]
        const ox = xi - geo[base]
        const oy = yi - geo[base + 1]
        const selfInCell = ox <= half && ox >= -half && oy <= half && oy >= -half
        const effMass = selfInCell ? mass[q] - 1 : mass[q]
        if (effMass <= 0) continue
        if (distSq < 1e-6) {
          const angle = i * GOLDEN_ANGLE
          const nudge = Math.min(effMass, 8) * alpha
          vxi -= Math.cos(angle) * nudge
          vyi -= Math.sin(angle) * nudge
        } else {
          const push =
            (chargeAlpha * effMass) /
            (distSq < MIN_REPULSION_DIST_SQ ? MIN_REPULSION_DIST_SQ : distSq)
          vxi += dx * push
          vyi += dy * push
        }
      }

      vx[i] = vxi
      vy[i] = vyi
    }
  }
}
