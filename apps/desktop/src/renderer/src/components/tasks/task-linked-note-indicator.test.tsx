import { Activity, memo, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { getLinkedNoteStoreCount } from '@/lib/linked-note-cache'
import type { Task } from '@/data/task-model'
import { notesService, type Note } from '@/services/notes-service'
import { events } from '../../../../generated/bindings'
import { TaskLinkedNoteIndicator } from './task-linked-note-indicator'

let revision = 0

function makeTask(id: string, linkedNoteIds: string[], sourceNoteId: string | null = null): Task {
  return {
    id,
    title: `Task ${id}`,
    description: '',
    projectId: 'proj-1',
    statusId: 'status-todo',
    priority: 'medium',
    dueDate: null,
    dueTime: null,
    isRepeating: false,
    repeatConfig: null,
    repeatFrom: null,
    tags: [],
    linkedNoteIds,
    sourceNoteId,
    parentId: null,
    subtaskIds: [],
    createdAt: new Date(),
    completedAt: null,
    archivedAt: null
  }
}

function emitNoteRenamed(id: string, newTitle: string) {
  for (const [notify] of vi.mocked(events.noteRenamedEvent.listen).mock.calls) {
    notify({
      event: 'note-renamed-event',
      id: 1,
      payload: {
        id,
        oldPath: `notes/${id}.md`,
        newPath: `notes/${newTitle}.md`,
        oldTitle: 'Old',
        newTitle
      }
    })
  }
}

function emitNoteDeleted(id: string) {
  for (const [notify] of vi.mocked(events.noteDeletedEvent.listen).mock.calls) {
    notify({
      event: 'note-deleted-event',
      id: 1,
      payload: { id, path: `notes/${id}.md`, source: 'internal' }
    })
  }
}

function emitNoteCreated(id: string, title: string) {
  for (const [notify] of vi.mocked(events.noteCreatedEvent.listen).mock.calls) {
    notify({
      event: 'note-created-event',
      id: 1,
      payload: {
        note: {
          id,
          path: `notes/${id}.md`,
          title,
          created: Date.now(),
          modified: Date.now(),
          tags: [],
          wordCount: 10,
          emoji: null,
          iconColor: null,
          localOnly: false,
          fileType: 'markdown'
        },
        source: 'internal'
      }
    })
  }
}

function emitVaultStatus(path: string | null, isOpen: boolean) {
  for (const [notify] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
    notify({
      event: 'vault-status-changed-event',
      id: 1,
      payload: {
        isOpen,
        path,
        isIndexing: false,
        indexProgress: 100,
        error: null,
        revision: ++revision
      }
    })
  }
}

function makeNote(id: string, title: string, path = `notes/${id}.md`): Note {
  return {
    id,
    path,
    title,
    content: '',
    tags: [],
    headerTags: [],
    aliases: [],
    frontmatter: {},
    properties: {},
    created: new Date(),
    modified: new Date(),
    wordCount: 10,
    emoji: null,
    iconColor: null,
    localOnly: false
  }
}

describe('TaskLinkedNoteIndicator caching and invalidation', () => {
  beforeEach(() => {
    vi.spyOn(notesService, 'getFile').mockResolvedValue(null)
    vi.spyOn(notesService, 'get').mockImplementation(async (id) => makeNote(id, `Fetched ${id}`))
  })

  it('deduplicates concurrent fetches across 100 rows and fires 0 IPC calls on scroll remounts', async () => {
    const tasks = Array.from({ length: 100 }, (_, i) => makeTask(`t-${i}`, [`note-${i % 5}`]))

    function List({ items }: { items: Task[] }) {
      return (
        <VaultScopeProvider vaultPath="/vault-a">
          {items.map((task) => (
            <TaskLinkedNoteIndicator key={task.id} task={task} />
          ))}
        </VaultScopeProvider>
      )
    }

    const { rerender } = render(<List items={tasks} />)

    await waitFor(() => {
      expect(screen.getAllByText('Fetched note-0')).toHaveLength(20)
      expect(screen.getAllByText('Fetched note-4')).toHaveLength(20)
    })

    // Only 5 unique note IDs across 100 rows -> at most 5 getFile + 5 get calls.
    expect(notesService.getFile).toHaveBeenCalledTimes(5)
    expect(notesService.get).toHaveBeenCalledTimes(5)

    // Scroll unmount + remount of brand-new row keys referencing the same notes -> 0 extra IPC.
    const nextPage = Array.from({ length: 100 }, (_, i) =>
      makeTask(`t-scroll-${i}`, [`note-${i % 5}`])
    )
    rerender(<List items={nextPage} />)

    expect(screen.getAllByText('Fetched note-0')).toHaveLength(20)
    expect(notesService.getFile).toHaveBeenCalledTimes(5)
    expect(notesService.get).toHaveBeenCalledTimes(5)
  })

  it('reads directly from QueryClient notes list cache with 0 notes_get/notes_get_file calls', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['notes', 'list', { limit: 10000, fields: 'tree' }], {
      notes: [
        {
          id: 'note-cached-1',
          path: 'notes/Spec.md',
          title: 'Architecture Spec',
          created: new Date(),
          modified: new Date(),
          tags: [],
          wordCount: 42,
          emoji: '📐',
          iconColor: null,
          localOnly: false,
          fileType: 'markdown'
        },
        {
          id: 'file-cached-2',
          path: 'notes/Recording.webm',
          title: 'Design Call',
          created: new Date(),
          modified: new Date(),
          tags: [],
          wordCount: null,
          emoji: null,
          iconColor: null,
          localOnly: false,
          fileType: 'audio'
        }
      ],
      total: 2,
      hasMore: false
    })

    const tasks = Array.from({ length: 100 }, (_, i) =>
      makeTask(`t-${i}`, [i % 2 === 0 ? 'note-cached-1' : 'file-cached-2'])
    )

    render(
      <QueryClientProvider client={queryClient}>
        <VaultScopeProvider vaultPath="/vault-a">
          {tasks.map((task) => (
            <TaskLinkedNoteIndicator key={task.id} task={task} />
          ))}
        </VaultScopeProvider>
      </QueryClientProvider>
    )

    expect(screen.getAllByText('Architecture Spec')).toHaveLength(50)
    expect(screen.getAllByText('Design Call')).toHaveLength(50)
    expect(notesService.getFile).toHaveBeenCalledTimes(0)
    expect(notesService.get).toHaveBeenCalledTimes(0)
  })

  it('updates mounted indicators immediately on note rename, delete, and recreate', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['notes', 'list', { limit: 10000, fields: 'tree' }], {
      notes: [
        {
          id: 'note-live',
          path: 'notes/Live.md',
          title: 'Initial Title',
          created: new Date(),
          modified: new Date(),
          tags: [],
          wordCount: 10,
          emoji: null,
          iconColor: null,
          localOnly: false,
          fileType: 'markdown'
        }
      ],
      total: 1,
      hasMore: false
    })

    render(
      <QueryClientProvider client={queryClient}>
        <VaultScopeProvider vaultPath="/vault-a">
          <TaskLinkedNoteIndicator task={makeTask('t-1', ['note-live'])} />
        </VaultScopeProvider>
      </QueryClientProvider>
    )

    expect(screen.getByText('Initial Title')).toBeInTheDocument()

    act(() => {
      emitNoteRenamed('note-live', 'Renamed Title')
    })
    expect(screen.getByText('Renamed Title')).toBeInTheDocument()

    act(() => {
      emitNoteDeleted('note-live')
    })
    expect(screen.getByText('Related item')).toBeInTheDocument()

    act(() => {
      emitNoteCreated('note-live', 'Restored Title')
    })
    expect(screen.getByText('Restored Title')).toBeInTheDocument()

    // Zero IPC calls needed for any of these live event updates.
    expect(notesService.getFile).toHaveBeenCalledTimes(0)
    expect(notesService.get).toHaveBeenCalledTimes(0)
  })

  it('clears cached titles on vault switch', async () => {
    vi.mocked(notesService.get).mockResolvedValueOnce(
      makeNote('shared-id', 'Vault A Note', 'notes/a.md')
    )

    const Wrapper = ({ vault, children }: { vault: string; children: ReactNode }) => (
      <VaultScopeProvider vaultPath={vault}>{children}</VaultScopeProvider>
    )

    const { rerender } = render(
      <Wrapper vault="/vault-a">
        <TaskLinkedNoteIndicator task={makeTask('t-1', ['shared-id'])} />
      </Wrapper>
    )

    expect(await screen.findByText('Vault A Note')).toBeInTheDocument()

    vi.mocked(notesService.get).mockResolvedValueOnce(
      makeNote('shared-id', 'Vault B Note', 'notes/b.md')
    )

    act(() => {
      emitVaultStatus('/vault-b', true)
    })

    rerender(
      <Wrapper vault="/vault-b">
        <TaskLinkedNoteIndicator task={makeTask('t-1', ['shared-id'])} />
      </Wrapper>
    )

    expect(await screen.findByText('Vault B Note')).toBeInTheDocument()
  })

  it('does not poison cache on IPC failure and retries cleanly on remount', async () => {
    vi.mocked(notesService.getFile).mockRejectedValueOnce(new Error('IPC error'))

    const first = render(
      <VaultScopeProvider vaultPath="/vault-a">
        <TaskLinkedNoteIndicator task={makeTask('t-1', ['note-flaky'])} />
      </VaultScopeProvider>
    )

    await waitFor(() => {
      expect(notesService.getFile).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('Related item')).toBeInTheDocument()
    first.unmount()

    render(
      <VaultScopeProvider vaultPath="/vault-a">
        <TaskLinkedNoteIndicator task={makeTask('t-2', ['note-flaky'])} />
      </VaultScopeProvider>
    )

    expect(await screen.findByText('Fetched note-flaky')).toBeInTheDocument()
    expect(notesService.getFile).toHaveBeenCalledTimes(2)
  })

  it('clears cached entries on genuine unmount (tab leave) so edits while away are not shadowed on return', async () => {
    vi.mocked(notesService.get).mockResolvedValueOnce(makeNote('note-away', 'Original Title'))

    const first = render(
      <VaultScopeProvider vaultPath="/vault-a">
        <TaskLinkedNoteIndicator task={makeTask('t-1', ['note-away'])} />
      </VaultScopeProvider>
    )

    expect(await screen.findByText('Original Title')).toBeInTheDocument()
    expect(getLinkedNoteStoreCount()).toBe(1)

    // Leaving Tasks tab unmounts all indicators; microtask flush clears entries and evicts store.
    first.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(getLinkedNoteStoreCount()).toBe(0)

    // Note was renamed while Tasks tab was unmounted (no listener active).
    vi.mocked(notesService.get).mockResolvedValueOnce(makeNote('note-away', 'Renamed While Away'))

    render(
      <VaultScopeProvider vaultPath="/vault-a">
        <TaskLinkedNoteIndicator task={makeTask('t-2', ['note-away'])} />
      </VaultScopeProvider>
    )

    expect(await screen.findByText('Renamed While Away')).toBeInTheDocument()
  })

  it('triggers 0 notes_get/notes_get_file calls when vault closes (isOpen: false) with mounted indicators', async () => {
    render(
      <VaultScopeProvider vaultPath="/vault-a">
        <TaskLinkedNoteIndicator task={makeTask('t-1', ['note-1'])} />
        <TaskLinkedNoteIndicator task={makeTask('t-2', ['note-2'])} />
      </VaultScopeProvider>
    )

    expect(await screen.findByText('Fetched note-1')).toBeInTheDocument()
    expect(await screen.findByText('Fetched note-2')).toBeInTheDocument()

    vi.mocked(notesService.getFile).mockClear()
    vi.mocked(notesService.get).mockClear()

    act(() => {
      emitVaultStatus(null, false)
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(notesService.getFile).toHaveBeenCalledTimes(0)
    expect(notesService.get).toHaveBeenCalledTimes(0)
  })

  it('ignores Vault B note events during Vault A leaving window and evicts Vault A store on unmount', async () => {
    vi.mocked(notesService.get).mockResolvedValueOnce(makeNote('shared-1', 'Vault A Title'))

    const vaultA = render(
      <VaultScopeProvider vaultPath="/vault-a">
        <TaskLinkedNoteIndicator task={makeTask('t-1', ['shared-1'])} />
      </VaultScopeProvider>
    )

    expect(await screen.findByText('Vault A Title')).toBeInTheDocument()
    expect(getLinkedNoteStoreCount()).toBe(1)

    // Vault B opens while Vault A is still mounted in its leaving window.
    act(() => {
      emitVaultStatus('/vault-b', true)
    })

    // Vault B renames a note with the same id; Vault A must ignore it and not refetch.
    vi.mocked(notesService.getFile).mockClear()
    vi.mocked(notesService.get).mockClear()
    act(() => {
      emitNoteRenamed('shared-1', 'Vault B Hijack')
    })

    expect(screen.queryByText('Vault B Hijack')).not.toBeInTheDocument()
    expect(notesService.getFile).toHaveBeenCalledTimes(0)
    expect(notesService.get).toHaveBeenCalledTimes(0)

    vaultA.unmount()
    await act(async () => {
      await Promise.resolve()
    })
    expect(getLinkedNoteStoreCount()).toBe(0)
  })

  it('updates mounted indicators when QueryClient notes list cache refetches in the background', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['notes', 'list', { limit: 10000, fields: 'tree' }], {
      notes: [
        {
          id: 'note-bg',
          path: 'notes/Bg.md',
          title: 'Old Cached Title',
          created: new Date(),
          modified: new Date(),
          tags: [],
          wordCount: 10,
          emoji: null,
          iconColor: null,
          localOnly: false,
          fileType: 'markdown'
        }
      ],
      total: 1,
      hasMore: false
    })

    render(
      <QueryClientProvider client={queryClient}>
        <VaultScopeProvider vaultPath="/vault-a">
          <TaskLinkedNoteIndicator task={makeTask('t-1', ['note-bg'])} />
        </VaultScopeProvider>
      </QueryClientProvider>
    )

    expect(screen.getByText('Old Cached Title')).toBeInTheDocument()

    // Background notes.list refetch (e.g. Activity reveal or filesystem walk) lands new title.
    act(() => {
      queryClient.setQueryData(['notes', 'list', { limit: 10000, fields: 'tree' }], {
        notes: [
          {
            id: 'note-bg',
            path: 'notes/Bg.md',
            title: 'Refetched From Walk',
            created: new Date(),
            modified: new Date(),
            tags: [],
            wordCount: 10,
            emoji: null,
            iconColor: null,
            localOnly: false,
            fileType: 'markdown'
          }
        ],
        total: 1,
        hasMore: false
      })
    })

    expect(await screen.findByText('Refetched From Walk')).toBeInTheDocument()
    expect(notesService.getFile).toHaveBeenCalledTimes(0)
    expect(notesService.get).toHaveBeenCalledTimes(0)
  })

  it('re-binds preserved fibers to the canonical store across Activity hide -> switch -> reveal', async () => {
    const MemoIndicator = memo(TaskLinkedNoteIndicator)
    const preservedTask = makeTask('t-preserved', ['note-act'])
    const siblingTask = makeTask('t-sibling', ['note-act'])

    vi.mocked(notesService.get).mockResolvedValueOnce(makeNote('note-act', 'Vault A v1'))

    function VaultShell({
      mode,
      showSibling
    }: {
      mode: 'visible' | 'hidden'
      showSibling: boolean
    }) {
      return (
        <Activity mode={mode}>
          <VaultScopeProvider vaultPath="/vault-a">
            <MemoIndicator task={preservedTask} />
            {showSibling && <MemoIndicator task={siblingTask} />}
          </VaultScopeProvider>
        </Activity>
      )
    }

    const { rerender } = render(<VaultShell mode="visible" showSibling={false} />)
    expect(await screen.findByText('Vault A v1')).toBeInTheDocument()
    expect(getLinkedNoteStoreCount()).toBe(1)

    // Switch Vault A -> Vault B: Vault A Activity hides and evicts store1.
    act(() => {
      emitVaultStatus('/vault-b', true)
    })
    rerender(<VaultShell mode="hidden" showSibling={false} />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(getLinkedNoteStoreCount()).toBe(0)

    // Switch back Vault B -> Vault A: Activity reveals preserved MemoIndicator without
    // changing its props, and mounts a sibling referencing the same note.
    vi.mocked(notesService.get).mockResolvedValueOnce(makeNote('note-act', 'Vault A v2'))

    rerender(<VaultShell mode="visible" showSibling />)
    act(() => {
      emitVaultStatus('/vault-a', true)
    })

    await waitFor(() => {
      expect(screen.getAllByText('Vault A v2')).toHaveLength(2)
    })
    expect(getLinkedNoteStoreCount()).toBe(1)

    // Live rename event updates BOTH the preserved fiber and the newly mounted sibling.
    act(() => {
      emitNoteRenamed('note-act', 'Vault A v3 Live')
    })

    expect(screen.getAllByText('Vault A v3 Live')).toHaveLength(2)
  })
})
