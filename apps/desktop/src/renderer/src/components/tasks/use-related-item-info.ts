/**
 * Titles and icons for a task's related items (linked notes, files and
 * canvases), shared by the task drawer and the inline task block.
 *
 * Backed by vault-scoped shared TanStack Query entries so:
 * - closed consumers (e.g. collapsed `<RelatedChip>` on inline task blocks) pass
 *   `enabled = false` and fire zero IPCs until opened;
 * - note metadata resolves via lightweight `getNoteListItem` (no full markdown
 *   file/Yjs body load, no `note_opened` telemetry) and shares cache across
 *   consumers;
 * - canvas metadata shares one vault-scoped `canvasService.list()` query
 *   invalidated on canvas and vault lifecycle events.
 */

import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { QueryClient, QueryClientContext, useQueries, useQuery } from '@tanstack/react-query'
import type { FileType } from '@memry/shared/file-types'
import { useVaultScope } from '@/contexts/vault-scope'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { getNoteListItem } from '@/services/notes-service'
import { canvasService, type CanvasSummary } from '@/services/canvas-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'
import { events } from '../../../../generated/bindings'

const log = createLogger('TaskRelatedItems')

// A note and a canvas can carry the same id, so a related item is addressed by
// a discriminated reference rather than a bare id. Storage stays two disjoint
// fields; only this layer unions them.
export type RelatedRef = { kind: 'note'; id: string } | { kind: 'canvas'; id: string }

export type RelatedNoteInfo = {
  kind: 'note'
  title: string
  emoji?: string | null
  iconColor?: string | null
  fileType: FileType
}

export type RelatedCanvasInfo = {
  kind: 'canvas'
  title: string
  icon: string | null
  iconColor?: string | null
}

export type RelatedItemInfo = RelatedNoteInfo | RelatedCanvasInfo

export type RelatedItemKey = `${RelatedRef['kind']}:${string}`
export type RelatedItemInfoByKey = Partial<Record<RelatedItemKey, RelatedItemInfo>>

export const relatedItemKey = (ref: RelatedRef): RelatedItemKey => `${ref.kind}:${ref.id}`

export const RELATED_NOTE_INFO_QUERY_KEY = ['related-items', 'note'] as const
export const relatedNoteInfoScopeKey = (scope: string | null) =>
  ['related-items', 'note', scope] as const
export const relatedNoteInfoQueryKey = (scope: string | null, noteId: string) =>
  ['related-items', 'note', scope, noteId] as const

export const RELATED_CANVAS_LIST_QUERY_KEY = ['canvases', 'list'] as const
export const relatedCanvasListQueryKey = (scope: string | null) =>
  ['canvases', 'list', scope] as const

const RELATED_ITEM_STALE_TIME_MS = 30_000
const EMPTY_RELATED_ITEMS: RelatedItemInfoByKey = {}
const EMPTY_IDS: readonly string[] = []
const splitKey = (key: string): string[] => (key ? key.split(',') : [])

interface ClientInvalidationEntry {
  count: number
  detachToken: number
  vaultOpen: boolean
  openVaultPath: string | null
  scopes: Map<string | null, number>
  stop: () => void
}

const clientSubscriptions = new WeakMap<QueryClient, ClientInvalidationEntry>()
const activeSubscriptions = new Set<ClientInvalidationEntry>()

function resetRelatedItemSubscriptions(): void {
  for (const entry of Array.from(activeSubscriptions)) {
    entry.stop()
  }
  activeSubscriptions.clear()
}

registerRendererCacheReset(resetRelatedItemSubscriptions)

function scopesMatchingOpenVault(entry: ClientInvalidationEntry): Array<string | null> {
  if (!entry.vaultOpen) return []
  const targetPath = entry.openVaultPath
  const matched: Array<string | null> = []
  for (const registeredScope of entry.scopes.keys()) {
    if (targetPath === null || registeredScope === null || registeredScope === targetPath) {
      matched.push(registeredScope)
    }
  }
  return matched
}

function subscribeRelatedItemInvalidation(
  queryClient: QueryClient,
  scope: string | null
): () => void {
  let entry = clientSubscriptions.get(queryClient)
  if (!entry) {
    const scopes = new Map<string | null, number>()
    let stopped = false
    const cachedVault = getCachedVaultStatus()

    const created: ClientInvalidationEntry = {
      count: 0,
      detachToken: 0,
      vaultOpen: cachedVault ? cachedVault.isOpen : true,
      openVaultPath: cachedVault?.isOpen ? cachedVault.path : null,
      scopes,
      stop: () => undefined
    }

    const invalidateNote = (noteId: string): void => {
      for (const targetScope of scopesMatchingOpenVault(created)) {
        void queryClient.invalidateQueries({
          queryKey: relatedNoteInfoQueryKey(targetScope, noteId)
        })
      }
    }

    const invalidateAllNotes = (): void => {
      for (const targetScope of scopesMatchingOpenVault(created)) {
        void queryClient.invalidateQueries({
          queryKey: relatedNoteInfoScopeKey(targetScope)
        })
      }
    }

    const invalidateCanvases = (): void => {
      for (const targetScope of scopesMatchingOpenVault(created)) {
        void queryClient.invalidateQueries({
          queryKey: relatedCanvasListQueryKey(targetScope)
        })
      }
    }

    const unsubs = [
      subscribeToEvent(events.noteCreatedEvent, ({ note }) => {
        invalidateNote(note.id)
      }),
      subscribeToEvent(events.noteRenamedEvent, ({ id }) => {
        invalidateNote(id)
      }),
      subscribeToEvent(events.noteUpdatedEvent, ({ id, changes }) => {
        if (!('title' in changes) && !('emoji' in changes) && !('iconColor' in changes)) return
        invalidateNote(id)
      }),
      subscribeToEvent(events.noteDeletedEvent, ({ id }) => {
        invalidateNote(id)
      }),
      subscribeToEvent(events.noteEventsDroppedEvent, () => {
        invalidateAllNotes()
      }),
      subscribeToEvent(events.canvasCreatedEvent, () => {
        invalidateCanvases()
      }),
      subscribeToEvent(events.canvasUpdatedEvent, () => {
        invalidateCanvases()
      }),
      subscribeToEvent(events.canvasDeletedEvent, () => {
        invalidateCanvases()
      }),
      subscribeToEvent(events.vaultStatusChangedEvent, ({ isOpen, path }) => {
        created.vaultOpen = isOpen
        created.openVaultPath = isOpen ? path : null
        if (!isOpen) {
          void queryClient.invalidateQueries({
            queryKey: RELATED_NOTE_INFO_QUERY_KEY,
            refetchType: 'none'
          })
          void queryClient.invalidateQueries({
            queryKey: RELATED_CANVAS_LIST_QUERY_KEY,
            refetchType: 'none'
          })
          return
        }
        for (const registeredScope of created.scopes.keys()) {
          const noteScopeKey = relatedNoteInfoScopeKey(registeredScope)
          const canvasScopeKey = relatedCanvasListQueryKey(registeredScope)
          if (registeredScope === null || (path !== null && registeredScope === path)) {
            void queryClient.invalidateQueries({ queryKey: noteScopeKey })
            void queryClient.invalidateQueries({ queryKey: canvasScopeKey })
          } else {
            void queryClient.invalidateQueries({ queryKey: noteScopeKey, refetchType: 'none' })
            void queryClient.invalidateQueries({ queryKey: canvasScopeKey, refetchType: 'none' })
          }
        }
      })
    ]

    created.stop = () => {
      if (stopped) return
      stopped = true
      for (const unsub of unsubs) unsub()
      if (clientSubscriptions.get(queryClient) === created) {
        clientSubscriptions.delete(queryClient)
      }
      activeSubscriptions.delete(created)
    }

    entry = created
    clientSubscriptions.set(queryClient, created)
    activeSubscriptions.add(created)
  }

  // Cancel any deferred detach from a synchronous remount in the same commit
  // (e.g. TaskDetailDrawer keyed by taskId switching between tasks).
  entry.detachToken += 1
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
    currentEntry.count = Math.max(0, currentEntry.count - 1)
    if (currentEntry.count === 0) {
      const token = ++currentEntry.detachToken
      queueMicrotask(() => {
        if (currentEntry.detachToken !== token || currentEntry.count > 0) return
        currentEntry.stop()
      })
    }
  }
}

async function fetchRelatedNoteInfo(id: string): Promise<RelatedNoteInfo | null> {
  const item = await getNoteListItem(id)
  if (!item) return null
  const fileType: FileType = item.fileType ?? 'markdown'
  if (fileType !== 'markdown') {
    return {
      kind: 'note',
      title: item.title,
      emoji: null,
      iconColor: null,
      fileType
    }
  }
  return {
    kind: 'note',
    title: item.title,
    emoji: item.emoji ?? null,
    iconColor: item.iconColor ?? null,
    fileType: 'markdown'
  }
}

async function fetchRelatedCanvasList(): Promise<CanvasSummary[]> {
  try {
    const response = await canvasService.list()
    return response.canvases
  } catch (err: unknown) {
    log.error('Linked canvas lookup failed:', extractErrorMessage(err))
    throw err
  }
}

export interface RelatedItemInfoState {
  refs: RelatedRef[]
  /** Resolved title/icon per item; an item still loading has no entry. */
  infoByKey: RelatedItemInfoByKey
  /** Record an item's info the moment it is linked, before the lookup runs. */
  remember: (ref: RelatedRef, info: RelatedItemInfo) => void
  /** Drop an unlinked item's info. */
  forget: (ref: RelatedRef) => void
}

interface OptimisticCanvasEntry {
  info: RelatedCanvasInfo
  scope: string | null
  baseData: CanvasSummary[] | undefined
}

export function useRelatedItemInfo(
  linkedNoteIds: readonly string[] | undefined,
  linkedCanvasIds: readonly string[] | undefined,
  untitledCanvasLabel: string,
  enabled = true
): RelatedItemInfoState {
  const scope = useVaultScope()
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

  useEffect(() => {
    if (!fallbackClient) return undefined
    return () => {
      fallbackClient.clear()
    }
  }, [fallbackClient])

  // Keyed by content, not array identity: every task update hands over a new
  // array with the same ids, and that must not re-run the lookups.
  const noteKey = linkedNoteIds?.join(',') ?? ''
  const canvasKey = linkedCanvasIds?.join(',') ?? ''
  const refSnapshot = `${noteKey}\0${canvasKey}`

  const [optimisticCanvases, setOptimisticCanvases] = useState<
    Partial<Record<RelatedItemKey, OptimisticCanvasEntry>>
  >({})
  const [forgottenKeys, setForgottenKeys] = useState<ReadonlySet<RelatedItemKey> | null>(null)
  const [prevScope, setPrevScope] = useState(scope)
  const [prevRefSnapshot, setPrevRefSnapshot] = useState(refSnapshot)

  // Reset vault-scoped optimistic overlays and local unlink tombstones when
  // switching vaults or when the task's linked refs change (so unlink -> undo
  // / external re-link never resurrects a stale tombstone).
  if (prevScope !== scope) {
    setPrevScope(scope)
    setOptimisticCanvases({})
    setForgottenKeys(null)
  }
  if (prevRefSnapshot !== refSnapshot) {
    setPrevRefSnapshot(refSnapshot)
    setForgottenKeys(null)
  }

  const refs = useMemo<RelatedRef[]>(
    () => [
      ...splitKey(noteKey).map((id): RelatedRef => ({ kind: 'note', id })),
      ...splitKey(canvasKey).map((id): RelatedRef => ({ kind: 'canvas', id }))
    ],
    [noteKey, canvasKey]
  )

  const uniqueNoteIds = useMemo<readonly string[]>(() => {
    const ids = splitKey(noteKey)
    if (ids.length <= 1) return ids
    return Array.from(new Set(ids))
  }, [noteKey])

  const uniqueCanvasIds = useMemo<readonly string[]>(() => {
    const ids = splitKey(canvasKey)
    if (ids.length <= 1) return ids
    return Array.from(new Set(ids))
  }, [canvasKey])

  const shouldSubscribe = enabled || refs.length > 0
  useEffect(() => {
    if (!shouldSubscribe) return undefined
    return subscribeRelatedItemInvalidation(queryClient, scope)
  }, [queryClient, scope, shouldSubscribe])

  const activeNoteIds = enabled ? uniqueNoteIds : EMPTY_IDS
  const noteQueryResults = useQueries(
    {
      queries: activeNoteIds.map((id) => ({
        queryKey: relatedNoteInfoQueryKey(scope, id),
        queryFn: () => fetchRelatedNoteInfo(id),
        staleTime: RELATED_ITEM_STALE_TIME_MS,
        retry: false
      }))
    },
    queryClient
  )

  const canvasQueryKey = useMemo(() => relatedCanvasListQueryKey(scope), [scope])
  const canvasQuery = useQuery(
    {
      queryKey: canvasQueryKey,
      queryFn: fetchRelatedCanvasList,
      enabled: enabled && uniqueCanvasIds.length > 0,
      staleTime: RELATED_ITEM_STALE_TIME_MS,
      retry: false
    },
    queryClient
  )

  const canvasData = canvasQuery.data
  const canvasById = useMemo(() => {
    if (!canvasData || canvasData.length === 0) return null
    const map = new Map<string, CanvasSummary>()
    for (const canvas of canvasData) {
      map.set(canvas.id, canvas)
    }
    return map
  }, [canvasData])

  const infoByKey = useMemo<RelatedItemInfoByKey>(() => {
    if (refs.length === 0) return EMPTY_RELATED_ITEMS

    const next: RelatedItemInfoByKey = {}
    let populated = false

    if (enabled) {
      for (let i = 0; i < activeNoteIds.length; i++) {
        const info = noteQueryResults[i]?.data
        if (!info) continue
        const key = relatedItemKey({ kind: 'note', id: activeNoteIds[i] })
        if (forgottenKeys?.has(key)) continue
        next[key] = info
        populated = true
      }

      for (const id of uniqueCanvasIds) {
        const key = relatedItemKey({ kind: 'canvas', id })
        if (forgottenKeys?.has(key)) continue
        const canvas = canvasById?.get(id)
        if (canvas) {
          next[key] = {
            kind: 'canvas',
            title: canvas.title || untitledCanvasLabel,
            icon: canvas.icon,
            iconColor: canvas.iconColor ?? null
          }
          populated = true
        } else {
          const optimistic = optimisticCanvases[key]
          // Only honor an optimistic entry within its vault scope while the
          // canvas list has not settled a newer authoritative response.
          if (optimistic?.scope === scope && optimistic.baseData === canvasData) {
            next[key] = optimistic.info
            populated = true
          }
        }
      }
    }

    return populated ? next : EMPTY_RELATED_ITEMS
  }, [
    refs.length,
    enabled,
    activeNoteIds,
    noteQueryResults,
    uniqueCanvasIds,
    canvasById,
    canvasData,
    scope,
    untitledCanvasLabel,
    optimisticCanvases,
    forgottenKeys
  ])

  const remember = useCallback(
    (ref: RelatedRef, info: RelatedItemInfo) => {
      const key = relatedItemKey(ref)
      setForgottenKeys((prev) => {
        if (!prev?.has(key)) return prev
        const nextKeys = new Set(prev)
        nextKeys.delete(key)
        return nextKeys.size > 0 ? nextKeys : null
      })

      if (info.kind === 'note') {
        queryClient.setQueryData<RelatedNoteInfo | null>(
          relatedNoteInfoQueryKey(scope, ref.id),
          info
        )
        return
      }

      queryClient.setQueryData<CanvasSummary[]>(canvasQueryKey, (prev) => {
        if (prev === undefined) return undefined
        const summary: CanvasSummary = {
          id: ref.id,
          title: info.title,
          icon: info.icon,
          iconColor: info.iconColor ?? null,
          folder: null,
          ownerNoteId: null,
          createdAt: 0,
          updatedAt: 0
        }
        return prev.some((canvas) => canvas.id === ref.id)
          ? prev.map((canvas) =>
              canvas.id === ref.id
                ? {
                    ...canvas,
                    title: info.title,
                    icon: info.icon,
                    iconColor: info.iconColor ?? null
                  }
                : canvas
            )
          : [...prev, summary]
      })
      const baseData = queryClient.getQueryData<CanvasSummary[]>(canvasQueryKey)
      setOptimisticCanvases((prev) => ({
        ...prev,
        [key]: { info, scope, baseData }
      }))
    },
    [queryClient, scope, canvasQueryKey]
  )

  const forget = useCallback((ref: RelatedRef) => {
    const key = relatedItemKey(ref)
    if (ref.kind === 'canvas') {
      setOptimisticCanvases((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
    }
    setForgottenKeys((prev) => {
      const nextKeys = prev ? new Set(prev) : new Set<RelatedItemKey>()
      nextKeys.add(key)
      return nextKeys
    })
  }, [])

  return { refs, infoByKey, remember, forget }
}
