import { describe, expect, it } from 'vitest'
// oxlint-disable-next-line import/no-named-as-default -- graphology's typings declare only the default export; `{ Graph }` fails typecheck (TS2614)
import Graph from 'graphology'

import { GraphPhysics } from './graph-physics'
import { EXACT_REPULSION_THRESHOLD, SoaPhysicsKernel } from './graph-physics-kernel'

function makeGraph(
  nodes: Array<[string, number, number, number?]>,
  edges: Array<[string, string]> = []
): Graph {
  const graph = new Graph({ multi: true, type: 'undirected' })
  for (const [id, x, y, size] of nodes) {
    graph.addNode(id, { x, y, size: size ?? 5 })
  }
  edges.forEach(([source, target], i) => {
    graph.addEdgeWithKey(`e${i}`, source, target, { weight: 1 })
  })
  return graph
}

function distance(graph: Graph, a: string, b: string): number {
  const dx = (graph.getNodeAttribute(a, 'x') as number) - (graph.getNodeAttribute(b, 'x') as number)
  const dy = (graph.getNodeAttribute(a, 'y') as number) - (graph.getNodeAttribute(b, 'y') as number)
  return Math.hypot(dx, dy)
}

function settle(physics: GraphPhysics, ticks = 600): void {
  for (let i = 0; i < ticks; i++) physics.tick()
}

/** Deterministic scatter wide enough that the spatial grid holds many occupied cells. */
function makeSpreadGraph(count: number): Graph {
  const graph = new Graph({ multi: true, type: 'undirected' })
  let seed = 42
  const next = (): number => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  }
  for (let i = 0; i < count; i++) {
    graph.addNode(`n${i}`, {
      x: (next() - 0.5) * 2400,
      y: (next() - 0.5) * 2400,
      size: 4 + (i % 5)
    })
  }
  for (let i = 1; i < count; i++) {
    graph.addEdgeWithKey(`e${i}`, `n${i}`, `n${Math.floor(next() * i)}`, { weight: 1 })
  }
  return graph
}

function positions(graph: Graph): Array<[string, number, number]> {
  const out: Array<[string, number, number]> = []
  graph.forEachNode((id, attrs) => {
    out.push([id, attrs.x as number, attrs.y as number])
  })
  return out
}

/** Private kernel accessor — only the buffer-reuse & cleanup tests inspect it. */
interface KernelInternals {
  kernel: SoaPhysicsKernel
}

function kernelOf(physics: GraphPhysics): SoaPhysicsKernel {
  return (physics as unknown as KernelInternals).kernel
}

/** Deterministic scatter with a spanning tree, so one tick exercises every force. */
function makeMixedGraph(count: number): Graph {
  const graph = new Graph({ multi: true, type: 'undirected' })
  let seed = 7
  const next = (): number => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  }
  for (let i = 0; i < count; i++) {
    graph.addNode(`n${i}`, {
      x: (next() - 0.5) * 900,
      y: (next() - 0.5) * 900,
      size: 4 + (i % 6)
    })
  }
  for (let i = 1; i < count; i++) {
    graph.addEdgeWithKey(`e${i}`, `n${i}`, `n${Math.floor(next() * i)}`, { weight: 1 })
  }
  return graph
}

/** Every graphology attribute event the graph emits, in order. */
function recordAttributeEvents(graph: Graph): string[] {
  const seen: string[] = []
  graph.on('nodeAttributesUpdated', (payload: { key: string; name?: string }) => {
    seen.push(`nodeAttributesUpdated:${payload.key}.${payload.name ?? '*'}`)
  })
  graph.on('eachNodeAttributesUpdated', () => {
    seen.push('eachNodeAttributesUpdated')
  })
  return seen
}

describe('GraphPhysics', () => {
  it('writes simulated positions back onto the graphology graph', () => {
    const graph = makeGraph([
      ['a', 0, 0],
      ['b', 40, 10]
    ])
    const physics = new GraphPhysics(graph)

    physics.tick()

    const moved = graph.getNodeAttribute('a', 'x') !== 0 || graph.getNodeAttribute('a', 'y') !== 0
    expect(moved).toBe(true)
  })

  it('pushes unconnected nodes apart', () => {
    const graph = makeGraph([
      ['a', 0, 0],
      ['b', 12, 4]
    ])
    const physics = new GraphPhysics(graph)
    const before = distance(graph, 'a', 'b')

    for (let i = 0; i < 40; i++) physics.tick()

    expect(distance(graph, 'a', 'b')).toBeGreaterThan(before)
  })

  it('pulls linked nodes toward each other when they start far apart', () => {
    const graph = makeGraph(
      [
        ['a', -900, 0],
        ['b', 900, 0]
      ],
      [['a', 'b']]
    )
    const physics = new GraphPhysics(graph)
    const before = distance(graph, 'a', 'b')

    for (let i = 0; i < 60; i++) physics.tick()

    expect(distance(graph, 'a', 'b')).toBeLessThan(before)
  })

  it('keeps overlapping nodes from sitting on top of each other', () => {
    const graph = makeGraph([
      ['a', 0, 0, 12],
      ['b', 0.5, 0.5, 12]
    ])
    const physics = new GraphPhysics(graph)

    for (let i = 0; i < 80; i++) physics.tick()

    expect(distance(graph, 'a', 'b')).toBeGreaterThan(12)
  })

  it('cools down as it ticks', () => {
    const physics = new GraphPhysics(
      makeGraph([
        ['a', 0, 0],
        ['b', 30, 0]
      ])
    )
    const start = physics.alpha

    for (let i = 0; i < 50; i++) physics.tick()

    expect(physics.alpha).toBeLessThan(start)
  })

  it('starts unsettled and reports settled once it has cooled', () => {
    const physics = new GraphPhysics(
      makeGraph([
        ['a', 0, 0],
        ['b', 30, 0]
      ])
    )

    expect(physics.isSettled).toBe(false)

    settle(physics)

    expect(physics.isSettled).toBe(true)
  })

  it('reheat wakes a settled simulation back up', () => {
    const physics = new GraphPhysics(
      makeGraph([
        ['a', 0, 0],
        ['b', 30, 0]
      ])
    )
    settle(physics)
    expect(physics.isSettled).toBe(true)

    physics.reheat()

    expect(physics.isSettled).toBe(false)
  })

  it('pins a grabbed node exactly at the drag position', () => {
    const graph = makeGraph([
      ['a', 0, 0],
      ['b', 40, 0]
    ])
    const physics = new GraphPhysics(graph)

    physics.grab('a')
    physics.dragTo('a', 100, 60)
    physics.tick()

    expect(graph.getNodeAttribute('a', 'x')).toBe(100)
    expect(graph.getNodeAttribute('a', 'y')).toBe(60)
  })

  it('keeps a grabbed node pinned while the rest of the graph keeps moving', () => {
    const graph = makeGraph([
      ['a', 0, 0],
      ['b', 40, 0]
    ])
    const physics = new GraphPhysics(graph)

    physics.grab('a')
    physics.dragTo('a', 100, 60)
    for (let i = 0; i < 30; i++) physics.tick()

    expect(graph.getNodeAttribute('a', 'x')).toBe(100)
    expect(graph.getNodeAttribute('a', 'y')).toBe(60)
  })

  it('drags linked neighbours along with the grabbed node', () => {
    const graph = makeGraph(
      [
        ['a', 0, 0],
        ['b', 40, 0]
      ],
      [['a', 'b']]
    )
    const physics = new GraphPhysics(graph)

    physics.grab('a')
    physics.dragTo('a', 600, 0)
    for (let i = 0; i < 60; i++) physics.tick()

    expect(graph.getNodeAttribute('b', 'x')).toBeGreaterThan(40)
  })

  it('lets a released node drift again', () => {
    const graph = makeGraph([
      ['a', 0, 0],
      ['b', 40, 0]
    ])
    const physics = new GraphPhysics(graph)

    physics.grab('a')
    physics.dragTo('a', 100, 60)
    physics.tick()
    physics.release('a')
    for (let i = 0; i < 40; i++) physics.tick()

    expect(graph.getNodeAttribute('a', 'x')).not.toBe(100)
  })

  describe('pins', () => {
    it('holds a pinned node where it was dropped while its neighbours settle', () => {
      const graph = makeGraph(
        [
          ['a', 0, 0],
          ['b', 40, 0],
          ['c', -30, 20]
        ],
        [
          ['a', 'b'],
          ['a', 'c']
        ]
      )
      const physics = new GraphPhysics(graph)

      physics.grab('a')
      physics.dragTo('a', 100, 60)
      physics.tick()
      physics.pin('a')
      settle(physics)

      expect(graph.getNodeAttribute('a', 'x')).toBe(100)
      expect(graph.getNodeAttribute('a', 'y')).toBe(60)
      expect(graph.getNodeAttribute('a', 'pinned')).toBe(true)
      expect(physics.isPinned('a')).toBe(true)
      expect(physics.isSettled).toBe(true)
    })

    it('keeps a pinned node in place when it is clicked without moving', () => {
      const graph = makeGraph([
        ['a', 0, 0],
        ['b', 40, 0]
      ])
      const physics = new GraphPhysics(graph)
      physics.grab('a')
      physics.dragTo('a', 70, 10)
      physics.pin('a')

      physics.grab('a')
      physics.release('a')
      settle(physics)

      expect(graph.getNodeAttribute('a', 'x')).toBe(70)
      expect(physics.isPinned('a')).toBe(true)
    })

    it('lets an unpinned node drift again and clears the marker', () => {
      const graph = makeGraph([
        ['a', 0, 0],
        ['b', 40, 0]
      ])
      const physics = new GraphPhysics(graph)
      physics.grab('a')
      physics.dragTo('a', 100, 60)
      physics.pin('a')

      physics.unpin('a')
      for (let i = 0; i < 40; i++) physics.tick()

      expect(graph.getNodeAttribute('a', 'x')).not.toBe(100)
      expect(graph.hasNodeAttribute('a', 'pinned')).toBe(false)
      expect(physics.isPinned('a')).toBe(false)
    })

    it('restores pins from the graph when a simulation starts or new nodes join', () => {
      const graph = makeGraph([
        ['a', 25, -15],
        ['b', 40, 0]
      ])
      graph.setNodeAttribute('a', 'pinned', true)
      const physics = new GraphPhysics(graph)

      graph.addNode('c', { x: 5, y: 5, size: 5, pinned: true })
      physics.sync()
      settle(physics)

      expect(graph.getNodeAttribute('a', 'x')).toBe(25)
      expect(graph.getNodeAttribute('a', 'y')).toBe(-15)
      expect(graph.getNodeAttribute('c', 'x')).toBe(5)
      expect(physics.isPinned('c')).toBe(true)
    })

    it('snapshots every position and marks only pinned nodes', () => {
      const graph = makeGraph([
        ['a', 1, 2],
        ['b', 3, 4]
      ])
      graph.setNodeAttribute('a', 'pinned', true)
      const physics = new GraphPhysics(graph)

      expect(physics.snapshot()).toEqual({
        a: { x: 1, y: 2, pinned: true },
        b: { x: 3, y: 4 }
      })
    })

    it('starts from the configured initial alpha', () => {
      const physics = new GraphPhysics(makeGraph([['a', 0, 0]]), { initialAlpha: 0.1 })
      expect(physics.alpha).toBe(0.1)
    })
  })

  it('ignores drag calls for nodes that are not in the graph', () => {
    const graph = makeGraph([['a', 0, 0]])
    const physics = new GraphPhysics(graph)

    expect(() => {
      physics.grab('missing')
      physics.dragTo('missing', 10, 10)
      physics.release('missing')
      physics.tick()
    }).not.toThrow()
  })

  it('stops ticking after destroy', () => {
    const graph = makeGraph([
      ['a', 0, 0],
      ['b', 40, 10]
    ])
    const physics = new GraphPhysics(graph)
    physics.destroy()

    const x = graph.getNodeAttribute('a', 'x')
    physics.tick()

    expect(graph.getNodeAttribute('a', 'x')).toBe(x)
  })

  describe('sync', () => {
    it('reports no work when the graph is untouched', () => {
      const physics = new GraphPhysics(
        makeGraph([
          ['a', 0, 0],
          ['b', 40, 0]
        ])
      )

      expect(physics.sync()).toBe(false)
    })

    it('folds a node added to the graph into the running simulation', () => {
      const graph = makeGraph([
        ['a', 0, 0],
        ['b', 40, 0]
      ])
      const physics = new GraphPhysics(graph)
      settle(physics)
      graph.addNode('c', { x: 4, y: 4, size: 5 })

      expect(physics.sync()).toBe(true)

      physics.reheat()
      for (let i = 0; i < 60; i++) physics.tick()

      expect(graph.getNodeAttribute('c', 'x')).not.toBe(4)
    })

    it('keeps the positions of the nodes that survive a sync', () => {
      const graph = makeGraph([
        ['a', 0, 0],
        ['b', 40, 0]
      ])
      const physics = new GraphPhysics(graph)
      settle(physics)
      const x = graph.getNodeAttribute('a', 'x') as number
      const y = graph.getNodeAttribute('a', 'y') as number

      graph.addNode('c', { x: 300, y: 300, size: 5 })
      physics.sync()
      physics.tick()

      expect(graph.getNodeAttribute('a', 'x')).toBeCloseTo(x, 6)
      expect(graph.getNodeAttribute('a', 'y')).toBeCloseTo(y, 6)
    })

    it('forgets nodes and edges dropped from the graph', () => {
      const graph = makeGraph(
        [
          ['a', 0, 0],
          ['b', 40, 0]
        ],
        [['a', 'b']]
      )
      const physics = new GraphPhysics(graph)
      graph.dropNode('b')

      expect(physics.sync()).toBe(true)
      expect(() => physics.tick()).not.toThrow()
    })

    it('picks up a link added between existing nodes', () => {
      const graph = makeGraph([
        ['a', -900, 0],
        ['b', 900, 0]
      ])
      const physics = new GraphPhysics(graph)
      graph.addEdgeWithKey('later', 'a', 'b', { weight: 1 })

      expect(physics.sync()).toBe(true)

      const before = distance(graph, 'a', 'b')
      for (let i = 0; i < 60; i++) physics.tick()

      expect(distance(graph, 'a', 'b')).toBeLessThan(before)
    })

    it('does nothing after destroy', () => {
      const graph = makeGraph([['a', 0, 0]])
      const physics = new GraphPhysics(graph)
      physics.destroy()
      graph.addNode('b', { x: 5, y: 5, size: 5 })

      expect(physics.sync()).toBe(false)
    })
  })

  it('handles an empty graph without throwing', () => {
    const physics = new GraphPhysics(new Graph())

    expect(() => physics.tick()).not.toThrow()
    expect(physics.isSettled).toBe(true)
  })

  describe('SoA Barnes-Hut quadtree & spatial buffers', () => {
    it('produces deterministic, reproducible positions across runs on both exact and Barnes-Hut graphs', () => {
      for (const count of [16, EXACT_REPULSION_THRESHOLD + 80]) {
        const graphA = makeSpreadGraph(count)
        const graphB = makeSpreadGraph(count)
        const physicsA = new GraphPhysics(graphA)
        const physicsB = new GraphPhysics(graphB)

        for (let i = 0; i < 60; i++) {
          physicsA.tick()
          physicsB.tick()
        }

        expect(positions(graphA)).toEqual(positions(graphB))
        for (const [, x, y] of positions(graphA)) {
          expect(Number.isFinite(x)).toBe(true)
          expect(Number.isFinite(y)).toBe(true)
        }
        physicsA.destroy()
        physicsB.destroy()
      }
    })

    it('reuses typed-array quadtree and collision buffers across ticks and releases them on destroy', () => {
      const count = EXACT_REPULSION_THRESHOLD + 120
      const physics = new GraphPhysics(makeSpreadGraph(count))
      physics.tick()
      const kernel = kernelOf(physics)
      const capAfterFirst = kernel.quadtree.nodeCapacity
      const colLenAfterFirst = kernel.collisionTableLength

      expect(capAfterFirst).toBeGreaterThanOrEqual(count)
      expect(kernel.quadtree.cellCount).toBeGreaterThan(1)
      expect(colLenAfterFirst).toBeGreaterThanOrEqual(count)

      for (let i = 0; i < 5; i++) physics.tick()
      expect(kernel.collisionTableLength).toBe(colLenAfterFirst)

      physics.destroy()
      expect(kernel.quadtree.nodeCapacity).toBe(0)
      expect(kernel.quadtree.cellCount).toBe(0)
      expect(kernel.collisionTableLength).toBe(0)
    })

    it('runs two simulations side by side without either disturbing the other', () => {
      const aloneA = makeSpreadGraph(EXACT_REPULSION_THRESHOLD + 60)
      const aloneB = makeSpreadGraph(16)
      const physicsAloneA = new GraphPhysics(aloneA)
      for (let i = 0; i < 40; i++) physicsAloneA.tick()
      const physicsAloneB = new GraphPhysics(aloneB)
      for (let i = 0; i < 40; i++) physicsAloneB.tick()

      const togetherA = makeSpreadGraph(EXACT_REPULSION_THRESHOLD + 60)
      const togetherB = makeSpreadGraph(16)
      const physicsA = new GraphPhysics(togetherA)
      const physicsB = new GraphPhysics(togetherB)
      for (let i = 0; i < 40; i++) {
        physicsA.tick()
        physicsB.tick()
      }

      expect(positions(togetherA)).toEqual(positions(aloneA))
      expect(positions(togetherB)).toEqual(positions(aloneB))
    })

    it('separates coincident nodes without NaN, Infinity, or quadtree overflow', () => {
      for (const count of [20, EXACT_REPULSION_THRESHOLD + 120]) {
        const graph = new Graph({ multi: true, type: 'undirected' })
        for (let i = 0; i < count; i++) {
          graph.addNode(`c${i}`, { x: 0, y: 0, size: 5 })
        }
        const physics = new GraphPhysics(graph)
        for (let t = 0; t < 25; t++) physics.tick()

        const coords = positions(graph)
        const uniqueSpots = new Set<string>()
        for (const [, x, y] of coords) {
          expect(Number.isFinite(x)).toBe(true)
          expect(Number.isFinite(y)).toBe(true)
          uniqueSpots.add(`${Math.round(x * 100)},${Math.round(y * 100)}`)
        }
        expect(uniqueSpots.size).toBeGreaterThan(count * 0.5)
        physics.destroy()
      }
    })

    it('clamps multipole repulsion distance on tight sub-unit clusters in Barnes-Hut graphs', () => {
      const graph = makeSpreadGraph(2000)
      graph.setNodeAttribute('n0', 'x', 10)
      graph.setNodeAttribute('n0', 'y', 10)
      graph.setNodeAttribute('n1', 'x', 10.001)
      graph.setNodeAttribute('n1', 'y', 10)
      graph.setNodeAttribute('n2', 'x', 10.01)
      graph.setNodeAttribute('n2', 'y', 10)

      const physics = new GraphPhysics(graph)
      for (let t = 0; t < 10; t++) physics.tick()

      for (const id of ['n0', 'n1', 'n2']) {
        const x = graph.getNodeAttribute(id, 'x') as number
        const y = graph.getNodeAttribute(id, 'y') as number
        expect(Number.isFinite(x)).toBe(true)
        expect(Number.isFinite(y)).toBe(true)
        // Without MIN_REPULSION_DIST_SQ clamping on QT_INTERNAL, n2 launches past x = 28,000.
        expect(Math.hypot(x, y)).toBeLessThan(2000)
      }
      physics.destroy()
    })

    it('handles NaN/Infinity coordinates, extreme spread, single-node, self-loops, and disconnected components', () => {
      // Single-node graph
      const single = makeGraph([['solo', 50, -30]])
      const singlePhysics = new GraphPhysics(single)
      settle(singlePhysics)
      expect(Number.isFinite(single.getNodeAttribute('solo', 'x'))).toBe(true)
      expect(singlePhysics.isSettled).toBe(true)

      // Extreme spread + NaN/Inf + self-loop + disconnected components
      const graph = new Graph({ multi: true, type: 'undirected' })
      graph.addNode('nan-node', { x: Number.NaN, y: Number.POSITIVE_INFINITY, size: Number.NaN })
      graph.addNode('tiny-a', { x: 0, y: 0, size: 5 })
      graph.addNode('tiny-b', { x: 1e-9, y: -1e-9, size: 5 })
      graph.addNode('far', { x: 1e9, y: -1e9, size: 5 })
      for (let i = 0; i < EXACT_REPULSION_THRESHOLD + 40; i++) {
        graph.addNode(`cluster-${i}`, { x: (i % 5) * 10, y: Math.floor(i / 5) * 10, size: 4 })
      }
      graph.addEdgeWithKey('self', 'tiny-a', 'tiny-a', { weight: 1 })
      graph.addEdgeWithKey('link-0', 'cluster-0', 'cluster-1', { weight: 1 })

      const physics = new GraphPhysics(graph)
      physics.grab('tiny-a')
      physics.dragTo('tiny-a', Number.NaN, Number.NEGATIVE_INFINITY)
      physics.release('tiny-a')
      for (let t = 0; t < 20; t++) physics.tick()

      for (const [, x, y] of positions(graph)) {
        expect(Number.isFinite(x)).toBe(true)
        expect(Number.isFinite(y)).toBe(true)
      }
      physics.destroy()
    })

    it('round-trips transferable settle payloads identically to main-thread settle and preserves pins', () => {
      const directGraph = makeSpreadGraph(EXACT_REPULSION_THRESHOLD + 40)
      directGraph.setNodeAttribute('n0', 'pinned', true)
      const directPhysics = new GraphPhysics(directGraph)
      directPhysics.settle(100)

      const workerGraph = makeSpreadGraph(EXACT_REPULSION_THRESHOLD + 40)
      workerGraph.setNodeAttribute('n0', 'pinned', true)
      const workerPhysics = new GraphPhysics(workerGraph)
      const { request, transfer, nodeIds } = workerPhysics.exportSettlePayload(7, 100)

      expect(transfer.length).toBeGreaterThan(0)
      const workerKernel = SoaPhysicsKernel.fromSettleRequest(request)
      const ticks = workerKernel.settle(request.tickLimit)
      const applied = workerPhysics.applySettledResult(
        {
          requestId: 7,
          x: workerKernel.x,
          y: workerKernel.y,
          vx: workerKernel.vx,
          vy: workerKernel.vy,
          alpha: workerKernel.alpha,
          ticks
        },
        nodeIds
      )

      expect(applied).toBe(true)
      expect(positions(workerGraph)).toEqual(positions(directGraph))
      expect(workerGraph.getNodeAttribute('n0', 'x')).toBe(directGraph.getNodeAttribute('n0', 'x'))
    })
  })

  describe('publishing positions', () => {
    it('publishes a whole tick without emitting a single attribute event', () => {
      const graph = makeMixedGraph(12)
      const physics = new GraphPhysics(graph)
      const events = recordAttributeEvents(graph)

      physics.tick()

      expect(events).toEqual([])
    })

    it('stays silent every tick, not just the first', () => {
      const graph = makeMixedGraph(12)
      const physics = new GraphPhysics(graph)
      const events = recordAttributeEvents(graph)

      for (let i = 0; i < 5; i++) physics.tick()

      expect(events).toEqual([])
    })

    it('reads back identical coordinates through the public accessor and snapshot', () => {
      for (const count of [12, 300]) {
        const graph = makeMixedGraph(count)
        const physics = new GraphPhysics(graph)

        for (let i = 0; i < 60; i++) physics.tick()

        const snap = physics.snapshot()
        for (const [id, x, y] of positions(graph)) {
          expect(graph.getNodeAttribute(id, 'x')).toBe(x)
          expect(graph.getNodeAttribute(id, 'y')).toBe(y)
          expect(snap[id]).toEqual({ x, y })
        }
        physics.destroy()
      }
    })

    it('recovers cached attribute refs if graphology attributes are replaced on a large graph', () => {
      const graph = makeMixedGraph(300)
      const physics = new GraphPhysics(graph)
      physics.tick()

      graph.forEachNode((id, attrs) => {
        graph.replaceNodeAttributes(id, { ...attrs })
      })
      const before = graph.getNodeAttribute('n0', 'x') as number
      physics.tick()

      expect(graph.getNodeAttribute('n0', 'x')).not.toBe(before)
      physics.destroy()
    })

    it('leaves a node added after the simulation started exactly where it was put', () => {
      const graph = makeMixedGraph(12)
      const physics = new GraphPhysics(graph)
      graph.addNode('late', { x: 512, y: -512, size: 5 })

      for (let i = 0; i < 5; i++) physics.tick()

      expect(graph.getNodeAttribute('late', 'x')).toBe(512)
      expect(graph.getNodeAttribute('late', 'y')).toBe(-512)
    })

    it('keeps publishing the survivors after a node is dropped mid-simulation', () => {
      const graph = makeMixedGraph(12)
      const physics = new GraphPhysics(graph)
      physics.tick()
      graph.dropNode('n5')
      const before = graph.getNodeAttribute('n6', 'x')

      expect(() => physics.tick()).not.toThrow()
      expect(graph.getNodeAttribute('n6', 'x')).not.toBe(before)
    })

    it('runs two simulations side by side, each writing only to its own graph', () => {
      const soloA = makeMixedGraph(12)
      const soloB = makeMixedGraph(7)
      const physicsSoloA = new GraphPhysics(soloA)
      for (let i = 0; i < 60; i++) physicsSoloA.tick()
      const physicsSoloB = new GraphPhysics(soloB)
      for (let i = 0; i < 60; i++) physicsSoloB.tick()

      const pairedA = makeMixedGraph(12)
      const pairedB = makeMixedGraph(7)
      const physicsA = new GraphPhysics(pairedA)
      const physicsB = new GraphPhysics(pairedB)
      for (let i = 0; i < 60; i++) {
        physicsA.tick()
        physicsB.tick()
      }

      expect(positions(pairedA)).toEqual(positions(soloA))
      expect(positions(pairedB)).toEqual(positions(soloB))
    })
  })
})
