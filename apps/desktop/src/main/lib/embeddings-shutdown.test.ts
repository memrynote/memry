import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockFork = vi.hoisted(() => vi.fn())

vi.mock('../telemetry/diagnostics', () => ({
  trackMainLog: vi.fn(),
  isChildProcessFault: (reason: string): boolean =>
    reason !== 'clean-exit' && reason !== 'memory-eviction'
}))
vi.mock('./window-broadcast', () => ({ broadcastToAllWindows: vi.fn() }))

class MockUtilityProcess extends EventEmitter {
  postMessage = vi.fn()
  kill = vi.fn(() => true)
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  pid = 4321
}

let worker: MockUtilityProcess

vi.mock('electron', () => ({
  app: { getPath: (name: string) => `/mock/${name}` },
  BrowserWindow: { getAllWindows: () => [] },
  utilityProcess: {
    fork: (...args: unknown[]) => {
      worker = new MockUtilityProcess()
      mockFork(...args)
      return worker
    }
  }
}))

vi.mock('@huggingface/transformers', () => {
  throw new Error('@huggingface/transformers should only load inside embedding-worker')
})

import {
  generateEmbedding,
  generateImageEmbedding,
  shutdownEmbeddingModel,
  stopEmbeddingModel
} from './embeddings'

const IMAGE = new Uint8Array([1, 2, 3])

/** The worker obeys the shutdown message and exits cleanly, as the real one does. */
function exitOnShutdown(): void {
  worker.postMessage.mockImplementation((message: { type: string }) => {
    if (message.type === 'shutdown') queueMicrotask(() => worker.emit('exit', 0))
  })
}

describe('embedding worker lifecycle', () => {
  beforeEach(() => {
    mockFork.mockReset()
  })

  // Runs before the quit test: the quit latch lasts for the whole process.
  it('forks again after a stop that is not a quit (AI turned off, then on)', async () => {
    const first = generateImageEmbedding(IMAGE)
    await vi.waitFor(() => expect(mockFork).toHaveBeenCalledTimes(1))
    worker.emit('message', { type: 'ready' })
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled())
    exitOnShutdown()

    await stopEmbeddingModel()
    await expect(first).resolves.toBeNull()

    const again = generateImageEmbedding(IMAGE)
    await vi.waitFor(() => expect(mockFork).toHaveBeenCalledTimes(2))
    exitOnShutdown()
    await stopEmbeddingModel()
    await expect(again).resolves.toBeNull()
  })

  it('does not fork a worker for embeds that arrive while the quit stops it, or after', async () => {
    const first = generateImageEmbedding(IMAGE)
    await vi.waitFor(() => expect(mockFork).toHaveBeenCalledTimes(1))
    worker.emit('message', { type: 'ready' })
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled())
    exitOnShutdown()

    const stopping = shutdownEmbeddingModel()
    // The image pass's next image while the worker is stopping, then one after it exited.
    const during = generateImageEmbedding(IMAGE)
    await stopping
    const after = generateImageEmbedding(IMAGE)
    const text = generateEmbedding('content long enough for embeddings')

    await expect(first).resolves.toBeNull()
    await expect(during).resolves.toBeNull()
    await expect(after).resolves.toBeNull()
    await expect(text).resolves.toBeNull()
    expect(mockFork).toHaveBeenCalledTimes(1)
  })
})
