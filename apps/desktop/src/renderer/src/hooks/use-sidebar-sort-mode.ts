import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { onSettingsChanged, settingsService } from '@/services/settings-service'
import {
  SIDEBAR_SORT_DEFAULTS,
  resolveSortMode,
  type SidebarSortMode,
  type SidebarSortSurface
} from '@memry/contracts/sidebar-sort'
import { getI18n } from 'react-i18next'
import { useVaultScope } from '@/contexts/vault-scope'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { trackWorkspaceLoad } from '@/lib/workspace-load-tracker'
import { subscribeToEvent } from '@/services/tauri-event'
import { events } from '../../../generated/bindings'

const log = createLogger('SidebarSortMode')

/** Mirrors SIDEBAR_SORT_SETTINGS_KEY in the main process. */
const SIDEBAR_SORT_SETTINGS_KEY = 'sidebar.sortModes'

export const SIDEBAR_SORT_MODES_QUERY_KEY = ['sidebar-sort-modes'] as const

export const sidebarSortModesQueryKey = (scope: string | null) =>
  ['sidebar-sort-modes', scope] as const

type ResolvedSidebarSortModes = Record<SidebarSortSurface, SidebarSortMode>

interface SidebarSortModesCacheEntry {
  modes: ResolvedSidebarSortModes
  /**
   * True only once the stored settings read has settled (or an authoritative
   * settings-changed broadcast arrived). Optimistic `setMode` writes before
   * initial load keep `loaded: false` so legacy migrators do not read defaults
   * for other surfaces as loaded values.
   */
  loaded: boolean
}

interface PendingWrite {
  mode: SidebarSortMode
  token: number
}

interface ClientInvalidationEntry {
  count: number
  scopes: Map<string | null, number>
  activeVaultPath: string | null
  stop: () => void
}

const clientSubscriptions = new WeakMap<QueryClient, ClientInvalidationEntry>()
const activeSubscriptions = new Set<ClientInvalidationEntry>()
const pendingWritesByClient = new WeakMap<
  QueryClient,
  Map<string | null, Map<SidebarSortSurface, PendingWrite>>
>()
let nextWriteToken = 1

function resetSidebarSortModeSubscriptions(): void {
  for (const entry of Array.from(activeSubscriptions)) {
    entry.stop()
  }
  activeSubscriptions.clear()
}

registerRendererCacheReset(resetSidebarSortModeSubscriptions)

function resolveAllSortModes(
  raw: Partial<Record<SidebarSortSurface, SidebarSortMode>> | null | undefined
): ResolvedSidebarSortModes {
  return {
    collections: resolveSortMode('collections', raw?.collections),
    projects: resolveSortMode('projects', raw?.projects),
    bookmarks: resolveSortMode('bookmarks', raw?.bookmarks),
    canvases: resolveSortMode('canvases', raw?.canvases),
    tags: resolveSortMode('tags', raw?.tags)
  }
}

function getScopePendingWrites(
  queryClient: QueryClient,
  scope: string | null,
  create: boolean
): Map<SidebarSortSurface, PendingWrite> | undefined {
  let byScope = pendingWritesByClient.get(queryClient)
  if (!byScope) {
    if (!create) return undefined
    byScope = new Map()
    pendingWritesByClient.set(queryClient, byScope)
  }
  let bySurface = byScope.get(scope)
  if (!bySurface && create) {
    bySurface = new Map()
    byScope.set(scope, bySurface)
  }
  return bySurface
}

function applyPendingWrites(
  queryClient: QueryClient,
  scope: string | null,
  modes: ResolvedSidebarSortModes
): ResolvedSidebarSortModes {
  const pending = getScopePendingWrites(queryClient, scope, false)
  if (!pending || pending.size === 0) return modes
  const merged = { ...modes }
  for (const [surface, write] of pending.entries()) {
    merged[surface] = write.mode
  }
  return merged
}

function subscribeClientInvalidation(queryClient: QueryClient, scope: string | null): () => void {
  let entry = clientSubscriptions.get(queryClient)
  if (!entry) {
    const scopes = new Map<string | null, number>()
    let stopped = false
    const created: ClientInvalidationEntry = {
      count: 0,
      scopes,
      activeVaultPath: null,
      stop: () => {}
    }

    let stopSettings: (() => void) | undefined
    // Guarded: a host that does not expose the settings channel must leave the
    // section rendering in its default order, not tear the sidebar down.
    try {
      stopSettings = onSettingsChanged((event) => {
        if (event.key !== SIDEBAR_SORT_SETTINGS_KEY) return
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings-changed IPC event value is untyped; resolveAllSortModes validates each entry
        const raw = event.value as Partial<Record<SidebarSortSurface, SidebarSortMode>> | null
        const resolved = resolveAllSortModes(raw)
        for (const registeredScope of created.scopes.keys()) {
          const scopeKey = sidebarSortModesQueryKey(registeredScope)
          if (
            registeredScope === null ||
            created.activeVaultPath === null ||
            registeredScope === created.activeVaultPath
          ) {
            queryClient.setQueryData<SidebarSortModesCacheEntry>(scopeKey, {
              modes: applyPendingWrites(queryClient, registeredScope, resolved),
              loaded: true
            })
          } else {
            void queryClient.invalidateQueries({ queryKey: scopeKey, refetchType: 'none' })
          }
        }
      })
    } catch (err) {
      log.error('Failed to subscribe to sidebar sort mode changes', err)
    }

    let stopVaultChanges: (() => void) | undefined
    try {
      stopVaultChanges = subscribeToEvent(events.vaultStatusChangedEvent, ({ isOpen, path }) => {
        created.activeVaultPath = isOpen ? path : null
        if (!isOpen) {
          void queryClient.invalidateQueries({
            queryKey: SIDEBAR_SORT_MODES_QUERY_KEY,
            refetchType: 'none'
          })
          return
        }
        for (const registeredScope of created.scopes.keys()) {
          const scopeKey = sidebarSortModesQueryKey(registeredScope)
          if (registeredScope === null || (path !== null && registeredScope === path)) {
            void queryClient.invalidateQueries({ queryKey: scopeKey })
          } else {
            void queryClient.invalidateQueries({ queryKey: scopeKey, refetchType: 'none' })
          }
        }
      })
    } catch (err) {
      log.error('Failed to subscribe to vault status changes for sidebar sort modes', err)
    }

    created.stop = () => {
      if (stopped) return
      stopped = true
      stopSettings?.()
      stopVaultChanges?.()
      if (clientSubscriptions.get(queryClient) === created) {
        clientSubscriptions.delete(queryClient)
      }
      activeSubscriptions.delete(created)
    }

    entry = created
    clientSubscriptions.set(queryClient, created)
    activeSubscriptions.add(created)
  }

  entry.count += 1
  entry.scopes.set(scope, (entry.scopes.get(scope) ?? 0) + 1)

  const currentEntry = entry
  let cleanedUp = false
  return () => {
    if (cleanedUp) return
    cleanedUp = true
    const nextScopeCount = (currentEntry.scopes.get(scope) ?? 1) - 1
    if (nextScopeCount <= 0) {
      currentEntry.scopes.delete(scope)
    } else {
      currentEntry.scopes.set(scope, nextScopeCount)
    }
    currentEntry.count -= 1
    if (currentEntry.count <= 0) {
      currentEntry.stop()
    }
  }
}

async function fetchSidebarSortModes(
  queryClient: QueryClient,
  scope: string | null
): Promise<SidebarSortModesCacheEntry> {
  try {
    const modes = await trackWorkspaceLoad(settingsService.getSidebarSortModes())
    const resolved = resolveAllSortModes(modes)
    return {
      modes: applyPendingWrites(queryClient, scope, resolved),
      loaded: true
    }
  } catch (err) {
    log.error('Failed to load sidebar sort mode', err)
    throw err
  }
}

interface UseSidebarSortModeResult {
  mode: SidebarSortMode
  setMode: (next: SidebarSortMode) => Promise<void>
  /**
   * False until the stored value has arrived. A caller migrating an older
   * per-device preference must wait for this, or it would compare against the
   * default that is showing only because the read has not landed yet.
   */
  isLoaded: boolean
  error: string | null
}

/**
 * One sidebar section's sort mode, persisted per vault and synced per surface.
 *
 * Backed by a vault-scoped shared TanStack Query entry (`['sidebar-sort-modes', scope]`)
 * so every sidebar consumer shares one cold `getSidebarSortModes()` IPC and zero
 * warm reads, with per-surface structural selection and immediate optimistic
 * cache propagation across sibling consumers.
 */
export function useSidebarSortMode(surface: SidebarSortSurface): UseSidebarSortModeResult {
  const scope = useVaultScope()
  const queryKey = useMemo(() => sidebarSortModesQueryKey(scope), [scope])
  const contextClient = useContext(QueryClientContext)
  // Standalone callers/tests rendered outside QueryClientProvider still work
  // through an isolated per-hook QueryClient with zero overhead when provided.
  const [fallbackClient] = useState<QueryClient | null>(() =>
    contextClient
      ? null
      : new QueryClient({
          defaultOptions: {
            queries: { retry: false }
          }
        })
  )
  const queryClient = contextClient ?? fallbackClient!
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!fallbackClient) return undefined
    return () => {
      fallbackClient.clear()
    }
  }, [fallbackClient])

  useEffect(() => {
    return subscribeClientInvalidation(queryClient, scope)
  }, [queryClient, scope])

  const query = useQuery(
    {
      queryKey,
      queryFn: () => fetchSidebarSortModes(queryClient, scope),
      staleTime: Infinity,
      retry: false,
      select: (entry) => ({
        mode: resolveSortMode(surface, entry.modes[surface]),
        loaded: entry.loaded
      })
    },
    queryClient
  )

  const mode = query.data?.mode ?? SIDEBAR_SORT_DEFAULTS[surface]
  const isLoaded = query.data?.loaded ?? !query.isPending

  const setMode = useCallback(
    async (next: SidebarSortMode): Promise<void> => {
      const currentEntry = queryClient.getQueryData<SidebarSortModesCacheEntry>(queryKey)
      const previous = resolveSortMode(surface, currentEntry?.modes[surface])
      const failureMessage = getI18n().getFixedT(
        null,
        'common'
      )('phaseF.componentsAppSidebar.sortSaveFailed')

      const token = nextWriteToken++
      const pending = getScopePendingWrites(queryClient, scope, true)!
      pending.set(surface, { mode: next, token })

      // Optimistic: every consumer of this surface reorders immediately, not on
      // the IPC round-trip. Keep `loaded` unchanged when the initial read has
      // not settled yet.
      queryClient.setQueryData<SidebarSortModesCacheEntry>(queryKey, (prev) => ({
        modes: {
          ...(prev?.modes ?? SIDEBAR_SORT_DEFAULTS),
          [surface]: next
        },
        loaded: prev?.loaded ?? false
      }))
      setError(null)

      const rollbackIfCurrent = (message: string): void => {
        if (pending.get(surface)?.token === token) {
          queryClient.setQueryData<SidebarSortModesCacheEntry>(queryKey, (prev) => ({
            modes: {
              ...(prev?.modes ?? SIDEBAR_SORT_DEFAULTS),
              [surface]: previous
            },
            loaded: prev?.loaded ?? false
          }))
          setError(message)
        }
      }

      try {
        const result = await settingsService.setSidebarSortMode(surface, next)
        if (!result.success) {
          rollbackIfCurrent(result.error ?? failureMessage)
        }
      } catch (err) {
        rollbackIfCurrent(extractErrorMessage(err, failureMessage))
      } finally {
        if (pending.get(surface)?.token === token) {
          pending.delete(surface)
        }
      }
    },
    [queryClient, queryKey, scope, surface]
  )

  return { mode, setMode, isLoaded, error }
}
