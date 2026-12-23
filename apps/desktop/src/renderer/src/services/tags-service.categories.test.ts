import { commands, events } from '../../../generated/bindings'
import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useNoteMetadataEvents } from '@/hooks/use-note-metadata-events'
import { useTagCategories } from '@/hooks/use-tag-categories'

vi.mock(import('@/hooks/use-notes-query'), async (importOriginal) => ({
  ...(await importOriginal()),
  useNoteTagsQuery: () => ({ tags: [], isLoading: false, error: null, refetch: vi.fn() })
}))

// The folder list's event is not one this test is about, and the DOM setup has no binding for it.
vi.mock(import('@/services/notes-service'), async (importOriginal) => ({
  ...(await importOriginal()),
  onFolderConfigUpdated: () => () => undefined
}))

/** The categories as the app has them: the hook, and the owner of the event that refreshes them. */
function renderCategories() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderHook(
    () => {
      useNoteMetadataEvents()
      return useTagCategories()
    },
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children)
    }
  )
}

const work = { id: 'cat-1', name: 'Work', sortOrder: 0, tagCount: 0 }
const blog = { id: 'cat-2', name: 'Blog', sortOrder: 1, tagCount: 0 }

beforeEach(() => {
  vi.mocked(commands.tagsListCategories).mockResolvedValue([work])
  vi.mocked(commands.tagsCreateCategory).mockResolvedValue(blog)
})

describe('tag categories through the real tags service', () => {
  it('reloads the categories after one is created', async () => {
    const { result } = renderCategories()
    await waitFor(() => expect(result.current.categories).toHaveLength(1))
    vi.mocked(commands.tagsListCategories).mockResolvedValue([work, blog])

    await act(() => result.current.createCategory('Blog'))

    expect(commands.tagsCreateCategory).toHaveBeenCalledWith('Blog')
    expect(result.current.categories.map((c) => c.name)).toEqual(['Work', 'Blog'])
  })

  it('reloads the categories when another window changes them', async () => {
    const { result } = renderCategories()
    await waitFor(() => expect(result.current.categories).toHaveLength(1))
    vi.mocked(commands.tagsListCategories).mockResolvedValue([])

    const [handler] = vi.mocked(events.tagCategoriesChangedEvent.listen).mock.calls[0]
    act(() =>
      handler({ event: 'tag-categories-changed-event', id: 1, payload: { categoryId: 'cat-1' } })
    )

    await waitFor(() => expect(result.current.categories).toHaveLength(0))
  })
})
