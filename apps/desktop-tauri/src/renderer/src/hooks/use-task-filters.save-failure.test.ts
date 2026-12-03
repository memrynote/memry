import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { toast } from 'sonner'

import { useSavedFilters } from './use-task-filters'
import { defaultFilters } from '@/data/tasks-data'
import { savedFiltersService } from '@/services/saved-filters-service'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

vi.mock('@/services/saved-filters-service', () => ({
  savedFiltersService: {
    list: vi.fn().mockResolvedValue({ savedFilters: [], total: 0, hasMore: false }),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn()
  },
  onSavedFilterCreated: vi.fn(() => () => {}),
  onSavedFilterUpdated: vi.fn(() => () => {}),
  onSavedFilterDeleted: vi.fn(() => () => {})
}))

vi.mock('@/services/sync-service', () => ({ onSyncedRecords: vi.fn(() => () => {}) }))

const NAME_LIMIT = 'a saved filter name is 1 to 100 characters'
// The shape a rejected Tauri command carries (`CommandError`, src-tauri/src/commands/error.rs).
const nameRejected = { kind: 'invalid', code: 'invalid', message: NAME_LIMIT }

const renderLoaded = async (): Promise<{ current: ReturnType<typeof useSavedFilters> }> => {
  const { result } = renderHook(() => useSavedFilters())
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  return result
}

describe('useSavedFilters write failures', () => {
  beforeEach(() => {
    vi.mocked(toast.error).mockClear()
  })

  it('shows the core error when saving a filter is rejected', async () => {
    vi.mocked(savedFiltersService.create).mockRejectedValueOnce(nameRejected)
    const result = await renderLoaded()

    act(() => result.current.saveFilter('x'.repeat(101), defaultFilters))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NAME_LIMIT))
  })

  it('shows the generic error when a delete fails without a message', async () => {
    vi.mocked(savedFiltersService.delete).mockRejectedValueOnce(new Error(''))
    const result = await renderLoaded()

    act(() => result.current.deleteFilter('sf-1'))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Something went wrong. Please try again.')
    )
  })

  it('shows the core error when renaming a filter is rejected', async () => {
    vi.mocked(savedFiltersService.update).mockRejectedValueOnce(nameRejected)
    const result = await renderLoaded()

    act(() => result.current.updateFilter('sf-1', { name: 'y'.repeat(101) }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NAME_LIMIT))
  })
})
