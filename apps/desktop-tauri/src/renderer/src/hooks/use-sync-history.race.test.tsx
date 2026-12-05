import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SyncHistoryEntry } from '@memry/contracts/ipc-sync-ops'
import { useSyncHistory } from './use-sync-history'

const syncState = vi.hoisted(() => ({ lastSyncAt: null as number | null }))
const warn = vi.hoisted(() => vi.fn())

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

vi.mock('@/contexts/sync-context', () => ({
  useSync: () => ({ state: syncState })
}))

const getHistory = vi.hoisted(() => vi.fn())
vi.mock('@/services/sync-service', () => ({ syncService: { getHistory } }))

interface HistoryPage {
  entries: SyncHistoryEntry[]
  total: number
}

interface Deferred {
  resolve: (page: HistoryPage) => void
  reject: (error: Error) => void
}

const entry = (id: number): SyncHistoryEntry => ({
  id: `history-${id}`,
  type: 'push',
  itemCount: 1,
  durationMs: 10,
  createdAt: Date.now() - id * 1000
})

const page = (from: number, count: number, total: number): HistoryPage => ({
  entries: Array.from({ length: count }, (_, i) => entry(from + i)),
  total
})

let pending: Deferred[]

beforeEach(() => {
  syncState.lastSyncAt = null
  warn.mockClear()
  pending = []
  getHistory.mockReset()
  getHistory.mockImplementation(
    () =>
      new Promise<HistoryPage>((resolve, reject) => {
        pending.push({ resolve, reject })
      })
  )
  // No preload shim: the hook reads history through the sync service only.
  Object.assign(window, { api: {} })
})

describe('useSyncHistory request ordering', () => {
  it('loads the history through the sync service', async () => {
    const { result } = renderHook(() => useSyncHistory())
    await waitFor(() => expect(pending).toHaveLength(1))
    expect(getHistory).toHaveBeenCalledWith({ limit: 100, offset: 0 })

    await act(async () => pending[0].resolve(page(1, 2, 2)))

    expect(result.current.entries.map((e) => e.id)).toEqual(['history-1', 'history-2'])
    expect(result.current.total).toBe(2)
  })

  it('keeps the newest refetch when an older one lands last', async () => {
    const { result } = renderHook(() => useSyncHistory())
    await waitFor(() => expect(pending).toHaveLength(1))

    act(() => result.current.refresh())
    await waitFor(() => expect(pending).toHaveLength(2))

    await act(async () => pending[1].resolve(page(100, 3, 3)))
    await act(async () => pending[0].resolve(page(1, 5, 5)))

    expect(result.current.entries.map((e) => e.id)).toEqual([
      'history-100',
      'history-101',
      'history-102'
    ])
    expect(result.current.total).toBe(3)
    expect(result.current.isLoading).toBe(false)
  })

  it('stays loading while a newer fetch is in flight after an older one lands', async () => {
    const { result } = renderHook(() => useSyncHistory())
    await waitFor(() => expect(pending).toHaveLength(1))
    act(() => result.current.refresh())
    await waitFor(() => expect(pending).toHaveLength(2))

    await act(async () => pending[0].resolve(page(1, 5, 5)))
    expect(result.current.isLoading).toBe(true)
    expect(result.current.entries).toEqual([])

    await act(async () => pending[1].resolve(page(100, 3, 3)))
    expect(result.current.isLoading).toBe(false)
    expect(result.current.entries).toHaveLength(3)
  })

  it.each([
    { case: 'refresh after loadMore', order: ['loadMore', 'refresh'] },
    { case: 'loadMore during refresh', order: ['refresh', 'loadMore'] }
  ])('drops a page that lands on a replaced list ($case)', async ({ order }) => {
    const { result } = renderHook(() => useSyncHistory())
    await waitFor(() => expect(pending).toHaveLength(1))
    await act(async () => pending[0].resolve(page(1, 20, 40)))
    expect(result.current.hasMore).toBe(true)

    for (const start of order) {
      act(() => (start === 'loadMore' ? result.current.loadMore() : result.current.refresh()))
    }
    await waitFor(() => expect(pending).toHaveLength(3))
    const pageCall = order.indexOf('loadMore') + 1
    expect(getHistory.mock.calls[pageCall][0]).toEqual({ limit: 100, offset: 20 })

    // A sync added five newer rows: the refreshed list starts at -4, the old page 2 at 21.
    const refreshed = page(-4, 20, 45)
    await act(async () => pending[3 - pageCall].resolve(refreshed))
    await act(async () => pending[pageCall].resolve(page(21, 20, 40)))

    // Showing the next page reveals any rows the stale page appended.
    act(() => result.current.loadMore())
    const ids = result.current.entries.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(refreshed.entries.map((e) => e.id))

    // The stale page did not move the next offset: the list fetches offset 20 of the new list.
    await waitFor(() => expect(pending).toHaveLength(4))
    expect(getHistory).toHaveBeenLastCalledWith({ limit: 100, offset: 20 })
  })

  it('logs a failed fetch with its offset and keeps the shown list', async () => {
    const { result } = renderHook(() => useSyncHistory())
    await waitFor(() => expect(pending).toHaveLength(1))
    await act(async () => pending[0].resolve(page(1, 2, 2)))

    act(() => result.current.refresh())
    await waitFor(() => expect(pending).toHaveLength(2))
    await act(async () => pending[1].reject(new Error('ipc failed')))

    expect(result.current.entries).toHaveLength(2)
    expect(result.current.isLoading).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      'sync history fetch failed',
      expect.objectContaining({ offset: 0, append: false }),
      expect.any(Error)
    )
  })
})
