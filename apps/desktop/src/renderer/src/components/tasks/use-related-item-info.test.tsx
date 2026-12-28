import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { resetRendererCaches } from '@/lib/renderer-cache-registry'
import {
  commands,
  events,
  type CanvasSummaryView,
  type NoteListItemView
} from '../../../../generated/bindings'
import { relatedItemKey, useRelatedItemInfo } from './use-related-item-info'

const makeNoteListItem = (
  id: string,
  title: string,
  overrides: Partial<NoteListItemView> = {}
): NoteListItemView => ({
  id,
  path: `${id}.md`,
  title,
  created: 0,
  modified: 0,
  tags: [],
  wordCount: null,
  emoji: null,
  iconColor: null,
  localOnly: false,
  fileType: 'markdown',
  ...overrides
})

const makeCanvasSummary = (
  id: string,
  title: string | null,
  overrides: Partial<CanvasSummaryView> = {}
): CanvasSummaryView => ({
  id,
  title,
  icon: null,
  iconColor: null,
  folder: null,
  ownerNoteId: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides
})

function emitEvent(listenFn: unknown, payload: unknown): void {
  const calls = vi.mocked(listenFn as (cb: (event: { payload: unknown }) => void) => unknown).mock
    .calls
  for (const [listener] of calls) {
    listener({ payload })
  }
}

describe('useRelatedItemInfo', () => {
  beforeEach(() => {
    resetRendererCaches()
    vi.clearAllMocks()
    vi.mocked(commands.notesGetListItem).mockResolvedValue(null)
    vi.mocked(commands.canvasList).mockResolvedValue({ canvases: [] })
  })

  afterEach(() => {
    resetRendererCaches()
    vi.clearAllMocks()
  })

  it('fires zero IPCs when enabled=false while still returning refs synchronously, then resolves on demand', async () => {
    vi.mocked(commands.notesGetListItem).mockImplementation(async (id) =>
      makeNoteListItem(id, `Title ${id}`, { emoji: '📝', iconColor: '#3b82f6' })
    )
    vi.mocked(commands.canvasList).mockResolvedValue({
      canvases: [makeCanvasSummary('c-1', 'Roadmap Canvas', { icon: 'map' })]
    })

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result, rerender } = renderHook(
      ({ enabled }) => useRelatedItemInfo(['n-1', 'n-2'], ['c-1'], 'Untitled Canvas', enabled),
      { initialProps: { enabled: false }, wrapper }
    )

    expect(result.current.refs).toEqual([
      { kind: 'note', id: 'n-1' },
      { kind: 'note', id: 'n-2' },
      { kind: 'canvas', id: 'c-1' }
    ])
    expect(result.current.infoByKey).toEqual({})
    expect(commands.notesGetListItem).not.toHaveBeenCalled()
    expect(commands.notesGet).not.toHaveBeenCalled()
    expect(commands.notesGetFile).not.toHaveBeenCalled()
    expect(commands.canvasList).not.toHaveBeenCalled()

    rerender({ enabled: true })

    await waitFor(() => {
      expect(result.current.infoByKey['note:n-1']?.title).toBe('Title n-1')
      expect(result.current.infoByKey['note:n-2']?.title).toBe('Title n-2')
      expect(result.current.infoByKey['canvas:c-1']?.title).toBe('Roadmap Canvas')
    })

    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)
    expect(commands.canvasList).toHaveBeenCalledTimes(1)
    expect(commands.notesGet).not.toHaveBeenCalled()
    expect(commands.notesGetFile).not.toHaveBeenCalled()
  })

  it('resolves non-markdown files via lightweight notesGetListItem without full-body notesGet or notesGetFile', async () => {
    vi.mocked(commands.notesGetListItem).mockImplementation(async (id) =>
      id === 'pdf-1'
        ? makeNoteListItem(id, 'Spec.pdf', {
            fileType: 'pdf',
            emoji: 'ignored',
            iconColor: '#123456'
          })
        : makeNoteListItem(id, 'Notes Doc', {
            fileType: 'markdown',
            emoji: '✨',
            iconColor: '#10b981'
          })
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result } = renderHook(
      () => useRelatedItemInfo(['pdf-1', 'md-1'], [], 'Untitled Canvas'),
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.infoByKey['note:pdf-1']).toEqual({
        kind: 'note',
        title: 'Spec.pdf',
        emoji: null,
        iconColor: null,
        fileType: 'pdf'
      })
      expect(result.current.infoByKey['note:md-1']).toEqual({
        kind: 'note',
        title: 'Notes Doc',
        emoji: '✨',
        iconColor: '#10b981',
        fileType: 'markdown'
      })
    })

    expect(commands.notesGet).not.toHaveBeenCalled()
    expect(commands.notesGetFile).not.toHaveBeenCalled()
  })

  it('reuses vault-scoped cache across 20 task switches sharing 10 notes and 5 canvases', async () => {
    vi.mocked(commands.notesGetListItem).mockImplementation(async (id) =>
      makeNoteListItem(id, `Note ${id}`)
    )
    vi.mocked(commands.canvasList).mockResolvedValue({
      canvases: Array.from({ length: 5 }, (_, i) => makeCanvasSummary(`canvas-${i}`, `Canvas ${i}`))
    })

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <VaultScopeProvider vaultPath="/vault-a">{children}</VaultScopeProvider>
      </QueryClientProvider>
    )

    const tasks = Array.from({ length: 20 }, (_, i) => ({
      linkedNoteIds: [`note-${i % 10}`, `note-${(i + 3) % 10}`],
      linkedCanvasIds: [`canvas-${i % 5}`]
    }))

    const { result, rerender } = renderHook(
      ({ index }) =>
        useRelatedItemInfo(
          tasks[index].linkedNoteIds,
          tasks[index].linkedCanvasIds,
          'Untitled Canvas'
        ),
      { initialProps: { index: 0 }, wrapper }
    )

    for (let i = 0; i < tasks.length; i++) {
      rerender({ index: i })
      const expectedNote = tasks[i].linkedNoteIds[0]
      const expectedCanvas = tasks[i].linkedCanvasIds[0]
      await waitFor(() => {
        expect(result.current.infoByKey[`note:${expectedNote}`]?.title).toBe(`Note ${expectedNote}`)
        expect(result.current.infoByKey[`canvas:${expectedCanvas}`]?.title).toBe(`Canvas ${i % 5}`)
      })
    }

    expect(commands.notesGetListItem).toHaveBeenCalledTimes(10)
    expect(commands.canvasList).toHaveBeenCalledTimes(1)
    expect(commands.notesGet).not.toHaveBeenCalled()
    expect(commands.notesGetFile).not.toHaveBeenCalled()
  })

  it('isolates cached metadata across VaultScopeProvider switches under a shared QueryClient', async () => {
    vi.mocked(commands.notesGetListItem)
      .mockResolvedValueOnce(makeNoteListItem('shared-1', 'Vault A Note'))
      .mockResolvedValueOnce(makeNoteListItem('shared-1', 'Vault B Note'))
    vi.mocked(commands.canvasList)
      .mockResolvedValueOnce({ canvases: [makeCanvasSummary('c-1', 'Vault A Canvas')] })
      .mockResolvedValueOnce({ canvases: [makeCanvasSummary('c-1', 'Vault B Canvas')] })

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let currentScope = '/vault-a'
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <VaultScopeProvider vaultPath={currentScope}>{children}</VaultScopeProvider>
      </QueryClientProvider>
    )

    const { result, rerender } = renderHook(
      () => useRelatedItemInfo(['shared-1'], ['c-1'], 'Untitled Canvas'),
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.infoByKey['note:shared-1']?.title).toBe('Vault A Note')
      expect(result.current.infoByKey['canvas:c-1']?.title).toBe('Vault A Canvas')
    })

    currentScope = '/vault-b'
    rerender()

    // Never shows Vault A data under Vault B's scope.
    expect(result.current.infoByKey['note:shared-1']).toBeUndefined()
    expect(result.current.infoByKey['canvas:c-1']).toBeUndefined()

    await waitFor(() => {
      expect(result.current.infoByKey['note:shared-1']?.title).toBe('Vault B Note')
      expect(result.current.infoByKey['canvas:c-1']?.title).toBe('Vault B Canvas')
    })

    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)
    expect(commands.canvasList).toHaveBeenCalledTimes(2)
  })

  it('invalidates on note/canvas events and matching vault reopen, ignoring body-only edits and hidden vault switches', async () => {
    let noteTitle = 'Initial Note'
    let canvasTitle = 'Initial Canvas'
    vi.mocked(commands.notesGetListItem).mockImplementation(async (id) =>
      makeNoteListItem(id, noteTitle)
    )
    vi.mocked(commands.canvasList).mockImplementation(async () => ({
      canvases: [makeCanvasSummary('c-1', canvasTitle)]
    }))

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <VaultScopeProvider vaultPath="/vault-a">{children}</VaultScopeProvider>
      </QueryClientProvider>
    )

    const { result } = renderHook(() => useRelatedItemInfo(['n-1'], ['c-1'], 'Untitled Canvas'), {
      wrapper
    })

    await waitFor(() => {
      expect(result.current.infoByKey['note:n-1']?.title).toBe('Initial Note')
      expect(result.current.infoByKey['canvas:c-1']?.title).toBe('Initial Canvas')
    })
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(1)
    expect(commands.canvasList).toHaveBeenCalledTimes(1)

    // Body-only note update must not trigger a refetch.
    act(() => {
      emitEvent(events.noteUpdatedEvent.listen, {
        id: 'n-1',
        changes: { content: 'new body text' },
        source: 'internal'
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(1)

    // Note rename invalidates and refreshes that note.
    noteTitle = 'Renamed Note'
    act(() => {
      emitEvent(events.noteRenamedEvent.listen, {
        id: 'n-1',
        oldPath: 'n-1.md',
        newPath: 'renamed.md',
        oldTitle: 'Initial Note',
        newTitle: 'Renamed Note'
      })
    })
    await waitFor(() => {
      expect(result.current.infoByKey['note:n-1']?.title).toBe('Renamed Note')
    })
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)

    // Canvas update invalidates and refreshes the canvas list.
    canvasTitle = 'Renamed Canvas'
    act(() => {
      emitEvent(events.canvasUpdatedEvent.listen, { id: 'c-1' })
    })
    await waitFor(() => {
      expect(result.current.infoByKey['canvas:c-1']?.title).toBe('Renamed Canvas')
    })
    expect(commands.canvasList).toHaveBeenCalledTimes(2)

    // Switching to another vault does not refetch /vault-a while hidden.
    act(() => {
      emitEvent(events.vaultStatusChangedEvent.listen, { isOpen: true, path: '/vault-b' })
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)
    expect(commands.canvasList).toHaveBeenCalledTimes(2)

    // Returning to /vault-a refreshes active queries.
    act(() => {
      emitEvent(events.vaultStatusChangedEvent.listen, { isOpen: true, path: '/vault-a' })
    })
    await waitFor(() => {
      expect(commands.notesGetListItem).toHaveBeenCalledTimes(3)
      expect(commands.canvasList).toHaveBeenCalledTimes(3)
    })
  })

  it('supports remember and forget without poisoning sibling consumers in the shared cache', async () => {
    vi.mocked(commands.notesGetListItem).mockImplementation(async (id) =>
      makeNoteListItem(id, `Fetched ${id}`)
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const first = renderHook(() => useRelatedItemInfo(['n-1'], [], 'Untitled Canvas'), { wrapper })
    const second = renderHook(() => useRelatedItemInfo(['n-1'], [], 'Untitled Canvas'), { wrapper })

    await waitFor(() => {
      expect(first.result.current.infoByKey['note:n-1']?.title).toBe('Fetched n-1')
      expect(second.result.current.infoByKey['note:n-1']?.title).toBe('Fetched n-1')
    })
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(1)

    // Forgetting on consumer 1 hides it locally without clearing consumer 2's cache.
    act(() => {
      first.result.current.forget({ kind: 'note', id: 'n-1' })
    })
    expect(
      first.result.current.infoByKey[relatedItemKey({ kind: 'note', id: 'n-1' })]
    ).toBeUndefined()
    expect(second.result.current.infoByKey['note:n-1']?.title).toBe('Fetched n-1')

    // Remembering immediately restores it and updates cache without an extra IPC.
    act(() => {
      first.result.current.remember(
        { kind: 'note', id: 'n-1' },
        {
          kind: 'note',
          title: 'Updated Optimistically',
          emoji: null,
          iconColor: null,
          fileType: 'markdown'
        }
      )
    })
    await waitFor(() => {
      expect(first.result.current.infoByKey['note:n-1']?.title).toBe('Updated Optimistically')
      expect(second.result.current.infoByKey['note:n-1']?.title).toBe('Updated Optimistically')
    })
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(1)
  })

  it('clears forgotten tombstones when linked refs change so unlink -> undo / external re-link renders immediately', async () => {
    vi.mocked(commands.notesGetListItem).mockResolvedValue(makeNoteListItem('n-1', 'My Note'))

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result, rerender } = renderHook(
      ({ noteIds }) => useRelatedItemInfo(noteIds, [], 'Untitled Canvas'),
      { initialProps: { noteIds: ['n-1'] as string[] }, wrapper }
    )

    await waitFor(() => {
      expect(result.current.infoByKey['note:n-1']?.title).toBe('My Note')
    })

    // Unlink: forget + remove from linkedNoteIds.
    act(() => {
      result.current.forget({ kind: 'note', id: 'n-1' })
    })
    expect(result.current.infoByKey['note:n-1']).toBeUndefined()

    rerender({ noteIds: [] })
    expect(result.current.refs).toEqual([])

    // Undo / external re-link restores the exact same linkedNoteIds snapshot without calling remember().
    rerender({ noteIds: ['n-1'] })
    expect(result.current.infoByKey['note:n-1']?.title).toBe('My Note')
  })

  it('evicts optimistic canvas entries when a fresh list settles without the canvas and isolates them across vault scopes', async () => {
    let resolveList!: (value: { canvases: CanvasSummaryView[] }) => void
    vi.mocked(commands.canvasList).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveList = resolve
        })
    )

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let currentScope = '/vault-a'
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <VaultScopeProvider vaultPath={currentScope}>{children}</VaultScopeProvider>
      </QueryClientProvider>
    )

    const { result, rerender } = renderHook(
      ({ canvasIds }) => useRelatedItemInfo([], canvasIds, 'Untitled Canvas'),
      { initialProps: { canvasIds: ['c-del'] as string[] }, wrapper }
    )

    act(() => {
      result.current.remember(
        { kind: 'canvas', id: 'c-del' },
        { kind: 'canvas', title: 'Deleted Soon', icon: null, iconColor: null }
      )
    })
    expect(result.current.infoByKey['canvas:c-del']?.title).toBe('Deleted Soon')

    // Authoritative canvas list settles without c-del -> optimistic entry must be evicted.
    await act(async () => {
      resolveList({ canvases: [] })
    })
    await waitFor(() => {
      expect(result.current.infoByKey['canvas:c-del']).toBeUndefined()
    })

    // Remember a canvas under /vault-a and switch to /vault-b: must never leak across vault scopes.
    vi.mocked(commands.canvasList).mockImplementationOnce(() => new Promise(() => undefined))
    act(() => {
      result.current.remember(
        { kind: 'canvas', id: 'c-del' },
        { kind: 'canvas', title: 'Vault A Optimistic', icon: null, iconColor: null }
      )
    })
    expect(result.current.infoByKey['canvas:c-del']?.title).toBe('Vault A Optimistic')

    currentScope = '/vault-b'
    rerender({ canvasIds: ['c-del'] })
    expect(result.current.infoByKey['canvas:c-del']).toBeUndefined()
  })

  it('invalidates cached null notes on noteCreatedEvent and ignores late events while vault is closed', async () => {
    vi.mocked(commands.notesGetListItem)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeNoteListItem('n-restored', 'Restored Note'))
    vi.mocked(commands.canvasList).mockResolvedValue({
      canvases: [makeCanvasSummary('c-1', 'Canvas 1')]
    })

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <VaultScopeProvider vaultPath="/vault-a">{children}</VaultScopeProvider>
      </QueryClientProvider>
    )

    const { result } = renderHook(
      () => useRelatedItemInfo(['n-restored'], ['c-1'], 'Untitled Canvas'),
      { wrapper }
    )

    await waitFor(() => {
      expect(commands.notesGetListItem).toHaveBeenCalledTimes(1)
      expect(result.current.infoByKey['canvas:c-1']?.title).toBe('Canvas 1')
    })
    expect(result.current.infoByKey['note:n-restored']).toBeUndefined()

    // noteCreatedEvent invalidates the cached null entry and fetches the newly arrived note.
    act(() => {
      emitEvent(events.noteCreatedEvent.listen, {
        note: makeNoteListItem('n-restored', 'Restored Note'),
        source: 'sync'
      })
    })
    await waitFor(() => {
      expect(result.current.infoByKey['note:n-restored']?.title).toBe('Restored Note')
    })
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)

    // Vault closes: late note/canvas events while closed must not trigger refetches.
    act(() => {
      emitEvent(events.vaultStatusChangedEvent.listen, { isOpen: false, path: null })
    })
    act(() => {
      emitEvent(events.noteRenamedEvent.listen, {
        id: 'n-restored',
        oldPath: 'a.md',
        newPath: 'b.md',
        oldTitle: 'Restored Note',
        newTitle: 'Late Rename'
      })
      emitEvent(events.canvasUpdatedEvent.listen, { id: 'c-1' })
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(commands.notesGetListItem).toHaveBeenCalledTimes(2)
    expect(commands.canvasList).toHaveBeenCalledTimes(1)
  })

  it('works cleanly outside QueryClientProvider via an isolated fallback client', async () => {
    vi.mocked(commands.notesGetListItem).mockResolvedValueOnce(
      makeNoteListItem('standalone-1', 'Standalone Note')
    )
    vi.mocked(commands.canvasList).mockResolvedValueOnce({
      canvases: [makeCanvasSummary('standalone-c', null)]
    })

    const { result, unmount } = renderHook(() =>
      useRelatedItemInfo(['standalone-1'], ['standalone-c'], 'Untitled Canvas')
    )

    await waitFor(() => {
      expect(result.current.infoByKey['note:standalone-1']?.title).toBe('Standalone Note')
      expect(result.current.infoByKey['canvas:standalone-c']?.title).toBe('Untitled Canvas')
    })

    unmount()
  })
})
