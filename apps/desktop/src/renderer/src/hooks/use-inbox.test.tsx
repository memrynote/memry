/**
 * useInbox Hook Tests (T497-T499)
 *
 * Tests for inbox hooks: useInboxList, useCapture*, useFileItem, useSnoozeItem
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { SettingsModalProvider } from '@/contexts/settings-modal-context'
import { QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import {
  useInboxList,
  useInboxItem,
  useInboxStats,
  useCaptureText,
  useCaptureLink,
  useArchiveInboxItem,
  useFileInboxItem,
  useSnoozeInboxItem,
  useUnsnoozeInboxItem,
  useInboxOperations
} from './use-inbox'
import {
  createTestQueryClient,
  setupHookTestEnvironment,
  cleanupHookTestEnvironment
} from '@tests/utils/hook-test-wrapper'
import { commands, type InboxItemView, type InboxStatsView } from '../../../generated/bindings'

// ============================================================================
// Test Setup
// ============================================================================

function inboxItem(overrides: Partial<InboxItemView> = {}): InboxItemView {
  return {
    id: 'item-1',
    type: 'note',
    title: 'Test Item',
    content: 'Test content',
    createdAt: '2026-05-12T12:00:00.000Z',
    modifiedAt: '2026-05-12T13:00:00.000Z',
    filedAt: null,
    filedTo: null,
    filedAction: null,
    snoozedUntil: null,
    snoozeReason: null,
    viewedAt: null,
    archivedAt: null,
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
    isStale: false,
    ...overrides
  }
}

describe('useInboxList', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  // ==========================================================================
  // T497: useInboxList - load and filter items
  // ==========================================================================

  describe('T497: load and filter items', () => {
    it('should load inbox items', async () => {
      const mockItems = [
        inboxItem({ id: 'item-1', title: 'Item 1' }),
        inboxItem({ id: 'item-2', title: 'Item 2' })
      ]

      vi.mocked(commands.inboxList).mockResolvedValue({
        items: mockItems,
        total: 2,
        hasMore: false
      })

      const { result } = renderHook(() => useInboxList(), { wrapper })

      expect(result.current.isLoading).toBe(true)

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.items).toHaveLength(2)
      expect(result.current.total).toBe(2)
      expect(result.current.hasMore).toBe(false)
    })

    it('should filter by type', async () => {
      vi.mocked(commands.inboxList).mockResolvedValue({
        items: [inboxItem({ type: 'link' })],
        total: 1,
        hasMore: false
      })

      const { result } = renderHook(() => useInboxList({ type: 'link' }), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(commands.inboxList).toHaveBeenCalledWith(expect.objectContaining({ type: 'link' }))
    })

    it('should support infinite scroll (loadMore)', async () => {
      const firstPage = [inboxItem({ id: 'item-1' })]
      const secondPage = [inboxItem({ id: 'item-2' })]

      vi.mocked(commands.inboxList)
        .mockResolvedValueOnce({ items: firstPage, total: 2, hasMore: true })
        .mockResolvedValueOnce({ items: secondPage, total: 2, hasMore: false })

      const { result } = renderHook(() => useInboxList({ limit: 1 }), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.hasMore).toBe(true)

      act(() => {
        result.current.loadMore()
      })

      await waitFor(() => {
        expect(result.current.items).toHaveLength(2)
      })

      expect(result.current.hasMore).toBe(false)
    })

    it('should handle load errors', async () => {
      vi.mocked(commands.inboxList).mockRejectedValue(new Error('Failed to load inbox'))

      const { result } = renderHook(() => useInboxList(), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.error).toBeTruthy()
      expect(result.current.items).toEqual([])
    })

    it('should refetch items', async () => {
      vi.mocked(commands.inboxList).mockResolvedValue({
        items: [],
        total: 0,
        hasMore: false
      })

      const { result } = renderHook(() => useInboxList(), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(commands.inboxList).toHaveBeenCalledTimes(1)

      act(() => {
        result.current.refetch()
      })

      await waitFor(() => {
        expect(commands.inboxList).toHaveBeenCalledTimes(2)
      })
    })
  })
})

// ============================================================================
// useInboxItem Tests
// ============================================================================

describe('useInboxItem', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('should load a single inbox item', async () => {
    // `inbox_get` answers the command's view (ISO dates); the hook gets Electron's `InboxItem`.
    const view = inboxItem()
    const { archivedAt: _archivedAt, ...fields } = view

    vi.mocked(commands.inboxGet).mockResolvedValue(view)

    const { result } = renderHook(() => useInboxItem('item-1'), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.item).toEqual({
      ...fields,
      createdAt: new Date('2026-05-12T12:00:00.000Z'),
      modifiedAt: new Date('2026-05-12T13:00:00.000Z')
    })
    expect(commands.inboxGet).toHaveBeenCalledWith('item-1')
  })

  it('should not fetch when id is null', async () => {
    const { result } = renderHook(() => useInboxItem(null), { wrapper })

    // Wait a tick
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(commands.inboxGet).not.toHaveBeenCalled()
    expect(result.current.item).toBeNull()
  })
})

// ============================================================================
// useInboxStats Tests
// ============================================================================

describe('useInboxStats', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('should load inbox stats', async () => {
    const mockStats: InboxStatsView = {
      totalItems: 10,
      itemsByType: { link: 6, note: 4 },
      staleCount: 2,
      snoozedCount: 1,
      processedToday: 3,
      capturedToday: 4,
      avgTimeToProcess: 15,
      capturedThisWeek: 8,
      processedThisWeek: 5,
      captureProcessRatio: 1.6,
      ageDistribution: { fresh: 5, aging: 3, stale: 2 },
      oldestItemDays: 12,
      currentStreak: 2
    }

    vi.spyOn(commands, 'inboxGetStats').mockResolvedValue(mockStats)

    const { result } = renderHook(() => useInboxStats(), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.stats).toEqual(mockStats)
  })
})

// ============================================================================
// T498: useCapture* Tests
// ============================================================================

describe('useCaptureText', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  describe('T498: capture text', () => {
    it('should capture text content', async () => {
      vi.mocked(commands.inboxCaptureText).mockResolvedValue({
        success: true,
        item: inboxItem({ type: 'text', content: 'Captured text' })
      })

      const { result } = renderHook(() => useCaptureText(), { wrapper })

      await act(async () => {
        await result.current.mutateAsync({ content: 'Captured text' })
      })

      expect(commands.inboxCaptureText).toHaveBeenCalledWith({ content: 'Captured text' })
    })

    it('should handle capture errors', async () => {
      vi.mocked(commands.inboxCaptureText).mockRejectedValue(new Error('Capture failed'))

      const { result } = renderHook(() => useCaptureText(), { wrapper })

      await expect(
        act(async () => {
          await result.current.mutateAsync({ content: 'Will fail' })
        })
      ).rejects.toThrow('Capture failed')
    })
  })
})

describe('useCaptureLink', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  describe('T498: capture link', () => {
    it('should capture a link', async () => {
      vi.mocked(commands.inboxCaptureLink).mockResolvedValue({
        success: true,
        item: inboxItem({ type: 'link', sourceUrl: 'https://example.com' })
      })

      const { result } = renderHook(() => useCaptureLink(), { wrapper })

      await act(async () => {
        await result.current.mutateAsync({ url: 'https://example.com' })
      })

      expect(commands.inboxCaptureLink).toHaveBeenCalledWith({ url: 'https://example.com' })
    })
  })
})

// ============================================================================
// T499: useFileItem and useSnoozeItem Tests
// ============================================================================

describe('useFileInboxItem', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  describe('T499: file item to folder', () => {
    it('should file an item to a folder', async () => {
      vi.mocked(commands.inboxFile).mockResolvedValue({
        success: true,
        filedTo: 'projects',
        noteId: 'note-123'
      })

      const { result } = renderHook(() => useFileInboxItem(), { wrapper })

      await act(async () => {
        await result.current.mutateAsync({
          itemId: 'item-1',
          destination: { type: 'folder', path: 'projects' }
        })
      })

      expect(commands.inboxFile).toHaveBeenCalledWith({
        itemId: 'item-1',
        destination: { type: 'folder', path: 'projects' }
      })
    })

    it('should handle filing errors', async () => {
      vi.mocked(commands.inboxFile).mockRejectedValue(new Error('Filing failed'))

      const { result } = renderHook(() => useFileInboxItem(), { wrapper })

      await expect(
        act(async () => {
          await result.current.mutateAsync({
            itemId: 'item-1',
            destination: { type: 'folder', path: 'projects' }
          })
        })
      ).rejects.toThrow('Filing failed')
    })
  })
})

describe('useArchiveInboxItem', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('should archive an item', async () => {
    vi.mocked(commands.inboxArchive).mockResolvedValue({ success: true })

    const { result } = renderHook(() => useArchiveInboxItem(), { wrapper })

    await act(async () => {
      await result.current.mutateAsync('item-1')
    })

    expect(commands.inboxArchive).toHaveBeenCalledWith('item-1')
  })
})

describe('useSnoozeInboxItem', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  describe('T499: snooze item', () => {
    it('should snooze an item until a specific date', async () => {
      vi.mocked(commands.inboxSnooze).mockResolvedValue({ success: true, item: null })

      const { result } = renderHook(() => useSnoozeInboxItem(), { wrapper })

      const snoozeUntil = '2026-01-10T09:00:00Z'

      await act(async () => {
        await result.current.mutateAsync({ itemId: 'item-1', snoozeUntil })
      })

      expect(commands.inboxSnooze).toHaveBeenCalledWith({ itemId: 'item-1', snoozeUntil })
    })
  })
})

describe('useUnsnoozeInboxItem', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  describe('T499: unsnooze item', () => {
    it('should unsnooze an item', async () => {
      vi.mocked(commands.inboxUnsnooze).mockResolvedValue({ success: true, item: null })

      const { result } = renderHook(() => useUnsnoozeInboxItem(), { wrapper })

      await act(async () => {
        await result.current.mutateAsync('item-1')
      })

      expect(commands.inboxUnsnooze).toHaveBeenCalledWith('item-1')
    })
  })
})

// ============================================================================
// useInboxOperations Tests
// ============================================================================

describe('useInboxOperations', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    setupHookTestEnvironment()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    cleanupHookTestEnvironment()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <SettingsModalProvider>{children}</SettingsModalProvider>
    </QueryClientProvider>
  )

  it('should provide all inbox operations', async () => {
    const { result } = renderHook(() => useInboxOperations(), { wrapper })

    // Check that all operations are available
    expect(result.current.captureText).toBeDefined()
    expect(result.current.captureLink).toBeDefined()
    expect(result.current.updateItem).toBeDefined()
    expect(result.current.archiveItem).toBeDefined()
    expect(result.current.fileItem).toBeDefined()
    expect(result.current.snoozeItem).toBeDefined()
    expect(result.current.unsnoozeItem).toBeDefined()
    expect(result.current.addTag).toBeDefined()
    expect(result.current.removeTag).toBeDefined()
    expect(result.current.bulkArchive).toBeDefined()
    expect(result.current.bulkTag).toBeDefined()
  })

  it('should capture text through operations hook', async () => {
    vi.mocked(commands.inboxCaptureText).mockResolvedValue({
      success: true,
      item: inboxItem()
    })

    const { result } = renderHook(() => useInboxOperations(), { wrapper })

    await act(async () => {
      await result.current.captureText({ content: 'Test' })
    })

    expect(commands.inboxCaptureText).toHaveBeenCalled()
  })

  it('should archive item through operations hook', async () => {
    vi.mocked(commands.inboxArchive).mockResolvedValue({ success: true })

    const { result } = renderHook(() => useInboxOperations(), { wrapper })

    await act(async () => {
      await result.current.archiveItem('item-1')
    })

    expect(commands.inboxArchive).toHaveBeenCalledWith('item-1')
  })
})
