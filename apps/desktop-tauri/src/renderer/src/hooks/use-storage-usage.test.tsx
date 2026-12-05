import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useStorageUsage } from './use-storage-usage'

const getStorageBreakdown = vi.hoisted(() => vi.fn())

vi.mock('@/services/sync-service', () => ({
  syncService: { getStorageBreakdown }
}))

const breakdown = {
  used: 1536,
  limit: 4096,
  breakdown: { notes: 1024, attachments: 256, crdt: 128, other: 128 }
}

describe('useStorageUsage', () => {
  beforeEach(() => {
    getStorageBreakdown.mockReset()
    // Step 43 deletes the ported-api shim, so the hook must not reach for window.api.
    Reflect.deleteProperty(window, 'api')
  })

  it('loads the breakdown through the sync service on mount', async () => {
    getStorageBreakdown.mockResolvedValue(breakdown)

    const { result } = renderHook(() => useStorageUsage())

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.data).toEqual(breakdown)
    expect(result.current.error).toBeNull()
  })

  it('refresh reads the breakdown again through the sync service', async () => {
    getStorageBreakdown.mockResolvedValueOnce(breakdown).mockResolvedValueOnce({
      ...breakdown,
      used: 2048
    })

    const { result } = renderHook(() => useStorageUsage())
    await waitFor(() => expect(result.current.data?.used).toBe(1536))

    await act(() => result.current.refresh())

    expect(result.current.data?.used).toBe(2048)
    expect(getStorageBreakdown).toHaveBeenCalledTimes(2)
  })
})
