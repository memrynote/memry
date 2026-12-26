import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountVaultInfo } from '@memry/contracts/vault-api'
import { useT } from '@memry/i18n/renderer'
import { vaultService } from '@/services/vault-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { events } from '../../../../generated/bindings'
import { extractErrorMessage } from '@/lib/ipc-error'

const KEY = 'phaseF.componentsVaultOnboarding.flow'

export type LoadState =
  | { kind: 'loading' }
  // Empty message: render the localized generic failure instead.
  | { kind: 'error'; message: string }
  | { kind: 'ready'; vaults: AccountVaultInfo[]; defaultParent: string }

/**
 * The account's vaults plus the default download folder. A QR link answers before its finalize
 * stores the device's keys, so a list read then is the empty cache; the list is read again when
 * `sync:linking-finalized` reports the device (#7420). The first read waits until that event can
 * reach this page, and only the newest read is shown.
 */
export function useAccountVaults(): { load: LoadState; reload: () => void } {
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' })
  const latest = useRef(0)
  const fetchVaults = useCallback(async (): Promise<void> => {
    const request = ++latest.current
    setLoad({ kind: 'loading' })
    try {
      const [vaults, defaultParent] = await Promise.all([
        vaultService.listAccount(),
        vaultService.getDefaultParent()
      ])
      if (request === latest.current) setLoad({ kind: 'ready', vaults, defaultParent })
    } catch (err) {
      if (request === latest.current) {
        setLoad({ kind: 'error', message: extractErrorMessage(err, '') })
      }
    }
  }, [])
  useEffect(
    () =>
      subscribeToEvent(
        events.syncLinkingFinalizedEvent,
        ({ deviceId }) => {
          if (deviceId) void fetchVaults()
        },
        () => void fetchVaults()
      ),
    [fetchVaults]
  )
  return { load, reload: () => void fetchVaults() }
}

interface OpenAccountVault {
  opening: boolean
  openError: string | null
  setOpenError: (message: string | null) => void
  open: (vault: AccountVaultInfo, parent: string | null) => Promise<void>
}

/** Open the local copy when there is one, otherwise download into `parent`. */
export function useOpenAccountVault(
  onOpened: (path: string) => void | Promise<void>
): OpenAccountVault {
  const { t } = useT('common')
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)

  const open = async (vault: AccountVaultInfo, parent: string | null): Promise<void> => {
    if (opening) return
    setOpening(true)
    setOpenError(null)
    try {
      const result = vault.localPath
        ? await vaultService.switch(vault.localPath)
        : await vaultService.downloadRemote(vault.vaultUuid, parent ?? undefined)
      if (result.success && result.vault) await onOpened(result.vault.path)
      else setOpenError(extractErrorMessage(result.error, t(`${KEY}.openFailed`)))
    } catch (err) {
      setOpenError(extractErrorMessage(err, t(`${KEY}.openFailed`)))
    } finally {
      setOpening(false)
    }
  }

  return { opening, openError, setOpenError, open }
}
