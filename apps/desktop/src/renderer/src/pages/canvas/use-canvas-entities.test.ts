import React, { Activity } from 'react'
import { render, renderHook, waitFor, act } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useCanvasEntities, entityKey } from './use-canvas-entities'
import {
  clearCanvasEntityCacheEntries,
  getCachedCanvasEntity,
  resetCanvasEntityCache
} from './canvas-entity-cache'
import { setCachedVaultStatus } from '@/lib/vault-status-cache'
import type { CanvasCardRef } from './canvas-cards'
import type { CanvasEntityType } from '@memry/contracts/canvas-api'
import type * as TauriEventModule from '@/services/tauri-event'

const mocks = vi.hoisted(() => ({
  notesGet: vi.fn(),
  tasksGet: vi.fn(),
  calGet: vi.fn(),
  fileGet: vi.fn(),
  listProjects: vi.fn(),
  cb: {
    noteUpdated: null as ((e: { id: string }) => void) | null,
    noteRenamed: null as ((e: { id: string }) => void) | null,
    noteDeleted: null as ((e: { id: string }) => void) | null,
    noteMoved: null as ((e: { id: string }) => void) | null,
    noteEventsDropped: null as (() => void) | null,
    taskChange: null as (() => void) | null,
    projectCreated: null as ((e: { project: { id: string } }) => void) | null,
    projectUpdated: null as ((e: { id: string }) => void) | null,
    projectDeleted: null as ((e: { id: string }) => void) | null,
    taskUpdated: null as ((e: { id: string }) => void) | null,
    taskCompleted: null as ((e: { id: string }) => void) | null,
    taskDeleted: null as ((e: { id: string }) => void) | null,
    calChanged: null as ((e: { entityType: string; id: string }) => void) | null,
    vaultStatus: null as ((e: { isOpen: boolean; path: string | null }) => void) | null
  }
}))

vi.mock('@/services/tauri-event', async (importOriginal) => {
  const actual = await importOriginal<typeof TauriEventModule>()
  return {
    ...actual,
    subscribeToEvent: (
      event: unknown,
      callback: (payload: { isOpen: boolean; path: string | null }) => void
    ) => {
      mocks.cb.vaultStatus = callback
      void event
      return () => {
        mocks.cb.vaultStatus = null
      }
    }
  }
})

vi.mock('@/services/notes-service', () => ({
  notesService: {
    get: (id: string) => mocks.notesGet(id),
    getFile: (id: string) => mocks.fileGet(id)
  },
  onNoteMoved: (cb: (e: { id: string }) => void, live?: () => void) => {
    mocks.cb.noteMoved = cb
    live?.()
    return () => {}
  },
  onNoteUpdated: (cb: (e: { id: string }) => void, live?: () => void) => {
    mocks.cb.noteUpdated = cb
    live?.()
    return () => {}
  },
  onNoteRenamed: (cb: (e: { id: string }) => void, live?: () => void) => {
    mocks.cb.noteRenamed = cb
    live?.()
    return () => {}
  },
  onNoteDeleted: (cb: (e: { id: string }) => void, live?: () => void) => {
    mocks.cb.noteDeleted = cb
    live?.()
    return () => {}
  },
  onNoteEventsDropped: (cb: () => void, live?: () => void) => {
    mocks.cb.noteEventsDropped = cb
    live?.()
    return () => {}
  }
}))

vi.mock('@/services/tasks-service', () => ({
  tasksService: {
    get: (id: string) => mocks.tasksGet(id),
    listProjects: () => mocks.listProjects()
  },
  onTaskChange: (_changes: string[], cb: () => void) => {
    mocks.cb.taskChange = cb
    return () => {}
  },
  onProjectCreated: (cb: (e: { project: { id: string } }) => void) => {
    mocks.cb.projectCreated = cb
    return () => {}
  },
  onProjectUpdated: (cb: (e: { id: string }) => void) => {
    mocks.cb.projectUpdated = cb
    return () => {}
  },
  onProjectDeleted: (cb: (e: { id: string }) => void) => {
    mocks.cb.projectDeleted = cb
    return () => {}
  },
  onTaskUpdated: (cb: (e: { id: string }) => void) => {
    mocks.cb.taskUpdated = cb
    return () => {}
  },
  onTaskCompleted: (cb: (e: { id: string }) => void) => {
    mocks.cb.taskCompleted = cb
    return () => {}
  },
  onTaskDeleted: (cb: (e: { id: string }) => void) => {
    mocks.cb.taskDeleted = cb
    return () => {}
  }
}))

vi.mock('@/services/calendar-service', () => ({
  calendarService: { getEvent: (id: string) => mocks.calGet(id) },
  onCalendarChanged: (cb: (e: { entityType: string; id: string }) => void) => {
    mocks.cb.calChanged = cb
    return () => {}
  }
}))

function ref(entityType: CanvasEntityType, entityId: string): CanvasCardRef {
  return {
    elementId: `${entityType}-${entityId}`,
    entityType,
    entityId,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    angle: 0
  }
}

function project(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    name: 'Launch',
    color: '#3366ff',
    description: 'Ship v2',
    archivedAt: null,
    taskCount: 4,
    completedCount: 1,
    overdueCount: 0,
    ...overrides
  }
}

function file(overrides: { id: string; title: string; path: string }) {
  return {
    ...overrides,
    absolutePath: `/vault/${overrides.path}`,
    fileType: 'pdf',
    mimeType: 'application/pdf',
    fileSize: 2048
  }
}

describe('useCanvasEntities', () => {
  beforeEach(() => {
    mocks.notesGet.mockReset()
    mocks.tasksGet.mockReset()
    mocks.calGet.mockReset()
    mocks.fileGet.mockReset()
    mocks.listProjects.mockReset()
  })

  it('loads note, task, and event entities into a keyed map', async () => {
    mocks.notesGet.mockResolvedValue({ title: 'Note A', emoji: '📄', content: 'body' })
    mocks.tasksGet.mockResolvedValue({
      title: 'Task A',
      completedAt: null,
      dueDate: '2026-07-20',
      archivedAt: null
    })
    mocks.calGet.mockResolvedValue({
      title: 'Event A',
      startAt: '2026-07-20T10:00:00Z',
      endAt: null,
      isAllDay: false,
      archivedAt: null
    })

    const refs = [ref('note', 'n1'), ref('task', 't1'), ref('calendar_event', 'ev1')]
    const { result } = renderHook(() => useCanvasEntities(refs))

    await waitFor(() => {
      expect(result.current.get(entityKey('note', 'n1'))).toMatchObject({
        status: 'ready',
        kind: 'note',
        title: 'Note A'
      })
      expect(result.current.get(entityKey('task', 't1'))).toMatchObject({
        kind: 'task',
        completed: false,
        dueDate: '2026-07-20'
      })
      expect(result.current.get(entityKey('calendar_event', 'ev1'))).toMatchObject({
        kind: 'calendar_event',
        title: 'Event A'
      })
    })
  })

  it('marks missing or archived entities as dangling', async () => {
    mocks.notesGet.mockResolvedValue(null)
    mocks.tasksGet.mockResolvedValue({
      title: 'x',
      completedAt: null,
      dueDate: null,
      archivedAt: '2026-01-01'
    })

    const { result } = renderHook(() => useCanvasEntities([ref('note', 'n1'), ref('task', 't1')]))
    await waitFor(() => {
      expect(result.current.get(entityKey('note', 'n1'))).toEqual({ status: 'dangling' })
      expect(result.current.get(entityKey('task', 't1'))).toEqual({ status: 'dangling' })
    })
  })

  it('refetches a held entity when its update event fires', async () => {
    mocks.notesGet.mockResolvedValue({ title: 'Before', emoji: null, content: '' })
    const { result } = renderHook(() => useCanvasEntities([ref('note', 'n1')]))
    await waitFor(() => {
      expect(result.current.get(entityKey('note', 'n1'))).toMatchObject({ title: 'Before' })
    })

    mocks.notesGet.mockResolvedValue({ title: 'After', emoji: null, content: '' })
    act(() => mocks.cb.noteUpdated?.({ id: 'n1' }))
    await waitFor(() => {
      expect(result.current.get(entityKey('note', 'n1'))).toMatchObject({ title: 'After' })
    })
    // Two fetches: initial + event.
    expect(mocks.notesGet).toHaveBeenCalledTimes(2)
  })

  it('ignores events for entities it does not hold', async () => {
    mocks.notesGet.mockResolvedValue({ title: 'A', emoji: null, content: '' })
    renderHook(() => useCanvasEntities([ref('note', 'n1')]))
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(1))

    act(() => mocks.cb.noteUpdated?.({ id: 'other' }))
    // No extra fetch for an unheld entity.
    expect(mocks.notesGet).toHaveBeenCalledTimes(1)
  })

  it('flips to dangling on a delete event', async () => {
    mocks.tasksGet.mockResolvedValue({
      title: 'A',
      completedAt: null,
      dueDate: null,
      archivedAt: null
    })
    const { result } = renderHook(() => useCanvasEntities([ref('task', 't1')]))
    await waitFor(() =>
      expect(result.current.get(entityKey('task', 't1'))).toMatchObject({ kind: 'task' })
    )

    act(() => mocks.cb.taskDeleted?.({ id: 't1' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('task', 't1'))).toEqual({ status: 'dangling' })
    )
  })

  it('loads a project with its task counts and a filed file with its metadata', async () => {
    mocks.listProjects.mockResolvedValue({ projects: [project({ id: 'p1', name: 'Launch' })] })
    mocks.fileGet.mockResolvedValue(file({ id: 'f1', title: 'Brief', path: 'Docs/Brief.pdf' }))

    const { result } = renderHook(() =>
      useCanvasEntities([ref('project', 'p1'), ref('file', 'f1')])
    )

    await waitFor(() => {
      expect(result.current.get(entityKey('project', 'p1'))).toEqual({
        status: 'ready',
        kind: 'project',
        title: 'Launch',
        color: '#3366ff',
        description: 'Ship v2',
        taskCount: 4,
        completedCount: 1,
        overdueCount: 0
      })
      expect(result.current.get(entityKey('file', 'f1'))).toEqual({
        status: 'ready',
        kind: 'file',
        title: 'Brief',
        fileType: 'pdf',
        path: 'Docs/Brief.pdf',
        absolutePath: '/vault/Docs/Brief.pdf',
        fileSize: 2048
      })
    })
  })

  it('dangles a project that is gone or archived, and a file that no longer resolves', async () => {
    mocks.listProjects.mockResolvedValue({
      projects: [project({ id: 'p2', archivedAt: '2026-01-01' })]
    })
    mocks.fileGet.mockResolvedValue(null)

    const { result } = renderHook(() =>
      useCanvasEntities([ref('project', 'p1'), ref('project', 'p2'), ref('file', 'f1')])
    )

    await waitFor(() => {
      expect(result.current.get(entityKey('project', 'p1'))).toEqual({ status: 'dangling' })
      expect(result.current.get(entityKey('project', 'p2'))).toEqual({ status: 'dangling' })
      expect(result.current.get(entityKey('file', 'f1'))).toEqual({ status: 'dangling' })
    })
  })

  it('follows a file through rename and move, then dangles it on delete', async () => {
    mocks.fileGet.mockResolvedValue(file({ id: 'f1', title: 'Brief', path: 'Docs/Brief.pdf' }))
    const { result } = renderHook(() => useCanvasEntities([ref('file', 'f1')]))
    await waitFor(() =>
      expect(result.current.get(entityKey('file', 'f1'))).toMatchObject({ title: 'Brief' })
    )

    mocks.fileGet.mockResolvedValue(file({ id: 'f1', title: 'Final', path: 'Docs/Final.pdf' }))
    act(() => mocks.cb.noteRenamed?.({ id: 'f1' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('file', 'f1'))).toMatchObject({ title: 'Final' })
    )

    mocks.fileGet.mockResolvedValue(file({ id: 'f1', title: 'Final', path: 'Archive/Final.pdf' }))
    act(() => mocks.cb.noteMoved?.({ id: 'f1' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('file', 'f1'))).toMatchObject({
        path: 'Archive/Final.pdf'
      })
    )

    act(() => mocks.cb.noteDeleted?.({ id: 'f1' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('file', 'f1'))).toEqual({ status: 'dangling' })
    )
  })

  it('rereads project counts when a task changes, and dangles the project on delete', async () => {
    mocks.listProjects.mockResolvedValue({ projects: [project({ id: 'p1' })] })
    const { result } = renderHook(() => useCanvasEntities([ref('project', 'p1')]))
    await waitFor(() =>
      expect(result.current.get(entityKey('project', 'p1'))).toMatchObject({ completedCount: 1 })
    )

    mocks.listProjects.mockResolvedValue({
      projects: [project({ id: 'p1', completedCount: 2 })]
    })
    act(() => mocks.cb.taskCompleted?.({ id: 'some-task' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('project', 'p1'))).toMatchObject({ completedCount: 2 })
    )

    mocks.listProjects.mockResolvedValue({
      projects: [project({ id: 'p1', name: 'Renamed', completedCount: 2 })]
    })
    act(() => mocks.cb.projectUpdated?.({ id: 'p1' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('project', 'p1'))).toMatchObject({ title: 'Renamed' })
    )

    act(() => mocks.cb.projectDeleted?.({ id: 'p1' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('project', 'p1'))).toEqual({ status: 'dangling' })
    )
  })

  it('prunes entities whose cards scroll out of view', async () => {
    mocks.notesGet.mockResolvedValue({ title: 'A', emoji: null, content: '' })
    const { result, rerender } = renderHook(({ refs }) => useCanvasEntities(refs), {
      initialProps: { refs: [ref('note', 'n1')] }
    })
    await waitFor(() => expect(result.current.has(entityKey('note', 'n1'))).toBe(true))

    rerender({ refs: [] })
    await waitFor(() => expect(result.current.has(entityKey('note', 'n1'))).toBe(false))
  })

  it('serves pan-back and remounted cards from the LRU cache without refetching', async () => {
    mocks.notesGet.mockResolvedValue({ title: 'Cached Note', emoji: null, content: 'hello' })
    const { result, rerender, unmount } = renderHook(({ refs }) => useCanvasEntities(refs), {
      initialProps: { refs: [ref('note', 'n1')] }
    })
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n1'))).toMatchObject({ title: 'Cached Note' })
    )
    expect(mocks.notesGet).toHaveBeenCalledTimes(1)

    // Pan offscreen -> pruned from returned map, kept warm in LRU cache.
    rerender({ refs: [] })
    await waitFor(() => expect(result.current.has(entityKey('note', 'n1'))).toBe(false))

    // Pan back -> immediate cache hit, no second IPC.
    rerender({ refs: [ref('note', 'n1')] })
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n1'))).toMatchObject({ title: 'Cached Note' })
    )
    expect(mocks.notesGet).toHaveBeenCalledTimes(1)

    // Unmount (tab switch) and remount -> still hits cache with 0 extra IPCs.
    unmount()
    const second = renderHook(() => useCanvasEntities([ref('note', 'n1')]))
    await waitFor(() =>
      expect(second.result.current.get(entityKey('note', 'n1'))).toMatchObject({
        title: 'Cached Note'
      })
    )
    expect(mocks.notesGet).toHaveBeenCalledTimes(1)
  })

  it('invalidates offscreen cached notes when note update events fire', async () => {
    mocks.notesGet.mockResolvedValue({ title: 'V1', emoji: null, content: 'old body' })
    const { result, rerender } = renderHook(({ refs }) => useCanvasEntities(refs), {
      initialProps: { refs: [ref('note', 'n1')] }
    })
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n1'))).toMatchObject({ body: 'old body' })
    )
    expect(mocks.notesGet).toHaveBeenCalledTimes(1)

    // Card pans offscreen.
    rerender({ refs: [] })
    await waitFor(() => expect(result.current.has(entityKey('note', 'n1'))).toBe(false))

    // Note is edited elsewhere while offscreen: cache entry is evicted without background IPC.
    mocks.notesGet.mockResolvedValue({ title: 'V2', emoji: null, content: 'new body' })
    act(() => mocks.cb.noteUpdated?.({ id: 'n1' }))
    expect(mocks.notesGet).toHaveBeenCalledTimes(1)

    // Card pans back into view: fetches fresh V2 content.
    rerender({ refs: [ref('note', 'n1')] })
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n1'))).toMatchObject({
        title: 'V2',
        body: 'new body'
      })
    )
    expect(mocks.notesGet).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent in-flight project and note fetches', async () => {
    mocks.listProjects.mockResolvedValue({
      projects: [project({ id: 'p1', name: 'Alpha' }), project({ id: 'p2', name: 'Beta' })]
    })
    mocks.notesGet.mockResolvedValue({ title: 'Shared', emoji: null, content: 'same' })

    const first = renderHook(() =>
      useCanvasEntities([ref('project', 'p1'), ref('project', 'p2'), ref('note', 'n-dup')])
    )
    const second = renderHook(() => useCanvasEntities([ref('note', 'n-dup')]))

    await waitFor(() => {
      expect(first.result.current.get(entityKey('project', 'p1'))).toMatchObject({
        title: 'Alpha'
      })
      expect(first.result.current.get(entityKey('project', 'p2'))).toMatchObject({
        title: 'Beta'
      })
      expect(second.result.current.get(entityKey('note', 'n-dup'))).toMatchObject({
        title: 'Shared'
      })
    })

    expect(mocks.listProjects).toHaveBeenCalledTimes(1)
    expect(mocks.notesGet).toHaveBeenCalledTimes(1)
  })

  it('discards out-of-order stale fetch V1 when V2 resolves first or the note is deleted', async () => {
    let resolveV1!: (value: unknown) => void
    let resolveV2!: (value: unknown) => void
    mocks.notesGet
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveV1 = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveV2 = resolve
          })
      )

    const { result } = renderHook(() => useCanvasEntities([ref('note', 'n-race')]))
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(1))

    // Update fires while V1 is still in flight -> starts V2.
    act(() => mocks.cb.noteUpdated?.({ id: 'n-race' }))
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(2))

    // V2 resolves BEFORE V1.
    await act(async () => {
      resolveV2({ title: 'Fresh V2', emoji: null, content: 'v2' })
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n-race'))).toMatchObject({ title: 'Fresh V2' })
    )

    // Slow V1 finally resolves -> must NOT overwrite V2 in state or LRU cache.
    await act(async () => {
      resolveV1({ title: 'Stale V1', emoji: null, content: 'v1' })
      await Promise.resolve()
    })
    expect(result.current.get(entityKey('note', 'n-race'))).toMatchObject({ title: 'Fresh V2' })
    expect(getCachedCanvasEntity(entityKey('note', 'n-race'))).toMatchObject({ title: 'Fresh V2' })

    // Delete while a refresh is in flight -> late refresh rejection/resolution must not overwrite DANGLING.
    let rejectV3!: (err: unknown) => void
    mocks.notesGet.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectV3 = reject
        })
    )
    act(() => mocks.cb.noteUpdated?.({ id: 'n-race' }))
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(3))
    act(() => mocks.cb.noteDeleted?.({ id: 'n-race' }))
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n-race'))).toEqual({ status: 'dangling' })
    )
    await act(async () => {
      rejectV3(new Error('stale refresh failed'))
      await Promise.resolve()
    })
    expect(result.current.get(entityKey('note', 'n-race'))).toEqual({ status: 'dangling' })
  })

  it('clears cache on direct Vault A -> Vault B switch and discards stale refresh errors across switch', async () => {
    const win = window as unknown as Record<string, unknown>
    const hadTauri = '__TAURI_INTERNALS__' in win
    win.__TAURI_INTERNALS__ = {}
    try {
      setCachedVaultStatus({
        isOpen: true,
        path: '/vault-a',
        isIndexing: false,
        indexProgress: 100,
        error: null
      })

      let rejectVaultARefresh!: (err: unknown) => void
      mocks.notesGet
        .mockResolvedValueOnce({ title: 'Vault A Note', emoji: null, content: 'a' })
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectVaultARefresh = reject
            })
        )
        .mockResolvedValueOnce({ title: 'Vault B Note', emoji: null, content: 'b' })

      const { result, unmount } = renderHook(() => useCanvasEntities([ref('note', 'shared-id')]))
      await waitFor(() =>
        expect(result.current.get(entityKey('note', 'shared-id'))).toMatchObject({
          title: 'Vault A Note'
        })
      )

      // Kick off a refresh in Vault A that will fail after switching to Vault B.
      act(() => mocks.cb.noteUpdated?.({ id: 'shared-id' }))
      await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(2))

      // Direct Vault A -> Vault B switch without an intermediate close event.
      act(() => mocks.cb.vaultStatus?.({ isOpen: true, path: '/vault-b' }))
      expect(getCachedCanvasEntity(entityKey('note', 'shared-id'))).toBeUndefined()

      // Vault A's failed refresh settles AFTER the switch -> must NOT poison Vault B with DANGLING.
      await act(async () => {
        rejectVaultARefresh(new Error('vault-a closed'))
        await Promise.resolve()
      })
      expect(getCachedCanvasEntity(entityKey('note', 'shared-id'))).toBeUndefined()

      unmount()
      const vaultB = renderHook(() => useCanvasEntities([ref('note', 'shared-id')]))
      await waitFor(() =>
        expect(vaultB.result.current.get(entityKey('note', 'shared-id'))).toMatchObject({
          title: 'Vault B Note'
        })
      )
    } finally {
      resetCanvasEntityCache()
      if (!hadTauri) {
        delete win.__TAURI_INTERNALS__
      }
    }
  })

  it('recovers cleanly across React <Activity> hide and reveal without getting stuck on loading', async () => {
    let resolveFirst!: (value: unknown) => void
    mocks.notesGet
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce({ title: 'Revealed Note', emoji: null, content: 'fresh' })

    const refs = [ref('note', 'act-1')]
    function Probe(): React.JSX.Element {
      const entities = useCanvasEntities(refs)
      const state = entities.get(entityKey('note', 'act-1'))
      return React.createElement(
        'div',
        { 'data-testid': 'activity-probe' },
        state?.status === 'ready' && state.kind === 'note' ? state.title : (state?.status ?? '')
      )
    }

    const ActivityBoundary = Activity as unknown as React.FC<{
      mode: 'visible' | 'hidden'
      children?: React.ReactNode
    }>
    const renderProbe = (mode: 'visible' | 'hidden'): React.ReactElement =>
      React.createElement(ActivityBoundary, { mode }, React.createElement(Probe))

    const { rerender, getByTestId } = render(renderProbe('visible'))
    await waitFor(() => expect(getByTestId('activity-probe')).toHaveTextContent('loading'))

    // Hide while still loading, then invalidate cache while hidden, then reveal.
    rerender(renderProbe('hidden'))
    clearCanvasEntityCacheEntries()
    await act(async () => {
      resolveFirst({ title: 'Stale', emoji: null, content: 'old' })
      await Promise.resolve()
    })

    rerender(renderProbe('visible'))
    await waitFor(() => expect(getByTestId('activity-probe')).toHaveTextContent('Revealed Note'))
  })

  it('drops stale projectsInFlight on project update/delete/create and refreshes on dropped note events', async () => {
    let resolveInitialProjects!: (value: unknown) => void
    mocks.listProjects
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitialProjects = resolve
          })
      )
      .mockResolvedValueOnce({ projects: [project({ id: 'p1', name: 'Updated Launch' })] })
      .mockResolvedValueOnce({ projects: [] })
      .mockResolvedValueOnce({ projects: [project({ id: 'p2', name: 'New Project' })] })

    const { result, rerender } = renderHook(({ refs }) => useCanvasEntities(refs), {
      initialProps: { refs: [ref('project', 'p1')] }
    })
    await waitFor(() => expect(mocks.listProjects).toHaveBeenCalledTimes(1))

    // Project updates while the first listProjects() is still in flight -> must not reuse stale promise.
    act(() => mocks.cb.projectUpdated?.({ id: 'p1' }))
    await waitFor(() => expect(mocks.listProjects).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(result.current.get(entityKey('project', 'p1'))).toMatchObject({
        title: 'Updated Launch'
      })
    )

    // Slow initial listProjects resolves later -> must not overwrite Updated Launch.
    await act(async () => {
      resolveInitialProjects({ projects: [project({ id: 'p1', name: 'Old Launch' })] })
      await Promise.resolve()
    })
    expect(result.current.get(entityKey('project', 'p1'))).toMatchObject({
      title: 'Updated Launch'
    })

    // Newly created project clears projectsInFlight and recovers a dangling held card.
    rerender({ refs: [ref('project', 'p2')] })
    await waitFor(() =>
      expect(result.current.get(entityKey('project', 'p2'))).toEqual({ status: 'dangling' })
    )
    act(() => mocks.cb.projectCreated?.({ project: { id: 'p2' } }))
    await waitFor(() =>
      expect(result.current.get(entityKey('project', 'p2'))).toMatchObject({ title: 'New Project' })
    )

    // Dropped note events invalidate cached notes and refresh held notes.
    mocks.notesGet
      .mockResolvedValueOnce({ title: 'Before Drop', emoji: null, content: 'old' })
      .mockResolvedValueOnce({ title: 'After Drop', emoji: null, content: 'new' })
    rerender({ refs: [ref('note', 'n-drop')] })
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n-drop'))).toMatchObject({
        title: 'Before Drop'
      })
    )
    act(() => mocks.cb.noteEventsDropped?.())
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n-drop'))).toMatchObject({
        title: 'After Drop'
      })
    )
  })

  it('does not revert an earlier sibling updated or deleted before a slower sibling finishes the batch', async () => {
    let resolveSlowN2!: (value: unknown) => void
    mocks.notesGet.mockImplementation((id: string) => {
      if (id === 'n-fast') {
        return Promise.resolve({ title: 'Fast V1', emoji: null, content: 'v1' })
      }
      if (id === 'n-del') {
        return Promise.resolve({ title: 'Del V1', emoji: null, content: 'v1' })
      }
      return new Promise((resolve) => {
        resolveSlowN2 = resolve
      })
    })

    const { result } = renderHook(() =>
      useCanvasEntities([ref('note', 'n-fast'), ref('note', 'n-del'), ref('note', 'n-slow')])
    )
    await waitFor(() => expect(mocks.notesGet).toHaveBeenCalledTimes(3))

    // Wait a tick so n-fast and n-del have already resolved inside Promise.all while n-slow is still pending.
    await act(async () => {
      await Promise.resolve()
    })

    // Mid-batch: n-fast is updated to V2 and n-del is deleted while n-slow is still pending.
    mocks.notesGet.mockImplementationOnce(() =>
      Promise.resolve({ title: 'Fast V2', emoji: null, content: 'v2' })
    )
    act(() => {
      mocks.cb.noteUpdated?.({ id: 'n-fast' })
      mocks.cb.noteDeleted?.({ id: 'n-del' })
    })
    await waitFor(() => {
      expect(result.current.get(entityKey('note', 'n-fast'))).toMatchObject({ title: 'Fast V2' })
      expect(result.current.get(entityKey('note', 'n-del'))).toEqual({ status: 'dangling' })
    })

    // Now the slower sibling n-slow finishes the initial Promise.all batch.
    // The batch commit must keep Fast V2 and dangling n-del, never reverting either to V1.
    await act(async () => {
      resolveSlowN2({ title: 'Slow Ready', emoji: null, content: 'slow' })
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(result.current.get(entityKey('note', 'n-slow'))).toMatchObject({
        title: 'Slow Ready'
      })
    )
    expect(result.current.get(entityKey('note', 'n-fast'))).toMatchObject({ title: 'Fast V2' })
    expect(result.current.get(entityKey('note', 'n-del'))).toEqual({ status: 'dangling' })
  })
})
