import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getStats: vi.fn(),
  list: vi.fn(),
  snooze: vi.fn(),
  unsnooze: vi.fn(),
  callbacks: {} as Record<string, Array<(event?: unknown) => void>>
}))

function subscribe(name: string, cb: (event?: unknown) => void): () => void {
  mocks.callbacks[name] ??= []
  mocks.callbacks[name].push(cb)
  return () => {
    const arr = mocks.callbacks[name]
    if (!arr) return
    const idx = arr.indexOf(cb)
    if (idx >= 0) arr.splice(idx, 1)
  }
}

vi.mock('@/services/inbox-service', () => ({
  inboxService: {
    getStats: mocks.getStats,
    list: mocks.list,
    snooze: mocks.snooze,
    unsnooze: mocks.unsnooze
  },
  onInboxCaptured: (cb: (event?: unknown) => void) => subscribe('captured', cb),
  onInboxUpdated: (cb: (event?: unknown) => void) => subscribe('updated', cb),
  onInboxArchived: (cb: (event?: unknown) => void) => subscribe('archived', cb),
  onInboxFiled: (cb: (event?: unknown) => void) => subscribe('filed', cb),
  onInboxSnoozed: (cb: (event?: unknown) => void) => subscribe('snoozed', cb),
  onInboxSnoozeDue: (cb: (event?: unknown) => void) => subscribe('snoozeDue', cb),
  onInboxTranscriptionComplete: (cb: (event?: unknown) => void) => subscribe('transcription', cb),
  onInboxMetadataComplete: (cb: (event?: unknown) => void) => subscribe('metadata', cb)
}))

import { useInboxBadgeCount } from './use-inbox-queries'
import { useSnoozeInboxItem, useUnsnoozeInboxItem } from './use-inbox-mutations'

function createWrapper(
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}

describe('useInboxBadgeCount', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.callbacks = {}
  })

  it('uses inbox_get_stats with zero inbox_list calls when there are no reminders', async () => {
    mocks.getStats.mockResolvedValue({
      totalItems: 142,
      itemsByType: { note: 100, link: 42, reminder: 0 }
    })

    const { result } = renderHook(() => useInboxBadgeCount(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current).toBe(142))
    expect(mocks.getStats).toHaveBeenCalledTimes(1)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('subtracts viewed reminders by fetching only reminder rows when reminders exist', async () => {
    mocks.getStats.mockResolvedValue({
      totalItems: 5,
      itemsByType: { note: 2, reminder: 3 }
    })
    mocks.list.mockResolvedValue({
      items: [
        { id: 'r1', type: 'reminder', viewedAt: undefined },
        { id: 'r2', type: 'reminder', viewedAt: new Date('2026-12-01T00:00:00Z') },
        { id: 'r3', type: 'reminder', viewedAt: new Date('2026-12-02T00:00:00Z') }
      ],
      total: 3,
      hasMore: false
    })

    const { result } = renderHook(() => useInboxBadgeCount(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current).toBe(3))
    expect(mocks.list).toHaveBeenCalledTimes(1)
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'reminder', includeSnoozed: false })
    )
  })

  it('updates live on capture, archive, snooze, and snooze-due events', async () => {
    let total = 4
    mocks.getStats.mockImplementation(async () => ({
      totalItems: total,
      itemsByType: { note: total }
    }))

    const { result } = renderHook(() => useInboxBadgeCount(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current).toBe(4))

    total = 5
    act(() => {
      for (const cb of mocks.callbacks.captured ?? []) cb()
    })
    await waitFor(() => expect(result.current).toBe(5))

    total = 4
    act(() => {
      for (const cb of mocks.callbacks.archived ?? []) cb({ id: 'i1' })
    })
    await waitFor(() => expect(result.current).toBe(4))

    total = 3
    act(() => {
      for (const cb of mocks.callbacks.snoozed ?? []) cb()
    })
    await waitFor(() => expect(result.current).toBe(3))

    total = 4
    act(() => {
      for (const cb of mocks.callbacks.snoozeDue ?? []) cb()
    })
    await waitFor(() => expect(result.current).toBe(4))
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('refreshes stats on remote onInboxUpdated even when hasReminders is false', async () => {
    let total = 10
    mocks.getStats.mockImplementation(async () => ({
      totalItems: total,
      itemsByType: { note: total, reminder: 0 }
    }))

    const { result } = renderHook(() => useInboxBadgeCount(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current).toBe(10))

    // Remote sync emits inbox:updated (e.g., remote archive/unarchive/unsnooze).
    total = 11
    act(() => {
      for (const cb of mocks.callbacks.updated ?? []) cb({ id: 'remote-1', changes: {} })
    })
    await waitFor(() => expect(result.current).toBe(11))
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('updates badge count when useUnsnoozeInboxItem or useSnoozeInboxItem invalidates inbox stats', async () => {
    let total = 3
    mocks.getStats.mockImplementation(async () => ({
      totalItems: total,
      itemsByType: { note: total, reminder: 0 }
    }))
    mocks.unsnooze.mockResolvedValue({ success: true })
    mocks.snooze.mockResolvedValue({ success: true })

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    const wrapper = createWrapper(queryClient)

    const { result } = renderHook(
      () => ({
        count: useInboxBadgeCount(),
        unsnooze: useUnsnoozeInboxItem(),
        snooze: useSnoozeInboxItem()
      }),
      { wrapper }
    )
    await waitFor(() => expect(result.current.count).toBe(3))

    total = 4
    await act(async () => {
      await result.current.unsnooze.mutateAsync('item-1')
    })
    await waitFor(() => expect(result.current.count).toBe(4))

    total = 3
    await act(async () => {
      await result.current.snooze.mutateAsync({ itemId: 'item-1', snoozeUntil: '2026-12-30' })
    })
    await waitFor(() => expect(result.current.count).toBe(3))
  })

  it('caps reminder query limit at backend max 200 even when reminderTotal exceeds 200', async () => {
    mocks.getStats.mockResolvedValue({
      totalItems: 260,
      itemsByType: { note: 10, reminder: 250 }
    })
    mocks.list.mockResolvedValue({
      items: Array.from({ length: 200 }, (_, idx) => ({
        id: `r-${idx}`,
        type: 'reminder',
        viewedAt: idx < 5 ? new Date('2026-12-01T00:00:00Z') : undefined
      })),
      total: 250,
      hasMore: true
    })

    const { result } = renderHook(() => useInboxBadgeCount(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current).toBe(255))
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'reminder', includeSnoozed: false, limit: 200 })
    )
  })
})
