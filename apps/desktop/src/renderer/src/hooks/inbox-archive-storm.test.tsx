import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commands, events, type InboxItemView } from '../../../generated/bindings'
import {
  useInboxArchived,
  useInboxJobs,
  useInboxList,
  useDeletePermanentInboxItem,
  useUnarchiveInboxItem
} from './use-inbox'

function makeInboxView(id: string, index: number): InboxItemView {
  const ts = new Date(Date.UTC(2026, 4, 10, 12, 0, 0) - index * 60_000).toISOString()
  return {
    id,
    type: 'note',
    title: `Item ${id}`,
    content: `Content for ${id}`,
    createdAt: ts,
    modifiedAt: ts,
    filedAt: null,
    filedTo: null,
    filedAction: null,
    snoozedUntil: null,
    snoozeReason: null,
    viewedAt: null,
    archivedAt: ts,
    processingStatus: 'complete',
    processingError: null,
    metadata: null,
    attachmentPath: null,
    attachmentUrl: null,
    thumbnailPath: null,
    thumbnailUrl: null,
    transcription: null,
    transcriptionStatus: null,
    sourceUrl: null,
    sourceTitle: null,
    captureSource: 'quick-capture',
    tags: [],
    isStale: false
  }
}

function emitInboxArchived(id: string): void {
  for (const [notify] of vi.mocked(events.inboxArchivedEvent.listen).mock.calls) {
    notify({ event: 'inbox-archived-event', id: 1, payload: { id } })
  }
}

describe('Inbox archive storm prevention and cache patching', () => {
  let queryClient: QueryClient
  let activeItems: InboxItemView[]
  let archivedItems: InboxItemView[]

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  beforeEach(() => {
    vi.clearAllMocks()
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 } }
    })
    activeItems = Array.from({ length: 50 }, (_, i) => makeInboxView(`active-${i}`, i))
    archivedItems = Array.from({ length: 550 }, (_, i) => makeInboxView(`arch-${i}`, i + 100))

    vi.mocked(commands.inboxList).mockImplementation(async (input) => {
      const offset = input?.offset ?? 0
      const limit = input?.limit ?? 50
      const slice = activeItems.slice(offset, offset + limit)
      return {
        items: slice,
        total: activeItems.length,
        hasMore: offset + slice.length < activeItems.length
      }
    })

    vi.mocked(commands.inboxListArchived).mockImplementation(async (input) => {
      const offset = input?.offset ?? 0
      const limit = input?.limit ?? 50
      const slice = archivedItems.slice(offset, offset + limit)
      return {
        items: slice,
        total: archivedItems.length,
        hasMore: offset + slice.length < archivedItems.length
      }
    })

    vi.mocked(commands.inboxGetJobs).mockResolvedValue({ jobs: [] })
    vi.mocked(commands.inboxGetSnoozed).mockResolvedValue([])
    vi.mocked(commands.inboxGetStats).mockResolvedValue({
      totalItems: activeItems.length,
      itemsByType: { note: activeItems.length },
      staleCount: 0,
      snoozedCount: 0,
      processedToday: 1,
      capturedToday: 2,
      avgTimeToProcess: 10,
      capturedThisWeek: 5,
      processedThisWeek: 4,
      captureProcessRatio: 0.8,
      ageDistribution: { fresh: activeItems.length, aging: 0, stale: 0 },
      oldestItemDays: 1,
      currentStreak: 3
    })
    vi.mocked(commands.inboxUnarchive).mockResolvedValue({ success: true, error: null })
    vi.mocked(commands.inboxDeletePermanent).mockResolvedValue({ success: true, error: null })
  })

  it('dedupes default and includeSnoozed=false list queries and fires <= 2 IPCs on archive event with 11 archived pages loaded', async () => {
    const { result } = renderHook(
      () => {
        const listA = useInboxList()
        const listB = useInboxList({ includeSnoozed: false })
        const listC = useInboxList()
        const jobs = useInboxJobs(listA.items.map((item) => item.id))
        const archived = useInboxArchived({ search: undefined })
        return { listA, listB, listC, jobs, archived }
      },
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.listA.items).toHaveLength(50)
      expect(result.current.archived.items).toHaveLength(50)
    })

    // All three list hooks (`{}` and `{ includeSnoozed: false }`) share one IPC call.
    expect(commands.inboxList).toHaveBeenCalledTimes(1)

    // Load 10 additional archived pages -> 11 pages / 550 items total.
    for (let page = 1; page < 11; page++) {
      await act(async () => {
        result.current.archived.loadMore()
      })
      await waitFor(() => {
        expect(result.current.archived.items).toHaveLength((page + 1) * 50)
      })
    }

    vi.mocked(commands.inboxList).mockClear()
    vi.mocked(commands.inboxListArchived).mockClear()
    vi.mocked(commands.inboxGetJobs).mockClear()
    vi.mocked(commands.inboxGetSnoozed).mockClear()
    vi.mocked(commands.inboxGetStats).mockClear()

    // Single archive event for an active item: patches caches in place without refetching 11 pages.
    act(() => {
      emitInboxArchived('active-1')
    })

    await waitFor(() => {
      expect(result.current.listA.items).toHaveLength(49)
      expect(result.current.listB.items).toHaveLength(49)
      expect(result.current.archived.items).toHaveLength(551)
    })

    expect(result.current.archived.items[0]?.id).toBe('active-1')
    expect(result.current.listA.total).toBe(49)
    expect(result.current.archived.total).toBe(551)

    const totalIpcOnArchive =
      vi.mocked(commands.inboxList).mock.calls.length +
      vi.mocked(commands.inboxListArchived).mock.calls.length +
      vi.mocked(commands.inboxGetJobs).mock.calls.length +
      vi.mocked(commands.inboxGetSnoozed).mock.calls.length +
      vi.mocked(commands.inboxGetStats).mock.calls.length

    expect(commands.inboxList).not.toHaveBeenCalled()
    expect(commands.inboxListArchived).not.toHaveBeenCalled()
    expect(commands.inboxGetSnoozed).not.toHaveBeenCalled()
    expect(totalIpcOnArchive).toBeLessThanOrEqual(2)

    // Re-emitting the same archived id is idempotent (no duplicate prepend or double decrement).
    act(() => {
      emitInboxArchived('active-1')
    })
    expect(result.current.archived.items).toHaveLength(551)
    expect(result.current.archived.items.filter((i) => i.id === 'active-1')).toHaveLength(1)
  })

  it('fetches only a single limit=1 head item when archiving an item outside loaded active pages', async () => {
    const { result } = renderHook(
      () => {
        const list = useInboxList()
        const archived = useInboxArchived()
        return { list, archived }
      },
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.list.items).toHaveLength(50)
      expect(result.current.archived.items).toHaveLength(50)
    })

    // Load 2 more pages -> 3 pages / 150 archived items.
    for (let page = 1; page < 3; page++) {
      await act(async () => {
        result.current.archived.loadMore()
      })
      await waitFor(() => {
        expect(result.current.archived.items).toHaveLength((page + 1) * 50)
      })
    }

    vi.mocked(commands.inboxList).mockClear()
    vi.mocked(commands.inboxListArchived).mockClear()

    // Simulate a remote archive of an item not present in active page 0.
    const remoteArchived = makeInboxView('remote-999', -1)
    archivedItems = [remoteArchived, ...archivedItems]

    act(() => {
      emitInboxArchived('remote-999')
    })

    await waitFor(() => {
      expect(result.current.archived.items[0]?.id).toBe('remote-999')
    })

    expect(commands.inboxList).not.toHaveBeenCalled()
    expect(commands.inboxListArchived).toHaveBeenCalledTimes(1)
    expect(commands.inboxListArchived).toHaveBeenCalledWith({ offset: 0, limit: 1 })
    expect(result.current.archived.items).toHaveLength(151)
  })

  it('patches archived pages in place on unarchive and permanent delete without refetching all pages', async () => {
    const { result } = renderHook(
      () => {
        const archived = useInboxArchived()
        const unarchive = useUnarchiveInboxItem()
        const deletePermanent = useDeletePermanentInboxItem()
        return { archived, unarchive, deletePermanent }
      },
      { wrapper }
    )

    await waitFor(() => expect(result.current.archived.items).toHaveLength(50))
    await act(async () => {
      result.current.archived.loadMore()
    })
    await waitFor(() => expect(result.current.archived.items).toHaveLength(100))

    vi.mocked(commands.inboxListArchived).mockClear()

    await act(async () => {
      await result.current.unarchive.mutateAsync('arch-0')
    })
    await waitFor(() => {
      expect(result.current.archived.items).toHaveLength(99)
    })
    expect(result.current.archived.items.some((i) => i.id === 'arch-0')).toBe(false)
    expect(commands.inboxListArchived).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.deletePermanent.mutateAsync('arch-1')
    })
    await waitFor(() => {
      expect(result.current.archived.items).toHaveLength(98)
    })
    expect(result.current.archived.items.some((i) => i.id === 'arch-1')).toBe(false)
    expect(commands.inboxListArchived).not.toHaveBeenCalled()
  })

  it('handles a rapid burst of 10 archive events accurately with 0 list/archived refetches', async () => {
    const { result } = renderHook(
      () => {
        const list = useInboxList()
        const archived = useInboxArchived()
        return { list, archived }
      },
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.list.items).toHaveLength(50)
      expect(result.current.archived.items).toHaveLength(50)
    })

    vi.mocked(commands.inboxList).mockClear()
    vi.mocked(commands.inboxListArchived).mockClear()

    act(() => {
      for (let i = 0; i < 10; i++) {
        emitInboxArchived(`active-${i}`)
      }
    })

    await waitFor(() => {
      expect(result.current.list.items).toHaveLength(40)
      expect(result.current.archived.items).toHaveLength(60)
    })

    expect(commands.inboxList).not.toHaveBeenCalled()
    expect(commands.inboxListArchived).not.toHaveBeenCalled()
  })
})
