import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SidebarSortMode, SidebarSortSurface } from '@memry/contracts/sidebar-sort'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { events } from '../../../generated/bindings'
import { useSidebarSortMode } from './use-sidebar-sort-mode'

const mocks = vi.hoisted(() => ({
  getSidebarSortModes: vi.fn<() => Promise<Record<SidebarSortSurface, SidebarSortMode>>>(),
  setSidebarSortMode:
    vi.fn<
      (
        surface: SidebarSortSurface,
        mode: SidebarSortMode
      ) => Promise<{ success: boolean; error?: string }>
    >(),
  settingsListeners: new Set<(change: { key: string; value: unknown }) => void>(),
  onSettingsChangedCalls: 0
}))

vi.mock('@/services/settings-service', () => ({
  settingsService: {
    getSidebarSortModes: () => mocks.getSidebarSortModes(),
    setSidebarSortMode: (surface: SidebarSortSurface, mode: SidebarSortMode) =>
      mocks.setSidebarSortMode(surface, mode)
  },
  onSettingsChanged: (cb: (change: { key: string; value: unknown }) => void) => {
    mocks.onSettingsChangedCalls += 1
    mocks.settingsListeners.add(cb)
    return () => {
      mocks.settingsListeners.delete(cb)
    }
  }
}))

const DEFAULT_MODES: Record<SidebarSortSurface, SidebarSortMode> = {
  collections: 'manual',
  projects: 'manual',
  bookmarks: 'manual',
  canvases: 'name-asc',
  tags: 'manual'
}

function emitSettingsChanged(key: string, value: unknown): void {
  act(() => {
    for (const listener of mocks.settingsListeners) {
      listener({ key, value })
    }
  })
}

function emitVaultStatusChanged(isOpen: boolean, path: string | null): void {
  act(() => {
    for (const [listener] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
      listener({ payload: { isOpen, path } } as never)
    }
  })
}

describe('useSidebarSortMode', () => {
  beforeEach(() => {
    mocks.getSidebarSortModes.mockReset().mockResolvedValue({
      ...DEFAULT_MODES,
      collections: 'modified-desc',
      projects: 'name-asc',
      tags: 'count-desc'
    })
    mocks.setSidebarSortMode.mockReset().mockResolvedValue({ success: true })
    mocks.settingsListeners.clear()
    mocks.onSettingsChangedCalls = 0
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('deduplicates all 8 boot consumers into 1 cold IPC, 1 settings subscription, and 0 warm IPCs', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })

    const bootSurfaces: Array<{ id: string; surface: SidebarSortSurface }> = [
      { id: 'c0', surface: 'collections' },
      { id: 'p1', surface: 'projects' },
      { id: 'b2', surface: 'bookmarks' },
      { id: 'v3', surface: 'canvases' },
      { id: 't4', surface: 'tags' },
      { id: 'v5', surface: 'canvases' },
      { id: 'c6', surface: 'collections' },
      { id: 'c7', surface: 'collections' }
    ]

    function Consumer({ surface, index }: { surface: SidebarSortSurface; index: number }) {
      const { mode, isLoaded } = useSidebarSortMode(surface)
      return (
        <span data-testid={`sort-${index}`}>
          {mode}:{String(isLoaded)}
        </span>
      )
    }

    const { getByTestId, rerender, unmount } = render(
      <QueryClientProvider client={client}>
        {bootSurfaces.map((item, index) => (
          <Consumer key={item.id} surface={item.surface} index={index} />
        ))}
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(getByTestId('sort-0').textContent).toBe('modified-desc:true')
      expect(getByTestId('sort-1').textContent).toBe('name-asc:true')
      expect(getByTestId('sort-4').textContent).toBe('count-desc:true')
      expect(getByTestId('sort-7').textContent).toBe('modified-desc:true')
    })

    expect(mocks.getSidebarSortModes).toHaveBeenCalledTimes(1)
    expect(mocks.onSettingsChangedCalls).toBe(1)

    // Warm mounts reuse the shared cache with zero extra IPC reads.
    const warmSurfaces: Array<{ id: string; surface: SidebarSortSurface }> = [
      ...bootSurfaces,
      { id: 'p8', surface: 'projects' },
      { id: 'b9', surface: 'bookmarks' }
    ]
    rerender(
      <QueryClientProvider client={client}>
        {warmSurfaces.map((item, index) => (
          <Consumer key={item.id} surface={item.surface} index={index} />
        ))}
      </QueryClientProvider>
    )

    expect(getByTestId('sort-8').textContent).toBe('name-asc:true')
    expect(getByTestId('sort-9').textContent).toBe('manual:true')
    expect(mocks.getSidebarSortModes).toHaveBeenCalledTimes(1)
    expect(mocks.onSettingsChangedCalls).toBe(1)

    unmount()
    expect(mocks.settingsListeners.size).toBe(0)
  })

  it('propagates setMode optimistically across sibling consumers without re-rendering unrelated surfaces and rolls back on failure', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })

    let resolveWrite!: (result: { success: boolean; error?: string }) => void
    mocks.setSidebarSortMode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve
        })
    )

    const onProjectsRender = vi.fn()

    function CollectionsConsumer({ id }: { id: string }) {
      const { mode, setMode, error } = useSidebarSortMode('collections')
      return (
        <div>
          <span data-testid={`collections-${id}`}>
            {mode}:{error ?? ''}
          </span>
          {id === 'a' && (
            <button
              type="button"
              data-testid="set-collections"
              onClick={() => void setMode('name-desc')}
            >
              set
            </button>
          )}
        </div>
      )
    }

    function ProjectsConsumer() {
      const { mode } = useSidebarSortMode('projects')
      onProjectsRender(mode)
      return <span data-testid="projects">{mode}</span>
    }

    const { getByTestId } = render(
      <QueryClientProvider client={client}>
        <CollectionsConsumer id="a" />
        <CollectionsConsumer id="b" />
        <ProjectsConsumer />
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(getByTestId('collections-a').textContent).toBe('modified-desc:')
      expect(getByTestId('collections-b').textContent).toBe('modified-desc:')
      expect(getByTestId('projects').textContent).toBe('name-asc')
    })

    const rendersBefore = onProjectsRender.mock.calls.length

    // Optimistic update propagates to sibling collections consumer BEFORE the IPC settles,
    // without re-rendering unrelated surfaces.
    fireEvent.click(getByTestId('set-collections'))

    await waitFor(() => {
      expect(getByTestId('collections-a').textContent).toBe('name-desc:')
      expect(getByTestId('collections-b').textContent).toBe('name-desc:')
    })
    expect(onProjectsRender).toHaveBeenCalledTimes(rendersBefore)

    // When write fails, only collections rolls back and error is surfaced.
    await act(async () => {
      resolveWrite({ success: false, error: 'disk full' })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(getByTestId('collections-a').textContent).toBe('modified-desc:disk full')
      expect(getByTestId('collections-b').textContent).toBe('modified-desc:')
    })
    expect(getByTestId('projects').textContent).toBe('name-asc')
  })

  it('keeps isLoaded false when setMode runs before initial load settles and preserves the optimistic write', async () => {
    let resolveInitial!: (modes: Record<SidebarSortSurface, SidebarSortMode>) => void
    mocks.getSidebarSortModes.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitial = resolve
        })
    )

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const projectsHook = renderHook(() => useSidebarSortMode('projects'), { wrapper })
    const tagsHook = renderHook(() => useSidebarSortMode('tags'), { wrapper })

    expect(projectsHook.result.current.isLoaded).toBe(false)
    expect(tagsHook.result.current.isLoaded).toBe(false)

    // Keep setMode in flight while the stale initial read arrives.
    let resolveWrite!: (result: { success: boolean }) => void
    mocks.setSidebarSortMode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve
        })
    )

    let writePromise!: Promise<void>
    act(() => {
      writePromise = projectsHook.result.current.setMode('name-desc')
    })

    await waitFor(() => {
      expect(projectsHook.result.current.mode).toBe('name-desc')
    })
    // Tags consumer must still wait for the stored value before migrating legacy localStorage.
    expect(tagsHook.result.current.isLoaded).toBe(false)

    await act(async () => {
      resolveInitial({ ...DEFAULT_MODES, projects: 'manual', tags: 'count-desc' })
    })

    await waitFor(() => {
      expect(tagsHook.result.current.isLoaded).toBe(true)
      expect(tagsHook.result.current.mode).toBe('count-desc')
    })
    // Pending optimistic write wins over stale initial read.
    expect(projectsHook.result.current.mode).toBe('name-desc')

    await act(async () => {
      resolveWrite({ success: true })
      await writePromise
    })
    expect(projectsHook.result.current.mode).toBe('name-desc')
  })

  it('isolates cached modes across VaultScopeProvider switches and handles vault/settings events', async () => {
    mocks.getSidebarSortModes
      .mockResolvedValueOnce({ ...DEFAULT_MODES, projects: 'name-asc' })
      .mockResolvedValueOnce({ ...DEFAULT_MODES, projects: 'created-desc' })
      .mockResolvedValueOnce({ ...DEFAULT_MODES, projects: 'name-desc' })

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    let currentScope = '/vault-a'
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <VaultScopeProvider vaultPath={currentScope}>{children}</VaultScopeProvider>
      </QueryClientProvider>
    )

    const { result, rerender } = renderHook(() => useSidebarSortMode('projects'), { wrapper })
    await waitFor(() => expect(result.current.isLoaded).toBe(true))
    expect(result.current.mode).toBe('name-asc')
    expect(mocks.getSidebarSortModes).toHaveBeenCalledTimes(1)

    // Switch to vault B under the same QueryClient: never leaks vault A's sort mode.
    currentScope = '/vault-b'
    rerender()
    expect(result.current.mode).toBe('manual')
    await waitFor(() => expect(result.current.mode).toBe('created-desc'))
    expect(mocks.getSidebarSortModes).toHaveBeenCalledTimes(2)

    // Broadcasted settings change updates the active vault cache directly with zero extra IPCs.
    emitSettingsChanged('sidebar.sortModes', { projects: 'created-asc' })
    await waitFor(() => expect(result.current.mode).toBe('created-asc'))
    expect(mocks.getSidebarSortModes).toHaveBeenCalledTimes(2)

    // Vault status open for a different vault does not prematurely refetch /vault-b.
    emitVaultStatusChanged(true, '/vault-a')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mocks.getSidebarSortModes).toHaveBeenCalledTimes(2)

    // Returning to /vault-b refetches fresh modes.
    emitVaultStatusChanged(true, '/vault-b')
    await waitFor(() => expect(result.current.mode).toBe('name-desc'))
    expect(mocks.getSidebarSortModes).toHaveBeenCalledTimes(3)
  })

  it('works standalone outside QueryClientProvider and handles load errors gracefully', async () => {
    mocks.getSidebarSortModes.mockRejectedValueOnce(new Error('bridge unavailable'))

    const { result, unmount } = renderHook(() => useSidebarSortMode('bookmarks'))
    expect(result.current.mode).toBe('manual')
    expect(result.current.isLoaded).toBe(false)

    await waitFor(() => expect(result.current.isLoaded).toBe(true))
    expect(result.current.mode).toBe('manual')
    expect(result.current.error).toBeNull()

    emitSettingsChanged('sidebar.sortModes', { bookmarks: 'name-asc' })
    await waitFor(() => expect(result.current.mode).toBe('name-asc'))

    unmount()
    expect(mocks.settingsListeners.size).toBe(0)
  })

  it('rolls back overlapping failed writes to the last confirmed server value', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result } = renderHook(() => useSidebarSortMode('collections'), { wrapper })
    await waitFor(() => expect(result.current.isLoaded).toBe(true))
    expect(result.current.mode).toBe('modified-desc')

    let resolveFirst!: (res: { success: boolean; error?: string }) => void
    let resolveSecond!: (res: { success: boolean; error?: string }) => void
    mocks.setSidebarSortMode
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          })
      )

    let firstPromise!: Promise<void>
    let secondPromise!: Promise<void>
    act(() => {
      firstPromise = result.current.setMode('name-asc')
      secondPromise = result.current.setMode('name-desc')
    })

    await waitFor(() => expect(result.current.mode).toBe('name-desc'))

    // First write fails while second is still pending: second remains visible.
    await act(async () => {
      resolveFirst({ success: false, error: 'first failed' })
      await firstPromise
    })
    expect(result.current.mode).toBe('name-desc')

    // Second write also fails: must restore confirmed server mode ('modified-desc'), NOT unconfirmed 'name-asc'.
    await act(async () => {
      resolveSecond({ success: false, error: 'second failed' })
      await secondPromise
    })
    await waitFor(() => expect(result.current.mode).toBe('modified-desc'))
    expect(result.current.error).toBe('second failed')
  })

  it('restores the loaded server value when a pre-load write fails after initial load resolves', async () => {
    let resolveInitial!: (modes: Record<SidebarSortSurface, SidebarSortMode>) => void
    mocks.getSidebarSortModes.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitial = resolve
        })
    )

    let resolveWrite!: (res: { success: boolean; error?: string }) => void
    mocks.setSidebarSortMode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve
        })
    )

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result } = renderHook(() => useSidebarSortMode('projects'), { wrapper })
    expect(result.current.isLoaded).toBe(false)

    let writePromise!: Promise<void>
    act(() => {
      writePromise = result.current.setMode('name-desc')
    })
    await waitFor(() => expect(result.current.mode).toBe('name-desc'))
    expect(result.current.isLoaded).toBe(false)

    // Initial load lands with server value 'created-asc' while the optimistic write is still pending.
    await act(async () => {
      resolveInitial({ ...DEFAULT_MODES, projects: 'created-asc' })
    })
    await waitFor(() => expect(result.current.isLoaded).toBe(true))
    expect(result.current.mode).toBe('name-desc')

    // Now the pre-load write fails: must restore server value 'created-asc', not pre-load default 'manual'.
    await act(async () => {
      resolveWrite({ success: false, error: 'write failed' })
      await writePromise
    })
    await waitFor(() => expect(result.current.mode).toBe('created-asc'))
    expect(result.current.isLoaded).toBe(true)
    expect(result.current.error).toBe('write failed')
  })

  it('keeps isLoaded true when setMode runs after an initial load error', async () => {
    mocks.getSidebarSortModes.mockRejectedValueOnce(new Error('vault not ready'))

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const { result } = renderHook(() => useSidebarSortMode('bookmarks'), { wrapper })
    await waitFor(() => expect(result.current.isLoaded).toBe(true))
    expect(result.current.mode).toBe('manual')

    let resolveWrite!: (res: { success: boolean; error?: string }) => void
    mocks.setSidebarSortMode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveWrite = resolve
        })
    )

    let writePromise!: Promise<void>
    act(() => {
      writePromise = result.current.setMode('name-asc')
    })
    await waitFor(() => expect(result.current.mode).toBe('name-asc'))
    expect(result.current.isLoaded).toBe(true)

    await act(async () => {
      resolveWrite({ success: false, error: 'still unavailable' })
      await writePromise
    })
    await waitFor(() => expect(result.current.mode).toBe('manual'))
    expect(result.current.isLoaded).toBe(true)
    expect(result.current.error).toBe('still unavailable')
  })
})
