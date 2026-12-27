import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useNoteBody } from './use-note-body'
import { onNoteEventsDropped, onNoteUpdated } from '@/services/notes-service'

type Handler = (event: { payload: unknown }) => void

const tauri = vi.hoisted(() => {
  const live = new Map<string, Handler[]>()
  const pending: Array<{ name: string; register: () => void }> = []
  return {
    live,
    pending,
    note: null as Record<string, unknown> | null,
    notesGetCount: 0,
    emit(name: string, payload: unknown) {
      for (const handler of live.get(name) ?? []) handler({ payload })
    },
    goLive(names?: string[]) {
      for (const call of pending.filter((held) => !names || names.includes(held.name))) {
        pending.splice(pending.indexOf(call), 1)
        call.register()
      }
    }
  }
})

vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: Handler) =>
    new Promise<() => void>((resolve) => {
      tauri.pending.push({
        name,
        register: () => {
          tauri.live.set(name, [...(tauri.live.get(name) ?? []), handler])
          resolve(() => {
            const list = tauri.live.get(name) ?? []
            const idx = list.indexOf(handler)
            if (idx >= 0) list.splice(idx, 1)
          })
        }
      })
    }),
  once: vi.fn(),
  emit: vi.fn(),
  emitTo: vi.fn()
}))

vi.mock('../../../../generated/bindings', async (importActual) => await importActual())

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    switch (command) {
      case 'notes_get':
        tauri.notesGetCount += 1
        return tauri.note
      case 'vault_locks_list':
        return { notes: [], folders: [] }
      default:
        throw new Error(`unexpected command ${command}`)
    }
  },
  Channel: vi.fn()
}))

vi.mock('@/services/templates-service', () => ({ getTemplate: vi.fn() }))

const makeNoteView = (content: string) => ({
  id: 'crdt-note-1',
  path: 'notes/CrdtNote.md',
  title: 'CRDT Note',
  content,
  frontmatter: { fullWidth: false },
  created: 0,
  modified: 0,
  tags: ['perf'],
  headerTags: ['perf'],
  aliases: [],
  wordCount: 10,
  properties: {},
  emoji: null,
  localOnly: false,
  sizeClass: 'normal',
  largeFile: null,
  contentOmitted: false
})

describe('useNoteBody CRDT open and listener deduplication', () => {
  let queryClient: QueryClient
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )

  beforeEach(() => {
    tauri.live.clear()
    tauri.pending.length = 0
    tauri.notesGetCount = 0
    tauri.note = makeNoteView('Initial markdown body')
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  it('skips duplicate startup-gap notes_get on CRDT-backed open while preserving metadata', async () => {
    const { result, unmount } = renderHook(
      () =>
        useNoteBody('crdt-note-1', {
          surface: 'note-page',
          showVersionHistory: () => undefined,
          crdtBacked: true
        }),
      { wrapper }
    )

    await waitFor(() => expect(result.current.query.note?.title).toBe('CRDT Note'))
    expect(tauri.notesGetCount).toBe(1)

    // Even when listeners go live after the initial read, CRDT-backed open does not
    // trigger a redundant second `notes_get` for startup-gap markdown sync.
    tauri.note = makeNoteView('External edit handled by CRDT')
    await act(async () => tauri.goLive())
    await act(async () => undefined)
    expect(tauri.notesGetCount).toBe(1)
    expect(result.current.query.note?.tags).toEqual(['perf'])
    unmount()
  })

  it('skips redundant startup-gap notes_get when shared listeners are already live before mount', async () => {
    // Simulate sidebar / app-level listeners already live before the note opens.
    const stopUpdated = onNoteUpdated(() => undefined)
    const stopDropped = onNoteEventsDropped(() => undefined)
    await act(async () => tauri.goLive())

    try {
      const { result, unmount } = renderHook(
        () =>
          useNoteBody('crdt-note-1', {
            surface: 'note-page',
            showVersionHistory: () => undefined
          }),
        { wrapper }
      )

      await waitFor(() => expect(result.current.content).toBe('Initial markdown body'))
      await act(async () => undefined)
      // Only the initial `useNote` read ran — no duplicate startup-gap `notes_get`.
      expect(tauri.notesGetCount).toBe(1)

      // Live outside edits still arrive immediately over the shared listener.
      await act(async () => {
        tauri.emit('note-updated-event', {
          id: 'crdt-note-1',
          changes: { content: 'Live outside edit' },
          source: 'external'
        })
      })
      await waitFor(() => expect(result.current.content).toBe('Live outside edit'))
      expect(result.current.revision).toBe(1)
      unmount()
    } finally {
      stopUpdated()
      stopDropped()
    }
  })

  it('still performs startup-gap re-read for non-CRDT notes when listeners were not yet live', async () => {
    const { result, unmount } = renderHook(
      () =>
        useNoteBody('crdt-note-1', {
          surface: 'note-page',
          showVersionHistory: () => undefined,
          crdtBacked: false
        }),
      { wrapper }
    )

    await waitFor(() => expect(result.current.content).toBe('Initial markdown body'))
    expect(tauri.notesGetCount).toBe(1)

    tauri.note = makeNoteView('Outside edit during listener startup')
    await act(async () => tauri.goLive())

    await waitFor(() => expect(result.current.content).toBe('Outside edit during listener startup'))
    expect(tauri.notesGetCount).toBe(2)
    expect(result.current.revision).toBe(1)
    unmount()
  })
})
