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
    getPositions: vi.fn(),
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
  createdHandlers: [] as Array<(event: { note: NoteListItem; source: string }) => void>,
  deletedHandlers: [] as Array<(event: { id: string; path: string; source: string }) => void>,
  movedHandlers: [] as Array<(event: { id: string; oldPath: string; newPath: string }) => void>,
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
    onNoteCreated: (cb: (event: { note: NoteListItem; source: string }) => void) => {
      mocks.createdHandlers.push(cb)
      return () => {
        const idx = mocks.createdHandlers.indexOf(cb)
        if (idx >= 0) mocks.createdHandlers.splice(idx, 1)
      }
    },
    onNoteUpdated: unsubscribe,
    onNoteDeleted: (cb: (event: { id: string; path: string; source: string }) => void) => {
      mocks.deletedHandlers.push(cb)
      return () => {
        const idx = mocks.deletedHandlers.indexOf(cb)
        if (idx >= 0) mocks.deletedHandlers.splice(idx, 1)
      }
    },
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
    onNoteMoved: (cb: (event: { id: string; oldPath: string; newPath: string }) => void) => {
      mocks.movedHandlers.push(cb)
      return () => {
        const idx = mocks.movedHandlers.indexOf(cb)
        if (idx >= 0) mocks.movedHandlers.splice(idx, 1)
      }
    },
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
    mocks.createdHandlers.length = 0
    mocks.deletedHandlers.length = 0
    mocks.movedHandlers.length = 0
    mocks.renamedHandlers.length = 0
    mocks.notesService.getFolders.mockResolvedValue([])
    mocks.notesService.getAllPositions.mockResolvedValue({ success: true, positions: {} })
    mocks.notesService.getPositions.mockResolvedValue({ success: true, positions: [] })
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

  it('skips all per-folder config and template IPC at boot even on 500 folders with templates, and hydrates one folder on demand', async () => {
    const folders = Array.from({ length: 500 }, (_, i) => ({
      path: `area-${i}`,
      icon: null,
      iconColor: null
    }))
    mocks.notesService.getFolders.mockResolvedValue(folders)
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
    const { result, rerender } = renderHook(() => useNoteTreeData(), { wrapper: sharedWrapper })
    await waitFor(() => expect(result.current.folders).toHaveLength(500))

    // Zero boot IPCs for folder configs or templates regardless of folder count.
    expect(mocks.templatesService.list).not.toHaveBeenCalled()
    expect(mocks.notesService.getFolderConfig).not.toHaveBeenCalled()
    expect(result.current.folderTemplateNames.size).toBe(0)

    // Opening a single folder's context menu hydrates only that one folder.
    act(() => result.current.ensureFolderTemplateName('area-0'))
    await waitFor(() =>
      expect(result.current.folderTemplateNames.get('area-0')).toBe('Meeting Notes')
    )
    expect(mocks.templatesService.list).toHaveBeenCalledTimes(1)
    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledTimes(1)
    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledWith('area-0')

    // Refetching the folder list or re-opening the same menu triggers zero extra IPCs.
    mocks.notesService.getFolders.mockResolvedValue([...folders])
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['notes', 'folders'] })
    })
    await waitFor(() => expect(mocks.notesService.getFolders).toHaveBeenCalledTimes(2))
    act(() => result.current.ensureFolderTemplateName('area-0'))
    rerender()
    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledTimes(1)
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

  it('refreshes hydrated folderTemplateNames when folderConfig or templates caches invalidate', async () => {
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
    await waitFor(() => expect(result.current.folders).toHaveLength(1))

    act(() => result.current.ensureFolderTemplateName('Work'))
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

  it('refreshes only affected folder positions on create/move and patches deletes in place without calling getAllPositions', async () => {
    const existing: NoteListItem = {
      id: 'note-0',
      path: 'notes/area-00/Existing.md',
      title: 'Existing',
      created: new Date(0),
      modified: new Date(0),
      tags: [],
      wordCount: 0,
      emoji: null,
      localOnly: false,
      fileType: 'markdown'
    } as unknown as NoteListItem
    serve([existing])
    mocks.notesService.getAllPositions.mockResolvedValue({
      success: true,
      positions: { 'notes/area-00/Existing.md': 1 }
    })

    const { result } = renderHook(() => useNoteTreeData(), { wrapper })
    await waitFor(() => expect(result.current.notes).toHaveLength(1))
    await waitFor(() => expect(result.current.notePositions['notes/area-00/Existing.md']).toBe(1))
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)

    // Create a note in notes/area-00 -> calls getPositions('notes/area-00'), never getAllPositions.
    mocks.notesService.getPositions.mockResolvedValueOnce({
      success: true,
      positions: [
        { path: 'notes/area-00/Created.md', position: 0 },
        { path: 'notes/area-00/Existing.md', position: 1 }
      ]
    })
    await act(async () => {
      for (const cb of mocks.createdHandlers) {
        cb({
          note: {
            ...existing,
            id: 'note-1',
            path: 'notes/area-00/Created.md',
            title: 'Created'
          },
          source: 'internal'
        })
      }
    })
    await waitFor(() => expect(result.current.notePositions['notes/area-00/Created.md']).toBe(0))
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)
    expect(mocks.notesService.getPositions).toHaveBeenCalledWith('notes/area-00')

    // Move the note to notes/area-01 -> drops old key and refreshes only notes/area-01.
    mocks.notesService.getPositions.mockResolvedValueOnce({
      success: true,
      positions: [{ path: 'notes/area-01/Created.md', position: 0 }]
    })
    await act(async () => {
      for (const cb of mocks.movedHandlers) {
        cb({
          id: 'note-1',
          oldPath: 'notes/area-00/Created.md',
          newPath: 'notes/area-01/Created.md'
        })
      }
    })
    await waitFor(() => expect(result.current.notePositions['notes/area-01/Created.md']).toBe(0))
    expect(result.current.notePositions['notes/area-00/Created.md']).toBeUndefined()
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)
    expect(mocks.notesService.getPositions).toHaveBeenLastCalledWith('notes/area-01')

    // Delete the note -> drops key in place with 0 IPCs.
    const posCallsBeforeDelete = mocks.notesService.getPositions.mock.calls.length
    await act(async () => {
      for (const cb of mocks.deletedHandlers) {
        cb({ id: 'note-1', path: 'notes/area-01/Created.md', source: 'internal' })
      }
    })
    await waitFor(() =>
      expect(result.current.notePositions['notes/area-01/Created.md']).toBeUndefined()
    )
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)
    expect(mocks.notesService.getPositions).toHaveBeenCalledTimes(posCallsBeforeDelete)
  })

  it('commits both folders when back-to-back events hit different folders while the first getPositions is pending', async () => {
    const existing: NoteListItem = {
      id: 'note-0',
      path: 'alpha/Existing.md',
      title: 'Existing',
      created: new Date(0),
      modified: new Date(0),
      tags: [],
      wordCount: 0,
      emoji: null,
      localOnly: false,
      fileType: 'markdown'
    } as unknown as NoteListItem
    serve([existing])
    mocks.notesService.getAllPositions.mockResolvedValue({
      success: true,
      positions: { 'alpha/Existing.md': 1 }
    })

    let resolveAlpha:
      | ((v: { success: boolean; positions: Array<{ path: string; position: number }> }) => void)
      | null = null
    let resolveBeta:
      | ((v: { success: boolean; positions: Array<{ path: string; position: number }> }) => void)
      | null = null
    mocks.notesService.getPositions.mockImplementation((folderPath: string) => {
      if (folderPath === 'alpha') {
        return new Promise((resolve) => {
          resolveAlpha = resolve
        })
      }
      if (folderPath === 'beta') {
        return new Promise((resolve) => {
          resolveBeta = resolve
        })
      }
      return Promise.resolve({ success: true, positions: [] })
    })

    const { result } = renderHook(() => useNoteTreeData(), { wrapper })
    await waitFor(() => expect(result.current.notePositions['alpha/Existing.md']).toBe(1))

    // Fire create in `alpha` (stays pending), then immediately fire create in `beta`.
    await act(async () => {
      for (const cb of mocks.createdHandlers) {
        cb({
          note: { ...existing, id: 'note-a', path: 'alpha/A.md', title: 'A' },
          source: 'internal'
        })
      }
    })
    await waitFor(() => expect(resolveAlpha).not.toBeNull())

    await act(async () => {
      for (const cb of mocks.createdHandlers) {
        cb({
          note: { ...existing, id: 'note-b', path: 'beta/B.md', title: 'B' },
          source: 'internal'
        })
      }
    })
    await waitFor(() => expect(resolveBeta).not.toBeNull())

    // Resolve `beta` first, then `alpha` — both must commit without cancelling `alpha`.
    await act(async () => {
      resolveBeta?.({ success: true, positions: [{ path: 'beta/B.md', position: 0 }] })
      resolveAlpha?.({
        success: true,
        positions: [
          { path: 'alpha/A.md', position: 0 },
          { path: 'alpha/Existing.md', position: 1 }
        ]
      })
    })

    await waitFor(() => {
      expect(result.current.notePositions['alpha/A.md']).toBe(0)
      expect(result.current.notePositions['beta/B.md']).toBe(0)
    })
    expect(mocks.notesService.getAllPositions).toHaveBeenCalledTimes(1)
  })
})
