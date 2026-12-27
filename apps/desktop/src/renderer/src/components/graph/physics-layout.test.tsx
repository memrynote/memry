import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// oxlint-disable-next-line import/no-named-as-default -- graphology's typings declare Graph only as the default export
import Graph from 'graphology'
import {
  SoaPhysicsKernel,
  type PhysicsSettleRequest,
  type PhysicsSettleResponse
} from '@/lib/graph-physics-kernel'

const mocks = vi.hoisted(() => ({
  sigma: {
    refresh: vi.fn(),
    getGraph: (): unknown => mocks.activeGraph,
    getContainer: (): HTMLElement =>
      Object.defineProperty(document.createElement('div'), 'offsetWidth', { value: 800 })
  },
  activeGraph: null as Graph | null
}))

vi.mock('@react-sigma/core', () => ({
  useSigma: () => mocks.sigma
}))

import { SettledPhysics, WORKER_SETTLE_NODE_THRESHOLD } from './physics-layout'

function makeTestGraph(nodeCount: number): Graph {
  const graph = new Graph({ multi: true, type: 'undirected' })
  for (let i = 0; i < nodeCount; i++) {
    graph.addNode(`n${i}`, { x: (i % 20) * 15, y: Math.floor(i / 20) * 15, size: 5 })
  }
  for (let i = 1; i < nodeCount; i++) {
    graph.addEdgeWithKey(`e${i}`, `n${i - 1}`, `n${i}`, { weight: 1 })
  }
  return graph
}

type MessageListener = (event: MessageEvent<PhysicsSettleResponse>) => void
type ErrorListener = (event: Event) => void

class FakePhysicsWorker {
  static instances: FakePhysicsWorker[] = []
  static throwOnConstruct = false

  private readonly messageListeners = new Set<MessageListener>()
  private readonly errorListeners = new Set<ErrorListener>()
  private readonly messageErrorListeners = new Set<ErrorListener>()
  terminated = false
  posted: Array<{ request: PhysicsSettleRequest; transfer: Transferable[] | undefined }> = []

  constructor() {
    if (FakePhysicsWorker.throwOnConstruct) {
      throw new Error('Worker disabled in sandbox')
    }
    FakePhysicsWorker.instances.push(this)
  }

  addEventListener(type: 'message', listener: MessageListener): void
  addEventListener(type: 'error' | 'messageerror', listener: ErrorListener): void
  addEventListener(type: string, listener: MessageListener | ErrorListener): void {
    if (type === 'message') this.messageListeners.add(listener)
    if (type === 'error') this.errorListeners.add(listener as ErrorListener)
    if (type === 'messageerror') this.messageErrorListeners.add(listener as ErrorListener)
  }

  removeEventListener(type: 'message', listener: MessageListener): void
  removeEventListener(type: 'error' | 'messageerror', listener: ErrorListener): void
  removeEventListener(type: string, listener: MessageListener | ErrorListener): void {
    if (type === 'message') this.messageListeners.delete(listener)
    if (type === 'error') this.errorListeners.delete(listener as ErrorListener)
    if (type === 'messageerror') this.messageErrorListeners.delete(listener as ErrorListener)
  }

  postMessage(request: PhysicsSettleRequest, transfer?: Transferable[]): void {
    this.posted.push({ request, transfer })
  }

  terminate(): void {
    this.terminated = true
  }

  /** Execute the real SoA kernel for the last posted request and deliver its response. */
  complete(): void {
    const last = this.posted.at(-1)
    if (!last) throw new Error('No settle request posted')
    const kernel = SoaPhysicsKernel.fromSettleRequest(last.request)
    const ticks = kernel.settle(last.request.tickLimit)
    const response: PhysicsSettleResponse = {
      requestId: last.request.requestId,
      x: kernel.x,
      y: kernel.y,
      vx: kernel.vx,
      vy: kernel.vy,
      alpha: kernel.alpha,
      ticks
    }
    const event = { data: response } as MessageEvent<PhysicsSettleResponse>
    for (const listener of this.messageListeners) listener(event)
  }

  fail(kind: 'error' | 'messageerror' = 'error'): Event {
    const event =
      kind === 'error'
        ? new ErrorEvent('error', { message: 'worker crashed', cancelable: true })
        : new Event('messageerror', { cancelable: true })
    const listeners = kind === 'error' ? this.errorListeners : this.messageErrorListeners
    for (const listener of listeners) listener(event)
    return event
  }
}

describe('SettledPhysics', () => {
  const originalWorker = globalThis.Worker

  beforeEach(() => {
    vi.clearAllMocks()
    FakePhysicsWorker.instances = []
    FakePhysicsWorker.throwOnConstruct = false
    globalThis.Worker = FakePhysicsWorker as unknown as typeof Worker
  })

  afterEach(() => {
    globalThis.Worker = originalWorker
    mocks.activeGraph = null
  })

  it('settles small graphs synchronously without spawning a Web Worker', () => {
    const graph = makeTestGraph(12)
    mocks.activeGraph = graph
    const beforeX = graph.getNodeAttribute('n0', 'x')
    const onLayoutChange = vi.fn()

    render(<SettledPhysics graph={graph} onLayoutChange={onLayoutChange} />)

    expect(FakePhysicsWorker.instances).toHaveLength(0)
    expect(graph.getNodeAttribute('n0', 'x')).not.toBe(beforeX)
    expect(mocks.sigma.refresh).toHaveBeenCalledTimes(1)
    expect(onLayoutChange).toHaveBeenCalledTimes(1)
  })

  it('offloads large graphs to a Web Worker without blocking mount, then paints and terminates', () => {
    const graph = makeTestGraph(WORKER_SETTLE_NODE_THRESHOLD + 20)
    mocks.activeGraph = graph
    const initialX = graph.getNodeAttribute('n0', 'x')
    const onLayoutChange = vi.fn()

    render(<SettledPhysics graph={graph} onLayoutChange={onLayoutChange} />)

    expect(FakePhysicsWorker.instances).toHaveLength(1)
    const worker = FakePhysicsWorker.instances[0]
    expect(worker.posted).toHaveLength(1)
    expect(worker.posted[0].transfer?.length).toBeGreaterThan(0)
    // Main thread has not run synchronous settle ticks yet.
    expect(graph.getNodeAttribute('n0', 'x')).toBe(initialX)
    expect(onLayoutChange).not.toHaveBeenCalled()

    worker.complete()

    expect(worker.terminated).toBe(true)
    expect(graph.getNodeAttribute('n0', 'x')).not.toBe(initialX)
    expect(mocks.sigma.refresh).toHaveBeenCalledTimes(1)
    expect(onLayoutChange).toHaveBeenCalledTimes(1)
  })

  it('terminates superseded workers on revision bump and ignores stale responses', () => {
    const graph = makeTestGraph(WORKER_SETTLE_NODE_THRESHOLD + 10)
    mocks.activeGraph = graph
    const onLayoutChange = vi.fn()

    const { rerender } = render(
      <SettledPhysics graph={graph} revision={0} onLayoutChange={onLayoutChange} />
    )
    const firstWorker = FakePhysicsWorker.instances[0]
    expect(firstWorker.terminated).toBe(false)

    // Patch graph before first worker finishes and bump revision.
    graph.addNode('extra', { x: 400, y: -400, size: 5 })
    graph.addEdgeWithKey('e-extra', 'n0', 'extra', { weight: 1 })
    rerender(<SettledPhysics graph={graph} revision={1} onLayoutChange={onLayoutChange} />)

    expect(firstWorker.terminated).toBe(true)
    expect(FakePhysicsWorker.instances).toHaveLength(2)
    const secondWorker = FakePhysicsWorker.instances[1]

    // Simulate a late message from the superseded worker — must be ignored.
    firstWorker.complete()
    expect(onLayoutChange).not.toHaveBeenCalled()
    expect(mocks.sigma.refresh).not.toHaveBeenCalled()

    secondWorker.complete()
    expect(secondWorker.terminated).toBe(true)
    expect(onLayoutChange).toHaveBeenCalledTimes(1)
    expect(onLayoutChange.mock.calls[0][0].extra).toBeDefined()
  })

  it('terminates in-flight worker on unmount and discards late completions', () => {
    const graph = makeTestGraph(WORKER_SETTLE_NODE_THRESHOLD + 10)
    mocks.activeGraph = graph
    const onLayoutChange = vi.fn()

    const { unmount } = render(<SettledPhysics graph={graph} onLayoutChange={onLayoutChange} />)
    const worker = FakePhysicsWorker.instances[0]
    const beforeX = graph.getNodeAttribute('n0', 'x')

    unmount()

    expect(worker.terminated).toBe(true)
    worker.complete()
    expect(graph.getNodeAttribute('n0', 'x')).toBe(beforeX)
    expect(onLayoutChange).not.toHaveBeenCalled()
  })

  it('falls back to main-thread SoA settle when Worker construction throws or errors', () => {
    const graph1 = makeTestGraph(WORKER_SETTLE_NODE_THRESHOLD + 5)
    mocks.activeGraph = graph1
    const onLayoutChange1 = vi.fn()
    FakePhysicsWorker.throwOnConstruct = true

    render(<SettledPhysics graph={graph1} onLayoutChange={onLayoutChange1} />)
    expect(onLayoutChange1).toHaveBeenCalledTimes(1)
    expect(mocks.sigma.refresh).toHaveBeenCalledTimes(1)

    // Now allow construction, then fire worker.onerror
    FakePhysicsWorker.throwOnConstruct = false
    vi.clearAllMocks()
    const graph2 = makeTestGraph(WORKER_SETTLE_NODE_THRESHOLD + 5)
    mocks.activeGraph = graph2
    const onLayoutChange2 = vi.fn()

    render(<SettledPhysics graph={graph2} onLayoutChange={onLayoutChange2} />)
    const worker = FakePhysicsWorker.instances.at(-1)!
    const errorEvent = worker.fail('error')

    expect(errorEvent.defaultPrevented).toBe(true)
    expect(worker.terminated).toBe(true)
    expect(onLayoutChange2).toHaveBeenCalledTimes(1)
    expect(mocks.sigma.refresh).toHaveBeenCalledTimes(1)

    // Also handle messageerror with preventDefault + fallback
    vi.clearAllMocks()
    const graph3 = makeTestGraph(WORKER_SETTLE_NODE_THRESHOLD + 5)
    mocks.activeGraph = graph3
    const onLayoutChange3 = vi.fn()
    render(<SettledPhysics graph={graph3} onLayoutChange={onLayoutChange3} />)
    const worker3 = FakePhysicsWorker.instances.at(-1)!
    const msgErrorEvent = worker3.fail('messageerror')

    expect(msgErrorEvent.defaultPrevented).toBe(true)
    expect(worker3.terminated).toBe(true)
    expect(onLayoutChange3).toHaveBeenCalledTimes(1)
  })
})
