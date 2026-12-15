import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import * as core from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomePageView, SyncedItem, SyncItemSyncedEvent } from '../../../generated/bindings'
import { useHomeBoards } from './use-home-boards'

// The renderer suite normally replaces the generated bindings in its shared setup.
vi.hoisted(() => vi.resetModules())
vi.unmock('../../../generated/bindings')
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  invoke: vi.fn()
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))

const pullEvent = 'sync-item-synced-event'
const first = { id: 'b1', name: 'Home', position: 0, widgets: [] } satisfies HomePageView
const second = { id: 'b2', name: 'Work', position: 1, widgets: [] } satisfies HomePageView

const listeners = new Map<string, (payload: unknown) => void>()
let boards: HomePageView[]
let pullReady: Promise<void>

beforeEach(() => {
  localStorage.clear()
  listeners.clear()
  boards = [first]
  pullReady = Promise.resolve()
  vi.mocked(core.invoke)
    .mockReset()
    .mockImplementation(async (cmd) => {
      if (cmd === 'home_pages_list') return boards
      throw new Error(`Unexpected command: ${cmd}`)
    })
  vi.mocked(listen)
    .mockReset()
    .mockImplementation(async (name, handler) => {
      if (name === pullEvent) await pullReady
      listeners.set(name, (payload) => handler({ event: name, id: 1, payload }))
      return () => listeners.delete(name)
    })
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderHook(useHomeBoards, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
  })
}

function pull(...changes: [string, SyncedItem['itemOperation']][]) {
  const payload: SyncItemSyncedEvent = {
    operation: 'pull',
    items: changes.map(([itemId, itemOperation]) => ({ itemId, itemOperation, type: 'home_page' }))
  }
  listeners.get(pullEvent)?.(payload)
}

describe('mounted Home boards at the renderer IPC boundary', () => {
  it('shows a pulled create, rename and reorder, then falls back after the selected board is pulled deleted', async () => {
    const { result } = mount()
    await waitFor(() => expect(result.current.boards).toEqual([first]))

    boards = [first, second]
    act(() => pull(['b2', 'create']))
    await waitFor(() => expect(result.current.boards).toEqual([first, second]))
    act(() => result.current.setActiveBoardId('b2'))

    const renamed = { ...second, name: 'Planning', position: 0 }
    boards = [renamed, { ...first, position: 1 }]
    act(() => pull(['b2', 'update'], ['b1', 'update']))
    await waitFor(() => expect(result.current.boards).toEqual(boards))
    expect(result.current.activeBoard?.name).toBe('Planning')

    boards = [first]
    act(() => pull(['b2', 'delete']))
    await waitFor(() => expect(result.current.boards).toEqual([first]))
    expect(result.current.activeBoardId).toBe('b1')
  })

  it('does not keep a stale first list response when a pull arrives during the read', async () => {
    const stale = Promise.withResolvers<HomePageView[]>()
    vi.mocked(core.invoke).mockImplementation(async (cmd) => {
      if (cmd === 'home_pages_list') return boards.length === 1 ? stale.promise : boards
      throw new Error(`Unexpected command: ${cmd}`)
    })
    const { result } = mount()
    await waitFor(() => expect(listeners.has(pullEvent)).toBe(true))
    expect(result.current.isLoading).toBe(true)

    boards = [first, second]
    act(() => pull(['b2', 'create']))
    try {
      await waitFor(() => expect(result.current.boards).toEqual([first, second]))
    } finally {
      await act(async () => stale.resolve([first]))
    }
    expect(result.current.boards).toEqual([first, second])
  })

  it.each(['home-page-created-event', 'home-page-updated-event', 'home-page-deleted-event'])(
    'still reads the committed list after %s',
    async (name) => {
      const { result, unmount } = mount()
      await waitFor(() => expect(result.current.boards).toEqual([first]))
      expect(listeners.has(name)).toBe(true)

      const edited = { ...first, name: 'Edited here' }
      boards = [edited]
      act(() => listeners.get(name)?.({ id: first.id }))
      await waitFor(() => expect(result.current.boards).toEqual([edited]))

      await act(async () => unmount())
      expect(listeners.size).toBe(0)
    }
  )

  it('catches up on a pull before listener registration even though the initial list already loaded', async () => {
    const ready = Promise.withResolvers<void>()
    pullReady = ready.promise
    const { result } = mount()
    await waitFor(() => expect(result.current.boards).toEqual([first]))
    expect(listeners.has(pullEvent)).toBe(false)

    boards = [first, second]
    act(() => pull(['b2', 'create']))
    await act(async () => ready.resolve())

    await waitFor(() => expect(result.current.boards).toEqual([first, second]))
  })
})
