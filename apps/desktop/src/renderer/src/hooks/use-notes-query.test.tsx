import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { APP_QUERY_DEFAULT_OPTIONS } from '@/lib/query-client-options'
import {
  notesKeys,
  useNote,
  useNoteFoldersQuery,
  useNoteLinksQuery,
  useNoteMutations,
  useNotesList,
  useNoteTagsQuery
} from './use-notes-query'
import type { Note, NoteListItem, NoteListResponse } from '../services/notes-service'

type NoteEvent = { id: string; changes?: { content?: unknown }; source?: string }
type EmptyHandler = () => void
type MovedHandler = (event?: { id: string; oldPath: string; newPath: string }) => void
type NoteHandler = (event: NoteEvent) => void

const mocks = vi.hoisted(() => ({
  notesService: {
    get: vi.fn(),
    list: vi.fn(),
    getFolders: vi.fn(),
    createFolder: vi.fn(),
    getFolderConfig: vi.fn(),
    setFolderConfig: vi.fn(),
    getLinks: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    rename: vi.fn(),
    move: vi.fn()
  },
  tagsService: {
    getAllWithCounts: vi.fn()
  },
  handlers: {
    created: [] as ((event?: { note?: { id: string }; source: string }) => void)[],
    updated: [] as NoteHandler[],
    deleted: [] as NoteHandler[],
    renamed: [] as NoteHandler[],
    moved: [] as MovedHandler[],
    linksChanged: [] as ((event: { sourceIds: string[]; targetIds: string[] }) => void)[],
    dropped: [] as EmptyHandler[],
    indexProgress: [] as ((progress: number) => void)[],
    journal: [] as EmptyHandler[],
    canvas: [] as EmptyHandler[]
  },
  /** While set, `notes:created` listeners wait in `createdPending` before they go live. */
  createdHeld: false,
  createdPending: [] as (() => void)[]
}))

vi.mock('@/services/notes-service', () => ({
  notesService: mocks.notesService,
  // Hears events at once but never goes live, so the list groups, which wait on it, never re-read.
  // A test that holds it releases the listen, which then hears events and goes live.
  onNoteCreated: (
    callback: (event?: { note?: { id: string }; source: string }) => void,
    live?: () => void
  ) => {
    const attach = (): void => {
      mocks.handlers.created.push(callback)
      live?.()
    }
    if (mocks.createdHeld) mocks.createdPending.push(attach)
    else mocks.handlers.created.push(callback)
    return vi.fn()
  },
  onNoteUpdated: (callback: NoteHandler, live?: () => void) => {
    mocks.handlers.updated.push(callback)
    live?.()
    return vi.fn()
  },
  onNoteDeleted: (callback: NoteHandler, live?: () => void) => {
    mocks.handlers.deleted.push(callback)
    live?.()
    return vi.fn()
  },
  onNoteRenamed: (callback: NoteHandler, live?: () => void) => {
    mocks.handlers.renamed.push(callback)
    live?.()
    return vi.fn()
  },
  onNoteMoved: (callback: MovedHandler, live?: () => void) => {
    mocks.handlers.moved.push(callback)
    live?.()
    return vi.fn()
  },
  onNoteLinksChanged: (callback: (event: { sourceIds: string[]; targetIds: string[] }) => void) => {
    mocks.handlers.linksChanged.push(callback)
    return vi.fn()
  },
  onNoteEventsDropped: (callback: EmptyHandler, live?: () => void) => {
    mocks.handlers.dropped.push(callback)
    live?.()
    return vi.fn()
  }
}))

vi.mock('@/services/tags-service', () => ({
  tagsService: mocks.tagsService
}))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

vi.mock('react-i18next', () => ({
  getI18n: () => ({ getFixedT: () => (key: string) => key })
}))

vi.mock('@/services/canvas-service', () => {
  const subscribe = (callback: EmptyHandler) => {
    mocks.handlers.canvas.push(callback)
    return vi.fn()
  }
  return { onCanvasCreated: subscribe, onCanvasUpdated: subscribe, onCanvasDeleted: subscribe }
})

vi.mock('@/services/journal-service', () => {
  const subscribe = (callback: EmptyHandler) => {
    mocks.handlers.journal.push(callback)
    return vi.fn()
  }
  return {
    onJournalEntryCreated: subscribe,
    onJournalEntryUpdated: subscribe,
    onJournalEntryDeleted: subscribe
  }
})

vi.mock('@/services/vault-service', () => ({
  onVaultIndexProgress: (callback: (progress: number) => void) => {
    mocks.handlers.indexProgress.push(callback)
    return vi.fn()
  }
}))

const note = (id: string, title: string): Note =>
  ({
    id,
    title,
    path: `notes/${title}.md`,
    content: `# ${title}`,
    tags: [],
    properties: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }) as Note

const listItem = (id: string, title: string): NoteListItem =>
  ({
    id,
    title,
    path: `notes/${title}.md`,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }) as NoteListItem

describe('use-notes-query', () => {
  let queryClient: QueryClient

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  beforeEach(() => {
    vi.clearAllMocks()
    // A failed test leaves its `mockResolvedValueOnce` answers queued for the next one.
    for (const service of [mocks.notesService, mocks.tagsService]) {
      for (const fn of Object.values(service)) fn.mockReset()
    }
    for (const handlers of Object.values(mocks.handlers)) handlers.length = 0
    mocks.createdHeld = false
    mocks.createdPending.length = 0
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, gcTime: Infinity },
        mutations: { retry: false }
      }
    })

    mocks.notesService.get.mockResolvedValue(note('n1', 'First'))
    mocks.notesService.list.mockResolvedValue({
      notes: [listItem('n1', 'First')],
      total: 1,
      hasMore: false
    } satisfies NoteListResponse)
    mocks.notesService.getFolders.mockResolvedValue([{ path: 'Work', name: 'Work', count: 1 }])
    mocks.notesService.createFolder.mockResolvedValue({ success: true })
    mocks.notesService.getFolderConfig.mockResolvedValue({ sortBy: 'title' })
    mocks.notesService.setFolderConfig.mockResolvedValue({ success: true })
    mocks.notesService.getLinks.mockResolvedValue({
      outgoing: [{ id: 'n2', title: 'Second' }],
      incoming: []
    })
    mocks.notesService.create.mockResolvedValue({ success: true, note: note('n2', 'Second') })
    mocks.notesService.update.mockResolvedValue({ success: true, note: note('n1', 'Updated') })
    mocks.notesService.delete.mockResolvedValue({ success: true })
    mocks.notesService.rename.mockResolvedValue({ success: true, note: note('n1', 'Renamed') })
    mocks.notesService.move.mockResolvedValue({ success: true, note: note('n1', 'Moved') })
    mocks.tagsService.getAllWithCounts.mockResolvedValue({
      tags: [{ name: 'work', color: '#ff0000', count: 2 }]
    })
  })

  it('fetches a single note and refreshes it from note events', async () => {
    const { result } = renderHook(() => useNote('n1'), { wrapper })

    await waitFor(() => expect(result.current.note?.title).toBe('First'))

    mocks.notesService.get.mockResolvedValueOnce(note('n1', 'Refreshed'))
    await act(async () => {
      mocks.handlers.updated[0]({ id: 'n1', changes: { content: 'changed' } })
    })

    await waitFor(() => expect(result.current.note?.title).toBe('Refreshed'))

    await act(async () => {
      mocks.handlers.deleted[0]({ id: 'n1' })
    })
    expect(queryClient.getQueryData(notesKeys.note('n1'))).toBeUndefined()
  })

  // #3517: a note opened before it reached this device (a peer's note, opened by its title while
  // sync is still writing its file) read as absent. Its arrival sends `notes:created` only, and the
  // page stayed blank on that null.
  it('reads a note that was absent again when it is created', async () => {
    mocks.notesService.get.mockResolvedValueOnce(null)
    const { result } = renderHook(() => useNote('n9', { readOnMount: true }), { wrapper })
    await waitFor(() =>
      expect(queryClient.getQueryState(notesKeys.note('n9'))?.status).toBe('success')
    )
    expect(result.current.note).toBeNull()

    mocks.notesService.get.mockResolvedValueOnce(note('n9', 'Arrived'))
    await act(async () => {
      for (const created of mocks.handlers.created) created({ note: { id: 'n8' }, source: 'sync' })
    })
    expect(mocks.notesService.get).toHaveBeenCalledTimes(1)
    await act(async () => {
      for (const created of mocks.handlers.created) created({ note: { id: 'n9' }, source: 'sync' })
    })

    await waitFor(() => expect(result.current.note?.title).toBe('Arrived'))
  })

  // #3517: the note's file landed after its first read answered absent but before its
  // `notes:created` listener went live, so the event reached nobody. The read again once every
  // listener is live finds it; one made before the created listener is live would not.
  it('reads an absent note again once its created listener is live', async () => {
    mocks.createdHeld = true
    mocks.notesService.get.mockResolvedValue(null)
    const { result } = renderHook(() => useNote('n9', { readOnMount: true }), { wrapper })
    await waitFor(() =>
      expect(queryClient.getQueryState(notesKeys.note('n9'))?.status).toBe('success')
    )
    expect(result.current.note).toBeNull()

    mocks.notesService.get.mockResolvedValue(note('n9', 'Arrived'))
    await act(async () => {
      for (const attach of mocks.createdPending.splice(0)) attach()
    })

    await waitFor(() => expect(result.current.note?.title).toBe('Arrived'))
  })

  // #3517: the note arrived while the page's first read was out. TanStack folds an invalidation into
  // a read under way while the query has no data, and that read answered from before the arrival.
  it('reads a note again when it is created while its first read is out', async () => {
    let answerFirst: (value: Note | null) => void = () => {}
    mocks.notesService.get.mockImplementationOnce(
      () =>
        new Promise<Note | null>((resolve) => {
          answerFirst = resolve
        })
    )
    mocks.notesService.get.mockResolvedValueOnce(note('n9', 'Arrived'))
    const { result } = renderHook(() => useNote('n9', { readOnMount: true }), { wrapper })
    await waitFor(() => expect(mocks.notesService.get).toHaveBeenCalledTimes(1))

    await act(async () => {
      for (const created of mocks.handlers.created) created({ note: { id: 'n9' }, source: 'sync' })
    })
    await act(async () => {
      answerFirst(null)
    })

    await waitFor(() => expect(result.current.note?.title).toBe('Arrived'))
  })

  // #4146: the note is a local read. With TanStack's default network mode the WebView's `offline`
  // event paused it, and the page showed no note and no spinner.
  describe('while the WebView reports offline', () => {
    afterEach(() => onlineManager.setOnline(true))

    it('still reads the note with the app query defaults', async () => {
      queryClient = new QueryClient({ defaultOptions: APP_QUERY_DEFAULT_OPTIONS })
      onlineManager.setOnline(false)

      const { result } = renderHook(() => useNote('n1'), { wrapper })

      await waitFor(() => expect(result.current.note?.title).toBe('First'))
      expect(mocks.notesService.get).toHaveBeenCalledWith('n1')
    })

    it('still writes a note update with the app mutation defaults', async () => {
      queryClient = new QueryClient({ defaultOptions: APP_QUERY_DEFAULT_OPTIONS })
      onlineManager.setOnline(false)

      const { result } = renderHook(() => useNoteMutations(), { wrapper })
      await act(async () => {
        await result.current.updateNote.mutateAsync({ id: 'n1', tags: ['offline'] })
      })

      expect(mocks.notesService.update.mock.calls[0][0]).toEqual({ id: 'n1', tags: ['offline'] })
    })
  })

  // A page opened again from a fresh cache, or switched to a cached note, reads the file again:
  // an outside edit made while no page had the note open sends it no event (#3967).
  it('reads a cached note again on mount and on a switch to it, when asked to', async () => {
    queryClient.setQueryData(notesKeys.note('n1'), note('n1', 'Cached'))
    queryClient.setQueryData(notesKeys.note('n2'), note('n2', 'Cached'))
    mocks.notesService.get.mockImplementation(async (id: string) => note(id, 'On disk'))
    const { result, rerender } = renderHook(({ id, readOnMount }) => useNote(id, { readOnMount }), {
      wrapper,
      initialProps: { id: 'n1', readOnMount: true }
    })
    expect(result.current.note?.title).toBe('Cached')
    await waitFor(() => expect(result.current.note?.title).toBe('On disk'))
    expect(result.current.isFetchedAfterMount).toBe(true)

    rerender({ id: 'n2', readOnMount: true })
    expect(result.current.isFetchedAfterMount).toBe(false)
    await waitFor(() => expect(result.current.note?.title).toBe('On disk'))

    // Other readers keep the cache's freshness.
    queryClient.setQueryData(notesKeys.note('n3'), note('n3', 'Cached'))
    rerender({ id: 'n3', readOnMount: false })
    expect(mocks.notesService.get).not.toHaveBeenCalledWith('n3')
  })

  it('#3958: the open note takes its new path when it moves, and ignores other notes moving', async () => {
    const { result } = renderHook(() => useNote('n1'), { wrapper })
    await waitFor(() => expect(result.current.note?.path).toBe('notes/First.md'))

    // What the folder rename leaves on disk: the read answers the new path.
    mocks.notesService.get.mockResolvedValue({ ...note('n1', 'First'), path: 'Archive/First.md' })
    const move = (id: string, oldPath: string, newPath: string) =>
      act(async () => {
        for (const handler of mocks.handlers.moved) handler({ id, oldPath, newPath })
      })

    const reads = mocks.notesService.get.mock.calls.length
    await move('n2', 'notes/Other.md', 'Archive/Other.md')
    expect(result.current.note?.path).toBe('notes/First.md')

    await move('n1', 'notes/First.md', 'Archive/First.md')
    await waitFor(() => expect(result.current.note?.path).toBe('Archive/First.md'))
    // The move patches the cached note: the editor's text is not read again.
    expect(mocks.notesService.get).toHaveBeenCalledTimes(reads)
  })

  it('#3981: a read in flight when the note moves does not bring the old path back', async () => {
    const { result } = renderHook(() => useNote('n1'), { wrapper })
    await waitFor(() => expect(result.current.note?.path).toBe('notes/First.md'))

    // An edit's refetch is reading the note when the folder rename lands.
    let answerStale: (value: Note) => void = () => {}
    mocks.notesService.get.mockImplementationOnce(
      () => new Promise<Note>((resolve) => (answerStale = resolve))
    )
    mocks.notesService.get.mockResolvedValue({ ...note('n1', 'First'), path: 'Archive/First.md' })
    await act(async () => {
      mocks.handlers.updated[0]({ id: 'n1', changes: { content: 'changed' } })
    })
    await act(async () => {
      for (const handler of mocks.handlers.moved) {
        handler({ id: 'n1', oldPath: 'notes/First.md', newPath: 'Archive/First.md' })
      }
    })
    await act(async () => answerStale(note('n1', 'First')))

    await waitFor(() => expect(result.current.note?.path).toBe('Archive/First.md'))
    expect(result.current.isFetching).toBe(false)
  })

  it('#4295: a move while the first read is out reads the note again', async () => {
    // The first read began before the move and has no data to patch: its answer is the old path.
    let answerStale: (value: Note) => void = () => {}
    mocks.notesService.get.mockImplementationOnce(
      () => new Promise<Note>((resolve) => (answerStale = resolve))
    )
    mocks.notesService.get.mockResolvedValue({ ...note('n1', 'First'), path: 'Archive/First.md' })
    const { result } = renderHook(() => useNote('n1'), { wrapper })
    await waitFor(() => expect(mocks.handlers.moved.length).toBeGreaterThan(0))

    await act(async () => {
      for (const handler of mocks.handlers.moved) {
        handler({ id: 'n1', oldPath: 'notes/First.md', newPath: 'Archive/First.md' })
      }
    })
    await act(async () => answerStale(note('n1', 'First')))

    await waitFor(() => expect(result.current.note?.path).toBe('Archive/First.md'))
  })

  it('fetches note lists and invalidates them on create, rename, move, update, and delete events', async () => {
    vi.useFakeTimers()
    try {
      const { result } = renderHook(() => useNotesList({ folder: 'Work' }), { wrapper })
      await vi.advanceTimersByTimeAsync(0)
      expect(result.current.notes[0]?.title).toBe('First')
      expect(mocks.notesService.list).toHaveBeenCalledWith({ folder: 'Work' })

      mocks.notesService.list.mockResolvedValue({
        notes: [listItem('n2', 'Second')],
        total: 1,
        hasMore: false
      } satisfies NoteListResponse)

      const events = [
        () => mocks.handlers.created[0]({ source: 'internal' }),
        () => mocks.handlers.updated[0]({ id: 'n2', source: 'internal' }),
        () => mocks.handlers.renamed[0]({ id: 'n2' }),
        () => mocks.handlers.moved[0](),
        () => mocks.handlers.deleted[0]({ id: 'n2', source: 'internal' })
      ]
      for (const [i, fire] of events.entries()) {
        // Apart, so each event is the first of its own burst.
        await vi.advanceTimersByTimeAsync(300)
        fire()
        await vi.advanceTimersByTimeAsync(0)
        expect(mocks.notesService.list).toHaveBeenCalledTimes(i + 2)
      }
      expect(result.current.notes[0]?.title).toBe('Second')
    } finally {
      vi.useRealTimers()
    }
  })

  it('patches note create, move, and delete events in place with zero list refetches, and refetches on dropped events', async () => {
    mocks.notesService.list.mockResolvedValue({
      notes: [listItem('n1', 'First', 'Work/First.md')],
      total: 1,
      hasMore: false
    } satisfies NoteListResponse)

    const { result } = renderHook(() => useNotesList({ fields: 'tree', limit: 10000 }), { wrapper })
    await waitFor(() => expect(result.current.notes).toHaveLength(1))
    const callsAfterBoot = mocks.notesService.list.mock.calls.length

    // Create event with full NoteListItem patches in place -> 0 refetches.
    act(() => {
      mocks.handlers.created[0]({
        note: listItem('n2', 'Second', 'Work/Second.md'),
        source: 'internal'
      })
    })
    await waitFor(() => expect(result.current.notes.map((n) => n.id)).toEqual(['n2', 'n1']))
    expect(result.current.total).toBe(2)
    expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot)

    // Move event patches path in place -> 0 refetches.
    act(() => {
      mocks.handlers.moved[0]({
        id: 'n1',
        oldPath: 'Work/First.md',
        newPath: 'Archive/First.md'
      })
    })
    await waitFor(() =>
      expect(result.current.notes.find((n) => n.id === 'n1')?.path).toBe('Archive/First.md')
    )
    expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot)

    // Delete event removes item in place -> 0 refetches.
    act(() => {
      mocks.handlers.deleted[0]({
        id: 'n2',
        path: 'Work/Second.md',
        source: 'internal'
      })
    })
    await waitFor(() => expect(result.current.notes.map((n) => n.id)).toEqual(['n1']))
    expect(result.current.total).toBe(1)
    expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot)

    // Dropped events fall back to a full list refetch.
    mocks.notesService.list.mockResolvedValueOnce({
      notes: [listItem('n-recovered', 'Recovered', 'Work/Recovered.md')],
      total: 1,
      hasMore: false
    } satisfies NoteListResponse)
    act(() => {
      mocks.handlers.dropped[0]()
    })
    await waitFor(() => expect(result.current.notes[0]?.id).toBe('n-recovered'))
    expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot + 1)
  })

  // #4300: a burst of events over a list that already has data (a sync pull, a bulk import) ends in
  // a read that lands.
  it('lets the read that follows a burst of events over a list with data land', async () => {
    const { result } = renderHook(() => useNotesList(), { wrapper })
    await waitFor(() => expect(result.current.notes[0]?.title).toBe('First'))

    const answers: Array<(value: NoteListResponse) => void> = []
    mocks.notesService.list.mockImplementation(
      () => new Promise<NoteListResponse>((resolve) => answers.push(resolve))
    )
    await act(async () => {
      mocks.handlers.created[0]({ source: 'internal' })
      mocks.handlers.created[0]({ source: 'internal' })
      mocks.handlers.created[0]({ source: 'internal' })
    })
    await waitFor(() => expect(answers.length).toBeGreaterThan(0))
    await act(async () =>
      answers[answers.length - 1]({
        notes: [listItem('n2', 'Second')],
        total: 1,
        hasMore: false
      })
    )

    await waitFor(() => expect(result.current.notes[0]?.title).toBe('Second'))
    expect(result.current.isFetching).toBe(false)
  })

  it('refetches a burst of note events once at its start and once at its end', async () => {
    vi.useFakeTimers()
    try {
      const { result } = renderHook(() => useNotesList({ folder: 'Work' }), { wrapper })
      await vi.advanceTimersByTimeAsync(0)
      expect(result.current.notes[0]?.title).toBe('First')

      mocks.notesService.list.mockResolvedValue({
        notes: [listItem('n2', 'Moved')],
        total: 1,
        hasMore: false
      } satisfies NoteListResponse)

      // A folder rename sends one event per note it moved.
      for (let i = 0; i < 2500; i++) mocks.handlers.moved[0]()
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(2)
      // The rest of the burst folds into one refetch after the burst window.
      await vi.advanceTimersByTimeAsync(300)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(600)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(3)
      expect(result.current.notes[0]?.title).toBe('Moved')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a first-sync write-back stream refetches the lists by cost, once for every mounted list', async () => {
    vi.useFakeTimers()
    try {
      // Main answers with the vault as it is when the call lands, after the time a full
      // notes_list takes on a large vault.
      const LIST_MS = 400
      let latest = 'First'
      mocks.notesService.list.mockImplementation(() => {
        const title = latest
        return new Promise<NoteListResponse>((resolve) =>
          setTimeout(
            () => resolve({ notes: [listItem('n1', title)], total: 1, hasMore: false }),
            LIST_MS
          )
        )
      })
      const tree = renderHook(() => useNotesList({ fields: 'tree' }), { wrapper })
      renderHook(() => useNotesList({ sortBy: 'modified', sortOrder: 'desc' }), { wrapper })
      await vi.advanceTimersByTimeAsync(LIST_MS)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(2)
      // Both lists share one subscription.
      expect(mocks.handlers.updated).toHaveLength(1)
      const fireUpdated = (event: NoteEvent & { source: string }) => {
        for (const handler of mocks.handlers.updated) handler(event)
      }

      // The settle phase writes back one body about every 250 ms.
      const WRITE_BACKS = 1000
      const GAP_MS = 250
      for (let i = 0; i < WRITE_BACKS; i++) {
        latest = `Body ${i}`
        fireUpdated({ id: `n${i}`, changes: { content: latest }, source: 'sync' })
        await vi.advanceTimersByTimeAsync(GAP_MS)
      }
      await vi.advanceTimersByTimeAsync(60_000)

      // Each refetch is followed by a rest of ten times its cost, capped at 2.5 s, and one
      // refetch reads both mounted lists.
      const rest = Math.min(2500, LIST_MS * 10)
      const maxRounds = Math.ceil((WRITE_BACKS * GAP_MS) / (LIST_MS + rest)) + 2
      const streamCalls = mocks.notesService.list.mock.calls.length - 2
      expect(streamCalls).toBeLessThanOrEqual(maxRounds * 2)
      // The lists end where an unbatched run ends.
      expect(tree.result.current.notes[0]?.title).toBe(`Body ${WRITE_BACKS - 1}`)

      // A single edit after the stream refreshes at once.
      const before = mocks.notesService.list.mock.calls.length
      latest = 'Edited'
      fireUpdated({ id: 'n1', changes: { content: latest }, source: 'internal' })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(before + 2)
      await vi.advanceTimersByTimeAsync(LIST_MS + 10)
      expect(tree.result.current.notes[0]?.title).toBe('Edited')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a user edit or a journal write mid-rest shows within the burst window, however slow the list call', async () => {
    vi.useFakeTimers()
    try {
      // A 3 s list call during a first sync earns a long rest after a sync write-back.
      const LIST_MS = 3000
      let latest = 'First'
      mocks.notesService.list.mockImplementation(() => {
        const title = latest
        return new Promise<NoteListResponse>((resolve) =>
          setTimeout(
            () => resolve({ notes: [listItem('n1', title)], total: 1, hasMore: false }),
            LIST_MS
          )
        )
      })
      const { result } = renderHook(() => useNotesList({ fields: 'tree', includeJournals: true }), {
        wrapper
      })
      await vi.advanceTimersByTimeAsync(LIST_MS)
      const fireUpdated = (event: NoteEvent & { source: string }) => {
        for (const handler of mocks.handlers.updated) handler(event)
      }

      latest = 'Synced'
      fireUpdated({ id: 'n1', changes: { content: latest }, source: 'sync' })
      await vi.advanceTimersByTimeAsync(LIST_MS + 100)
      expect(result.current.notes[0]?.title).toBe('Synced')

      // Mid-rest, the user types: the list follows one burst window after the last refetch
      // settled, plus one list call.
      latest = 'Typed'
      fireUpdated({ id: 'n1', changes: { content: latest }, source: 'internal' })
      await vi.advanceTimersByTimeAsync(150 + LIST_MS + 10)
      expect(result.current.notes[0]?.title).toBe('Typed')

      // Journal events carry no source and are bounded the same way.
      await vi.advanceTimersByTimeAsync(100)
      latest = 'Journal'
      mocks.handlers.journal[0]()
      await vi.advanceTimersByTimeAsync(150 + LIST_MS + 10)
      expect(result.current.notes[0]?.title).toBe('Journal')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a list call that never settles does not freeze list refresh', async () => {
    vi.useFakeTimers()
    try {
      const { result } = renderHook(() => useNotesList(), { wrapper })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(1)
      const fireUpdated = (event: NoteEvent & { source: string }) => {
        for (const handler of mocks.handlers.updated) handler(event)
      }

      mocks.notesService.list.mockImplementationOnce(() => new Promise(() => {}))
      fireUpdated({ id: 'n1', changes: { content: 'x' }, source: 'sync' })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(15_000)
      mocks.notesService.list.mockResolvedValue({
        notes: [listItem('n1', 'Recovered')],
        total: 1,
        hasMore: false
      } satisfies NoteListResponse)
      fireUpdated({ id: 'n1', changes: { content: 'y' }, source: 'internal' })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.notesService.list).toHaveBeenCalledTimes(3)
      expect(result.current.notes[0]?.title).toBe('Recovered')
    } finally {
      vi.useRealTimers()
    }
  })

  it('refetches a list that includes journal entries on journal events, and only that one', async () => {
    renderHook(() => useNotesList({ fields: 'tree' }), { wrapper })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(1))
    // A list without journal entries does not listen to the Journal at all.
    expect(mocks.handlers.journal).toHaveLength(0)

    renderHook(() => useNotesList({ fields: 'tree', includeJournals: true }), { wrapper })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(2))
    expect(mocks.notesService.list).toHaveBeenLastCalledWith({
      fields: 'tree',
      includeJournals: true
    })
    expect(mocks.handlers.journal).toHaveLength(3)

    await act(async () => {
      mocks.handlers.journal[0]()
    })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(4))
  })

  it('refetches the lists, the tags and the open note when note events were dropped', async () => {
    const list = renderHook(() => useNotesList(), { wrapper })
    const open = renderHook(() => useNote('n1'), { wrapper })
    const tags = renderHook(() => useNoteTagsQuery(), { wrapper })
    await waitFor(() => expect(list.result.current.notes[0]?.title).toBe('First'))
    await waitFor(() => expect(open.result.current.note?.title).toBe('First'))
    await waitFor(() => expect(tags.result.current.tags).toHaveLength(1))
    expect(mocks.handlers.dropped).toHaveLength(2)

    mocks.notesService.list.mockResolvedValue({
      notes: [listItem('n2', 'Missed')],
      total: 1,
      hasMore: false
    } satisfies NoteListResponse)
    mocks.notesService.get.mockResolvedValue(note('n1', 'Edited outside'))
    await act(async () => {
      for (const dropped of mocks.handlers.dropped) dropped()
    })

    await waitFor(() => expect(list.result.current.notes[0]?.title).toBe('Missed'))
    await waitFor(() => expect(open.result.current.note?.title).toBe('Edited outside'))
    await waitFor(() => expect(mocks.tagsService.getAllWithCounts).toHaveBeenCalledTimes(2))
  })

  it('#1832: refetches lists on background index-build progress, throttled, always at completion', async () => {
    const { result } = renderHook(() => useNotesList(), { wrapper })

    await waitFor(() => expect(result.current.notes[0]?.title).toBe('First'))

    mocks.notesService.list.mockResolvedValue({
      notes: [listItem('n9', 'Indexed')],
      total: 1,
      hasMore: false
    } satisfies NoteListResponse)

    const beat = mocks.handlers.indexProgress[0]
    expect(beat).toBeDefined()

    // Progress beats arrive every 10 walked files â a burst inside the throttle
    // window collapses to a single refetch.
    await act(async () => {
      beat(10)
      beat(20)
      beat(30)
    })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(2))

    // The completion beat always lands so the finished tree is fetched.
    await act(async () => {
      beat(100)
    })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(3))
    expect(result.current.notes[0]?.title).toBe('Indexed')
  })

  it('loads tags, folders, folder mutations, and link queries with event invalidation', async () => {
    const tagsHook = renderHook(() => useNoteTagsQuery(), { wrapper })
    await waitFor(() =>
      expect(tagsHook.result.current.tags[0]).toEqual({
        tag: 'work',
        color: '#ff0000',
        count: 2,
        icon: null,
        categoryId: null,
        sortOrder: 0
      })
    )

    const foldersHook = renderHook(() => useNoteFoldersQuery(), { wrapper })
    await waitFor(() => expect(foldersHook.result.current.folders[0]?.name).toBe('Work'))

    await act(async () => {
      expect(await foldersHook.result.current.createFolder('Projects')).toBe(true)
      expect(await foldersHook.result.current.setFolderIcon('Work', 'icon:folder')).toBe(true)
    })
    expect(mocks.notesService.setFolderConfig).toHaveBeenCalledWith('Work', {
      sortBy: 'title',
      icon: 'icon:folder'
    })

    const linksHook = renderHook(() => useNoteLinksQuery('n1'), { wrapper })
    await waitFor(() => expect(linksHook.result.current.outgoing[0]?.title).toBe('Second'))

    mocks.notesService.getLinks.mockResolvedValueOnce({
      outgoing: [],
      incoming: [{ id: 'n3', title: 'Third' }]
    })
    await act(async () => {
      mocks.handlers.updated.find(Boolean)?.({ id: 'other', changes: { content: 'changed' } })
    })
    await waitFor(() => expect(linksHook.result.current.incoming[0]?.title).toBe('Third'))
  })

  it('tells the user when a folder icon write is refused or throws', async () => {
    const { result } = renderHook(() => useNoteFoldersQuery(), { wrapper })
    await waitFor(() => expect(result.current.folders[0]?.name).toBe('Work'))

    mocks.notesService.setFolderConfig.mockResolvedValueOnce({ success: false, error: 'denied' })
    await act(async () => {
      expect(await result.current.setFolderIcon('Work', 'icon:folder')).toBe(false)
    })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('phaseI.toasts.failedToUpdateIcon')

    mocks.notesService.getFolderConfig.mockRejectedValueOnce(new Error('ipc down'))
    await act(async () => {
      expect(await result.current.setFolderIcon('Work', null)).toBe(false)
    })
    expect(toast.error).toHaveBeenCalledTimes(2)

    await act(async () => {
      expect(await result.current.setFolderIcon('Work', 'icon:folder')).toBe(true)
    })
    expect(toast.error).toHaveBeenCalledTimes(2)
  })

  it('serializes rapid folder icon and color updates per folder without clobbering', async () => {
    const { result } = renderHook(() => useNoteFoldersQuery(), { wrapper })
    await waitFor(() => expect(result.current.folders[0]?.name).toBe('Work'))

    let resolveFirstWrite: (value: { success: boolean }) => void = () => {}
    mocks.notesService.getFolderConfig
      .mockResolvedValueOnce({ template: 'weekly', inherit: false, icon: '📌', iconColor: 'rose' })
      .mockResolvedValueOnce({ template: 'weekly', inherit: false, icon: '📚', iconColor: 'rose' })
    mocks.notesService.setFolderConfig
      .mockImplementationOnce(
        () =>
          new Promise<{ success: boolean }>((resolve) => {
            resolveFirstWrite = resolve
          })
      )
      .mockResolvedValueOnce({ success: true })

    let iconPromise!: Promise<boolean>
    let colorPromise!: Promise<boolean>
    act(() => {
      iconPromise = result.current.setFolderIcon('Work', '📚')
      colorPromise = result.current.setFolderIconColor('Work', 'sage')
    })

    await waitFor(() => expect(mocks.notesService.setFolderConfig).toHaveBeenCalledTimes(1))
    // Second update must wait for the first write to settle before reading config.
    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledTimes(1)
    expect(mocks.notesService.setFolderConfig).toHaveBeenNthCalledWith(1, 'Work', {
      template: 'weekly',
      inherit: false,
      icon: '📚'
    })

    await act(async () => {
      resolveFirstWrite({ success: true })
      expect(await iconPromise).toBe(true)
      expect(await colorPromise).toBe(true)
    })

    expect(mocks.notesService.getFolderConfig).toHaveBeenCalledTimes(2)
    expect(mocks.notesService.setFolderConfig).toHaveBeenNthCalledWith(2, 'Work', {
      template: 'weekly',
      inherit: false,
      iconColor: 'sage'
    })
  })

  it('refetches links when a note is created, so an unresolved outgoing link resolves', async () => {
    mocks.notesService.getLinks.mockResolvedValueOnce({
      outgoing: [{ sourceId: 'n1', targetId: null, targetTitle: 'Later' }],
      incoming: []
    })
    const { result } = renderHook(() => useNoteLinksQuery('n1'), { wrapper })
    await waitFor(() => expect(result.current.outgoing[0]?.targetId).toBeNull())

    mocks.notesService.getLinks.mockResolvedValueOnce({
      outgoing: [{ sourceId: 'n1', targetId: 'n9', targetTitle: 'Later' }],
      incoming: []
    })
    await act(async () => {
      mocks.handlers.created.forEach((handler) => handler({ source: 'internal' }))
    })

    await waitFor(() =>
      expect(result.current.outgoing).toEqual([
        { sourceId: 'n1', targetId: 'n9', targetTitle: 'Later' }
      ])
    )
  })

  it('refetches links when the index wrote links that touch the note, and only then', async () => {
    mocks.notesService.getLinks.mockResolvedValueOnce({ outgoing: [], incoming: [] })
    const { result } = renderHook(() => useNoteLinksQuery('n1'), { wrapper })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const calls = () => mocks.notesService.getLinks.mock.calls.length
    const before = calls()

    await act(async () => {
      mocks.handlers.linksChanged.forEach((handler) =>
        handler({ sourceIds: ['n7'], targetIds: ['n8'] })
      )
    })
    expect(calls()).toBe(before)

    const backlink = { sourceId: 'n7', sourcePath: 'Seven.md', sourceTitle: 'Seven', contexts: [] }
    mocks.notesService.getLinks.mockResolvedValueOnce({ outgoing: [], incoming: [backlink] })
    await act(async () => {
      mocks.handlers.linksChanged.forEach((handler) =>
        handler({ sourceIds: ['n7'], targetIds: ['n1'] })
      )
    })
    await waitFor(() => expect(result.current.incoming).toEqual([backlink]))

    mocks.notesService.getLinks.mockResolvedValueOnce({ outgoing: [], incoming: [] })
    await act(async () => {
      mocks.handlers.linksChanged.forEach((handler) =>
        handler({ sourceIds: ['n1'], targetIds: [] })
      )
    })
    await waitFor(() => expect(result.current.incoming).toEqual([]))
  })

  it('refetches links when a canvas changes, so a new arrow shows as a connection', async () => {
    mocks.notesService.getLinks.mockResolvedValueOnce({ outgoing: [], incoming: [] })
    const { result } = renderHook(() => useNoteLinksQuery('n1'), { wrapper })
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    // Subscription order: created, updated, deleted.
    expect(mocks.handlers.canvas).toHaveLength(3)
    const via = { kind: 'canvas' as const, canvasId: 'c1', canvasTitle: 'Map' }
    mocks.notesService.getLinks.mockResolvedValueOnce({
      outgoing: [{ sourceId: 'n1', targetId: 'n2', targetTitle: 'Two', via }],
      incoming: []
    })
    await act(async () => {
      mocks.handlers.canvas[1]()
    })

    await waitFor(() => expect(result.current.outgoing[0]?.via).toEqual(via))
  })

  it('exposes note mutations and updates the affected query caches', async () => {
    queryClient.setQueryData(notesKeys.note('n1'), note('n1', 'First'))
    const { result } = renderHook(() => useNoteMutations(), { wrapper })

    await act(async () => {
      await result.current.createNote.mutateAsync({ title: 'Second' })
      await result.current.updateNote.mutateAsync({ id: 'n1', title: 'Updated' })
      await result.current.renameNote.mutateAsync({ id: 'n1', newTitle: 'Renamed' })
      await result.current.moveNote.mutateAsync({ id: 'n1', newFolder: 'Archive' })
      await result.current.deleteNote.mutateAsync('n1')
    })

    expect(mocks.notesService.create.mock.calls[0][0]).toEqual({ title: 'Second' })
    expect(mocks.notesService.update.mock.calls[0][0]).toEqual({ id: 'n1', title: 'Updated' })
    expect(mocks.notesService.rename).toHaveBeenCalledWith('n1', 'Renamed')
    expect(mocks.notesService.move).toHaveBeenCalledWith('n1', 'Archive')
    expect(mocks.notesService.delete.mock.calls[0][0]).toBe('n1')
    expect(queryClient.getQueryData(notesKeys.note('n1'))).toBeUndefined()
  })

  it('rejects a refused rename with its reason, so the caller shows it (#4008)', async () => {
    queryClient.setQueryData(notesKeys.note('n1'), note('n1', 'First'))
    mocks.notesService.rename.mockResolvedValueOnce({
      success: false,
      error: 'A note title can be 1 to 200 characters long.',
      note: null
    })
    const { result } = renderHook(() => useNoteMutations(), { wrapper })

    await act(async () => {
      await expect(
        result.current.renameNote.mutateAsync({ id: 'n1', newTitle: 'x'.repeat(201) })
      ).rejects.toThrow('A note title can be 1 to 200 characters long.')
    })
    expect(queryClient.getQueryData(notesKeys.note('n1'))).toEqual(note('n1', 'First'))
  })

  it('keeps a note cached when its delete did not happen', async () => {
    queryClient.setQueryData(notesKeys.note('n1'), note('n1', 'First'))
    mocks.notesService.delete.mockResolvedValueOnce({ success: false, error: 'kept' })
    const { result } = renderHook(() => useNoteMutations(), { wrapper })

    await act(async () => {
      await result.current.deleteNote.mutateAsync('n1')
    })
    expect(queryClient.getQueryData(notesKeys.note('n1'))).toEqual(note('n1', 'First'))
  })

  it('patches same-folder renames in cached note lists without refetching notes_list', async () => {
    mocks.notesService.list.mockResolvedValue({
      notes: [
        { ...listItem('n1', 'Alpha'), path: 'notes/area-00/Alpha.md' },
        { ...listItem('n2', 'Beta'), path: 'notes/area-00/Beta.md' }
      ],
      total: 2,
      hasMore: false
    } satisfies NoteListResponse)

    const { result } = renderHook(() => useNotesList({ fields: 'tree', limit: 10000 }), { wrapper })
    await waitFor(() => expect(result.current.notes).toHaveLength(2))
    expect(mocks.notesService.list).toHaveBeenCalledTimes(1)

    await act(async () => {
      for (const handler of mocks.handlers.renamed) {
        handler({
          id: 'n1',
          oldPath: 'notes/area-00/Alpha.md',
          newPath: 'notes/area-00/Alpha Renamed.md',
          oldTitle: 'Alpha',
          newTitle: 'Alpha Renamed'
        } as unknown as NoteEvent)
      }
    })

    expect(mocks.notesService.list).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(result.current.notes[0]?.title).toBe('Alpha Renamed'))
    expect(result.current.notes[0]?.path).toBe('notes/area-00/Alpha Renamed.md')
    expect(result.current.notes[1]?.title).toBe('Beta')
    expect(mocks.notesService.list).toHaveBeenCalledTimes(1)

    // A cross-folder rename still falls back to refetching the list.
    await act(async () => {
      for (const handler of mocks.handlers.renamed) {
        handler({
          id: 'n1',
          oldPath: 'notes/area-00/Alpha Renamed.md',
          newPath: 'notes/area-01/Alpha Renamed.md',
          oldTitle: 'Alpha Renamed',
          newTitle: 'Alpha Renamed'
        } as unknown as NoteEvent)
      }
    })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(2))
  })

  it('switches from inline patching to a coalesced list read when a continuous burst exceeds 4 events', async () => {
    mocks.notesService.list.mockResolvedValue({
      notes: [listItem('n0', 'Seed', 'Work/Seed.md')],
      total: 1,
      hasMore: false
    } satisfies NoteListResponse)

    const { result } = renderHook(() => useNotesList({ fields: 'tree' }), { wrapper })
    await waitFor(() => {
      expect(result.current.notes).toHaveLength(1)
      expect(result.current.isFetching).toBe(false)
    })
    const callsAfterBoot = mocks.notesService.list.mock.calls.length

    // First 4 events patch in place with 0 `notes_list` refetches.
    act(() => {
      for (let i = 1; i <= 4; i++) {
        mocks.handlers.created[0]({
          note: listItem(`n${i}`, `Note ${i}`, `Work/Note ${i}.md`),
          source: 'internal'
        })
      }
    })
    await waitFor(() => expect(result.current.notes).toHaveLength(5))
    expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot)

    // 5th event inside the burst window switches to the coalesced refresher.
    mocks.notesService.list.mockResolvedValueOnce({
      notes: Array.from({ length: 6 }, (_, i) =>
        listItem(`n${i}`, `Note ${i}`, `Work/Note ${i}.md`)
      ),
      total: 6,
      hasMore: false
    } satisfies NoteListResponse)
    act(() => {
      mocks.handlers.created[0]({
        note: listItem('n5', 'Note 5', 'Work/Note 5.md'),
        source: 'internal'
      })
    })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot + 1))
    await waitFor(() => expect(result.current.notes).toHaveLength(6))
  })

  it('patches note updates in place with zero list refetches, falls back on tag-filter exit and >4 bursts', async () => {
    const t1 = new Date('2026-12-27T10:00:00.000Z')
    const t2 = new Date('2026-12-27T11:00:00.000Z')
    const t3 = new Date('2026-12-27T12:00:00.000Z')
    const seedA: NoteListItem = {
      id: 'n1',
      title: 'Alpha',
      path: 'Work/Alpha.md',
      tags: ['urgent'],
      created: t1,
      modified: t2,
      wordCount: 5,
      emoji: null,
      iconColor: null,
      localOnly: false
    }
    const seedB: NoteListItem = {
      id: 'n2',
      title: 'Beta',
      path: 'Work/Beta.md',
      tags: [],
      created: t1,
      modified: t1,
      wordCount: 3,
      emoji: null,
      iconColor: null,
      localOnly: false
    }
    mocks.notesService.list.mockResolvedValue({
      notes: [seedA, seedB],
      total: 2,
      hasMore: false
    } satisfies NoteListResponse)

    const { result } = renderHook(() => useNotesList({ fields: 'tree', limit: 10000 }), { wrapper })
    await waitFor(() => expect(result.current.notes).toHaveLength(2))
    const callsAfterBoot = mocks.notesService.list.mock.calls.length

    // Routine internal autosave patches in place and moves n2 to head with 0 list IPCs.
    act(() => {
      mocks.handlers.updated[0]({
        id: 'n2',
        source: 'internal',
        changes: {
          title: 'Beta',
          tags: ['draft'],
          modified: t3,
          wordCount: 12,
          emoji: '✏️',
          iconColor: null
        } as unknown as NoteEvent['changes']
      })
    })
    await waitFor(() => expect(result.current.notes[0]?.id).toBe('n2'))
    expect(result.current.notes[0]?.tags).toEqual(['draft'])
    expect(result.current.notes[0]?.emoji).toBe('✏️')
    expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot)

    // 4 more updates inside the same burst window push count to 5 -> coalesced list refetch.
    mocks.notesService.list.mockResolvedValueOnce({
      notes: [seedA, seedB],
      total: 2,
      hasMore: false
    } satisfies NoteListResponse)
    act(() => {
      for (let i = 0; i < 4; i += 1) {
        mocks.handlers.updated[0]({
          id: 'n1',
          source: 'sync',
          changes: {
            title: 'Alpha',
            tags: ['urgent'],
            modified: new Date(t3.getTime() + (i + 1) * 1000),
            wordCount: 5 + i
          } as unknown as NoteEvent['changes']
        })
      }
    })
    await waitFor(() => expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot + 1))
  })

  it('patches useNote in place on internal saves with zero notes_get IPCs, and invalidates on external/sync updates', async () => {
    const t1 = new Date('2026-12-27T10:00:00.000Z')
    const t2 = new Date('2026-12-27T11:00:00.000Z')
    const initial: Note = {
      id: 'n1',
      path: 'Work/First.md',
      title: 'First',
      content: 'Initial body',
      frontmatter: {},
      created: t1,
      modified: t1,
      tags: ['work'],
      headerTags: ['work'],
      aliases: [],
      wordCount: 2,
      properties: { status: 'open' },
      emoji: null,
      iconColor: null,
      localOnly: false
    }
    mocks.notesService.get.mockResolvedValueOnce(initial)

    const { result } = renderHook(() => useNote('n1'), { wrapper })
    await waitFor(() => expect(result.current.note?.content).toBe('Initial body'))
    expect(mocks.notesService.get).toHaveBeenCalledTimes(1)

    // Internal save (including reserved cover frontmatter and headerTags) patches cached Note
    // in place -> 0 redundant notes_get IPCs.
    act(() => {
      mocks.handlers.updated[0]({
        id: 'n1',
        source: 'internal',
        changes: {
          title: 'First',
          content: 'Saved body',
          tags: ['work', 'pinned'],
          headerTags: ['work', 'pinned'],
          frontmatter: { cover: 'wash:rose', coverFocus: 40, tags: ['work', 'pinned'] },
          properties: { status: 'open' },
          modified: t2,
          wordCount: 2,
          emoji: '📝',
          iconColor: 'sage'
        } as unknown as NoteEvent['changes']
      })
    })
    await waitFor(() => expect(result.current.note?.content).toBe('Saved body'))
    expect(result.current.note?.emoji).toBe('📝')
    expect(result.current.note?.headerTags).toEqual(['work', 'pinned'])
    expect(result.current.note?.frontmatter).toEqual({
      cover: 'wash:rose',
      coverFocus: 40,
      tags: ['work', 'pinned']
    })
    expect(mocks.notesService.get).toHaveBeenCalledTimes(1)

    // Internal event missing `frontmatter` must fall back to invalidation.
    mocks.notesService.get.mockResolvedValueOnce({
      ...initial,
      content: 'Refetched after missing frontmatter'
    })
    act(() => {
      mocks.handlers.updated[0]({
        id: 'n1',
        source: 'internal',
        changes: {
          title: 'First',
          content: 'Partial',
          tags: ['work'],
          modified: new Date(t2.getTime() + 500)
        } as unknown as NoteEvent['changes']
      })
    })
    await waitFor(() =>
      expect(result.current.note?.content).toBe('Refetched after missing frontmatter')
    )
    expect(mocks.notesService.get).toHaveBeenCalledTimes(2)

    // Sync update must invalidate and refetch so body/frontmatter are never stale.
    mocks.notesService.get.mockResolvedValueOnce({ ...initial, content: 'Synced body' })
    act(() => {
      mocks.handlers.updated[0]({
        id: 'n1',
        source: 'sync',
        changes: {
          title: 'First',
          tags: ['work'],
          modified: new Date(t2.getTime() + 1000)
        } as unknown as NoteEvent['changes']
      })
    })
    await waitFor(() => expect(result.current.note?.content).toBe('Synced body'))
    expect(mocks.notesService.get).toHaveBeenCalledTimes(3)

    // External update must also invalidate and refetch.
    mocks.notesService.get.mockResolvedValueOnce({ ...initial, content: 'External body' })
    act(() => {
      mocks.handlers.updated[0]({
        id: 'n1',
        source: 'external',
        changes: {
          title: 'First',
          content: 'External body',
          tags: ['work'],
          modified: new Date(t2.getTime() + 2000)
        } as unknown as NoteEvent['changes']
      })
    })
    await waitFor(() => expect(result.current.note?.content).toBe('External body'))
    expect(mocks.notesService.get).toHaveBeenCalledTimes(4)
  })

  it('updateNote mutation patches cached note lists in place with zero notes_list IPC refetches', async () => {
    const t1 = new Date('2026-12-27T10:00:00.000Z')
    const t2 = new Date('2026-12-27T11:00:00.000Z')
    const t3 = new Date('2026-12-27T12:00:00.000Z')
    const listResponse: NoteListResponse = {
      notes: [
        {
          id: 'n1',
          title: 'Alpha',
          path: 'Work/Alpha.md',
          tags: ['work'],
          created: t1,
          modified: t2,
          wordCount: 5,
          emoji: null,
          iconColor: null,
          localOnly: false
        },
        {
          id: 'n2',
          title: 'Beta',
          path: 'Work/Beta.md',
          tags: [],
          created: t1,
          modified: t1,
          wordCount: 2,
          emoji: null,
          iconColor: null,
          localOnly: false
        }
      ],
      total: 2,
      hasMore: false
    }
    mocks.notesService.list.mockResolvedValue(listResponse)
    mocks.notesService.update.mockResolvedValueOnce({
      success: true,
      note: {
        id: 'n2',
        path: 'Work/Beta.md',
        title: 'Beta',
        content: 'Updated text',
        frontmatter: {},
        created: t1,
        modified: t3,
        tags: ['draft'],
        headerTags: ['draft'],
        aliases: [],
        wordCount: 2,
        properties: {},
        emoji: '📝',
        iconColor: null,
        localOnly: false
      }
    })

    const listHook = renderHook(() => useNotesList({ fields: 'tree', limit: 10000 }), { wrapper })
    const mutHook = renderHook(() => useNoteMutations(), { wrapper })
    await waitFor(() => expect(listHook.result.current.notes).toHaveLength(2))
    const callsAfterBoot = mocks.notesService.list.mock.calls.length

    await act(async () => {
      await mutHook.result.current.updateNote.mutateAsync({ id: 'n2', content: 'Updated text' })
    })

    await waitFor(() => expect(listHook.result.current.notes[0]?.id).toBe('n2'))
    expect(listHook.result.current.notes[0]?.tags).toEqual(['draft'])
    expect(listHook.result.current.notes[0]?.emoji).toBe('📝')
    expect(mocks.notesService.list).toHaveBeenCalledTimes(callsAfterBoot)
  })
})
