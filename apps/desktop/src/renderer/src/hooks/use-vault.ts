import { useState, useEffect, useCallback, useSyncExternalStore } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import type {
  AccountVaultInfo,
  VaultConfig,
  VaultInfo,
  GetVaultsResponse,
  SandboxInfo,
  SelectVaultResponse
} from '@memry/contracts/vault-api'
import { vaultService, refreshOpenedVault, onVaultListChanged } from '../services/vault-service'
import { getI18n } from 'react-i18next'
import { clearTabStateForVault } from '@/contexts/tabs/persistence'
import { clearVaultSidebarSnapshot } from '@/lib/vault-sidebar-snapshot'
import { clearTaskOrderForVault } from '@/hooks/use-task-order'
import { flushAllPendingSaves } from '@/lib/save-registry'
import { runVaultLeaveFlushes } from '@/lib/vault-workspace-lifecycle'
import { useVaultScope } from '@/contexts/vault-scope'
import { getCachedVaultList, setCachedVaultList } from '@/lib/vault-status-cache'
import {
  beginVaultSwitch,
  endVaultSwitch,
  getVaultSwitchState,
  type VaultSwitchDirection,
  type VaultSwitchSource
} from '@/lib/vault-switch-state'
import { createLogger } from '@/lib/logger'
import { vaultFolderPath } from '@/lib/vault-folder-path'
import {
  clearVaultConfigInStore,
  clearVaultRecoveryInStore,
  getLatestVaultPath,
  getVaultReadSnapshot,
  getVaultScopeStore,
  updateVaultConfigInStore
} from './use-vault-store'

const log = createLogger('Vault')

/**
 * Writes the edits still in their debounce, which belong to the vault being
 * left. Every call that makes main close the open vault runs this first: the
 * vault's workspace stays mounted (hidden) after a switch, so nothing else would
 * write them before main closes it. Editors first: their flush hands markdown to
 * the page saves the registry then writes.
 */
async function flushVaultBeforeLeaving(): Promise<void> {
  await runVaultLeaveFlushes()
  await flushAllPendingSaves()
}

export interface SwitchVaultOptions {
  /** Display name for the in-between screen; defaults to the folder name. */
  name?: string
  accentColor?: string
  icon?: string
  /** Set by the sidebar gesture so the incoming vault can enter from that side. */
  direction?: VaultSwitchDirection
  source?: VaultSwitchSource
}

/**
 * Hook for vault state management.
 * Provides vault status, loading states, and actions for vault operations.
 *
 * @example
 * ```tsx
 * function VaultSelector() {
 *   const { status, isLoading, error, selectVault } = useVault()
 *
 *   if (isLoading) return <div>Loading...</div>
 *   if (error) return <div>Error: {error}</div>
 *
 *   if (!status?.isOpen) {
 *     return <button onClick={() => selectVault()}>Select Vault</button>
 *   }
 *
 *   return <div>Vault: {status.path}</div>
 * }
 * ```
 */
export function useVault() {
  const scope = useVaultScope()
  const [actionLoading, setActionLoading] = useState(false)

  const subscribe = useCallback(
    (listener: () => void) => getVaultScopeStore(scope).subscribe(listener),
    [scope]
  )

  const getSnapshot = useCallback(() => getVaultReadSnapshot(scope), [scope])

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const { status, config, error, recoveryInfo } = snapshot
  const isLoading = snapshot.isLoading || actionLoading

  /**
   * Select a vault folder. Shows folder picker if no path provided.
   */
  const selectVault = useCallback(
    async (path?: string): Promise<SelectVaultResponse> => {
      const store = getVaultScopeStore(scope)
      setActionLoading(true)
      store.setError(null)

      try {
        await flushVaultBeforeLeaving()
        const result = await vaultService.select(path)

        if (!result.success) {
          store.setError(
            extractErrorMessage(
              result.error,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSelectVault')
            )
          )
        } else if (result.vault) {
          await refreshOpenedVault(result.vault.path)
        }

        return result
      } catch (err) {
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSelectVault')
        )
        store.setError(message)
        return { success: false, vault: null, error: message }
      } finally {
        setActionLoading(false)
      }
    },
    [scope]
  )

  /**
   * Close the current vault.
   */
  const closeVault = useCallback(async (): Promise<void> => {
    const store = getVaultScopeStore(scope)
    setActionLoading(true)
    store.setError(null)

    try {
      await flushVaultBeforeLeaving()
      await vaultService.close()
      clearVaultConfigInStore(scope)
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToCloseVault')
      )
      store.setError(message)
    } finally {
      setActionLoading(false)
    }
  }, [scope])

  /**
   * Leaves the open vault for `vaultPath` through `open`, the call after which
   * main has closed it and opened the next. With no `vaultPath` the edits are
   * still written first, but no switch is marked.
   */
  const runSwitch = useCallback(
    async (
      vaultPath: string | null,
      options: SwitchVaultOptions,
      open: () => Promise<SelectVaultResponse>
    ): Promise<SelectVaultResponse> => {
      const store = getVaultScopeStore(scope)
      log.info('Vault switch requested', {
        source: options.source ?? 'unknown',
        from: getLatestVaultPath(scope),
        to: vaultPath,
        refused: getVaultSwitchState().pending !== null
      })
      // One switch at a time. Starting another would overwrite the running
      // switch's target, and its `endVaultSwitch` would then clear this one's.
      if (getVaultSwitchState().pending) {
        return {
          success: false,
          vault: null,
          error: getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSwitchVault')
        }
      }
      setActionLoading(true)
      store.setError(null)
      // Marks the closed-vault gap as a switch, so App keeps the shell up instead
      // of onboarding, and the incoming vault restores its whole tab session.
      if (vaultPath !== null) {
        beginVaultSwitch(
          {
            path: vaultPath,
            name: options.name ?? (vaultPath.split(/[\\/]/).pop() || vaultPath),
            accentColor: options.accentColor,
            icon: options.icon
          },
          options.direction ?? null
        )
      }
      let switched = false

      try {
        await flushVaultBeforeLeaving()
        const result = await open()
        switched = result.success

        if (!result.success) {
          store.setError(
            extractErrorMessage(
              result.error,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSwitchVault')
            )
          )
        } else if (result.vault) {
          await refreshOpenedVault(result.vault.path)
        }

        return result
      } catch (err) {
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToSwitchVault')
        )
        store.setError(message)
        return { success: false, vault: null, error: message }
      } finally {
        if (vaultPath !== null) endVaultSwitch(switched)
        setActionLoading(false)
      }
    },
    [scope]
  )

  /**
   * Switch to a different vault.
   */
  const switchVault = useCallback(
    (vaultPath: string, options: SwitchVaultOptions = {}): Promise<SelectVaultResponse> =>
      runSwitch(vaultPath, options, () => vaultService.switch(vaultPath)),
    [runSwitch]
  )

  /**
   * "Move this vault now" on the folder an open refused as not moved (`status.notMoved`): main
   * imports it from the previous app and opens it, so this is a switch like `switchVault`.
   */
  const moveVault = useCallback(
    (vaultPath: string): Promise<SelectVaultResponse> =>
      runSwitch(vaultPath, { source: 'onboarding' }, () => vaultService.moveElectron(vaultPath)),
    [runSwitch]
  )

  /**
   * Download an account vault into `parentPath` (default: main's choice) and
   * open it. Main closes the open vault, so this is a switch like
   * `switchVault`. The switch names the folder the download is expected to
   * make; main takes the next free name when that one appeared meanwhile. A
   * stale suggestion can name the open vault itself, and a switch to the open
   * path would not mark it as left, so that download starts no switch.
   */
  const downloadVault = useCallback(
    (
      vault: AccountVaultInfo,
      parentPath?: string,
      options: SwitchVaultOptions = {}
    ): Promise<SelectVaultResponse> => {
      const folder = vault.suggestedPath.split(/[\\/]/).pop() || vault.suggestedPath
      const target = parentPath ? `${parentPath}/${folder}` : vault.suggestedPath
      const leaving = target === getLatestVaultPath(scope) ? null : target
      return runSwitch(leaving, { name: vault.name ?? folder, ...options }, () =>
        vaultService.downloadRemote(vault.vaultUuid, parentPath)
      )
    },
    [runSwitch, scope]
  )

  /**
   * Create `<parentPath>/<name>` and open it. Main closes the open vault, so this
   * is a switch like `switchVault`.
   */
  const createVault = useCallback(
    (parentPath: string, name: string): Promise<SelectVaultResponse> =>
      runSwitch(vaultFolderPath(parentPath, name), { name, source: 'menu' }, () =>
        vaultService.create(parentPath, name)
      ),
    [runSwitch]
  )

  /**
   * Update vault configuration.
   *
   * @returns the error message when the update was refused, else null
   */
  const updateConfig = useCallback(
    (updates: Partial<VaultConfig>): Promise<string | null> =>
      updateVaultConfigInStore(scope, updates),
    [scope]
  )

  /**
   * Trigger manual reindex.
   */
  const reindex = useCallback(async (): Promise<void> => {
    const store = getVaultScopeStore(scope)
    store.setError(null)

    try {
      await vaultService.reindex()
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToReindex')
      )
      store.setError(message)
    }
  }, [scope])

  /**
   * Clear error state.
   */
  const clearError = useCallback(() => {
    getVaultScopeStore(scope).setError(null)
  }, [scope])

  /**
   * Clear recovery info state.
   */
  const clearRecoveryInfo = useCallback(() => {
    clearVaultRecoveryInStore()
  }, [])

  return {
    // State
    status,
    config,
    isLoading,
    error,
    recoveryInfo,

    // Computed
    isOpen: status?.isOpen ?? false,
    isIndexing: status?.isIndexing ?? false,
    indexProgress: status?.indexProgress ?? 0,
    indexBuilt: status?.indexBuilt,
    indexTotal: status?.indexTotal,
    vaultPath: status?.path ?? null,

    // Actions
    selectVault,
    closeVault,
    switchVault,
    moveVault,
    downloadVault,
    createVault,
    updateConfig,
    reindex,
    clearError,
    clearRecoveryInfo
  }
}

/**
 * Hook for getting the list of all known vaults.
 */
export function useVaultList() {
  // Seeded like `useVault`: the incoming workspace's sidebar needs the list on
  // its first frame to draw the pager and the indicator, not a frame later.
  const [vaults, setVaults] = useState<VaultInfo[]>(() => getCachedVaultList()?.vaults ?? [])
  const [currentVault, setCurrentVault] = useState<string | null>(
    () => getCachedVaultList()?.currentVault ?? null
  )
  const [sandbox, setSandbox] = useState<SandboxInfo | null>(
    () => getCachedVaultList()?.sandbox ?? null
  )
  const [isLoading, setIsLoading] = useState(() => getCachedVaultList() === null)

  const apply = useCallback((result: GetVaultsResponse) => {
    setCachedVaultList(result)
    setVaults(result.vaults)
    setCurrentVault(result.currentVault)
    setSandbox(result.sandbox)
  }, [])

  useEffect(() => {
    const loadVaults = async () => {
      try {
        apply(await vaultService.getAll())
      } finally {
        setIsLoading(false)
      }
    }

    void loadVaults()
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- dependency is an intentional re-run trigger (token/identity), not read by the effect
  }, [apply])

  const refresh = useCallback(async () => {
    apply(await vaultService.getAll())
  }, [apply])

  // An icon changed here or arrived from another device.
  useEffect(() => onVaultListChanged(() => void refresh()), [refresh])

  const removeVault = useCallback(
    async (path: string) => {
      await vaultService.remove(path)
      // The removed vault's tabs would otherwise sit on the origin's quota
      // forever, competing with the tab state of vaults the user still opens.
      clearTabStateForVault(path)
      clearVaultSidebarSnapshot(path)
      clearTaskOrderForVault(path)
      await refresh()
    },
    [refresh]
  )

  return {
    vaults,
    currentVault,
    sandbox,
    isLoading,
    refresh,
    removeVault
  }
}
