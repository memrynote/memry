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

const NAME_LIMIT = 'refused: a saved filter name is 1 to 100 characters'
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

    let saved: boolean | undefined
    await act(async () => {
      saved = await result.current.saveFilter('x'.repeat(101), defaultFilters)
    })

    expect(saved).toBe(false)
    expect(toast.error).toHaveBeenCalledWith(NAME_LIMIT)
  })

  it('resolves true and shows no error once a save and a delete land', async () => {
    vi.mocked(savedFiltersService.create).mockResolvedValueOnce({
      success: true,
      savedFilter: null
    })
    vi.mocked(savedFiltersService.delete).mockResolvedValueOnce({ success: true })
    const result = await renderLoaded()

    let landed: boolean[] = []
    await act(async () => {
      landed = [
        await result.current.saveFilter('Sprint', defaultFilters),
        await result.current.deleteFilter('sf-1')
      ]
    })

    expect(landed).toEqual([true, true])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('shows the generic error when a delete fails without a message', async () => {
    vi.mocked(savedFiltersService.delete).mockRejectedValueOnce(new Error(''))
    const result = await renderLoaded()

    let deleted: boolean | undefined
    await act(async () => {
      deleted = await result.current.deleteFilter('sf-1')
    })

    expect(deleted).toBe(false)
    expect(toast.error).toHaveBeenCalledWith('Something went wrong. Please try again.')
  })

  it('shows the core error when renaming a filter is rejected', async () => {
    vi.mocked(savedFiltersService.update).mockRejectedValueOnce(nameRejected)
    const result = await renderLoaded()

    act(() => result.current.updateFilter('sf-1', { name: 'y'.repeat(101) }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NAME_LIMIT))
  })
})
