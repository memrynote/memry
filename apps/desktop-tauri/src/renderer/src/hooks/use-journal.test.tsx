/**
 * useJournal Hook Tests (T494-T496)
 *
 * Tests for journal hooks: useJournalEntry, useJournalHeatmap, useMonthEntries
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import {
  useJournalEntry,
  useJournalHeatmap,
  useMonthEntries,
  useYearStats,
  useDayContext
} from './use-journal'
import { createTestQueryClient, createMockJournalEntry } from '@tests/utils/hook-test-wrapper'
import { mockJournalCommands } from '@tests/utils/journal-commands'

const templates = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/services/templates-service', () => ({ getTemplate: templates.get }))

// ============================================================================
// Test Setup
// ============================================================================

let journal: ReturnType<typeof mockJournalCommands>

describe('useJournalEntry', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    vi.useFakeTimers()
    journal = mockJournalCommands()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    vi.restoreAllMocks()
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  // ==========================================================================
  // T494: useJournalEntry - load and manage entry
  // ==========================================================================

  describe('T494: load and manage entry', () => {
    it('should load journal entry for a date', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03', content: 'Test entry' })

      journal.getEntry.mockResolvedValue(mockEntry)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      expect(result.current.isLoading).toBe(true)

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.entry).toEqual(mockEntry)
      expect(result.current.error).toBeNull()
      expect(result.current.loadedForDate).toBe('2026-01-03')
    })

    it('should return null for non-existent entry', async () => {
      journal.getEntry.mockResolvedValue(null)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.entry).toBeNull()
      expect(result.current.loadedForDate).toBe('2026-01-03')
    })

    it('should create a missing entry from the default journal template', async () => {
      const createdEntry = createMockJournalEntry({
        date: '2026-01-03',
        content: '# 2026-01-03\n\nSaturday\n\n2026-01-03',
        tags: ['reflection']
      })

      journal.getEntry.mockResolvedValue(null)
      journal.getJournalSettings.mockResolvedValue({
        defaultTemplate: 'daily-reflection',
        showSchedule: true,
        showTasks: true,
        showAIConnections: true,
        showStatsFooter: false
      })
      templates.get.mockResolvedValue({
        id: 'daily-reflection',
        name: 'Daily Reflection',
        description: 'Reflect on the day',
        icon: null,
        isBuiltIn: true,
        tags: ['reflection'],
        properties: [{ name: 'mood', type: 'select', value: 'neutral' }],
        content: '# {{date:YYYY-MM-DD}}\n\n{{day-of-week}}\n\n{{title}}',
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z'
      })
      journal.createEntry.mockResolvedValue(createdEntry)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(journal.createEntry).toHaveBeenCalledWith({
          date: '2026-01-03',
          content: '# 2026-01-03\n\nSaturday\n\n2026-01-03',
          tags: ['reflection'],
          properties: { mood: 'neutral' }
        })
      })

      await waitFor(() => {
        expect(result.current.entry).toEqual(createdEntry)
      })
    })

    it('should handle load errors', async () => {
      journal.getEntry.mockRejectedValue(new Error('Failed to load journal'))

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.error).toBe('Failed to load journal')
    })
  })

  // ==========================================================================
  // T495: useJournalEntry - auto-save with debouncing
  // ==========================================================================

  describe('T495: auto-save with debouncing', () => {
    it('should update content with debounced save', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })
      const updatedEntry = { ...mockEntry, content: 'Updated content' }

      journal.getEntry.mockResolvedValue(mockEntry)
      journal.updateEntry.mockResolvedValue(updatedEntry)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      act(() => {
        result.current.updateContent('Updated content')
      })

      expect(result.current.isDirty).toBe(true)

      // Advance past debounce delay (1 second)
      await act(async () => {
        vi.advanceTimersByTime(1100)
      })

      await waitFor(() => {
        expect(result.current.isSaving).toBe(false)
      })

      expect(journal.updateEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          date: '2026-01-03',
          content: 'Updated content'
        })
      )
    })

    it('should update tags with debounced save', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })
      const updatedEntry = { ...mockEntry, tags: ['new-tag'] }

      journal.getEntry.mockResolvedValue(mockEntry)
      journal.updateEntry.mockResolvedValue(updatedEntry)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      act(() => {
        result.current.updateTags(['new-tag'])
      })

      expect(result.current.isDirty).toBe(true)

      await act(async () => {
        vi.advanceTimersByTime(1100)
      })

      await waitFor(() => {
        expect(result.current.isSaving).toBe(false)
      })

      expect(journal.updateEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          date: '2026-01-03',
          tags: ['new-tag']
        })
      )
    })

    it('should allow immediate save with saveNow', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })
      const updatedEntry = { ...mockEntry, content: 'Immediate save' }

      journal.getEntry.mockResolvedValue(mockEntry)
      journal.updateEntry.mockResolvedValue(updatedEntry)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      act(() => {
        result.current.updateContent('Immediate save')
      })

      await act(async () => {
        await result.current.saveNow()
      })

      expect(journal.updateEntry).toHaveBeenCalled()
    })

    it('should handle save errors with saveError state', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })

      journal.getEntry.mockResolvedValue(mockEntry)
      journal.updateEntry.mockRejectedValue(new Error('Disk full'))

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      act(() => {
        result.current.updateContent('Will fail')
      })

      await act(async () => {
        vi.advanceTimersByTime(1100)
      })

      await waitFor(() => {
        expect(result.current.isSaving).toBe(false)
      })

      expect(result.current.saveError).toBeTruthy()
      expect(result.current.isDirty).toBe(true) // Still dirty because save failed
    })

    it('should dismiss save error', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })

      journal.getEntry.mockResolvedValue(mockEntry)
      journal.updateEntry.mockRejectedValue(new Error('Error'))

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      act(() => {
        result.current.updateContent('Will fail')
      })

      await act(async () => {
        vi.advanceTimersByTime(1100)
      })

      await waitFor(() => {
        expect(result.current.saveError).toBeTruthy()
      })

      act(() => {
        result.current.dismissSaveError()
      })

      expect(result.current.saveError).toBeNull()
    })
  })

  // ==========================================================================
  // T496: useJournalEntry - delete and reload
  // ==========================================================================

  describe('T496: delete and reload', () => {
    it('should delete a journal entry', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })

      journal.getEntry.mockResolvedValue(mockEntry)
      journal.deleteEntry.mockResolvedValue({ success: true })

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      let deleted: { success: boolean; error?: string } = { success: false }
      await act(async () => {
        deleted = await result.current.deleteEntry()
      })

      expect(deleted).toEqual({ success: true })
      expect(journal.deleteEntry).toHaveBeenCalledWith('2026-01-03', null)
    })

    it('should reload entry from server', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })

      journal.getEntry.mockResolvedValue(mockEntry)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      const getCallsForDate = () =>
        journal.getEntry.mock.calls.filter(([callDate]) => callDate === '2026-01-03').length

      // The load, and the read once the editor opened (#3967).
      await waitFor(() => expect(getCallsForDate()).toBe(2))

      await act(async () => {
        await result.current.reload()
      })

      expect(getCallsForDate()).toBe(3)
    })

    it('should force reload discarding pending changes', async () => {
      const mockEntry = createMockJournalEntry({ date: '2026-01-03' })

      journal.getEntry.mockResolvedValue(mockEntry)

      const { result } = renderHook(() => useJournalEntry('2026-01-03'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      act(() => {
        result.current.updateContent('Pending changes')
      })

      expect(result.current.isDirty).toBe(true)

      await act(async () => {
        await result.current.forceReload()
      })

      expect(result.current.isDirty).toBe(false)
    })
  })
})

// ============================================================================
// useJournalHeatmap Tests
// ============================================================================

describe('useJournalHeatmap', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    journal = mockJournalCommands()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('should load heatmap data for a year', async () => {
    const mockHeatmap = [
      { date: '2026-01-01', characterCount: 300, level: 2 },
      { date: '2026-01-02', characterCount: 800, level: 3 },
      { date: '2026-01-03', characterCount: 40, level: 1 }
    ]

    journal.getHeatmap.mockResolvedValue(mockHeatmap)

    const { result } = renderHook(() => useJournalHeatmap(2026), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.data).toEqual(mockHeatmap)
    expect(journal.getHeatmap).toHaveBeenCalledWith(2026)
  })

  it('should handle heatmap load errors', async () => {
    journal.getHeatmap.mockRejectedValue(new Error('Failed to load heatmap'))

    const { result } = renderHook(() => useJournalHeatmap(2026), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.error).toBe('Failed to load heatmap')
    expect(result.current.data).toEqual([])
  })

  it('should reload heatmap data', async () => {
    journal.getHeatmap.mockResolvedValue([])

    const { result } = renderHook(() => useJournalHeatmap(2026), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(journal.getHeatmap).toHaveBeenCalledTimes(1)

    await act(async () => {
      await result.current.reload()
    })

    expect(journal.getHeatmap).toHaveBeenCalledTimes(2)
  })
})

// ============================================================================
// useMonthEntries Tests
// ============================================================================

describe('useMonthEntries', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    journal = mockJournalCommands()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('should load month entries', async () => {
    const mockEntries = [
      {
        date: '2026-01-15',
        preview: 'Entry 2 preview...',
        wordCount: 200,
        characterCount: 1200,
        activityLevel: 4,
        tags: []
      },
      {
        date: '2026-01-01',
        preview: 'Entry 1 preview...',
        wordCount: 100,
        characterCount: 600,
        activityLevel: 3,
        tags: ['work']
      }
    ]

    journal.getMonthEntries.mockResolvedValue(mockEntries)

    const { result } = renderHook(() => useMonthEntries(2026, 1), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.data).toEqual(mockEntries)
    expect(journal.getMonthEntries).toHaveBeenCalledWith(2026, 1)
  })

  it('should handle month entries load errors', async () => {
    journal.getMonthEntries.mockRejectedValue(new Error('Failed to load month'))

    const { result } = renderHook(() => useMonthEntries(2026, 1), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.error).toBe('Failed to load month')
  })
})

// ============================================================================
// useYearStats Tests
// ============================================================================

describe('useYearStats', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    journal = mockJournalCommands()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('should load year stats', async () => {
    const mockStats = [
      {
        year: 2026,
        month: 1,
        entryCount: 15,
        totalWordCount: 5000,
        totalCharacterCount: 25000,
        averageLevel: 3.2
      },
      {
        year: 2026,
        month: 2,
        entryCount: 20,
        totalWordCount: 7500,
        totalCharacterCount: 40000,
        averageLevel: 3.5
      }
    ]

    journal.getYearStats.mockResolvedValue(mockStats)

    const { result } = renderHook(() => useYearStats(2026), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.data).toEqual(mockStats)
    expect(journal.getYearStats).toHaveBeenCalledWith(2026)
  })
})

// ============================================================================
// useDayContext Tests
// ============================================================================

describe('useDayContext', () => {
  let queryClient: QueryClient

  beforeEach(() => {
    journal = mockJournalCommands()
    queryClient = createTestQueryClient()
  })

  afterEach(() => {
    queryClient.clear()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  it('should load day context with tasks', async () => {
    const mockContext = {
      tasks: [{ id: 'task-1', title: 'Task 1', dueDate: '2026-01-03' }],
      events: [],
      overdueCount: 2
    }

    journal.getDayContext.mockResolvedValue(mockContext)

    const { result } = renderHook(() => useDayContext('2026-01-03'), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.data).toEqual(mockContext)
    expect(result.current.tasks).toEqual(mockContext.tasks)
    expect(result.current.overdueCount).toBe(2)
    expect(journal.getDayContext).toHaveBeenCalledWith('2026-01-03')
  })

  it('should return default values when no context', async () => {
    journal.getDayContext.mockResolvedValue(null)

    const { result } = renderHook(() => useDayContext('2026-01-03'), { wrapper })

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.tasks).toEqual([])
    expect(result.current.events).toEqual([])
    expect(result.current.overdueCount).toBe(0)
  })
})
