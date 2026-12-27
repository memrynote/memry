import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query'
import type { InboxItem, InboxItemListItem, InboxListResponse } from '@/lib/inbox-client'
import {
  inboxService,
  onInboxArchived,
  onInboxCaptured,
  onInboxFiled,
  onInboxMetadataComplete,
  onInboxSnoozeDue,
  onInboxSnoozed,
  onInboxTranscriptionComplete,
  onInboxUpdated
} from '@/services/inbox-service'
import { inboxKeys } from './inbox-query-keys'

type ArchivedListItem = InboxItemListItem & { archivedAt?: Date | string }

const LOCAL_ARCHIVE_DEDUPE_MS = 5_000
const recentlyArchivedLocally = new WeakMap<QueryClient, Map<string, number>>()

function getLocalArchiveMap(queryClient: QueryClient): Map<string, number> {
  let map = recentlyArchivedLocally.get(queryClient)
  if (!map) {
    map = new Map()
    recentlyArchivedLocally.set(queryClient, map)
  }
  return map
}

function markLocallyArchived(queryClient: QueryClient, id: string): void {
  const map = getLocalArchiveMap(queryClient)
  const now = Date.now()
  for (const [key, expiresAt] of map) {
    if (expiresAt <= now) map.delete(key)
  }
  map.set(id, now + LOCAL_ARCHIVE_DEDUPE_MS)
}

function consumeLocallyArchived(queryClient: QueryClient, id: string): boolean {
  const map = recentlyArchivedLocally.get(queryClient)
  if (!map) return false
  const expiresAt = map.get(id)
  if (expiresAt === undefined) return false
  map.delete(id)
  return expiresAt > Date.now()
}

function toArchivedListItem(item: InboxItem): ArchivedListItem {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    content: item.content,
    createdAt: item.createdAt,
    archivedAt: new Date(),
    thumbnailUrl: item.thumbnailUrl,
    sourceUrl: item.sourceUrl,
    tags: item.tags,
    isStale: item.isStale,
    processingStatus: item.processingStatus,
    transcription: item.transcription,
    transcriptionStatus: item.transcriptionStatus,
    snoozedUntil: item.snoozedUntil ?? undefined,
    snoozeReason: item.snoozeReason ?? undefined,
    viewedAt: item.viewedAt ?? undefined,
    captureSource: item.captureSource,
    metadata: item.metadata ?? undefined
  }
}

function removeItemFromInfinitePages(
  data: InfiniteData<InboxListResponse>,
  id: string
): { nextData: InfiniteData<InboxListResponse>; removedItem: InboxItemListItem | null } {
  let removedItem: InboxItemListItem | null = null
  const nextPages = data.pages.map((page) => {
    const idx = page.items.findIndex((item) => item.id === id)
    if (idx === -1) return page
    removedItem ??= page.items[idx]
    const items = [...page.items.slice(0, idx), ...page.items.slice(idx + 1)]
    return { ...page, items }
  })

  if (!removedItem) return { nextData: data, removedItem: null }

  const adjustedPages = nextPages.map((page) => ({
    ...page,
    total: Math.max(0, page.total - 1)
  }))

  return {
    nextData: { ...data, pages: adjustedPages },
    removedItem
  }
}

function hasItemInInfinitePages(data: InfiniteData<InboxListResponse>, id: string): boolean {
  return data.pages.some((page) => page.items.some((item) => item.id === id))
}

function prependItemToInfinitePages(
  data: InfiniteData<InboxListResponse>,
  item: ArchivedListItem
): InfiniteData<InboxListResponse> {
  if (data.pages.length === 0) return data
  if (hasItemInInfinitePages(data, item.id)) return data

  const nextPages = data.pages.map((page, index) => {
    const total = page.total + 1
    if (index === 0) {
      return { ...page, items: [item, ...page.items], total }
    }
    return { ...page, total }
  })
  return { ...data, pages: nextPages }
}

function matchesArchivedSearch(item: InboxItemListItem, search?: string): boolean {
  if (!search) return true
  const needle = search.toLowerCase()
  return (
    item.title.toLowerCase().includes(needle) ||
    Boolean(item.content?.toLowerCase().includes(needle))
  )
}

function extractArchivedSearch(queryKey: QueryKey): string | undefined {
  const options = queryKey[2]
  if (options && typeof options === 'object' && 'search' in options) {
    const value = (options as { search?: unknown }).search
    return typeof value === 'string' && value.length > 0 ? value : undefined
  }
  return undefined
}

export function removeItemFromInboxInfiniteQueries(
  queryClient: QueryClient,
  queryKeyPrefix: QueryKey,
  id: string
): InboxItemListItem | null {
  if (typeof queryClient.getQueriesData !== 'function') return null
  let removedItem: InboxItemListItem | null = null
  const entries = queryClient.getQueriesData<InfiniteData<InboxListResponse>>({
    queryKey: queryKeyPrefix
  })
  for (const [queryKey, data] of entries) {
    if (!data) continue
    const result = removeItemFromInfinitePages(data, id)
    if (result.removedItem) {
      removedItem ??= result.removedItem
      queryClient.setQueryData(queryKey, result.nextData)
    }
  }
  return removedItem
}

/**
 * Patches active list and archived list caches in place when a single item is archived.
 * Avoids invalidating multi-page infinite queries (which would refetch every loaded page).
 *
 * Local mutations mark `source: 'local'` so the echoed `inbox-archived-event` is an
 * idempotent no-op. Remote events (or synced permanent deletes of already-archived items,
 * which also emit `inbox-archived-event`) fetch the single item by ID via `inboxService.get(id)`:
 * a `null` response prunes deleted items from archived caches, and a live item is inserted
 * accurately even across multi-item out-of-order remote bursts.
 */
export function patchInboxArchivedInCache(
  queryClient: QueryClient,
  id: string,
  source: 'local' | 'event' = 'event'
): void {
  if (typeof queryClient.getQueriesData !== 'function') return

  const removedItem = removeItemFromInboxInfiniteQueries(queryClient, inboxKeys.lists(), id)
  // Remove (do not plant `null`) so opening the archived item or undoing within 30s still
  // fetches full item details (`attachmentUrl`, `attachmentPath`, `sourceTitle`).
  queryClient.removeQueries?.({ queryKey: inboxKeys.item(id), exact: true })

  if (source === 'local') {
    markLocallyArchived(queryClient, id)
  }

  const archivedEntries = queryClient.getQueriesData<InfiniteData<InboxListResponse>>({
    queryKey: inboxKeys.archivedAll()
  })
  if (archivedEntries.length === 0) return

  if (removedItem) {
    const archivedItem: ArchivedListItem = { ...removedItem, archivedAt: new Date() }
    for (const [queryKey, data] of archivedEntries) {
      if (!data) continue
      const search = extractArchivedSearch(queryKey)
      if (!matchesArchivedSearch(archivedItem, search)) continue
      const nextData = prependItemToInfinitePages(data, archivedItem)
      if (nextData !== data) {
        queryClient.setQueryData(queryKey, nextData)
      }
    }
    return
  }

  // Event echo of a local archive mutation whose item was already patched above.
  if (source === 'event' && consumeLocallyArchived(queryClient, id)) return

  const activeArchivedKeys: QueryKey[] = []
  for (const [queryKey, data] of archivedEntries) {
    if (!data) continue
    const query = queryClient.getQueryCache?.().find({ queryKey })
    if (query?.getObserversCount() === 0) {
      void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
      continue
    }
    activeArchivedKeys.push(queryKey)
  }
  if (activeArchivedKeys.length === 0) return

  // Fetch the single item by ID once for all active archived views so synced deletes (`null`)
  // prune ghost rows and multi-item remote archive bursts never drop entries.
  void inboxService
    .get(id)
    .then((item) => {
      if (!item) {
        for (const queryKey of activeArchivedKeys) {
          queryClient.setQueryData<InfiniteData<InboxListResponse>>(queryKey, (current) =>
            current ? removeItemFromInfinitePages(current, id).nextData : current
          )
        }
        return item
      }
      const archivedItem = toArchivedListItem(item)
      for (const queryKey of activeArchivedKeys) {
        const search = extractArchivedSearch(queryKey)
        if (!matchesArchivedSearch(archivedItem, search)) continue
        queryClient.setQueryData<InfiniteData<InboxListResponse>>(queryKey, (current) =>
          current ? prependItemToInfinitePages(current, archivedItem) : current
        )
      }
      return item
    })
    .catch(() => {
      for (const queryKey of activeArchivedKeys) {
        void queryClient.invalidateQueries({ queryKey })
      }
    })
}

export function patchInboxUnarchivedInCache(queryClient: QueryClient, id: string): void {
  queryClient.removeQueries?.({ queryKey: inboxKeys.item(id), exact: true })
  if (typeof queryClient.getQueriesData === 'function') {
    removeItemFromInboxInfiniteQueries(queryClient, inboxKeys.archivedAll(), id)
  } else {
    void queryClient.invalidateQueries({ queryKey: inboxKeys.archivedAll() })
  }
  void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
  void queryClient.invalidateQueries({ queryKey: inboxKeys.stats() })
}

export function patchInboxDeletedInCache(queryClient: QueryClient, id: string): void {
  queryClient.removeQueries?.({ queryKey: inboxKeys.item(id) })
  if (typeof queryClient.getQueriesData === 'function') {
    removeItemFromInboxInfiniteQueries(queryClient, inboxKeys.archivedAll(), id)
    removeItemFromInboxInfiniteQueries(queryClient, inboxKeys.lists(), id)
  } else {
    void queryClient.invalidateQueries({ queryKey: inboxKeys.archivedAll() })
  }
  void queryClient.invalidateQueries({ queryKey: inboxKeys.stats() })
}

// =============================================================================
// Shared per-QueryClient inbox event hub
// =============================================================================

type InboxEventInterest = 'list' | 'stats' | 'archived' | 'snoozed'
type InboxEventName =
  | 'captured'
  | 'updated'
  | 'archived'
  | 'filed'
  | 'snoozed'
  | 'snoozeDue'
  | 'metadata'
  | 'transcription'

interface InboxEventHub {
  counts: Record<InboxEventInterest, number>
  unsubs: Partial<Record<InboxEventName, () => void>>
}

const hubs = new WeakMap<QueryClient, InboxEventHub>()

function getHub(queryClient: QueryClient): InboxEventHub {
  let hub = hubs.get(queryClient)
  if (!hub) {
    hub = {
      counts: { list: 0, stats: 0, archived: 0, snoozed: 0 },
      unsubs: {}
    }
    hubs.set(queryClient, hub)
  }
  return hub
}

function syncHubSubscriptions(queryClient: QueryClient, hub: InboxEventHub): void {
  const { list, stats, archived, snoozed } = hub.counts
  const needed: Record<InboxEventName, boolean> = {
    captured: list > 0 || stats > 0,
    updated: list > 0,
    archived: list > 0 || stats > 0 || archived > 0,
    filed: list > 0 || stats > 0,
    snoozed: snoozed > 0,
    snoozeDue: list > 0 || snoozed > 0,
    metadata: list > 0,
    transcription: list > 0
  }

  const attach = (name: InboxEventName, register: () => () => void): void => {
    if (needed[name] && !hub.unsubs[name]) {
      hub.unsubs[name] = register()
    } else if (!needed[name] && hub.unsubs[name]) {
      hub.unsubs[name]()
      delete hub.unsubs[name]
    }
  }

  attach('captured', () =>
    onInboxCaptured(() => {
      if (hub.counts.list > 0) void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      if (hub.counts.list > 0 || hub.counts.stats > 0) {
        void queryClient.invalidateQueries({ queryKey: inboxKeys.stats() })
      }
    })
  )

  attach('updated', () =>
    onInboxUpdated(() => {
      void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
    })
  )

  attach('archived', () =>
    onInboxArchived((event) => {
      const eventId = event?.id
      if (eventId && typeof queryClient.getQueriesData === 'function') {
        patchInboxArchivedInCache(queryClient, eventId, 'event')
        if (hub.counts.list > 0 || hub.counts.stats > 0) {
          void queryClient.invalidateQueries({ queryKey: inboxKeys.stats() })
        }
        return
      }
      if (hub.counts.list > 0) void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      if (hub.counts.list > 0 || hub.counts.stats > 0) {
        void queryClient.invalidateQueries({ queryKey: inboxKeys.stats() })
      }
      if (hub.counts.list > 0 || hub.counts.archived > 0) {
        void queryClient.invalidateQueries({ queryKey: inboxKeys.archivedAll() })
      }
    })
  )

  attach('filed', () =>
    onInboxFiled(() => {
      if (hub.counts.list > 0) void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      if (hub.counts.list > 0 || hub.counts.stats > 0) {
        void queryClient.invalidateQueries({ queryKey: inboxKeys.stats() })
      }
    })
  )

  attach('snoozed', () =>
    onInboxSnoozed(() => {
      void queryClient.invalidateQueries({ queryKey: inboxKeys.snoozed() })
    })
  )

  attach('snoozeDue', () =>
    onInboxSnoozeDue(() => {
      if (hub.counts.list > 0) void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      if (hub.counts.list > 0 || hub.counts.snoozed > 0) {
        void queryClient.invalidateQueries({ queryKey: inboxKeys.snoozed() })
      }
    })
  )

  attach('metadata', () =>
    onInboxMetadataComplete(() => {
      void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
    })
  )

  attach('transcription', () =>
    onInboxTranscriptionComplete(() => {
      void queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
    })
  )
}

/**
 * Registers interest in shared inbox event invalidation for a `QueryClient`.
 * Multiple mounted `useInboxList` / `useInboxStats` / `useInboxArchived` / `useInboxSnoozed`
 * observers share one subscription per event type instead of multiplying invalidations.
 */
export function subscribeInboxQueryEvents(
  queryClient: QueryClient,
  interest: InboxEventInterest
): () => void {
  const hub = getHub(queryClient)
  hub.counts[interest] += 1
  syncHubSubscriptions(queryClient, hub)
  let active = true
  return () => {
    if (!active) return
    active = false
    hub.counts[interest] = Math.max(0, hub.counts[interest] - 1)
    syncHubSubscriptions(queryClient, hub)
  }
}
