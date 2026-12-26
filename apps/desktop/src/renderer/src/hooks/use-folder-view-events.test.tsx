import { QueryClient, QueryClientProvider, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderViewKeys } from './use-folder-view'
import { useFolderViewEvents } from './use-folder-view-events'

const mocks = vi.hoisted(() => ({
  noteListeners: {} as Record<string, Array<(payload?: unknown) => void>>,
  unsubscribe: vi.fn()
}))

vi.mock('@/services/notes-service', () => {
  const subscribe = (name: string) =>
    vi.fn((callback: (payload?: unknown) => void) => {
      ;(mocks.noteListeners[name] ??= []).push(callback)
      return () => {
        const list = mocks.noteListeners[name]
        if (list) {
          const idx = list.indexOf(callback)
          if (idx >= 0) list.splice(idx, 1)
        }
        mocks.unsubscribe()
      }
    })
  return {
    notesService: {},
    onTagsChanged: subscribe('tags-changed'),
    onNoteMoved: subscribe('moved'),
    onNoteDeleted: subscribe('deleted'),
    onNoteCreated: subscribe('created'),
    onNoteUpdated: subscribe('updated'),
    onNoteRenamed: subscribe('renamed')
  }
})

function emit(name: string, payload?: unknown): void {
  const listeners = mocks.noteListeners[name]
  if (!listeners) return
  for (const listener of Array.from(listeners)) {
    listener(payload)
  }
}

const SCOPE = { kind: 'folder', path: 'Notes' } as const

/** Longer than any coalescing window the hook is allowed to use. */
const PAST_THE_COALESCING_WINDOW_MS = 10_000

/**
 * Mounts the global event hook next to a real, active folder-view listing
 * query, so the assertions count actual refetches (queryFn calls) rather than
 * invalidation bookkeeping.
 */
function renderHarness() {
  const listNotes = vi.fn(async () => ({ notes: [] }))
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } }
  })

  const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  const rendered = renderHook(
    () => {
      useFolderViewEvents()
      useQuery({ queryKey: folderViewKeys.notes(SCOPE), queryFn: listNotes })
    },
    { wrapper }
  )

  return { listNotes, queryClient, ...rendered }
}

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('useFolderViewEvents', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    for (const key of Object.keys(mocks.noteListeners)) delete mocks.noteListeners[key]
    mocks.unsubscribe.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not refetch the listing while note updates keep arriving', async () => {
    const { listNotes } = renderHarness()
    await settle()
    expect(listNotes).toHaveBeenCalledTimes(1)

    // A typing session: the editor autosaves on a 1s debounce, and every save
    // emits notes:updated.
    for (let i = 0; i < 5; i++) {
      act(() => emit('updated'))
      await settle(1000)
    }

    expect(listNotes).toHaveBeenCalledTimes(1)
  })

  it('refetches the listing exactly once after the update burst ends', async () => {
    const { listNotes } = renderHarness()
    await settle()

    act(() => {
      emit('updated')
      emit('updated')
      emit('updated')
    })
    await settle(PAST_THE_COALESCING_WINDOW_MS)

    expect(listNotes).toHaveBeenCalledTimes(2)
  })

  it.each(['created', 'renamed', 'moved', 'deleted'])(
    'refetches the listing immediately on note %s',
    async (event) => {
      const { listNotes } = renderHarness()
      await settle()

      act(() => emit(event))
      await settle()

      expect(listNotes).toHaveBeenCalledTimes(2)
    }
  )

  it('does not refetch again for updates a structural event already covered', async () => {
    const { listNotes } = renderHarness()
    await settle()

    act(() => emit('updated'))
    act(() => emit('created'))
    await settle(PAST_THE_COALESCING_WINDOW_MS)

    expect(listNotes).toHaveBeenCalledTimes(2)
  })

  it('drops a pending update refetch and unsubscribes on unmount', async () => {
    const { listNotes, queryClient, unmount } = renderHarness()
    await settle()
    // The unmounted listing is inactive, so a late timer would not show up as a
    // refetch — assert on the invalidation the timer would still fire.
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')

    act(() => emit('updated'))
    unmount()
    await settle(PAST_THE_COALESCING_WINDOW_MS)

    expect(listNotes).toHaveBeenCalledTimes(1)
    expect(invalidateQueries).not.toHaveBeenCalled()
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(5)
  })

  it('patches same-folder renames in place without refetching any folder view', async () => {
    const scopeA = { kind: 'folder', path: 'area-00' } as const
    const scopeB = { kind: 'folder', path: 'area-01' } as const
    const listA = vi.fn(async () => ({
      notes: [
        {
          id: 'n1',
          path: 'notes/area-00/old.md',
          title: 'Old Title',
          emoji: null,
          folder: 'area-00',
          tags: [],
          created: '2026-01-01T00:00:00Z',
          modified: '2026-01-01T00:00:00Z',
          wordCount: 10,
          properties: {}
        }
      ],
      hasMore: false,
      total: 1
    }))
    const listB = vi.fn(async () => ({ notes: [], hasMore: false, total: 0 }))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } }
    })
    const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )

    const { result } = renderHook(
      () => {
        useFolderViewEvents()
        const a = useInfiniteQuery({
          queryKey: folderViewKeys.notes(scopeA),
          queryFn: listA,
          initialPageParam: 0,
          getNextPageParam: () => undefined
        })
        const b = useInfiniteQuery({
          queryKey: folderViewKeys.notes(scopeB),
          queryFn: listB,
          initialPageParam: 0,
          getNextPageParam: () => undefined
        })
        return { a, b }
      },
      { wrapper }
    )
    await settle()
    expect(listA).toHaveBeenCalledTimes(1)
    expect(listB).toHaveBeenCalledTimes(1)

    act(() =>
      emit('renamed', {
        id: 'n1',
        oldPath: 'notes/area-00/old.md',
        newPath: 'notes/area-00/new.md',
        oldTitle: 'Old Title',
        newTitle: 'New Title'
      })
    )
    await settle()

    expect(listA).toHaveBeenCalledTimes(1)
    expect(listB).toHaveBeenCalledTimes(1)
    expect(result.current.a.data?.pages[0].notes[0].title).toBe('New Title')
    expect(result.current.a.data?.pages[0].notes[0].path).toBe('notes/area-00/new.md')
  })

  it('invalidates both source and destination folders on move while leaving unrelated folders untouched', async () => {
    const scopeA = { kind: 'folder', path: 'area-00' } as const
    const scopeB = { kind: 'folder', path: 'area-01' } as const
    const scopeC = { kind: 'folder', path: 'area-02' } as const
    const scopeRoot = { kind: 'folder', path: '' } as const
    const listA = vi.fn(async () => ({ notes: [], hasMore: false, total: 0 }))
    const listB = vi.fn(async () => ({ notes: [], hasMore: false, total: 0 }))
    const listC = vi.fn(async () => ({ notes: [], hasMore: false, total: 0 }))
    const listRoot = vi.fn(async () => ({ notes: [], hasMore: false, total: 0 }))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } }
    })
    const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )

    renderHook(
      () => {
        useFolderViewEvents()
        useQuery({ queryKey: folderViewKeys.notes(scopeA), queryFn: listA })
        useQuery({ queryKey: folderViewKeys.notes(scopeB), queryFn: listB })
        useQuery({ queryKey: folderViewKeys.notes(scopeC), queryFn: listC })
        useQuery({ queryKey: folderViewKeys.notes(scopeRoot), queryFn: listRoot })
      },
      { wrapper }
    )
    await settle()

    act(() =>
      emit('moved', {
        id: 'n1',
        oldPath: 'notes/area-00/note-1.md',
        newPath: 'notes/area-01/note-1.md'
      })
    )
    await settle()

    expect(listA).toHaveBeenCalledTimes(2)
    expect(listB).toHaveBeenCalledTimes(2)
    expect(listRoot).toHaveBeenCalledTimes(2)
    expect(listC).toHaveBeenCalledTimes(1)
  })

  it('keeps unrelated folder views untouched on note create, delete, and scoped update', async () => {
    const scopeA = { kind: 'folder', path: 'area-00' } as const
    const scopeB = { kind: 'folder', path: 'area-01' } as const
    const listA = vi.fn(async () => ({
      notes: [
        {
          id: 'n1',
          path: 'notes/area-00/a.md',
          title: 'A',
          emoji: null,
          folder: 'area-00',
          tags: [],
          created: '2026-01-01T00:00:00Z',
          modified: '2026-01-01T00:00:00Z',
          wordCount: 5,
          properties: {}
        }
      ],
      hasMore: false,
      total: 1
    }))
    const listB = vi.fn(async () => ({ notes: [], hasMore: false, total: 0 }))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } }
    })
    const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )

    renderHook(
      () => {
        useFolderViewEvents()
        useInfiniteQuery({
          queryKey: folderViewKeys.notes(scopeA),
          queryFn: listA,
          initialPageParam: 0,
          getNextPageParam: () => undefined
        })
        useInfiniteQuery({
          queryKey: folderViewKeys.notes(scopeB),
          queryFn: listB,
          initialPageParam: 0,
          getNextPageParam: () => undefined
        })
      },
      { wrapper }
    )
    await settle()

    act(() => emit('created', { note: { id: 'n2', path: 'notes/area-00/b.md', tags: [] } }))
    await settle()
    expect(listA).toHaveBeenCalledTimes(2)
    expect(listB).toHaveBeenCalledTimes(1)

    act(() => emit('updated', { id: 'n1', changes: { content: 'edited' }, source: 'internal' }))
    await settle(PAST_THE_COALESCING_WINDOW_MS)
    expect(listA).toHaveBeenCalledTimes(3)
    expect(listB).toHaveBeenCalledTimes(1)

    act(() => emit('deleted', { id: 'n2', path: 'notes/area-00/b.md', source: 'internal' }))
    await settle()
    expect(listA).toHaveBeenCalledTimes(4)
    expect(listB).toHaveBeenCalledTimes(1)
  })
})
