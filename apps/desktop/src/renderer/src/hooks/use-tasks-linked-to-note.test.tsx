/**
 * useTasksLinkedToNote Hook Tests (T490-T493 partial)
 * Tests for tasks hooks: list linked tasks and refresh functionality.
 */

import { commands, events } from '../../../generated/bindings'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { useTasksLinkedToNote } from './use-tasks-linked-to-note'
import {
  createTestQueryClient,
  createMockTask,
  setupHookTestEnvironment,
  cleanupHookTestEnvironment
} from '@tests/utils/hook-test-wrapper'

// ============================================================================
// Test Setup
// ============================================================================

function taskView(overrides: Parameters<typeof createMockTask>[0]) {
  return {
    ...createMockTask(overrides),
    parentId: null,
    dueTime: null,
    durationMinutes: null,
    startDate: null,
    isRepeating: false,
    repeatConfig: null,
    repeatFrom: null,
    sourceNoteId: null,
    createdAt: '2026-04-28T00:00:00Z',
    modifiedAt: '2026-04-28T00:00:00Z',
    tags: [],
    linkedNoteIds: ['note-1'],
    linkedCanvasIds: [],
    fields: {}
  }
}

describe('useTasksLinkedToNote', () => {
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
  // T490: List Tasks Linked to Note
  // ==========================================================================

  describe('list linked tasks', () => {
    it('should load tasks linked to a note', async () => {
      const mockTasks = [
        taskView({ id: 'task-1', title: 'Task 1' }),
        taskView({ id: 'task-2', title: 'Task 2' })
      ]

      vi.mocked(commands.tasksGetLinkedTasks).mockResolvedValue(mockTasks)

      const { result } = renderHook(() => useTasksLinkedToNote('note-1'), { wrapper })

      // Initially loading
      expect(result.current.isLoading).toBe(true)

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.tasks).toHaveLength(2)
      expect(result.current.tasks[0].id).toBe('task-1')
      expect(commands.tasksGetLinkedTasks).toHaveBeenCalledWith('note-1')
    })

    it('should return empty array when noteId is null', async () => {
      const { result } = renderHook(() => useTasksLinkedToNote(null), { wrapper })

      // Should not be loading when noteId is null
      expect(result.current.isLoading).toBe(false)
      expect(result.current.tasks).toEqual([])
      expect(commands.tasksGetLinkedTasks).not.toHaveBeenCalled()
    })

    it('should handle loading errors gracefully', async () => {
      vi.mocked(commands.tasksGetLinkedTasks).mockRejectedValue(
        new Error('Failed to load linked tasks')
      )

      const { result } = renderHook(() => useTasksLinkedToNote('note-1'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.error).toBe('Failed to load linked tasks')
      expect(result.current.tasks).toEqual([])
    })

    it('should reload when noteId changes', async () => {
      const tasks1 = [taskView({ id: 'task-1' })]
      const tasks2 = [{ ...taskView({ id: 'task-2' }), linkedNoteIds: ['note-2'] }]

      vi.mocked(commands.tasksGetLinkedTasks)
        .mockResolvedValueOnce(tasks1)
        .mockResolvedValueOnce(tasks2)

      const { result, rerender } = renderHook(({ noteId }) => useTasksLinkedToNote(noteId), {
        wrapper,
        initialProps: { noteId: 'note-1' }
      })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(result.current.tasks[0].id).toBe('task-1')

      // Change noteId
      rerender({ noteId: 'note-2' })

      await waitFor(() => {
        expect(result.current.tasks[0]?.id).toBe('task-2')
      })

      expect(commands.tasksGetLinkedTasks).toHaveBeenCalledWith('note-2')
    })
  })

  // ==========================================================================
  // T493: Refresh Functionality
  // ==========================================================================

  describe('refresh functionality', () => {
    it('should refresh tasks when refresh is called', async () => {
      const tasks = [taskView({ id: 'task-1' })]

      vi.mocked(commands.tasksGetLinkedTasks).mockResolvedValue(tasks)

      const { result } = renderHook(() => useTasksLinkedToNote('note-1'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(commands.tasksGetLinkedTasks).toHaveBeenCalledTimes(1)

      // Call refresh
      act(() => {
        result.current.refresh()
      })

      await waitFor(() => {
        expect(commands.tasksGetLinkedTasks).toHaveBeenCalledTimes(2)
      })
    })

    it('should not refresh when noteId is null', async () => {
      const { result } = renderHook(() => useTasksLinkedToNote(null), { wrapper })

      // Call refresh
      act(() => {
        result.current.refresh()
      })

      // Should not have been called
      expect(commands.tasksGetLinkedTasks).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // Event Subscriptions
  // ==========================================================================

  describe('event subscriptions', () => {
    it('should subscribe to task events and refresh when tasks change', async () => {
      const tasks = [taskView({ id: 'task-1' })]

      vi.mocked(commands.tasksGetLinkedTasks).mockResolvedValue(tasks)

      const { result } = renderHook(() => useTasksLinkedToNote('note-1'), { wrapper })

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false)
      })

      expect(events.taskCreatedEvent.listen).toHaveBeenCalled()
      expect(events.taskUpdatedEvent.listen).toHaveBeenCalled()
      expect(events.taskDeletedEvent.listen).toHaveBeenCalled()
      expect(result.current.tasks.map((task) => task.id)).toEqual(['task-1'])
      vi.mocked(commands.tasksGetLinkedTasks).mockResolvedValue([])
      const [notify] = vi.mocked(events.taskDeletedEvent.listen).mock.calls[0]
      await act(async () =>
        notify({ event: 'task-deleted-event', id: 1, payload: { id: 'task-1' } })
      )
      await waitFor(() => expect(result.current.tasks).toEqual([]))
      expect(commands.tasksGetLinkedTasks).toHaveBeenCalledTimes(2)
    })

    it('should not subscribe to events when noteId is null', () => {
      renderHook(() => useTasksLinkedToNote(null), { wrapper })

      expect(events.taskCreatedEvent.listen).not.toHaveBeenCalled()
      expect(events.taskUpdatedEvent.listen).not.toHaveBeenCalled()
      expect(events.taskDeletedEvent.listen).not.toHaveBeenCalled()
      expect(commands.tasksGetLinkedTasks).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // Clear State
  // ==========================================================================

  describe('clear state', () => {
    it('should clear tasks when noteId becomes null', async () => {
      const tasks = [taskView({ id: 'task-1' })]

      vi.mocked(commands.tasksGetLinkedTasks).mockResolvedValue(tasks)
      const initialProps: { noteId: string | null } = { noteId: 'note-1' }

      const { result, rerender } = renderHook(({ noteId }) => useTasksLinkedToNote(noteId), {
        wrapper,
        initialProps
      })

      await waitFor(() => {
        expect(result.current.tasks).toHaveLength(1)
      })

      // Set noteId to null
      rerender({ noteId: null })

      expect(result.current.tasks).toEqual([])
      expect(result.current.error).toBeNull()
    })
  })
})
