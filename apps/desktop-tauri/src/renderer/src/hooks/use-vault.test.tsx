import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getMockApi } from '@tests/utils/render'
import { enErrors } from '@memry/i18n/locales/en-errors'
import { useVault, useVaultList } from './use-vault'
import { tabStateStorageKey } from '@/contexts/tabs/persistence'
import { VaultScopeProvider } from '@/contexts/vault-scope'
import { registerPendingSave, unregisterPendingSave } from '@/lib/save-registry'
import {
  beginVaultSwitch,
  endVaultSwitch,
  getVaultSwitchState,
  holdVaultReveal,
  resetVaultSwitchState
} from '@/lib/vault-switch-state'
import type { ReactNode } from 'react'

function vaultApi() {
  return getMockApi() as {
    vault: {
      getStatus: ReturnType<typeof vi.fn>
      getConfig: ReturnType<typeof vi.fn>
      select: ReturnType<typeof vi.fn>
      close: ReturnType<typeof vi.fn>
      switch: ReturnType<typeof vi.fn>
      moveElectron: ReturnType<typeof vi.fn>
      create: ReturnType<typeof vi.fn>
      updateConfig: ReturnType<typeof vi.fn>
      reindex: ReturnType<typeof vi.fn>
      getAll: ReturnType<typeof vi.fn>
      remove: ReturnType<typeof vi.fn>
    }
    onVaultStatusChanged: ReturnType<typeof vi.fn>
    onVaultConfigChanged: ReturnType<typeof vi.fn>
    onVaultIndexProgress: ReturnType<typeof vi.fn>
    onVaultError: ReturnType<typeof vi.fn>
    onVaultIndexRecovered: ReturnType<typeof vi.fn>
  }
}

describe('useVault', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    const api = vaultApi()
    api.vault.getStatus.mockResolvedValue({
      isOpen: true,
      path: '/vault',
      isIndexing: false,
      indexProgress: 0,
      error: null
    })
    api.vault.getConfig.mockResolvedValue({ journalFolder: 'Journal' })
    api.vault.select.mockResolvedValue({ success: true, vault: { path: '/next' } })
    api.vault.close.mockResolvedValue(undefined)
    api.vault.switch.mockResolvedValue({ success: true, vault: { path: '/other' } })
    api.vault.updateConfig.mockResolvedValue({ journalFolder: 'Daily' })
    api.vault.reindex.mockResolvedValue(undefined)
    api.vault.getAll.mockResolvedValue({
      vaults: [{ path: '/vault', name: 'Vault' }],
      currentVault: '/vault'
    })
    api.vault.remove.mockResolvedValue(undefined)
    api.onVaultStatusChanged.mockReturnValue(() => {})
    api.onVaultIndexProgress.mockReturnValue(() => {})
    api.onVaultError.mockReturnValue(() => {})
    api.onVaultIndexRecovered.mockReturnValue(() => {})
  })

  it('loads initial status/config and responds to vault events', async () => {
    const api = vaultApi()
    let statusHandler: (status: {
      isOpen: boolean
      path: string
      error?: string
    }) => void = () => {}
    let errorHandler: (error: string) => void = () => {}
    api.onVaultStatusChanged.mockImplementation((handler) => {
      statusHandler = handler
      return () => {}
    })
    api.onVaultError.mockImplementation((handler) => {
      errorHandler = handler
      return () => {}
    })
    let configHandler: (config: { journalFolder: string }) => void = () => {}
    api.onVaultConfigChanged.mockImplementation((handler) => {
      configHandler = handler
      return () => {}
    })

    const { result } = renderHook(() => useVault())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.isOpen).toBe(true)
    expect(result.current.vaultPath).toBe('/vault')
    expect(result.current.config).toEqual({ journalFolder: 'Journal' })

    act(() => statusHandler({ isOpen: false, path: '', error: 'closed' }))
    expect(result.current.isOpen).toBe(false)
    expect(result.current.error).toBe('closed')

    act(() => errorHandler('index failed'))
    expect(result.current.error).toBe('index failed')

    // Another window's save.
    act(() => configHandler({ journalFolder: 'Diary' }))
    expect(result.current.config).toEqual({ journalFolder: 'Diary' })
  })

  it('answers a refused config change with its message and keeps the saved config', async () => {
    const api = vaultApi()
    const message = "The journal can't be kept in this folder, so the change wasn't saved."
    api.vault.updateConfig.mockRejectedValueOnce({
      kind: 'invalid',
      code: 'journal_folder_invalid',
      message
    })
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    let refused: string | null = null
    await act(async () => {
      refused = await result.current.updateConfig({ journalFolder: 'Diary' })
    })
    expect(refused).toBe(message)
    expect(result.current.config).toEqual({ journalFolder: 'Journal' })
  })

  it('selects, switches, closes, updates config, reindexes, and clears error state', async () => {
    const api = vaultApi()
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    await act(async () => {
      await result.current.selectVault('/chosen')
    })
    expect(api.vault.select).toHaveBeenCalledWith('/chosen')
    expect(result.current.config).toEqual({ journalFolder: 'Journal' })

    api.vault.switch.mockResolvedValueOnce({
      success: false,
      vault: null,
      error: 'cannot switch'
    })
    await act(async () => {
      await result.current.switchVault('/missing')
    })
    expect(result.current.error).toBe('cannot switch')

    act(() => result.current.clearError())
    expect(result.current.error).toBeNull()

    await act(async () => {
      await result.current.updateConfig({ journalFolder: 'Daily' })
    })
    expect(result.current.config).toEqual({ journalFolder: 'Daily' })

    await act(async () => {
      await result.current.reindex()
      await result.current.closeVault()
    })
    expect(api.vault.reindex).toHaveBeenCalled()
    expect(api.vault.close).toHaveBeenCalled()
    expect(result.current.config).toBeNull()
  })

  it('surfaces initial load and select errors as hook state', async () => {
    const api = vaultApi()
    api.vault.getStatus.mockRejectedValueOnce(new Error('status unavailable'))

    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(result.current.error).toBe('status unavailable')

    api.vault.select.mockRejectedValueOnce(new Error('select exploded'))
    await act(async () => {
      const response = await result.current.selectVault('/bad')
      expect(response).toEqual({ success: false, vault: null, error: 'select exploded' })
    })
    expect(result.current.error).toBe('select exploded')
  })

  // #6138: the open refuses an Electron vault no import brought over with an `errors:` key.
  it('shows a refused Electron vault open in the user language', async () => {
    const api = vaultApi()
    api.vault.select.mockResolvedValueOnce({
      success: false,
      vault: null,
      error: 'errors:vault.electronNotImported'
    })
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    await act(async () => {
      await result.current.selectVault('/copied')
    })

    expect(result.current.error).toBe(enErrors.vault.electronNotImported)
  })

  // #5140: "Move this vault now" on the folder the open refused as not moved.
  it('offers the move for the refused folder, shows a failed import, and opens a moved one', async () => {
    const api = vaultApi()
    api.vault.getStatus.mockResolvedValue({
      isOpen: false,
      path: null,
      isIndexing: false,
      indexProgress: 0,
      error: 'errors:vault.electronNotMoved',
      notMoved: '/v/Stray'
    })
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.status?.notMoved).toBe('/v/Stray')
    expect(result.current.error).toBe(enErrors.vault.electronNotMoved)

    api.vault.moveElectron.mockResolvedValueOnce({
      success: false,
      vault: null,
      error: 'The vault at /v/Stray: not ready'
    })
    await act(async () => {
      await result.current.moveVault('/v/Stray')
    })
    expect(api.vault.moveElectron).toHaveBeenCalledWith('/v/Stray')
    expect(result.current.error).toBe('The vault at /v/Stray: not ready')

    api.vault.moveElectron.mockResolvedValueOnce({ success: true, vault: { path: '/v/Stray' } })
    let moved = false
    await act(async () => {
      moved = (await result.current.moveVault('/v/Stray')).success
    })
    expect(moved).toBe(true)
    expect(result.current.error).toBeNull()
  })

  it('stores and clears index recovery info after the timeout', async () => {
    vi.useFakeTimers()
    const api = vaultApi()
    // The Tauri event carries `reason` (`missing` or `corrupt`) and the core's `detail`; the
    // service maps it to the contract's `IndexRecoveredEvent`.
    type Wire = { reason: string; detail: string }
    let recoveredHandler: (event: Wire) => void = () => {}
    api.onVaultIndexRecovered.mockImplementation((handler) => {
      recoveredHandler = handler
      return () => {}
    })

    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => recoveredHandler({ reason: 'corrupt', detail: 'integrity check failed' }))
    expect(result.current.recoveryInfo).toEqual({ reason: 'corrupt', filesIndexed: 0, duration: 0 })

    act(() => result.current.clearRecoveryInfo())
    expect(result.current.recoveryInfo).toBeNull()

    act(() => recoveredHandler({ reason: 'corrupt', detail: 'again' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(result.current.recoveryInfo).toBeNull()
  })
})

describe('useVault during a vault switch', () => {
  type Status = { isOpen: boolean; path: string | null }
  let statusHandler: (status: Status) => void = () => {}

  beforeEach(() => {
    vi.clearAllMocks()
    resetVaultSwitchState()
    const api = vaultApi()
    api.vault.getStatus.mockResolvedValue({ isOpen: true, path: '/a', error: null })
    api.vault.getConfig.mockResolvedValue({})
    api.onVaultStatusChanged.mockImplementation((handler) => {
      statusHandler = handler
      return () => {}
    })
    api.onVaultIndexProgress.mockReturnValue(() => {})
    api.onVaultError.mockReturnValue(() => {})
    api.onVaultIndexRecovered.mockReturnValue(() => {})
  })

  it.each([
    ['switching to B', '/b'],
    ['closing and reopening A', '/a']
  ])('ignores a late sidebar setting read from the first open of A after %s', async (_, path) => {
    const { vault } = vaultApi()
    const first = Promise.withResolvers<{ journalShowInSidebar: boolean }>()
    vault.getConfig
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ journalShowInSidebar: true })
    const opened = { success: true, vault: { path } }
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))
    expect(result.current.config).toBeNull()

    await act(async () => {
      if (path === '/a') {
        await result.current.closeVault()
        statusHandler({ isOpen: false, path: null })
        vault.select.mockResolvedValueOnce(opened)
        await result.current.selectVault(path)
      } else {
        vault.switch.mockResolvedValueOnce(opened)
        await result.current.switchVault(path)
      }
      statusHandler({ isOpen: true, path })
    })
    expect(result.current.vaultPath).toBe(path)
    expect(result.current.config?.journalShowInSidebar).toBe(true)

    await act(async () => {
      first.resolve({ journalShowInSidebar: false })
      await first.promise
    })
    expect(result.current.vaultPath).toBe(path)
    expect(result.current.config?.journalShowInSidebar).toBe(true)
  })

  it('holds the closed gap back while the switch runs', async () => {
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))

    act(() => beginVaultSwitch({ path: '/b', name: 'B' }, 'next'))
    act(() => statusHandler({ isOpen: false, path: null }))
    expect(result.current.vaultPath).toBe('/a')
    expect(result.current.isOpen).toBe(true)

    act(() => statusHandler({ isOpen: true, path: '/b' }))
    expect(result.current.vaultPath).toBe('/b')
    act(() => endVaultSwitch(true))
    expect(result.current.vaultPath).toBe('/b')
  })

  it('reveals the incoming vault only once the pager releases its hold', async () => {
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))

    let release: () => void = () => {}
    act(() => {
      release = holdVaultReveal()
      beginVaultSwitch({ path: '/b', name: 'B' }, 'next')
    })
    act(() => statusHandler({ isOpen: false, path: null }))
    act(() => statusHandler({ isOpen: true, path: '/b' }))
    // A fast switch finished while the settle is still playing.
    expect(result.current.vaultPath).toBe('/a')

    act(() => release())
    expect(result.current.vaultPath).toBe('/b')
  })

  it('surfaces the closed state when the switch fails', async () => {
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))

    act(() => beginVaultSwitch({ path: '/b', name: 'B' }, 'next'))
    act(() => statusHandler({ isOpen: false, path: null }))
    expect(result.current.isOpen).toBe(true)

    act(() => endVaultSwitch(false))
    expect(result.current.isOpen).toBe(false)
  })

  it('keeps a workspace on its own vault after the user leaves it', async () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <VaultScopeProvider vaultPath="/a">{children}</VaultScopeProvider>
    )
    const { result } = renderHook(() => useVault(), { wrapper })
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))

    act(() => statusHandler({ isOpen: true, path: '/b' }))
    expect(result.current.vaultPath).toBe('/a')
  })

  it('draws the open vault on the first render of a workspace mounted mid-switch', async () => {
    // App's instance has already applied /b; the workspace for /b mounts next.
    const app = renderHook(() => useVault())
    await waitFor(() => expect(app.result.current.vaultPath).toBe('/a'))
    act(() => statusHandler({ isOpen: true, path: '/b' }))

    const firstRenders: Array<string | null> = []
    const wrapper = ({ children }: { children: ReactNode }) => (
      <VaultScopeProvider vaultPath="/b">{children}</VaultScopeProvider>
    )
    const { result } = renderHook(
      () => {
        const vault = useVault()
        firstRenders.push(vault.vaultPath)
        return vault
      },
      { wrapper }
    )

    expect(firstRenders[0]).toBe('/b')
    expect(result.current.isLoading).toBe(false)
  })

  it("does not seed a workspace with another vault's status", async () => {
    const app = renderHook(() => useVault())
    await waitFor(() => expect(app.result.current.vaultPath).toBe('/a'))

    const wrapper = ({ children }: { children: ReactNode }) => (
      <VaultScopeProvider vaultPath="/b">{children}</VaultScopeProvider>
    )
    const { result } = renderHook(() => useVault(), { wrapper })

    expect(result.current.vaultPath).toBeNull()
  })

  it('refuses a second switch while one is pending and leaves it untouched', async () => {
    const api = vaultApi()
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))

    act(() => beginVaultSwitch({ path: '/b', name: 'B' }, 'next'))
    const before = getVaultSwitchState()
    let response: Awaited<ReturnType<typeof result.current.switchVault>> | undefined
    await act(async () => {
      response = await result.current.switchVault('/c')
    })

    expect(response).toEqual({ success: false, vault: null, error: expect.any(String) })
    expect(api.vault.switch).not.toHaveBeenCalled()
    expect(getVaultSwitchState()).toBe(before)
    expect(getVaultSwitchState().pending?.path).toBe('/b')
  })

  // Open vault and Open folder as vault reach main as `selectVault()` (#5132).
  it.each([
    ['a switch', 'switch', (vault: ReturnType<typeof useVault>) => vault.switchVault('/b')],
    ['Open vault', 'select', (vault: ReturnType<typeof useVault>) => vault.selectVault()],
    ['a close', 'close', (vault: ReturnType<typeof useVault>) => vault.closeVault()]
  ] as const)('writes pending edits before %s closes the vault', async (_, command, leave) => {
    const api = vaultApi()
    const order: string[] = []
    registerPendingSave('note-1', () => {
      order.push('flush')
    })
    // oxlint-disable-next-line typescript/no-misused-promises -- vaultApi() types the mock as a bare vi.fn() whose implementation is void-returning
    api.vault[command].mockImplementation(async () => {
      order.push(command)
      return { success: true, vault: { path: '/b' } }
    })

    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))
    await act(async () => {
      await leave(result.current)
    })

    unregisterPendingSave('note-1')
    expect(order).toEqual(['flush', command])
  })

  it('creates a vault as a switch: edits written, the new folder marked, then main creates it', async () => {
    const api = vaultApi()
    const order: string[] = []
    registerPendingSave('note-1', () => {
      order.push('flush')
    })
    // oxlint-disable-next-line typescript/no-misused-promises -- vaultApi() types the mock as a bare vi.fn() whose implementation is void-returning
    api.vault.create.mockImplementation(async (parent: string, name: string) => {
      order.push(`create ${parent} ${name} -> ${getVaultSwitchState().pending?.path}`)
      return { success: true, vault: { path: '/parent/Work' } }
    })

    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))
    await act(async () => {
      await result.current.createVault('/parent', 'Work')
    })

    unregisterPendingSave('note-1')
    expect(order).toEqual(['flush', 'create /parent Work -> /parent/Work'])
    expect(getVaultSwitchState().pending).toBeNull()
  })
})

describe('useVaultList', () => {
  it('seeds a later instance with the list an earlier one loaded', async () => {
    const first = renderHook(() => useVaultList())
    await waitFor(() => expect(first.result.current.isLoading).toBe(false))

    const { result } = renderHook(() => useVaultList())

    expect(result.current.isLoading).toBe(false)
    expect(result.current.vaults).toEqual([{ path: '/vault', name: 'Vault' }])
  })

  it('loads, refreshes, and removes known vaults', async () => {
    const api = vaultApi()
    const { result } = renderHook(() => useVaultList())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.vaults).toEqual([{ path: '/vault', name: 'Vault' }])
    expect(result.current.currentVault).toBe('/vault')

    api.vault.getAll.mockResolvedValueOnce({
      vaults: [{ path: '/other', name: 'Other' }],
      currentVault: '/other'
    })
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.vaults).toEqual([{ path: '/other', name: 'Other' }])

    // A removed vault's tabs go with it: nothing will ever read them again, and
    // they would sit on the origin's quota beside the vaults still in use.
    localStorage.setItem(tabStateStorageKey('/other'), '{}')
    localStorage.setItem(tabStateStorageKey('/vault'), '{}')

    await act(async () => {
      await result.current.removeVault('/other')
    })
    expect(api.vault.remove).toHaveBeenCalledWith('/other')
    expect(localStorage.getItem(tabStateStorageKey('/other'))).toBeNull()
    expect(localStorage.getItem(tabStateStorageKey('/vault'))).toBe('{}')
  })
})
