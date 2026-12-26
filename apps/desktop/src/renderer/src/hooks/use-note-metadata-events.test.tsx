import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TEMPLATES_LIST_KEY, folderConfigQueryKey } from './note-cache-patch'
import { useNoteFoldersQuery, useNoteTagsQuery } from './use-notes-query'
import { useNoteMetadataEvents } from './use-note-metadata-events'

const mocks = vi.hoisted(() => ({
  handlers: {} as Record<string, Array<(event?: { source: string }) => void>>,
  getAllWithCounts: vi.fn(),
  getFolders: vi.fn(),
  listCategories: vi.fn()
}))

/**
 * A Tauri subscription as `subscribeToEvent` delivers it: live once main answers `listen`, which
 * is after the first read of a list the page opened with (a read in flight absorbs an invalidation).
 */
function subscription(name: string) {
  return (callback: (event?: { source: string }) => void, onListening?: () => void) => {
    ;(mocks.handlers[name] ??= []).push(callback)
    setTimeout(() => onListening?.(), 5)
    return vi.fn()
  }
}

vi.mock('@/services/notes-service', () => ({
  notesService: { getFolders: () => mocks.getFolders() },
  onTagsChanged: subscription('tags'),
  onFolderConfigUpdated: subscription('folderConfig'),
  onNoteCreated: subscription('created'),
  onNoteDeleted: subscription('deleted'),
  onNoteEventsDropped: subscription('dropped'),
  onNoteMoved: subscription('moved'),
  onNoteRenamed: subscription('renamed')
}))

vi.mock('@/services/tags-service', () => ({
  tagsService: { getAllWithCounts: () => mocks.getAllWithCounts() },
  onTagCategoriesChanged: subscription('categories')
}))

vi.mock('@/services/templates-service', () => ({
  onTemplateCreated: subscription('templateCreated'),
  onTemplateUpdated: subscription('templateUpdated'),
  onTemplateDeleted: subscription('templateDeleted')
}))

const READERS = 5

function renderReaders(hook: () => unknown) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  for (let i = 0; i < READERS; i++) renderHook(hook, { wrapper })
  return { queryClient, wrapper }
}

/** Lets the listeners go live and the invalidations they make settle. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 40))))

beforeEach(() => {
  for (const key of Object.keys(mocks.handlers)) delete mocks.handlers[key]
  mocks.getAllWithCounts.mockReset().mockResolvedValue({ tags: [] })
  mocks.getFolders.mockReset().mockResolvedValue([])
  mocks.listCategories.mockReset()
})

describe('useNoteMetadataEvents', () => {
  it('leaves the tag list to one read however many readers mount', async () => {
    renderReaders(() => useNoteTagsQuery())
    await settle()

    expect(mocks.getAllWithCounts).toHaveBeenCalledTimes(1)
    expect(mocks.handlers.tags ?? []).toHaveLength(0)
  })

  it('reads the tag list once more when the listener goes live, and once per tag change', async () => {
    const { wrapper } = renderReaders(() => useNoteTagsQuery())
    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    expect(mocks.getAllWithCounts).toHaveBeenCalledTimes(2)
    expect(mocks.handlers.tags).toHaveLength(1)

    await act(async () => mocks.handlers.tags[0]())
    await waitFor(() => expect(mocks.getAllWithCounts).toHaveBeenCalledTimes(3))
  })

  it('reads the folder list once for all its readers, again on a note event', async () => {
    const { wrapper } = renderReaders(() => useNoteFoldersQuery())
    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    expect(mocks.getFolders).toHaveBeenCalledTimes(2)
    expect(mocks.handlers.created).toHaveLength(1)

    await act(async () => mocks.handlers.folderConfig[0]())
    await waitFor(() => expect(mocks.getFolders).toHaveBeenCalledTimes(3))
  })

  it('refetches the folder list when note events were dropped', async () => {
    const { wrapper } = renderReaders(() => useNoteFoldersQuery())
    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    expect(mocks.getFolders).toHaveBeenCalledTimes(2)
    expect(mocks.handlers.dropped).toHaveLength(1)

    await act(async () => mocks.handlers.dropped[0]())
    await waitFor(() => expect(mocks.getFolders).toHaveBeenCalledTimes(3))
  })

  it('reads the tags again with the tag categories, so a tag moved between categories shows', async () => {
    const { wrapper } = renderReaders(() => useNoteTagsQuery())
    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    expect(mocks.getAllWithCounts).toHaveBeenCalledTimes(2)

    await act(async () => mocks.handlers.categories[0]())
    await waitFor(() => expect(mocks.getAllWithCounts).toHaveBeenCalledTimes(3))
  })

  it('reads the tags again when the first read of the list was out before the change', async () => {
    // The first read took the list before the tag changed and answers after the listener went
    // live: its answer must not stand for the change (#4295).
    let answerFirst: (value: { tags: unknown[] }) => void = () => {}
    mocks.getAllWithCounts.mockReset()
    mocks.getAllWithCounts.mockImplementationOnce(
      () => new Promise((resolve) => (answerFirst = resolve))
    )
    mocks.getAllWithCounts.mockResolvedValue({ tags: [{ name: 'fresh', count: 1 }] })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useNoteTagsQuery(), { wrapper })
    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    await act(async () => answerFirst({ tags: [{ name: 'stale', count: 1 }] }))

    await waitFor(() => expect(result.current.tags.map((tag) => tag.tag)).toEqual(['fresh']))
  })

  it('reads the folders again when the first read of the list was out before the change', async () => {
    let answerFirst: (value: string[]) => void = () => {}
    mocks.getFolders.mockReset()
    mocks.getFolders.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
    mocks.getFolders.mockResolvedValue(['fresh'])
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useNoteFoldersQuery(), { wrapper })
    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    await act(async () => answerFirst(['stale']))

    await waitFor(() => expect(result.current.folders).toEqual(['fresh']))
  })

  it('skips folder list refetch on same-folder rename and refetches on cross-folder rename', async () => {
    const { wrapper } = renderReaders(() => useNoteFoldersQuery())
    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    expect(mocks.getFolders).toHaveBeenCalledTimes(2)

    await act(async () =>
      mocks.handlers.renamed[0]({
        oldPath: 'notes/area-00/old.md',
        newPath: 'notes/area-00/new.md'
      } as unknown as { source: string })
    )
    await settle()
    expect(mocks.getFolders).toHaveBeenCalledTimes(2)

    await act(async () =>
      mocks.handlers.renamed[0]({
        oldPath: 'area-00/new.md',
        newPath: 'area-01/new.md'
      } as unknown as { source: string })
    )
    await waitFor(() => expect(mocks.getFolders).toHaveBeenCalledTimes(3))
  })

  it('invalidates folder config and template caches on folder-config and template events', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    renderHook(() => useNoteMetadataEvents(), { wrapper })
    await settle()
    invalidateSpy.mockClear()

    await act(async () =>
      mocks.handlers.folderConfig[0]({ path: 'Work' } as unknown as { source: string })
    )
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: folderConfigQueryKey('Work') })

    await act(async () => mocks.handlers.templateCreated[0]())
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: TEMPLATES_LIST_KEY })

    invalidateSpy.mockClear()
    await act(async () => mocks.handlers.templateUpdated[0]())
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: TEMPLATES_LIST_KEY })

    invalidateSpy.mockClear()
    await act(async () => mocks.handlers.templateDeleted[0]())
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: TEMPLATES_LIST_KEY })
  })

  it('a first-sync stream of created notes reads the folders by cost, not once per note', async () => {
    vi.useFakeTimers()
    try {
      // notes_get_folders walks every vault directory, so it costs like a list call.
      const FOLDERS_MS = 400
      let latest = 'Work'
      mocks.getFolders.mockImplementation(() => {
        const name = latest
        return new Promise((resolve) => setTimeout(() => resolve([{ path: name }]), FOLDERS_MS))
      })
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      )
      const folders = renderHook(() => useNoteFoldersQuery(), { wrapper })
      renderHook(() => useNoteMetadataEvents(), { wrapper })
      await vi.advanceTimersByTimeAsync(5_000)
      const initialCalls = mocks.getFolders.mock.calls.length

      const CREATES = 1000
      const GAP_MS = 25
      for (let i = 0; i < CREATES; i++) {
        latest = `Folder ${i}`
        for (const handler of mocks.handlers.created) handler({ source: 'sync' })
        await vi.advanceTimersByTimeAsync(GAP_MS)
      }
      await vi.advanceTimersByTimeAsync(60_000)

      const rest = Math.min(2500, FOLDERS_MS * 10)
      const maxRounds = Math.ceil((CREATES * GAP_MS) / (FOLDERS_MS + rest)) + 2
      expect(mocks.getFolders.mock.calls.length - initialCalls).toBeLessThanOrEqual(maxRounds)
      expect(folders.result.current.folders[0]).toEqual({ path: `Folder ${CREATES - 1}` })

      // A folder the user configures shows at once.
      const before = mocks.getFolders.mock.calls.length
      latest = 'Configured'
      for (const handler of mocks.handlers.folderConfig) handler()
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.getFolders).toHaveBeenCalledTimes(before + 1)
      await vi.advanceTimersByTimeAsync(FOLDERS_MS + 10)
      expect(folders.result.current.folders[0]).toEqual({ path: 'Configured' })
    } finally {
      vi.useRealTimers()
    }
  })
})
