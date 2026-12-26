import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commands, events } from '../../../generated/bindings'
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

let revision = 0
function status(path: string | null, error: string | null = null) {
  return {
    isOpen: path !== null,
    path,
    isIndexing: false,
    indexProgress: 0,
    error,
    revision: ++revision
  }
}

function vaultInfo(path: string, name = 'Vault') {
  return { path, name, noteCount: 0, taskCount: 0, lastOpened: '', isDefault: false }
}

const config = {
  journalFolder: 'Journal',
  excludePatterns: [],
  journalDateFormat: 'YYYY-MM-DD',
  defaultNoteFolder: '',
  attachmentsFolder: 'attachments',
  journalShowInSidebar: false
}

function statusHandler(next: { isOpen: boolean; path: string | null; error?: string }) {
  const payload = { ...status(next.path, next.error), isOpen: next.isOpen }
  for (const [notify] of vi.mocked(events.vaultStatusChangedEvent.listen).mock.calls) {
    notify({
      event: 'vault-status-changed-event',
      id: 1,
      payload
    })
  }
}

describe('useVault', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    vi.mocked(commands.vaultGetStatus).mockResolvedValue(status('/vault'))
    vi.mocked(commands.vaultGetConfig).mockResolvedValue(config)
    vi.mocked(commands.vaultSelect).mockResolvedValue({ success: true, vault: vaultInfo('/next') })
    vi.mocked(commands.vaultSwitch).mockResolvedValue({
      success: true,
      vault: vaultInfo('/other')
    })
    vi.mocked(commands.vaultUpdateConfig).mockResolvedValue({ ...config, journalFolder: 'Daily' })
    vi.mocked(commands.vaultReindex).mockResolvedValue(null)
    vi.mocked(commands.vaultClose).mockResolvedValue(null)
  })

  it('loads initial status/config and responds to vault events', async () => {
    const { result } = renderHook(() => useVault())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.isOpen).toBe(true)
    expect(result.current.vaultPath).toBe('/vault')
    expect(result.current.config).toEqual(config)

    act(() => statusHandler({ isOpen: false, path: '', error: 'closed' }))
    expect(result.current.isOpen).toBe(false)
    expect(result.current.error).toBe('closed')

    act(() => {
      for (const [notify] of vi.mocked(events.vaultErrorEvent.listen).mock.calls)
        notify({ event: 'vault-error-event', id: 1, payload: { message: 'index failed' } })
    })
    expect(result.current.error).toBe('index failed')

    // Another window's save.
    act(() => {
      for (const [notify] of vi.mocked(events.vaultConfigChangedEvent.listen).mock.calls)
        notify({
          event: 'vault-config-changed-event',
          id: 1,
          payload: { ...config, journalFolder: 'Diary' }
        })
    })
    expect(result.current.config).toEqual({ ...config, journalFolder: 'Diary' })
  })

  it('answers a refused config change with its message and keeps the saved config', async () => {
    const message = "The journal can't be kept in this folder, so the change wasn't saved."
    vi.mocked(commands.vaultUpdateConfig).mockRejectedValueOnce({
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
    expect(result.current.config).toEqual(config)
  })

  it('selects, switches, closes, updates config, reindexes, and clears error state', async () => {
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    await act(async () => {
      await result.current.selectVault('/chosen')
    })
    expect(commands.vaultSelect).toHaveBeenCalledWith('/chosen')
    expect(result.current.config).toEqual(config)

    vi.mocked(commands.vaultSwitch).mockResolvedValueOnce({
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
    expect(result.current.config).toEqual({ ...config, journalFolder: 'Daily' })

    await act(async () => {
      await result.current.reindex()
      await result.current.closeVault()
    })
    expect(commands.vaultReindex).toHaveBeenCalled()
    expect(commands.vaultClose).toHaveBeenCalled()
    expect(result.current.config).toBeNull()
  })

  it('surfaces initial load and select errors as hook state', async () => {
    vi.mocked(commands.vaultGetStatus).mockRejectedValueOnce(new Error('status unavailable'))

    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(result.current.error).toBe('status unavailable')

    vi.mocked(commands.vaultSelect).mockRejectedValueOnce(new Error('select exploded'))
    await act(async () => {
      const response = await result.current.selectVault('/bad')
      expect(response).toEqual({ success: false, vault: null, error: 'select exploded' })
    })
    expect(result.current.error).toBe('select exploded')
  })

  // #6138: the open refuses an Electron vault no import brought over with an `errors:` key.
  it('shows a refused Electron vault open in the user language', async () => {
    vi.mocked(commands.vaultSelect).mockResolvedValueOnce({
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
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      ...status(null, 'errors:vault.electronNotMoved'),
      notMoved: '/v/Stray'
    })
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.status?.notMoved).toBe('/v/Stray')
    expect(result.current.error).toBe(enErrors.vault.electronNotMoved)

    vi.mocked(commands.vaultMoveElectron).mockResolvedValueOnce({
      success: false,
      vault: null,
      error: 'The vault at /v/Stray: not ready'
    })
    await act(async () => {
      await result.current.moveVault('/v/Stray')
    })
    expect(commands.vaultMoveElectron).toHaveBeenCalledWith('/v/Stray')
    expect(result.current.error).toBe('The vault at /v/Stray: not ready')

    vi.mocked(commands.vaultMoveElectron).mockResolvedValueOnce({
      success: true,
      vault: vaultInfo('/v/Stray')
    })
    let moved = false
    await act(async () => {
      moved = (await result.current.moveVault('/v/Stray')).success
    })
    expect(moved).toBe(true)
    expect(result.current.error).toBeNull()
  })

  it('stores and clears index recovery info after the timeout', async () => {
    vi.useFakeTimers()
    function recoveredHandler(payload: { reason: string; detail: string }) {
      for (const [notify] of vi.mocked(events.vaultIndexRecoveredEvent.listen).mock.calls)
        notify({ event: 'vault-index-recovered-event', id: 1, payload })
    }

    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => recoveredHandler({ reason: 'corrupt', detail: 'integrity check failed' }))
    expect(result.current.recoveryInfo).toEqual({
      reason: 'corrupt',
      filesIndexed: 0,
      duration: 0
    })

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
  beforeEach(() => {
    vi.clearAllMocks()
    resetVaultSwitchState()
    vi.mocked(commands.vaultGetStatus).mockResolvedValue(status('/a'))
    vi.mocked(commands.vaultGetConfig).mockResolvedValue(config)
  })

  it.each([
    ['switching to B', '/b'],
    ['closing and reopening A', '/a']
  ])('ignores a late sidebar setting read from the first open of A after %s', async (_, path) => {
    const first = Promise.withResolvers<typeof config>()
    vi.mocked(commands.vaultGetConfig)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ ...config, journalShowInSidebar: true })
    const opened = { success: true, vault: vaultInfo(path) }
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))
    expect(result.current.config).toBeNull()

    await act(async () => {
      if (path === '/a') {
        await result.current.closeVault()
        statusHandler({ isOpen: false, path: null })
        vi.mocked(commands.vaultSelect).mockResolvedValueOnce(opened)
        await result.current.selectVault(path)
      } else {
        vi.mocked(commands.vaultSwitch).mockResolvedValueOnce(opened)
        await result.current.switchVault(path)
      }
      statusHandler({ isOpen: true, path })
    })
    expect(result.current.vaultPath).toBe(path)
    expect(result.current.config?.journalShowInSidebar).toBe(true)

    await act(async () => {
      first.resolve({ ...config, journalShowInSidebar: false })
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
    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))

    act(() => beginVaultSwitch({ path: '/b', name: 'B' }, 'next'))
    const before = getVaultSwitchState()
    let response: Awaited<ReturnType<typeof result.current.switchVault>> | undefined
    await act(async () => {
      response = await result.current.switchVault('/c')
    })

    expect(response).toEqual({ success: false, vault: null, error: expect.any(String) })
    expect(commands.vaultSwitch).not.toHaveBeenCalled()
    expect(getVaultSwitchState()).toBe(before)
    expect(getVaultSwitchState().pending?.path).toBe('/b')
  })

  // Open vault and Open folder as vault reach main as `selectVault()` (#5132).
  it.each([
    ['a switch', 'switch', (vault: ReturnType<typeof useVault>) => vault.switchVault('/b')],
    ['Open vault', 'select', (vault: ReturnType<typeof useVault>) => vault.selectVault()],
    ['a close', 'close', (vault: ReturnType<typeof useVault>) => vault.closeVault()]
  ] as const)('writes pending edits before %s closes the vault', async (_, command, leave) => {
    const order: string[] = []
    registerPendingSave('note-1', () => {
      order.push('flush')
    })
    if (command === 'close') {
      vi.mocked(commands.vaultClose).mockImplementation(async () => {
        order.push(command)
        return null
      })
    } else {
      vi.mocked(
        command === 'switch' ? commands.vaultSwitch : commands.vaultSelect
      ).mockImplementation(async () => {
        order.push(command)
        return { success: true, vault: vaultInfo('/b') }
      })
    }

    const { result } = renderHook(() => useVault())
    await waitFor(() => expect(result.current.vaultPath).toBe('/a'))
    await act(async () => {
      await leave(result.current)
    })

    unregisterPendingSave('note-1')
    expect(order).toEqual(['flush', command])
  })

  it('creates a vault as a switch: edits written, the new folder marked, then main creates it', async () => {
    const order: string[] = []
    registerPendingSave('note-1', () => {
      order.push('flush')
    })
    vi.mocked(commands.vaultCreate).mockImplementation(async (parent: string, name: string) => {
      order.push(`create ${parent} ${name} -> ${getVaultSwitchState().pending?.path}`)
      return { success: true, vault: vaultInfo('/parent/Work') }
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
  beforeEach(() => {
    vi.mocked(commands.vaultList).mockResolvedValue({
      vaults: [vaultInfo('/vault')],
      sandbox: { path: '/sandbox', exists: false },
      currentVault: '/vault'
    })
    vi.mocked(commands.vaultRemove).mockResolvedValue(null)
  })
  it('seeds a later instance with the list an earlier one loaded', async () => {
    const first = renderHook(() => useVaultList())
    await waitFor(() => expect(first.result.current.isLoading).toBe(false))

    const { result } = renderHook(() => useVaultList())

    expect(result.current.isLoading).toBe(false)
    expect(result.current.vaults).toEqual([vaultInfo('/vault')])
  })

  it('loads, refreshes, and removes known vaults', async () => {
    const { result } = renderHook(() => useVaultList())

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.vaults).toEqual([vaultInfo('/vault')])
    expect(result.current.currentVault).toBe('/vault')

    vi.mocked(commands.vaultList).mockResolvedValueOnce({
      vaults: [vaultInfo('/other', 'Other')],
      sandbox: { path: '/sandbox', exists: false },
      currentVault: '/other'
    })
    await act(async () => {
      await result.current.refresh()
    })
    expect(result.current.vaults).toEqual([vaultInfo('/other', 'Other')])

    // A removed vault's tabs go with it: nothing will ever read them again, and
    // they would sit on the origin's quota beside the vaults still in use.
    localStorage.setItem(tabStateStorageKey('/other'), '{}')
    localStorage.setItem(tabStateStorageKey('/vault'), '{}')

    await act(async () => {
      await result.current.removeVault('/other')
    })
    expect(commands.vaultRemove).toHaveBeenCalledWith('/other')
    expect(localStorage.getItem(tabStateStorageKey('/other'))).toBeNull()
    expect(localStorage.getItem(tabStateStorageKey('/vault'))).toBe('{}')
  })
})
