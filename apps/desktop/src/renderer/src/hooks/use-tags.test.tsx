import { commands } from '../../../generated/bindings'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useTags } from './use-tags'

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
)

describe('useTags', () => {
  beforeEach(() => {
    vi.mocked(commands.tagsGetAllWithCounts).mockResolvedValue([
      { name: 'work', count: 8, color: 'gray', icon: null, categoryId: null, sortOrder: 0 },
      { name: 'work/design', count: 3, color: 'gray', icon: null, categoryId: null, sortOrder: 0 },
      { name: 'work/dev', count: 5, color: 'gray', icon: null, categoryId: null, sortOrder: 0 },
      {
        name: 'work/dev/frontend',
        count: 2,
        color: 'gray',
        icon: null,
        categoryId: null,
        sortOrder: 0
      },
      { name: 'personal', count: 6, color: 'gray', icon: null, categoryId: null, sortOrder: 0 }
    ])
    vi.mocked(commands.tagsMerge).mockResolvedValue({
      affectedItems: 0,
      failedNotes: [],
      retryFinishes: false
    })
    vi.mocked(commands.tagsDelete).mockResolvedValue({
      affectedNotes: 0,
      failedNotes: [],
      retryFinishes: false
    })
  })

  it('loads tags and exposes sorted searches', async () => {
    const { result } = renderHook(() => useTags(), { wrapper })

    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(result.current.tags).toHaveLength(5)
    expect(result.current.searchTags('').map((tag) => tag.name)).toEqual([
      'work',
      'personal',
      'work/dev',
      'work/design',
      'work/dev/frontend'
    ])
    expect(result.current.searchTags('work/').map((tag) => tag.name)).toEqual([
      'work/dev',
      'work/design'
    ])
    expect(result.current.searchTags('work/d').map((tag) => tag.name)).toEqual([
      'work/dev',
      'work/design'
    ])
    expect(result.current.getPopularTags(2).map((tag) => tag.name)).toEqual(['work', 'personal'])
    expect(result.current.getRecentTags(1).map((tag) => tag.name)).toEqual(['work'])
  })

  it('forwards merge and delete operations', async () => {
    const { result } = renderHook(() => useTags(), { wrapper })
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    await act(async () => {
      await result.current.mergeTag('source', 'target')
      await result.current.deleteTag('old')
    })

    expect(commands.tagsMerge).toHaveBeenCalledWith({ source: 'source', target: 'target' })
    expect(commands.tagsDelete).toHaveBeenCalledWith('old')
  })

  it('reports load errors without keeping the hook in loading state', async () => {
    vi.mocked(commands.tagsGetAllWithCounts).mockRejectedValueOnce(new Error('tag load failed'))

    const { result } = renderHook(() => useTags(), { wrapper })

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.error).toBe('tag load failed')
    expect(result.current.tags).toEqual([])
  })
})
