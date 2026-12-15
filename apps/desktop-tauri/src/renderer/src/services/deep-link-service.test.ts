import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  deepLinkTakePendingLink: vi.fn(),
  listeners: [] as Array<(event: { payload: unknown }) => void>
}))

vi.mock('../lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))

vi.mock('../../../generated/bindings', () => ({
  commands: { deepLinkTakePendingLink: mocks.deepLinkTakePendingLink },
  events: {
    deepLinkOpenRequestedEvent: {
      listen: vi.fn(async (handler: (event: { payload: unknown }) => void) => {
        mocks.listeners.push(handler)
        return () => undefined
      })
    }
  }
}))

import { onDeepLinkOpenRequested } from './deep-link-service'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const emit = (url: string) => {
  for (const listener of mocks.listeners) listener({ payload: { url } })
}

describe('onDeepLinkOpenRequested', () => {
  const stops: Array<() => void> = []

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.length = 0
  })

  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
  })

  it('opens the link a cold start left pending once the listener is live', async () => {
    mocks.deepLinkTakePendingLink.mockResolvedValueOnce('memry://note/n1').mockResolvedValue(null)
    const opened = vi.fn()

    stops.push(onDeepLinkOpenRequested(opened))
    await flush()

    expect(opened).toHaveBeenCalledExactlyOnceWith('memry://note/n1')
  })

  it('opens a link that arrives while listening and clears the held one', async () => {
    mocks.deepLinkTakePendingLink.mockResolvedValue(null)
    const opened = vi.fn()
    stops.push(onDeepLinkOpenRequested(opened))
    await flush()

    emit('memry://journal/2026-01-02')
    await flush()

    expect(opened).toHaveBeenCalledExactlyOnceWith('memry://journal/2026-01-02')
    expect(mocks.deepLinkTakePendingLink).toHaveBeenCalledTimes(2)
  })

  it('opens nothing after unsubscribing before the pending link arrives', async () => {
    mocks.deepLinkTakePendingLink.mockResolvedValue('memry://task/t1')
    const opened = vi.fn()

    onDeepLinkOpenRequested(opened)()
    await flush()

    expect(opened).not.toHaveBeenCalled()
  })

  it('opens nothing when the pending link cannot be read', async () => {
    mocks.deepLinkTakePendingLink.mockRejectedValue(new Error('ipc down'))
    const opened = vi.fn()

    stops.push(onDeepLinkOpenRequested(opened))
    await flush()

    expect(opened).not.toHaveBeenCalled()
  })
})
