import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { VaultConfig } from '@memry/contracts/vault-api'
import {
  vaultService,
  onVaultConfigChanged,
  onVaultOpened,
  onVaultStatusChanged
} from '@/services/vault-service'
import { notesKeys, rereadQueries } from '@/hooks/use-notes-query'
import { useVaultScope } from '@/contexts/vault-scope'

export const vaultConfigKey = ['vault', 'config'] as const

/**
 * The open vault's config, shared by every reader and kept current: a settings
 * save in any window and main following a renamed journal folder both arrive
 * as `vault:config-changed`. The folder list is refetched alongside, because
 * which folders it hides depends on the journal settings.
 */
export function useVaultConfig(): VaultConfig | null {
  const queryClient = useQueryClient()
  const scope = useVaultScope()

  const query = useQuery({
    queryKey: vaultConfigKey,
    queryFn: () => vaultService.getConfig()
  })

  useEffect(() => {
    let revision = 0
    const apply = (config: VaultConfig) => {
      // setQueryData alone lets an outstanding read replace this newer snapshot.
      void queryClient.cancelQueries({ queryKey: vaultConfigKey })
      queryClient.setQueryData(vaultConfigKey, config)
      rereadQueries(queryClient, notesKeys.folders())
    }
    const unsubConfig = onVaultConfigChanged((config) => {
      revision++
      apply(config)
    })
    const unsubOpen = onVaultOpened(async (path, read) => {
      const current = ++revision
      if (scope !== null && scope !== path) return
      void queryClient.cancelQueries({ queryKey: vaultConfigKey })
      void queryClient.cancelQueries({ queryKey: notesKeys.folders() })
      const config = await read
      if (current === revision) apply(config)
    })
    // A vault switch swaps the whole config. Status also fires on every index
    // progress beat, so only a changed path refetches.
    let lastPath: string | null | undefined
    const unsubStatus = onVaultStatusChanged((status) => {
      if (status.path === lastPath) return
      const initial = lastPath === undefined
      lastPath = status.path
      if (scope !== null && scope !== status.path) return
      if (initial) {
        void queryClient.invalidateQueries({ queryKey: vaultConfigKey })
      } else {
        revision++
        rereadQueries(queryClient, vaultConfigKey)
        rereadQueries(queryClient, notesKeys.folders())
      }
    })
    return () => {
      revision++
      unsubOpen()
      unsubConfig()
      unsubStatus()
    }
  }, [queryClient, scope])

  return query.data ?? null
}
