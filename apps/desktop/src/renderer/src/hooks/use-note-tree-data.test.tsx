import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { NOTE_TREE_PAGE_SIZE, useNoteTreeData } from './use-note-tree-data'
import { TEMPLATES_LIST_KEY, folderConfigQueryKey } from './note-cache-patch'
import type { NoteListItem } from '@/services/notes-service'

type ListOptions = { limit?: number; offset?: number }

const mocks = vi.hoisted(() => ({
  notesService: {
    list: vi.fn(),
    getFolders: vi.fn(),
    getAllPositions: vi.fn(),
    getFolderConfig: vi.fn(),
    setFolderConfig: vi.fn(),
    createFolder: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    rename: vi.fn(),
    move: vi.fn()
  },
  templatesService: {
    list: vi.fn()
  },
  renamedHandlers: [] as Array<
    (event: {
      id: string
      oldPath: string
      newPath: string
      oldTitle: string
      newTitle: string
    }) => void
  >
}))

vi.mock('@/services/templates-service', () => ({
  templatesService: mocks.templatesService
}))

vi.mock('@/services/notes-service', () => {
  const unsubscribe = () => vi.fn()
  return {
    notesService: mocks.notesService,
    onNoteCreated: unsubscribe,
    onNoteUpdated: unsubscribe,
    onNoteDeleted: unsubscribe,
    onNoteRenamed: (
      cb: (event: {
        id: string
        oldPath: string
        newPath: string
        oldTitle: string
        newTitle: string
      }) => void
    ) => {
      mocks.renamedHandlers.push(cb)
      return () => {
        const idx = mocks.renamedHandlers.indexOf(cb)
        if (idx >= 0) mocks.renamedHandlers.splice(idx, 1)
      }
    },
    onNoteMoved: unsubscribe,
    onNoteEventsDropped: unsubscribe,
    onTagsChanged: unsubscribe,
    onFolderConfigUpdated: unsubscribe
  }
})

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

/**
 * A vault big enough to overflow one page. The rows are flat (no folder
 * segments) so `buildTreeFromNotes` puts every one of them in `rootNotes`.
 */
function makeVault(size: number): NoteListItem[] {
  return Array.from(
    { length: size },
    (_, index) =>
      ({
        id: `note-${index}`,
        path: `Note ${index}.md`,
        title: `Note ${index}`,
        created: new Date(0),
        modified: new Date(0),
        tags: [],
        wordCount: 0,
        emoji: null,
        localOnly: false,
        fileType: 'markdown'
      }) as unknown as NoteListItem
  )
}

/** Serves `vault` the way `listNotes` does: one `limit`-sized page plus the real total. */
function serve(vault: NoteListItem[], onCall?: (options: ListOptions) => void) {
  mocks.notesService.list.mockImplementation(async (options: ListOptions = {}) => {
    onCall?.(options)
    const limit = options.limit ?? 100
    const offset = options.offset ?? 0
    const page = vault.slice(offset, offset + limit)
    return { notes: page, total: vault.length, hasMore: offset + page.length < vault.length }
  })
}

describe('useNoteTreeData truncation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.renamedHandlers.length = 0
    mocks.notesService.getFolders.mockResolvedValue([])
    mocks.notesService.getAllPositions.mockResolvedValue({ success: true, positions: {} })
    mocks.notesService.getFolderConfig.mockResolvedValue(null)
    mocks.templatesService.list.mockResolvedValue({ templates: [] })
  })

  it('reports the notes the first page could not cover', async () => {
    const vault = makeVault(NOTE_TREE_PAGE_SIZE + 500)
    serve(vault)

    const { result } = renderHook(() => useNoteTreeData(), { wrapper })

    await waitFor(() => expect(result.current.isLoading).toBe(false))

    // The page itself is unchanged — still bounded at the ceiling.
    expect(result.current.notes).toHaveLength(NOTE_TREE_PAGE_SIZE)
    expect(result.current.tree.rootNotes).toHaveLength(NOTE_TREE_PAGE_SIZE)
    // ...but the overflow is now reported instead of vanishing.
    expect(result.current.hiddenNoteCount).toBe(500)
  })

  it('reports nothing hidden when the vault fits in one page', async () => {
    serve(makeVault(42))

    const { result } = renderHook(() => useNoteTreeData(), { wrapper })

    await waitFor(() => expect(result.current.notes).toHaveLength(42))
    expect(result.current.hiddenNoteCount).toBe(0)
  })

  it('loadMore pulls the rest of the vault into the tree', async () => {
    const vault = makeVault(NOTE_TREE_PAGE_SIZE + 500)
    const limits: number[] = []
    serve(vault, (options) => limits.push(options.limit ?? 0))

    const { result } = renderHook(() => useNoteTreeData(), { wrapper })

    await waitFor(() => expect(result.current.hiddenNoteCount).toBe(500))

    act(() => result.current.loadMore())

    await waitFor(() => expect(result.current.notes).toHaveLength(vault.length))
    expect(result.current.hiddenNoteCount).toBe(0)
    expect(result.current.tree.rootNotes).toHaveLength(vault.length)
    // The last note in the vault — the one the first page dropped — is reachable.
    expect(result.current.noteMap.has(`note-${vault.length - 1}`)).toBe(true)
    expect(limits).toEqual([NOTE_TREE_PAGE_SIZE, NOTE_TREE_PAGE_SIZE * 2])
  })

  it('keeps the loaded tree on screen while the next page is in flight', async () => {
    const vault = makeVault(NOTE_TREE_PAGE_SIZE + 500)
    let release: (() => void) | null = null
    mocks.notesService.list.mockImplementation(async (options: ListOptions = {}) => {
      const limit = options.limit ?? 100
      if (limit > NOTE_TREE_PAGE_SIZE) {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      const page = vault.slice(0, limit)
      return { notes: page, total: vault.length, hasMore: page.length < vault.length }
    })

    const { result } = renderHook(() => useNoteTreeData(), { wrapper })

    await waitFor(() => expect(result.current.hiddenNoteCount).toBe(500))

    act(() => result.current.loadMore())

    await waitFor(() => expect(result.current.isLoadingMore).toBe(true))
    // The sidebar must not fall back to a skeleton mid-page: the tree it already
    // has stays mounted, and the footer carries the pending state.
    expect(result.current.isLoading).toBe(false)
    expect(result.current.notes).toHaveLength(NOTE_TREE_PAGE_SIZE)
    expect(result.current.hiddenNoteCount).toBe(500)

    await act(async () => {
      release?.()
    })

    await waitFor(() => expect(result.current.notes).toHaveLength(vault.length))
    expect(result.current.isLoadingMore).toBe(false)
  })

  it('skips per-folder config IPC when no templates exist and deduplicates configs when templates exist', async () => {
    const folders = Array.from({ length: 20 }, (_, i) => ({
      path: `area-${i}`,
      icon: null,
      iconColor: null
    }))
    mocks.notesService.getFolders.mockResolvedValue(folders)
    serve(makeVault(5))

    const { rerender } = renderHook(() => useNoteTreeData(), { wrapper })
    await waitFor(() => expect(mocks.templatesService.list).toHaveBeenCalledTimes(1))
    expect(mocks.notesService.getFolderConfig).not.toHaveBeenCalled()

    // With templates present, each folder config is fetched once and cached per QueryClient.
    vi.clearAllMocks()
    mocks.notesService.getFolders.mockResolvedValue(folders)
    mocks.notesService.getAllPositions.mockResolvedValue({ success: true, positions: {} })
    mocks.templatesService.list.mockResolvedValue({
      templates: [{ id: 'tpl-1', name: 'Meeting Notes', isBuiltIn: false }]
    })
    mocks.notesService.getFolderConfig.mockImplementation(async (path: string) =>
      path === 'area-0' ? { template: 'tpl-1' } : null
    )
    serve(makeVault(5))

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    const sharedWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useNoteTreeData(), { wrapper: sharedWrapper })
    await waitFor(() =>
      expect(result.current.folderTemplateNames.get('area-0')).toBe('Meeting Notes')
    )
    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledTimes(20)

    // Refetching the folder list with the same paths triggers zero extra getFolderConfig calls.
    mocks.notesService.getFolders.mockResolvedValue([...folders])
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['notes', 'folders'] })
    })
    await waitFor(() => expect(mocks.notesService.getFolders).toHaveBeenCalledTimes(2))
    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledTimes(20)
    rerender()
    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledTimes(20)
  })

  it('patches notePositions in place on same-folder rename without refetching getAllPositions', async () => {
    const vault: NoteListItem[] = [
      {
        id: 'note-0',
        path: 'notes/area-00/Old.md',
        title: 'Old',
        created: new Date(0),
        modified: new Date(0),
        tags: [],
        wordCount: 0,
        emoji: null,
        localOnly: false,
        fileType: 'markdown'
      } as unknown as NoteListItem
    ]
    serve(vault)
    mocks.notesService.getAllPositions.mockResolvedValue({
      success: true,
      positions: { 'notes/area-00/Old.md': 3 }
    })

    const { result } = renderHook(() => useNoteTreeData(), { wrapper })
    await waitFor(() => expect(result.current.notes).toHaveLength(1))
    await waitFor(() => expect(result.current.notePositions['notes/area-00/Old.md']).toBe(3))
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)

    await act(async () => {
      for (const cb of mocks.renamedHandlers) {
        cb({
          id: 'note-0',
          oldPath: 'notes/area-00/Old.md',
          newPath: 'notes/area-00/New.md',
          oldTitle: 'Old',
          newTitle: 'New'
        })
      }
    })

    await waitFor(() => expect(result.current.notes[0]?.title).toBe('New'))
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)
    expect(result.current.notePositions['notes/area-00/New.md']).toBe(3)
    expect(result.current.notePositions['notes/area-00/Old.md']).toBeUndefined()
  })

  it('refreshes folderTemplateNames when folderConfig or templates caches invalidate without folder paths changing', async () => {
    const folders = [{ path: 'Work', icon: null, iconColor: null }]
    mocks.notesService.getFolders.mockResolvedValue(folders)
    mocks.templatesService.list.mockResolvedValue({ templates: [] })
    mocks.notesService.getFolderConfig.mockResolvedValue({ template: 'tpl-1' })
    serve(makeVault(2))

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    const sharedWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result } = renderHook(() => useNoteTreeData(), { wrapper: sharedWrapper })
    await waitFor(() => expect(mocks.templatesService.list).toHaveBeenCalledTimes(1))
    expect(result.current.folderTemplateNames.size).toBe(0)

    // 0 -> 1 template created: invalidating TEMPLATES_LIST_KEY re-runs folder template hydration.
    mocks.templatesService.list.mockResolvedValue({
      templates: [{ id: 'tpl-1', name: 'Standup', isBuiltIn: false }]
    })
    await act(async () => {
      await client.invalidateQueries({ queryKey: TEMPLATES_LIST_KEY })
    })
    await waitFor(() => expect(result.current.folderTemplateNames.get('Work')).toBe('Standup'))

    // External/sync .folder.md change invalidates folderConfigQueryKey('Work').
    mocks.templatesService.list.mockResolvedValue({
      templates: [
        { id: 'tpl-1', name: 'Standup', isBuiltIn: false },
        { id: 'tpl-2', name: 'Retro', isBuiltIn: false }
      ]
    })
    mocks.notesService.getFolderConfig.mockResolvedValue({ template: 'tpl-2' })
    await act(async () => {
      await client.invalidateQueries({ queryKey: TEMPLATES_LIST_KEY })
      await client.invalidateQueries({ queryKey: folderConfigQueryKey('Work') })
    })
    await waitFor(() => expect(result.current.folderTemplateNames.get('Work')).toBe('Retro'))
  })

  it('fetches positions when an initially empty vault gains its first notes and resets cleanly on remount', async () => {
    let vault: NoteListItem[] = []
    mocks.notesService.list.mockImplementation(async () => ({
      notes: vault,
      total: vault.length,
      hasMore: false
    }))
    mocks.notesService.getAllPositions.mockResolvedValue({
      success: true,
      positions: {}
    })

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    const sharedWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result, unmount } = renderHook(() => useNoteTreeData(), { wrapper: sharedWrapper })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)

    // First note arrives in the previously empty vault -> must refetch positions.
    vault = makeVault(1)
    mocks.notesService.getAllPositions.mockResolvedValue({
      success: true,
      positions: { 'Note 0.md': 0 }
    })
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['notes', 'list'] })
    })
    await waitFor(() => expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(2))
    expect(result.current.notePositions['Note 0.md']).toBe(0)

    // Unmount + remount (e.g. Activity hide/reveal) resets refs cleanly and fetches positions again.
    unmount()
    renderHook(() => useNoteTreeData(), { wrapper: sharedWrapper })
    await waitFor(() => expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(3))
  })
})
