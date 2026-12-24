import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Payload = {
  operation: 'pull'
  items: Array<{ itemId: string; type: string; itemOperation: 'create' | 'update' | 'delete' }>
}

const channel = vi.hoisted(() => ({
  handlers: [] as Array<(received: { payload: Payload }) => void>,
  /** Holds every `listen` answer until released, as main does before the listener is live. */
  answer: null as Promise<void> | null
}))

const mocks = vi.hoisted(() => ({
  commands: {
    syncGetStatus: vi.fn(),
    syncGetStorageBreakdown: vi.fn(),
    syncTrigger: vi.fn(),
    syncGetHistory: vi.fn(),
    syncPause: vi.fn(),
    syncResume: vi.fn(),
    syncGetNoteSyncState: vi.fn()
  },
  listeners: new Map<string, (event: { payload: unknown }) => void>()
}))

vi.mock('../../../generated/bindings', () => {
  const event = (name: string) => ({
    listen: vi.fn(async (handler: (event: { payload: unknown }) => void) => {
      await channel.answer
      mocks.listeners.set(name, handler)
      return () => mocks.listeners.delete(name)
    })
  })
  return {
    commands: mocks.commands,
    // A fresh event object per read: each subscription gets its own listener here, as it did before
    // subscribeToEvent shared one per event object (#7595). The tests drop main's listeners between
    // tests, and a subscription an earlier test left would otherwise hold the shared one.
    events: {
      get syncStatusChangedEvent() {
        return event('status')
      },
      get syncInitialSyncProgressEvent() {
        return event('progress')
      },
      get syncQueueClearedEvent() {
        return event('queue-cleared')
      },
      get syncClockSkewWarningEvent() {
        return event('clock-skew')
      },
      get syncSecurityWarningEvent() {
        return event('security-warning')
      },
      get syncCertificatePinFailedEvent() {
        return event('pin-failed')
      },
      get syncItemSyncedEvent() {
        return {
          listen: async (handler: (received: { payload: Payload }) => void) => {
            await channel.answer
            channel.handlers.push(handler)
            return () => {
              channel.handlers = channel.handlers.filter((h) => h !== handler)
            }
          }
        }
      }
    }
  }
})

import {
  onCertificatePinFailed,
  onClockSkewWarning,
  onInitialSyncProgress,
  onQueueCleared,
  onSecurityWarning,
  onSyncedRecords,
  onSyncStatusChanged,
  syncService
} from './sync-service'

const page = (...items: Payload['items']) => {
  for (const handler of channel.handlers) handler({ payload: { operation: 'pull', items } })
}
const task = (itemId: string, itemOperation: 'create' | 'update' | 'delete' = 'update') => ({
  itemId,
  type: 'task',
  itemOperation
})

beforeEach(() => {
  channel.handlers = []
  channel.answer = null
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

describe('onSyncedRecords', () => {
  it('coalesces three pages within 150 ms into one call per subscriber', async () => {
    const tasks = vi.fn()
    const projects = vi.fn()
    onSyncedRecords(['task'], tasks)
    onSyncedRecords(['project'], projects)
    await vi.advanceTimersByTimeAsync(0)

    page(task('t1'), { itemId: 'p1', type: 'project', itemOperation: 'create' })
    await vi.advanceTimersByTimeAsync(50)
    page(task('t2'))
    await vi.advanceTimersByTimeAsync(50)
    page(task('t3'))
    await vi.advanceTimersByTimeAsync(49)
    expect(tasks).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(tasks).toHaveBeenCalledTimes(1)
    expect(tasks).toHaveBeenCalledWith([task('t1'), task('t2'), task('t3')])
    expect(projects).toHaveBeenCalledTimes(1)
    expect(projects).toHaveBeenCalledWith([
      { itemId: 'p1', type: 'project', itemOperation: 'create' }
    ])
  })

  it('tells a record once, with its last operation', async () => {
    const callback = vi.fn()
    onSyncedRecords(['task'], callback)
    await vi.advanceTimersByTimeAsync(0)

    page(task('t1', 'create'), task('t2'))
    page(task('t1', 'delete'))
    await vi.advanceTimersByTimeAsync(150)

    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith([task('t2'), task('t1', 'delete')])
  })

  it('stays quiet for pages of other types, and hears every type when asked for all', async () => {
    const tasks = vi.fn()
    const all = vi.fn()
    onSyncedRecords(['task'], tasks)
    onSyncedRecords('all', all)
    await vi.advanceTimersByTimeAsync(0)

    page({ itemId: 'i1', type: 'inbox', itemOperation: 'create' })
    await vi.advanceTimersByTimeAsync(150)

    expect(tasks).not.toHaveBeenCalled()
    expect(all).toHaveBeenCalledWith([{ itemId: 'i1', type: 'inbox', itemOperation: 'create' }])
  })

  it('drops a pending call when the subscriber leaves', async () => {
    const callback = vi.fn()
    const stop = onSyncedRecords(['task'], callback)
    await vi.advanceTimersByTimeAsync(0)

    page(task('t1'))
    stop()
    await vi.advanceTimersByTimeAsync(150)

    expect(callback).not.toHaveBeenCalled()
  })

  // Tauri's `listen` goes live only when main answers it, and a page main sends before then
  // reaches nobody: the subscriber cannot tell which records it missed, so its owner reads again.
  it('tells the subscriber once the listener is live, so a page sent before then is read again', async () => {
    let release = (): void => undefined
    channel.answer = new Promise<void>((resolve) => {
      release = resolve
    })
    const callback = vi.fn()
    const onListening = vi.fn()
    onSyncedRecords(['task'], callback, onListening)

    page(task('t1'))
    await vi.advanceTimersByTimeAsync(150)
    expect(callback).not.toHaveBeenCalled()
    expect(onListening).not.toHaveBeenCalled()

    release()
    await vi.advanceTimersByTimeAsync(0)

    expect(onListening).toHaveBeenCalledTimes(1)
    expect(callback).not.toHaveBeenCalled()
  })
})

describe('sync-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.clear()
  })

  it('reads idle status and preserves a missing storage breakdown', async () => {
    mocks.commands.syncGetStatus.mockResolvedValueOnce({
      status: 'idle',
      pendingCount: 0,
      lastSyncAt: null
    })
    mocks.commands.syncGetStorageBreakdown.mockResolvedValueOnce(null)

    await expect(syncService.getStatus()).resolves.toMatchObject({
      status: 'idle',
      pendingCount: 0,
      lastSyncAt: undefined
    })
    await expect(syncService.getStorageBreakdown()).resolves.toBeNull()
    expect(mocks.commands.syncGetStatus).toHaveBeenCalledOnce()
    expect(mocks.commands.syncGetStorageBreakdown).toHaveBeenCalledOnce()
  })

  it('answers Sync Now in the contract union, keeping the blocked reason', async () => {
    mocks.commands.syncTrigger
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, reason: 'offline', error: null })

    await expect(syncService.triggerSync()).resolves.toEqual({ success: true })
    await expect(syncService.triggerSync()).resolves.toEqual({ success: false, reason: 'offline' })
  })

  it('delivers a status event with the absent fields Rust sent as null left undefined', async () => {
    const received = vi.fn()
    onSyncStatusChanged(received)
    await vi.waitFor(() => expect(mocks.listeners.has('status')).toBe(true))

    mocks.listeners.get('status')?.({
      payload: {
        status: 'error',
        pendingCount: 3,
        lastSyncAt: null,
        error: 'boom',
        errorCategory: 'server_error',
        offlineSince: null
      }
    })

    expect(received).toHaveBeenCalledWith({
      status: 'error',
      pendingCount: 3,
      lastSyncAt: undefined,
      error: 'boom',
      errorCategory: 'server_error',
      offlineSince: undefined
    })
  })

  it('delivers initial sync progress without a null item type', async () => {
    const received = vi.fn()
    onInitialSyncProgress(received)
    await vi.waitFor(() => expect(mocks.listeners.has('progress')).toBe(true))

    mocks.listeners.get('progress')?.({
      payload: { phase: 'notes', totalItems: 10, processedItems: 4, currentItemType: null }
    })

    expect(received).toHaveBeenCalledWith({ phase: 'notes', totalItems: 10, processedItems: 4 })
  })

  // `sync-context.test.tsx` mocks this module, so the wrappers' event names are proved only here.
  it.each([
    {
      wrapper: 'onSyncStatusChanged',
      subscribe: onSyncStatusChanged,
      event: 'status',
      payload: {
        status: 'error',
        pendingCount: 2,
        lastSyncAt: 1_700_000_000_000,
        error: 'boom',
        errorCategory: 'server_error',
        offlineSince: 1_700_000_001_000
      }
    },
    {
      wrapper: 'onInitialSyncProgress',
      subscribe: onInitialSyncProgress,
      event: 'progress',
      payload: { phase: 'tasks', totalItems: 10, processedItems: 4, currentItemType: 'task' }
    },
    {
      wrapper: 'onQueueCleared',
      subscribe: onQueueCleared,
      event: 'queue-cleared',
      payload: { itemCount: 7, duration: 420 }
    },
    {
      wrapper: 'onClockSkewWarning',
      subscribe: onClockSkewWarning,
      event: 'clock-skew',
      payload: { localTime: 1_700_000_000_000, serverTime: 1_700_000_900_000, skewSeconds: 900 }
    },
    {
      wrapper: 'onSecurityWarning',
      subscribe: onSecurityWarning,
      event: 'security-warning',
      payload: {
        itemId: 'n1',
        itemType: 'note',
        signerDeviceId: 'd1',
        reason: 'signature_verification_failed',
        attemptCount: 2,
        permanent: false
      }
    },
    {
      wrapper: 'onCertificatePinFailed',
      subscribe: onCertificatePinFailed,
      event: 'pin-failed',
      payload: { hostname: 'sync.example', actualHash: 'aa', expectedHashes: ['bb', 'cc'] }
    }
  ])('$wrapper listens to its own event and hands the payload on', async (row) => {
    const received = vi.fn()
    row.subscribe(received)
    await vi.advanceTimersByTimeAsync(0)

    expect([...mocks.listeners.keys()]).toEqual([row.event])
    mocks.listeners.get(row.event)?.({ payload: row.payload })

    expect(received).toHaveBeenCalledOnce()
    expect(received).toHaveBeenCalledWith(row.payload)
  })

  // Tauri's `listen` goes live only when main answers it; a status sent before then reached
  // nobody, so the provider reads the status again from `onListening` (#4270).
  it('runs the status onListening only once its listener is live', async () => {
    let release = (): void => undefined
    channel.answer = new Promise<void>((resolve) => {
      release = resolve
    })
    const onListening = vi.fn()
    onSyncStatusChanged(vi.fn(), onListening)

    await vi.advanceTimersByTimeAsync(150)
    expect(mocks.listeners.has('status')).toBe(false)
    expect(onListening).not.toHaveBeenCalled()

    release()
    await vi.advanceTimersByTimeAsync(0)

    expect(mocks.listeners.has('status')).toBe(true)
    expect(onListening).toHaveBeenCalledOnce()
  })
})
