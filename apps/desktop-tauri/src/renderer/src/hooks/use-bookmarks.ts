import { getI18n } from 'react-i18next'
/**
 * useBookmarks Hook
 * Manages bookmarks data with real IPC calls to the main process.
 *
 * @example
 * ```tsx
 * function BookmarksList() {
 *   const { bookmarks, isLoading, toggleBookmark } = useBookmarks()
 *
 *   if (isLoading) return <div>Loading...</div>
 *
 *   return (
 *     <ul>
 *       {bookmarks.map(bookmark => (
 *         <li key={bookmark.id}>{bookmark.itemTitle}</li>
 *       ))}
 *     </ul>
 *   )
 * }
 * ```
 */

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { trackWorkspaceLoad } from '@/lib/workspace-load-tracker'
import { useVaultScope } from '@/contexts/vault-scope'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import {
  getVaultSwitchState,
  isVaultRevealHeld,
  useVaultSwitchState
} from '@/lib/vault-switch-state'
import type {
  BookmarkWithItem,
  BookmarkListResponse,
  BookmarkToggleResponse
} from '@memry/contracts/bookmarks-api'
import {
  bookmarksService,
  onBookmarkCreated,
  onBookmarkDeleted,
  onBookmarksReordered
} from '@/services/bookmarks-service'
import { onSyncedRecords } from '@/services/sync-service'

const log = createLogger('Hook:Bookmarks')

// ============================================================================
// Hook
// ============================================================================

export interface UseBookmarksOptions {
  /** Filter by item type (e.g., 'note', 'task', 'journal') */
  itemType?: string
  /** Sort field */
  sortBy?: 'position' | 'createdAt'
  /** Sort direction */
  sortOrder?: 'asc' | 'desc'
  /** Page size */
  limit?: number
  /** Auto-load on mount */
  autoLoad?: boolean
}

export interface UseBookmarksReturn {
  // State
  bookmarks: BookmarkWithItem[]
  total: number
  hasMore: boolean
  isLoading: boolean
  error: string | null

  // Actions
  loadBookmarks: (options?: {
    itemType?: string
    sortBy?: 'position' | 'createdAt'
    sortOrder?: 'asc' | 'desc'
    limit?: number
    offset?: number
  }) => Promise<BookmarkListResponse>
  loadMore: () => Promise<void>
  refresh: () => Promise<void>
  toggleBookmark: (itemType: string, itemId: string) => Promise<BookmarkToggleResponse>
  removeBookmark: (id: string) => Promise<boolean>
  isBookmarked: (itemType: string, itemId: string) => Promise<boolean>
  reorderBookmarks: (bookmarkIds: string[]) => Promise<boolean>
  clearError: () => void
}

/**
 * Hook for bookmarks state management.
 * Provides bookmarks list, loading states, and CRUD actions.
 */
export function useBookmarks(options: UseBookmarksOptions = {}): UseBookmarksReturn {
  const {
    itemType: initialItemType,
    sortBy: initialSortBy = 'position',
    sortOrder: initialSortOrder = 'asc',
    limit: initialLimit = 100,
    autoLoad = true
  } = options

  const vaultPath = useVaultScope()
  const { pending, arrival } = useVaultSwitchState()
  // On reveal the outgoing subscriber can cache its old path after App's update.
  // A later folder pick changes the open path without replacing that arrival.
  const openPath = isVaultRevealHeld() ? null : getCachedVaultStatus()?.path
  const target = pending?.path ?? openPath ?? arrival?.path
  const active =
    vaultPath === null ||
    target === undefined ||
    target === vaultPath ||
    (!pending && arrival?.path === vaultPath)
  const reader = useRef<{
    path: string | null
    read: symbol | null
    published: symbol | null
  } | null>(null)

  useLayoutEffect(() => {
    if (!active) return undefined
    reader.current = { path: vaultPath, read: null, published: null }
    return () => {
      reader.current = null
    }
  }, [active, vaultPath])

  const [bookmarks, setBookmarks] = useState<BookmarkWithItem[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  // True until the first list arrives. Later loads (a refresh on a bookmark
  // event, or the reload when a kept vault workspace is shown again) swap the
  // rows in place: dropping to a loading row for each made the list flicker.
  const [isLoading, setIsLoading] = useState(autoLoad)
  const hasLoadedRef = useRef(false)
  const [error, setError] = useState<string | null>(null)

  // Track current filter options for loadMore
  const currentOptionsRef = useRef({
    itemType: initialItemType,
    sortBy: initialSortBy,
    sortOrder: initialSortOrder,
    limit: initialLimit,
    offset: 0
  })

  // A pull can overtake the first read or a page. Only the latest read of this
  // mounted list may publish rows, an error or the end of loading.
  const readPage = useCallback(
    async (
      opts: typeof currentOptionsRef.current,
      mode: 'replace' | 'append'
    ): Promise<BookmarkListResponse> => {
      const owner = reader.current
      if (!owner || owner.path !== vaultPath) return { bookmarks: [], total: 0, hasMore: false }
      const append = mode === 'append'
      if (!append) currentOptionsRef.current = opts
      const read = Symbol()
      owner.read = read
      const current = () => reader.current?.read === read
      if (append || !hasLoadedRef.current) setIsLoading(true)
      setError(null)

      try {
        const request = bookmarksService.list(opts)
        const result = await (append ? request : trackWorkspaceLoad(request))
        if (!current()) return { bookmarks: [], total: 0, hasMore: false }
        owner.published = read
        hasLoadedRef.current = true
        setBookmarks((prev) => (append ? [...prev, ...result.bookmarks] : result.bookmarks))
        setTotal(result.total)
        setHasMore(result.hasMore)
        return result
      } catch (err) {
        if (current()) {
          const t = getI18n().getFixedT(null, 'notes')
          const fallback = append
            ? t('phaseI.errors.failedToLoadMoreBookmarks')
            : t('phaseF.componentsSidebarSidebarBookmarkList.failedToLoadBookmarks')
          setError(extractErrorMessage(err, fallback))
        }
        return { bookmarks: [], total: 0, hasMore: false }
      } finally {
        if (current()) {
          owner.read = null
          setIsLoading(false)
        }
      }
    },
    [vaultPath]
  )

  const loadBookmarks = useCallback<UseBookmarksReturn['loadBookmarks']>(
    (loadOptions) => {
      const opts = {
        itemType: loadOptions?.itemType ?? initialItemType,
        sortBy: loadOptions?.sortBy ?? initialSortBy,
        sortOrder: loadOptions?.sortOrder ?? initialSortOrder,
        limit: loadOptions?.limit ?? initialLimit,
        offset: loadOptions?.offset ?? 0
      }
      return readPage(opts, 'replace')
    },
    [initialItemType, initialSortBy, initialSortOrder, initialLimit, readPage]
  )

  const loadMore = useCallback(async (): Promise<void> => {
    if (!hasMore || isLoading || reader.current?.read) return
    await readPage({ ...currentOptionsRef.current, offset: bookmarks.length }, 'append')
  }, [hasMore, isLoading, bookmarks.length, readPage])

  /**
   * Refresh the current bookmarks list.
   */
  const refresh = useCallback(async (): Promise<void> => {
    await loadBookmarks(currentOptionsRef.current)
  }, [loadBookmarks])

  /**
   * Toggle bookmark status for an item.
   */
  const toggleBookmark = useCallback(
    async (itemType: string, itemId: string): Promise<BookmarkToggleResponse> => {
      const owner = reader.current
      if (!owner) return { success: false, isBookmarked: false, bookmark: null }
      setError(null)

      try {
        const result = await bookmarksService.toggle({ itemType, itemId })
        if (reader.current !== owner) return result

        if (!result.success) {
          setError(
            extractErrorMessage(
              result.error,
              getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToToggleBookmark')
            )
          )
          return result
        }

        // Optimistic update: add or remove from list
        if (result.isBookmarked && result.bookmark) {
          // Bookmark was created - will be added via event listener
        } else {
          // Bookmark was removed - remove from local state immediately
          setBookmarks((prev) => prev.filter((b) => b.itemId !== itemId || b.itemType !== itemType))
          setTotal((prev) => Math.max(0, prev - 1))
        }

        return result
      } catch (err) {
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToToggleBookmark')
        )
        if (reader.current === owner) setError(message)
        return { success: false, isBookmarked: false, bookmark: null, error: message }
      }
    },
    []
  )

  /**
   * Remove a bookmark by ID.
   */
  const removeBookmark = useCallback(
    async (id: string): Promise<boolean> => {
      const owner = reader.current
      if (!owner) return false
      const snapshot = owner.published
      setError(null)

      try {
        const result = await bookmarksService.delete(id)
        if (reader.current !== owner) return result.success

        if (!result.success) {
          setError(
            extractErrorMessage(
              result.error,
              getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToRemoveBookmark')
            )
          )
          return false
        }

        // Re-creating the same bookmark reuses its ID. The receipt cannot tell
        // whether a newer list contains the original row or its replacement.
        if (owner.published !== snapshot) {
          await refresh()
          return true
        }
        setBookmarks((prev) => prev.filter((b) => b.id !== id))
        setTotal((prev) => Math.max(0, prev - 1))

        return true
      } catch (err) {
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToRemoveBookmark')
        )
        if (reader.current === owner) setError(message)
        return false
      }
    },
    [refresh]
  )

  /**
   * Check if an item is bookmarked.
   */
  const isBookmarkedCheck = useCallback(
    async (itemType: string, itemId: string): Promise<boolean> => {
      try {
        return await bookmarksService.isBookmarked({ itemType, itemId })
      } catch {
        return false
      }
    },
    []
  )

  /**
   * Reorder bookmarks.
   */
  const reorderBookmarks = useCallback(async (bookmarkIds: string[]): Promise<boolean> => {
    const owner = reader.current
    if (!owner) return false
    const snapshot = owner.published
    setError(null)

    try {
      const result = await bookmarksService.reorder(bookmarkIds)
      if (reader.current !== owner) return result.success

      if (!result.success) throw new Error(result.error)

      // The submitted IDs describe the old list, not a pull published since then.
      if (owner.published !== snapshot) return true
      setBookmarks((prev) => {
        const bookmarkMap = new Map(prev.map((b) => [b.id, b]))
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- filter(Boolean) drops the undefined misses, which the type cannot express
        return bookmarkIds.map((id) => bookmarkMap.get(id)).filter(Boolean) as BookmarkWithItem[]
      })

      return true
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToReorderBookmarks')
      )
      if (reader.current !== owner) return false
      if (owner.published !== snapshot) toast.error(message)
      else setError(message)
      return false
    }
  }, [])

  /**
   * Clear error state.
   */
  const clearError = useCallback(() => {
    setError(null)
  }, [])

  useEffect(() => {
    if (!active) return undefined
    // oxlint-disable-next-line react/set-state-in-effect -- start the initial IPC read without waiting for native registration
    if (autoLoad) void loadBookmarks()

    const reload = () => void refresh()
    const unsubCreated = onBookmarkCreated(reload)
    const unsubReordered = onBookmarksReordered(reload)
    const unsubDeleted = onBookmarkDeleted((event) => {
      setBookmarks((prev) => prev.filter((b) => b.id !== event.id))
      setTotal((prev) => Math.max(0, prev - 1))
      // A pending read can still contain the deleted row and other new rows.
      if (reader.current?.read) reload()
    })

    // A page committed before the shared native listener went live was not
    // delivered. Read again on readiness without waiting for another pull.
    const unsubSynced = onSyncedRecords(['bookmark'], reload, autoLoad ? reload : undefined)
    return () => {
      unsubCreated()
      unsubSynced()
      unsubDeleted()
      unsubReordered()
    }
  }, [active, autoLoad, loadBookmarks, refresh])

  return {
    // State
    bookmarks,
    total,
    hasMore,
    isLoading,
    error,

    // Actions
    loadBookmarks,
    loadMore,
    refresh,
    toggleBookmark,
    removeBookmark,
    isBookmarked: isBookmarkedCheck,
    reorderBookmarks,
    clearError
  }
}

interface BookmarkWrites {
  latest: symbol
  pending: number
  overlapped: boolean
}

/**
 * Hook for checking if a specific item is bookmarked.
 * Useful for bookmark toggle buttons on individual items.
 */
export function useIsBookmarked(itemType: string, itemId: string) {
  const vaultPath = useVaultScope()
  const key = JSON.stringify([vaultPath, itemType, itemId])
  const active = useRef<{ key: string; revision: number } | null>(null)
  const workspace = useRef<{ path: string | null; writes: Map<string, BookmarkWrites> } | null>(
    null
  )
  const [status, setStatus] = useState({ key, isBookmarked: false, isLoading: true })
  const isBookmarked = status.key === key && status.isBookmarked
  const isLoading = status.key !== key || status.isLoading

  useLayoutEffect(() => {
    active.current = { key, revision: 0 }
    return () => {
      active.current = null
    }
  }, [key])

  useLayoutEffect(() => {
    workspace.current = { path: vaultPath, writes: new Map() }
    return () => {
      workspace.current = null
    }
  }, [vaultPath])

  const accept = useCallback((targetKey: string, bookmarked: boolean) => {
    const scope = active.current
    if (scope?.key !== targetKey) return
    // A write receipt or matching event is newer than reads already in flight.
    scope.revision++
    setStatus({ key: targetKey, isBookmarked: bookmarked, isLoading: false })
  }, [])

  const readBookmark = useCallback(
    async (targetKey: string, targetId: string, stillInVault?: () => boolean) => {
      const scope = active.current
      if (scope?.key !== targetKey || stillInVault?.() === false) return
      const revision = ++scope.revision
      setStatus((prev) => ({
        key: targetKey,
        isBookmarked: prev.key === targetKey && prev.isBookmarked,
        isLoading: true
      }))
      let found: boolean | undefined
      try {
        found =
          itemType && targetId
            ? await bookmarksService.isBookmarked({ itemType, itemId: targetId })
            : false
      } catch (err) {
        log.warn('Failed to read bookmark status', { itemType, itemId: targetId, err })
      }
      if (active.current !== scope || scope.revision !== revision || stillInVault?.() === false)
        return
      if (found === undefined) setStatus((prev) => ({ ...prev, isLoading: false }))
      else accept(targetKey, found)
    },
    [accept, itemType]
  )
  const checkBookmark = useCallback(() => readBookmark(key, itemId), [readBookmark, key, itemId])

  const toggle = useCallback(
    async (prepareItemId?: () => Promise<string>): Promise<boolean> => {
      const owner = workspace.current
      if (!owner || owner.path !== vaultPath) return isBookmarked
      const { writes } = owner
      const stillInVault = (): boolean => {
        if (workspace.current !== owner) return false
        const { pending, arrival } = getVaultSwitchState()
        const openPath = pending?.path ?? arrival?.path ?? getCachedVaultStatus()?.path
        return vaultPath === null || openPath == null || openPath === vaultPath
      }
      let targetId = itemId
      let targetKey = ''
      let flight: BookmarkWrites | undefined
      const write = Symbol()
      try {
        if (!stillInVault()) return isBookmarked
        if (prepareItemId) targetId = await prepareItemId()
        if (!stillInVault()) return isBookmarked
        targetKey = JSON.stringify([vaultPath, itemType, targetId])
        flight = writes.get(targetKey)
        if (flight) {
          flight.latest = write
          flight.pending++
          flight.overlapped = true
        } else {
          flight = { latest: write, pending: 1, overlapped: false }
          writes.set(targetKey, flight)
        }
        const result = await bookmarksService.toggle({ itemType, itemId: targetId })
        if (!result.success) throw new Error(result.error)
        // A day can be visited again before its write answers. Match the target,
        // not the visit that issued the write, and ignore superseded receipts.
        if (stillInVault() && flight.latest === write) accept(targetKey, result.isBookmarked)
        return result.isBookmarked
      } catch (err) {
        log.error('Failed to toggle bookmark', { itemType, itemId: targetId, err })
        if (stillInVault()) {
          toast.error(
            extractErrorMessage(
              err,
              getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToToggleBookmark')
            )
          )
        }
        return isBookmarked
      } finally {
        if (flight && --flight.pending === 0) {
          writes.delete(targetKey)
          // Reply order does not establish persisted order, and the latest write may fail.
          if (flight.overlapped) void readBookmark(targetKey, targetId, stillInVault)
        }
      }
    },
    // oxlint-disable-next-line react/memo-dependencies -- readBookmark is called in the finally block
    [accept, itemType, itemId, isBookmarked, readBookmark, vaultPath]
  )

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- effect syncs with an external system (IPC fetch/subscription); state set is the result of that sync
    void checkBookmark()

    // Subscribe to bookmark events.
    //
    // The local IPC path sends the resolved row / item pair, so the event alone
    // says whether it concerns this item. Sync sends only `{ id }` for inbound
    // changes — nothing to compare against — so fall back to asking the main
    // process, otherwise the star icon silently keeps the pre-sync state.
    const unsubCreated = onBookmarkCreated((event) => {
      if (!event?.bookmark) {
        void checkBookmark()
        return
      }
      if (event.bookmark.itemType === itemType && event.bookmark.itemId === itemId) {
        accept(key, true)
      }
    })

    const unsubDeleted = onBookmarkDeleted((event) => {
      if (!event?.itemType && !event?.itemId) {
        void checkBookmark()
        return
      }
      if (event.itemType === itemType && event.itemId === itemId) {
        accept(key, false)
      }
    })

    return () => {
      unsubCreated()
      unsubDeleted()
    }
  }, [accept, checkBookmark, itemType, itemId, key])

  return {
    isBookmarked,
    isLoading,
    toggle,
    refresh: checkBookmark
  }
}

// Re-export types for convenience
export type { BookmarkWithItem, BookmarkListResponse }
