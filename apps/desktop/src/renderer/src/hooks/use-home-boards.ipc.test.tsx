import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import * as core from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomePageView, SyncedItem, SyncItemSyncedEvent } from '../../../generated/bindings'
import { HomeTabTitleSync } from '@/components/tabs/home-tab-title-sync'
import { TabProvider, useTabs } from '@/contexts/tabs/context'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { holdVaultReveal, resetVaultSwitchState } from '@/lib/vault-switch-state'
import HomePage from '@/pages/home'
import { useHomeBoards } from './use-home-boards'
import { useVault } from './use-vault'

// The renderer suite normally replaces the generated bindings in its shared setup.
vi.hoisted(() => vi.resetModules())
vi.unmock('../../../generated/bindings')
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  invoke: vi.fn()
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))

const pullEvent = 'sync-item-synced-event'
const seedCommand = 'home_pages_seed_if_empty'
const first = { id: 'b1', name: 'Home', position: 0, widgets: [] } satisfies HomePageView
const second = { id: 'b2', name: 'Work', position: 1, widgets: [] } satisfies HomePageView

const settings = vi.hoisted(
  (): { lastSyncAt: number | null; home: boolean; signedIn: boolean } => ({
    signedIn: true,
    lastSyncAt: null,
    home: true
  })
)
vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: { status: settings.signedIn ? 'authenticated' : 'unauthenticated' } })
}))
vi.mock('@/contexts/sync-context', () => ({
  useSync: () => ({ state: { status: 'idle', lastSyncAt: settings.lastSyncAt } })
}))
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({ flags: { home: settings.home } })
}))

const listeners = new Map<number, { name: string; deliver: (payload: unknown) => void }>()
let nextListenerId = 0
let listBoards: () => HomePageView[] | Promise<HomePageView[]>
let boards: HomePageView[]
let pullReady: Promise<void>

beforeEach(() => {
  localStorage.clear()
  listeners.clear()
  boards = [first]
  listBoards = () => boards
  settings.lastSyncAt = null
  settings.home = true
  settings.signedIn = true
  pullReady = Promise.resolve()
  vi.mocked(core.invoke)
    .mockReset()
    .mockImplementation(async (cmd) => {
      if (cmd === 'home_pages_list') return listBoards()
      if (cmd === seedCommand) {
        if (boards.length) return null
        boards = [{ ...first, id: 'default' }]
        return 'default'
      }
      if (cmd === 'home_pages_create') {
        const created = { ...first, id: 'default' }
        boards = [...boards, created]
        return created
      }
      if (cmd === 'home_pages_update') return boards.find((board) => board.id === 'default')
      if (cmd.startsWith('telemetry_')) return null
      throw new Error(`Unexpected command: ${cmd}`)
    })
  vi.mocked(listen)
    .mockReset()
    .mockImplementation(async (name, handler) => {
      if (name === pullEvent) await pullReady
      const id = ++nextListenerId
      listeners.set(id, { name, deliver: (payload) => handler({ event: name, id, payload }) })
      return () => listeners.delete(id)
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
  emit(pullEvent, payload)
}

function emit(name: string, payload: unknown) {
  for (const listener of listeners.values()) {
    if (listener.name === name) listener.deliver(payload)
  }
}

const isListening = (name: string): boolean =>
  [...listeners.values()].some((listener) => listener.name === name)

function HomeTitle() {
  const { state } = useTabs()
  const title = Object.values(state.tabGroups)
    .flatMap((group) => group.tabs)
    .find((tab) => tab.type === 'home')?.title
  return <output data-testid="home-tab-title">{title}</output>
}

function mountHome(split = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (home: boolean) => (
    <QueryClientProvider client={client}>
      <VaultScopeProvider vaultPath="/vault/a">
        <TabProvider>
          {home && <HomePage />}
          {home && split && <HomePage />}
          <HomeTabTitleSync />
          <HomeTitle />
        </TabProvider>
      </VaultScopeProvider>
    </QueryClientProvider>
  )
  const view = render(tree(true))
  return { showHome: (home = true) => view.rerender(tree(home)) }
}

const commandsCalled = (name: string) =>
  vi.mocked(core.invoke).mock.calls.filter(([command]) => command === name)

async function deliverPull(...changes: [string, SyncedItem['itemOperation']][]) {
  vi.useFakeTimers()
  try {
    await act(async () => {
      pull(...changes)
      await vi.advanceTimersByTimeAsync(150)
      // React Query publishes the resolved list on the next tick.
      await vi.advanceTimersByTimeAsync(1)
    })
  } finally {
    vi.useRealTimers()
  }
}

describe('mounted Home boards at the renderer IPC boundary', () => {
  it('does not write a default when first-sync completion beats the board refresh', async () => {
    boards = []
    const view = mountHome()
    await screen.findByTestId('home-board-loading')
    await waitFor(() => expect(commandsCalled('home_pages_list').length).toBeGreaterThanOrEqual(2))

    vi.useFakeTimers()
    try {
      await act(async () => {
        // Commit the board, but hold the coalesced list refresh behind completion.
        boards = [second]
        pull(['b2', 'create'])
        settings.lastSyncAt = 1
        view.showHome()
      })
      expect(commandsCalled(seedCommand)).toHaveLength(0)
      expect(commandsCalled('home_pages_create')).toHaveLength(0)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150)
        await vi.advanceTimersByTimeAsync(1)
      })
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() =>
      expect(screen.getByTestId('home-layout-switcher')).toHaveTextContent('Work')
    )
    expect(boards).toEqual([second])
  })

  it.each([true, false])(
    'writes the first-run default only if Home is still enabled (%s)',
    async (enabled) => {
      boards = []
      const view = mountHome()
      await waitFor(() =>
        expect(commandsCalled('home_pages_list').length).toBeGreaterThanOrEqual(2)
      )

      const committed = Promise.withResolvers<HomePageView[]>()
      listBoards = () => committed.promise
      vi.mocked(core.invoke).mockClear()
      settings.lastSyncAt = 1
      view.showHome()
      await waitFor(() => expect(commandsCalled('home_pages_list')).toHaveLength(1))
      expect(commandsCalled('home_pages_create')).toHaveLength(0)

      settings.home = enabled
      view.showHome()
      listBoards = () => boards
      await act(async () => committed.resolve([]))

      expect(commandsCalled(seedCommand).map(([, args]) => args)).toMatchObject(
        enabled
          ? [{ name: 'Home', widgets: [{ type: 'recently-edited' }, { type: 'bookmarks' }] }]
          : []
      )
      expect(commandsCalled('home_pages_create')).toHaveLength(0)
      expect(commandsCalled('home_pages_update')).toHaveLength(0)
      expect(boards.map(({ id }) => id)).toEqual(enabled ? ['default'] : [])
      expect(Boolean(screen.queryByTestId('home-page'))).toBe(enabled)
    }
  )

  it('keeps the leaving workspace on a retry released before the pager reveals B', async () => {
    settings.signedIn = false
    const ready = Promise.withResolvers<void>()
    pullReady = ready.promise
    const retry = Promise.withResolvers<HomePageView[]>()
    let path = '/vault/a'
    boards = []
    vi.mocked(core.invoke).mockImplementation(async (cmd) => {
      if (cmd === 'vault_get_status') return { isOpen: true, path, revision: 1 }
      if (cmd === 'vault_get_config') return {}
      if (cmd === 'vault_switch') {
        path = '/vault/b'
        emit('vault-status-changed-event', { isOpen: true, path, revision: 2 })
        return { success: true, vault: null }
      }
      if (cmd === 'home_pages_list') return listBoards()
      if (cmd === seedCommand) throw new Error('write refused')
      throw new Error(`Unexpected command: ${cmd}`)
    })
    const { result } = renderHook(useVault)
    await waitFor(() => expect(result.current.vaultPath).toBe('/vault/a'))
    mountHome()
    await waitFor(() => expect(commandsCalled(seedCommand)).toHaveLength(1))
    // Listener catch-up publishes a fresh empty list, then Home rechecks directly.
    const recheck = vi.fn(() => retry.promise)
    listBoards = () => {
      listBoards = recheck
      return []
    }
    await act(async () => ready.resolve())
    await waitFor(() => expect(recheck).toHaveBeenCalledOnce())

    expect(commandsCalled(seedCommand)).toHaveLength(1)
    const release = holdVaultReveal()
    try {
      await act(async () => {
        expect((await result.current.switchVault('/vault/b', { direction: 'next' })).success).toBe(
          true
        )
      })
      expect(path).toBe('/vault/b')
      expect(result.current.vaultPath).toBe('/vault/a')
      await act(async () => retry.resolve([]))
      expect(commandsCalled(seedCommand).map(([, args]) => args)).toMatchObject([
        { vaultPath: '/vault/a' },
        { vaultPath: '/vault/a' }
      ])
    } finally {
      act(() => {
        release()
        resetVaultSwitchState()
      })
    }
    expect(result.current.vaultPath).toBe('/vault/b')
  })

  it.each(['preflight', 'write'])(
    'retries a failed seed %s only after a successful empty refresh without remounting',
    async (failure) => {
      boards = []
      const view = mountHome()
      await waitFor(() =>
        expect(commandsCalled('home_pages_list').length).toBeGreaterThanOrEqual(2)
      )

      const check = Promise.withResolvers<HomePageView[]>()
      listBoards = () => check.promise
      vi.mocked(core.invoke).mockClear()
      settings.lastSyncAt = 1
      view.showHome()
      await waitFor(() => expect(commandsCalled('home_pages_list')).toHaveLength(1))
      const locked = new Error('temporarily locked')
      await act(async () => {
        if (failure === 'preflight') check.reject(locked)
        else {
          vi.mocked(core.invoke).mockRejectedValueOnce(locked)
          check.resolve([])
        }
      })
      view.showHome()
      expect(commandsCalled('home_pages_list')).toHaveLength(1)
      expect(commandsCalled(seedCommand)).toHaveLength(failure === 'preflight' ? 0 : 1)
      expect(commandsCalled('home_pages_create')).toHaveLength(0)
      expect(boards).toEqual([])

      const refresh = Promise.withResolvers<HomePageView[]>()
      listBoards = () => refresh.promise
      vi.mocked(core.invoke).mockClear()
      await deliverPull(['b2', 'delete'])
      expect(commandsCalled('home_pages_list')).toHaveLength(1)
      expect(boards).toEqual([])
      listBoards = () => boards
      await act(async () => refresh.resolve([]))
      await waitFor(() => {
        expect(boards.map(({ name }) => name)).toEqual(['Home'])
        expect(screen.getByTestId('home-layout-switcher')).toHaveTextContent(/^Home$/)
      })
    }
  )

  it.each([
    { race: 'two Home panes see the same empty list', split: true, expected: ['Home'] },
    { race: 'a peer commits after the empty snapshot', split: false, expected: ['Work'] }
  ])('keeps only the winning board when $race', async ({ split, expected }) => {
    boards = []
    const view = mountHome(split)
    await waitFor(() => expect(commandsCalled('home_pages_list').length).toBeGreaterThanOrEqual(2))

    const snapshot = Promise.withResolvers<HomePageView[]>()
    listBoards = () => snapshot.promise
    vi.mocked(core.invoke).mockClear()
    settings.lastSyncAt = 1
    view.showHome()
    await waitFor(() => expect(commandsCalled('home_pages_list').length).toBeGreaterThan(0))
    expect(commandsCalled('home_pages_create')).toHaveLength(0)

    // Hold the empty replies until every pane has rendered with the gate open.
    if (!split) boards = [second]
    listBoards = () => boards
    await act(async () => snapshot.resolve([]))
    expect(boards.map(({ name }) => name)).toEqual(expected)
    expect(commandsCalled(seedCommand)).toHaveLength(split ? 2 : 1)
    expect(commandsCalled('home_pages_create')).toHaveLength(0)
    expect(commandsCalled('home_pages_update')).toHaveLength(0)
    await waitFor(() =>
      expect(screen.getAllByTestId('home-layout-switcher').map((el) => el.textContent)).toEqual(
        split ? ['Home', 'Home'] : ['Work']
      )
    )
  })

  it('refreshes cold Home and its tab title once and ignores late empty replies', async () => {
    boards = []
    const stale = Promise.withResolvers<HomePageView[]>()
    listBoards = () => stale.promise
    mountHome()
    await waitFor(() => expect(commandsCalled('home_pages_list').length).toBeGreaterThanOrEqual(2))
    expect(isListening(pullEvent)).toBe(true)
    expect(screen.getByTestId('home-board-loading')).toBeInTheDocument()

    boards = [second]
    listBoards = () => boards
    vi.mocked(core.invoke).mockClear()
    await deliverPull(['b2', 'create'])
    expect(commandsCalled('home_pages_list')).toHaveLength(1)
    await waitFor(() => {
      expect(screen.getByTestId('home-layout-switcher')).toHaveTextContent('Work')
      expect(screen.getByTestId('home-tab-title')).toHaveTextContent('Work')
    })
    vi.useFakeTimers()
    try {
      await act(async () => {
        stale.resolve([])
        await vi.advanceTimersByTimeAsync(1)
      })
    } finally {
      vi.useRealTimers()
    }
    expect(screen.getByTestId('home-layout-switcher')).toHaveTextContent('Work')
    expect(screen.getByTestId('home-tab-title')).toHaveTextContent('Work')
  })

  it('reads once per pull for Home and its tab title, even after Home unmounts', async () => {
    const view = mountHome()
    await waitFor(() =>
      expect(screen.getByTestId('home-layout-switcher')).toHaveTextContent(/^Home$/)
    )

    const pending = Promise.withResolvers<HomePageView[]>()
    listBoards = () => pending.promise
    vi.mocked(core.invoke).mockClear()
    await deliverPull(['b1', 'update'])
    expect(commandsCalled('home_pages_list')).toHaveLength(1)
    await act(async () => pending.resolve([{ ...first, name: 'Planning' }]))
    await waitFor(() => {
      expect(screen.getByTestId('home-layout-switcher')).toHaveTextContent('Planning')
      expect(screen.getByTestId('home-tab-title')).toHaveTextContent('Planning')
    })

    view.showHome(false)
    boards = [{ ...first, name: 'Away' }]
    listBoards = () => boards
    vi.mocked(core.invoke).mockClear()
    await deliverPull(['b1', 'update'])
    await waitFor(() => expect(screen.getByTestId('home-tab-title')).toHaveTextContent('Away'))
    expect(screen.queryByTestId('home-page')).toBeNull()
    expect(commandsCalled('home_pages_list')).toHaveLength(1)
  })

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
    await waitFor(() => expect(isListening(pullEvent)).toBe(true))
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
      expect(isListening(name)).toBe(true)

      const edited = { ...first, name: 'Edited here' }
      boards = [edited]
      act(() => emit(name, { id: first.id }))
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
    expect(isListening(pullEvent)).toBe(false)

    boards = [first, second]
    act(() => pull(['b2', 'create']))
    await act(async () => ready.resolve())

    await waitFor(() => expect(result.current.boards).toEqual([first, second]))
  })
})
