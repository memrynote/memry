/**
 * Notes Query Hooks
 * TanStack Query based hooks for notes with caching and stale-while-revalidate.
 *
 * @module hooks/use-notes-query
 */

import { useEffect, useCallback, useMemo, useRef } from 'react'
import { getI18n } from 'react-i18next'
import { toast } from 'sonner'
import {
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey
} from '@tanstack/react-query'
import type {
  FolderInfo,
  Note,
  NoteLinksResponse,
  NoteListFields,
  NoteListItem,
  NoteListResponse
} from '@/services/notes-service'

// Types are re-exported at the end of this file
import {
  notesService,
  onNoteCreated,
  onNoteUpdated,
  onNoteDeleted,
  onNoteLinksChanged,
  onNoteRenamed,
  onNoteMoved,
  onNoteEventsDropped
} from '@/services/notes-service'
import {
  onJournalEntryCreated,
  onJournalEntryUpdated,
  onJournalEntryDeleted
} from '@/services/journal-service'
import { onVaultIndexProgress } from '@/services/vault-service'
import { subscribeToEvents } from '@/services/tauri-event'
import { unwrapIpcResult } from '@/lib/ipc-error'
import { onCanvasCreated, onCanvasDeleted, onCanvasUpdated } from '@/services/canvas-service'
import { tagsService } from '@/services/tags-service'
import { useTabActionsOptional } from '@/contexts/tabs'
import { createLogger } from '@/lib/logger'
import type { NoteEventSource } from '../../../generated/bindings'
import {
  FOLDER_CONFIGS_KEY,
  folderConfigQueryKey,
  patchNoteCreatedInLists,
  patchNoteDeletedInLists,
  patchNoteInCache,
  patchNoteMovedInLists,
  patchNoteRenamedInLists,
  patchNoteUpdatedInLists
} from './note-cache-patch'

/**
 * Minimum spacing between notes-list refetches driven by background index-build
 * progress. The build emits every 10 files; refetching the whole list that
 * often on a large vault would drown the renderer.
 */
const INDEX_PROGRESS_INVALIDATE_MS = 2000

/**
 * The burst window: the shortest rest after a refetch, and the longest an urgent request waits
 * after the last refetch settled. A folder rename or a sync pull sends one event per note.
 */
const REFETCH_BURST_MS = 250

/**
 * How long a query rests after a refetch, as a multiple of what that refetch took. A first sync
 * writes back thousands of bodies a few hundred ms apart, and a refetch per write-back reran the
 * whole list each time (Electron #5398). Resting by cost keeps refetches to about a tenth of the
 * time however fast the events come.
 */
const REFETCH_REST_FACTOR = 10

/** The longest rest: the cost includes IPC queueing, and a slow call must not hold edits back. */
const REFETCH_REST_MAX_MS = 2500

/**
 * A refetch that has not settled by then is given up on: the next refetch cancels it, so one
 * hung call cannot hold the query stale for good.
 */
const REFETCH_WATCHDOG_MS = 15_000

const log = createLogger('NotesQuery')

interface QueryRefresher {
  holders: number
  /** `urgent`: a user's or the app's own change, which rests at most the burst window. */
  request: (urgent: boolean) => void
  dispose: () => void
}

/**
 * Subscribes `request` to the events that change one query's answer and returns the unsubscribe.
 * It requests once more when its listeners go live (`subscribeToEvents`): a change between the
 * query's first read and then sent its event to nobody (#3967, #4270).
 */
export type RefreshTriggers = (request: (urgent: boolean) => void) => () => void

const queryRefreshers = new WeakMap<QueryClient, Map<string, QueryRefresher>>()

/**
 * The one event subscription per query client and query key that refetches that query, shared by
 * every mounted hook: N mounted lists each re-read every list on every note event, and the
 * folders were read once per note a first sync created. A request while idle refetches at once,
 * so a single edit shows immediately. A request while a refetch runs or rests is folded into one
 * refetch after the rest, which starts after the last event and so lands what an unbatched run
 * would. Only sync write-backs earn the long rest: an urgent request refetches at most the burst
 * window after the last refetch settled. Port of Electron's `createQueryRefresher`
 * (`apps/desktop/src/renderer/src/hooks/use-notes-query.ts:108-184`); each refetch is a
 * `rereadQueries`, so it never folds into a first read that began before the change.
 */
function createQueryRefresher(
  queryClient: QueryClient,
  queryKey: QueryKey,
  triggers: RefreshTriggers
): QueryRefresher {
  // The refetch in flight, 0 when none: one the watchdog gave up on settles under a stale id.
  let inFlight = 0
  let refetches = 0
  let watchdog: ReturnType<typeof setTimeout> | null = null
  let resting: ReturnType<typeof setTimeout> | null = null
  let settledAt = 0
  let pending = false
  let urgentPending = false
  let disposed = false

  const rest = (ms: number): void => {
    resting = setTimeout(() => {
      resting = null
      if (pending) refetch()
    }, ms)
  }
  const refetch = (): void => {
    pending = false
    urgentPending = false
    const id = ++refetches
    inFlight = id
    const startedAt = Date.now()
    watchdog = setTimeout(() => {
      watchdog = null
      if (inFlight !== id) return
      log.warn('refetch did not settle; refetching anew', {
        queryKey,
        afterMs: REFETCH_WATCHDOG_MS
      })
      inFlight = 0
      if (pending) refetch()
    }, REFETCH_WATCHDOG_MS)
    void reread(queryClient, queryKey).finally(() => {
      if (inFlight !== id || disposed) return
      inFlight = 0
      if (watchdog) clearTimeout(watchdog)
      watchdog = null
      settledAt = Date.now()
      const earned = (settledAt - startedAt) * REFETCH_REST_FACTOR
      rest(
        urgentPending
          ? REFETCH_BURST_MS
          : Math.min(REFETCH_REST_MAX_MS, Math.max(REFETCH_BURST_MS, earned))
      )
    })
  }
  const request = (urgent: boolean): void => {
    if (disposed) return
    if (!inFlight && !resting) {
      refetch()
      return
    }
    pending = true
    if (!urgent) return
    urgentPending = true
    if (resting) {
      clearTimeout(resting)
      rest(Math.max(0, settledAt + REFETCH_BURST_MS - Date.now()))
    }
  }
  const unsubscribe = triggers(request)
  return {
    holders: 0,
    request,
    dispose: () => {
      disposed = true
      if (resting) clearTimeout(resting)
      if (watchdog) clearTimeout(watchdog)
      unsubscribe()
    }
  }
}

/**
 * Holds the query client's refresher for `queryKey`, made on the first hold with `triggers`;
 * `release` drops the hold and the last one disposes it.
 */
export function holdQueryRefresher(
  queryClient: QueryClient,
  queryKey: QueryKey,
  triggers: RefreshTriggers
): { request: (urgent: boolean) => void; release: () => void } {
  const key = JSON.stringify(queryKey)
  let byKey = queryRefreshers.get(queryClient)
  if (!byKey) {
    byKey = new Map()
    queryRefreshers.set(queryClient, byKey)
  }
  const refreshers = byKey
  let held = refreshers.get(key)
  if (!held) {
    held = createQueryRefresher(queryClient, queryKey, triggers)
    refreshers.set(key, held)
  }
  const refresher = held
  refresher.holders++
  return {
    request: refresher.request,
    release: () => {
      if (--refresher.holders > 0) return
      refresher.dispose()
      refreshers.delete(key)
    }
  }
}

/** Only a sync write-back waits long. Renames, moves and dropped events carry no source. */
export const bySource =
  (request: (urgent: boolean) => void) =>
  (event: { source: NoteEventSource }): void =>
    request(event.source !== 'sync')

/**
 * Maximum inline cache patches inside a continuous burst (`REFETCH_BURST_MS` gap) before
 * switching to the burst-coalesced `request()` refresher. Single-note and small multi-select
 * actions (<= 4 events) patch in place with 0 `notes_list` IPCs, while bulk bursts (folder
 * renames moving hundreds of notes, sync pulls, or bulk imports) avoid O(burst * N) array
 * copies and coalesce into one authoritative list read.
 */
const INLINE_PATCH_BURST_LIMIT = 4

function createNoteListTriggers(queryClient: QueryClient): RefreshTriggers {
  return (request) => {
    let burstCount = 0
    let lastEventAt = 0

    const tryInlinePatch = (patch: () => boolean, urgent: boolean): void => {
      const now = Date.now()
      if (now - lastEventAt > REFETCH_BURST_MS) {
        burstCount = 0
      }
      lastEventAt = now
      burstCount += 1
      if (burstCount > INLINE_PATCH_BURST_LIMIT || !patch()) {
        request(urgent)
      }
    }

    return subscribeToEvents(
      [
        (live) =>
          onNoteCreated((event) => {
            tryInlinePatch(
              () => patchNoteCreatedInLists(queryClient, event),
              event.source !== 'sync'
            )
          }, live),
        (live) =>
          onNoteDeleted((event) => {
            tryInlinePatch(
              () => patchNoteDeletedInLists(queryClient, event),
              event.source !== 'sync'
            )
          }, live),
        (live) =>
          onNoteUpdated((event) => {
            tryInlinePatch(
              () => patchNoteUpdatedInLists(queryClient, event),
              event.source !== 'sync'
            )
          }, live),
        (live) =>
          onNoteRenamed((event) => {
            tryInlinePatch(() => patchNoteRenamedInLists(queryClient, event), true)
          }, live),
        (live) =>
          onNoteMoved((event) => {
            tryInlinePatch(() => patchNoteMovedInLists(queryClient, event), true)
          }, live)
      ],
      () => request(true)
    )
  }
}

// =============================================================================
// Query Keys
// =============================================================================

export const notesKeys = {
  all: ['notes'] as const,

  // List queries
  lists: () => [...notesKeys.all, 'list'] as const,
  list: (options?: NoteListInput) => [...notesKeys.lists(), options] as const,

  // Individual note queries
  notes: () => [...notesKeys.all, 'note'] as const,
  note: (id: string) => [...notesKeys.notes(), id] as const,

  // Related data
  links: (id: string) => [...notesKeys.all, 'links', id] as const,
  tags: () => [...notesKeys.all, 'tags'] as const,
  tagCategories: () => [...notesKeys.all, 'tag-categories'] as const,
  folders: () => [...notesKeys.all, 'folders'] as const,
  folderConfigs: () => FOLDER_CONFIGS_KEY,
  folderConfig: (path: string) => folderConfigQueryKey(path)
}

// =============================================================================
// Types
// =============================================================================

export interface NoteListInput {
  folder?: string
  tags?: string[]
  sortBy?: 'modified' | 'created' | 'title'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  /**
   * Omit for the full row. `'tree'` asks main to skip the fields the sidebar
   * never renders (`snippet`, `mimeType`, `fileSize`) — it is part of the
   * query key, so the two shapes are cached separately and a `'tree'` fetch
   * can never overwrite a full-shape consumer's cache entry.
   */
  fields?: NoteListFields
  /** Also list journal entries; part of the query key like `fields`. */
  includeJournals?: boolean
}

export interface UseNoteOptions {
  /** Whether to enable the query (default: true) */
  enabled?: boolean
  /**
   * Read the note again on every mount and note switch, even from a fresh cache: an open
   * editor needs the file as it is now, not as it was when the cache was filled.
   */
  readOnMount?: boolean
}

export interface UseNoteResult {
  /** The note data */
  note: Note | null
  /** Whether initial load is in progress */
  isLoading: boolean
  /** Whether any fetch is in progress */
  isFetching: boolean
  /** Error if query failed */
  error: Error | null
  /** A read of this note finished since the hook mounted or switched to it. */
  isFetchedAfterMount: boolean
  /** Refetch the note */
  refetch: () => void
}

export interface UseNotesListOptions extends NoteListInput {
  /** Whether to enable the query (default: true) */
  enabled?: boolean
}

export interface UseNotesListResult {
  /** List of notes */
  notes: NoteListItem[]
  /** Total count */
  total: number
  /** Whether there are more notes */
  hasMore: boolean
  /** Whether initial load is in progress */
  isLoading: boolean
  /** Whether any fetch is in progress */
  isFetching: boolean
  /** Error if query failed */
  error: Error | null
  /** Refetch the list */
  refetch: () => void
}

// =============================================================================
// Stale Time Configuration
// =============================================================================

/** 30 seconds - matches journal pattern */
const NOTE_STALE_TIME = 30_000

/** 60 seconds - metadata changes less frequently */
export const METADATA_STALE_TIME = 60_000

/** 5 minutes - keep in cache for quick access */
const NOTE_GC_TIME = 5 * 60 * 1000

/**
 * 1 minute for list pages. Loading more notes changes the key, so each smaller
 * page left behind stays cached until this runs out; there is no reason to keep
 * those for the full five.
 */
const NOTES_LIST_GC_TIME = 60 * 1000

/** Stable empty arrays/objects to avoid recreating on every render */
const EMPTY_FOLDERS: FolderInfo[] = []
const EMPTY_TAGS: Array<{
  tag: string
  color: string
  count: number
  icon: string | null
  categoryId: string | null
  sortOrder: number
}> = []
const EMPTY_NOTES_LIST: NoteListResponse = { notes: [], total: 0, hasMore: false }
const EMPTY_LINKS: NoteLinksResponse = { outgoing: [], incoming: [] }

// =============================================================================
// useNote Hook - Single Note with Caching
// =============================================================================

/**
 * Fetch a single note with TanStack Query caching.
 * Shows cached data immediately, refreshes in background if stale.
 */
export function useNote(id: string | null, options: UseNoteOptions = {}): UseNoteResult {
  const { enabled = true, readOnMount = false } = options
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: notesKeys.note(id!),
    queryFn: () => notesService.get(id!),
    enabled: enabled && !!id,
    // `refetchOnMount: 'always'` would miss a note switch, which reads only a stale cache.
    staleTime: readOnMount ? 0 : NOTE_STALE_TIME,
    gcTime: NOTE_GC_TIME
  })
  const enabledRef = useRef(enabled)
  useEffect(() => {
    enabledRef.current = enabled
  })

  useEffect(() => {
    if (!id) return undefined
    const key = notesKeys.note(id)
    // What this mount read before its listeners went live: a read it started, or one under way.
    // An observer disabled at mount reads once its caller says so (a portal waits for its own
    // listeners), never before these.
    const readsAtMount = enabledRef.current
    const atMount = queryClient.getQueryState(key)
    const fetchingAtMount = atMount?.fetchStatus === 'fetching'
    const updatesAtMount = atMount?.dataUpdateCount ?? 0
    const invalidate = (): void => void queryClient.invalidateQueries({ queryKey: key })
    return subscribeToEvents(
      [
        // A note read as absent may arrive later: a peer's note opened by its title while sync
        // still writes its file (#3517). Its arrival sends `notes:created` only. A read already
        // out folds a plain invalidation in, and may answer from before the arrival.
        (live) =>
          onNoteCreated((event) => {
            if (event.note.id === id) rereadQueries(queryClient, key)
          }, live),
        (live) =>
          onNoteUpdated((event) => {
            if (event.id !== id) return
            if (!patchNoteInCache(queryClient, id, event)) invalidate()
          }, live),
        (live) =>
          onNoteRenamed((event) => {
            if (event.id === id) invalidate()
          }, live),
        // A folder rename or move sends no rename event for the notes inside it, only this one.
        (live) =>
          onNoteMoved((event) => {
            if (event.id !== id) return
            queryClient.setQueryData<Note | null>(key, (cached) =>
              cached ? { ...cached, path: event.newPath } : cached
            )
            // A read in flight began before the move and would answer the old path: read again.
            if (queryClient.isFetching({ queryKey: key }) > 0) rereadQueries(queryClient, key)
          }, live),
        (live) =>
          onNoteDeleted((event) => {
            if (event.id === id) queryClient.removeQueries({ queryKey: key })
          }, live),
        // A dropped event may have been this note's.
        (live) => onNoteEventsDropped(invalidate, live)
      ],
      // A read this mount made may have missed a change between it and these listeners going
      // live, whose event went to nobody (#4270). A fresh cached answer was read under another
      // mount's listeners. The note page reads again itself (`useNoteBody`, `startup-gap`): a
      // second read here would race it and count another `note_opened`.
      () => {
        // Absent at a read that answered before these listeners went live: its `notes:created`
        // may have gone to nobody.
        if (queryClient.getQueryState(key)?.data === null) return invalidate()
        if (readOnMount || !readsAtMount) return
        const state = queryClient.getQueryState(key)
        const fetching = state?.fetchStatus === 'fetching'
        if (fetchingAtMount || fetching || (state?.dataUpdateCount ?? 0) > updatesAtMount) {
          rereadQueries(queryClient, key)
        }
      }
    )
  }, [id, queryClient, readOnMount])

  return {
    note: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    isFetchedAfterMount: query.isFetchedAfterMount,
    refetch: (...args) => void query.refetch(...args)
  }
}

// =============================================================================
// useNotesList Hook - Notes List with Caching
// =============================================================================

/**
 * Reads the queries under `queryKey` again after what they show changed. TanStack folds a refetch
 * into a read already out while the query has no data yet (`cancelRefetch` applies only once it
 * has), and that read may have taken its answer before the change: its answer then clears the
 * invalidation and stays fresh for the stale time, so a note made during the sidebar's first
 * read stayed out of the tree (#3967). Cancelling that read silently, as TanStack does for a
 * refetch over data, makes the refetch a new read; only active queries, which the invalidation
 * refetches at once. A query that already has data needs no help: TanStack restarts its read on
 * the refetch anyway.
 */
export function rereadQueries(queryClient: QueryClient, queryKey: QueryKey): void {
  void reread(queryClient, queryKey)
}

/** `rereadQueries`, settling when the refetches it started have. */
function reread(queryClient: QueryClient, queryKey: QueryKey): Promise<void> {
  void queryClient.cancelQueries(
    { queryKey, type: 'active', fetchStatus: 'fetching' },
    { silent: true, revert: false }
  )
  return queryClient.invalidateQueries({ queryKey })
}

/**
 * Fetch notes list with TanStack Query caching.
 * Shows cached data immediately, refreshes in background if stale.
 */
export function useNotesList(options: UseNotesListOptions = {}): UseNotesListResult {
  const { enabled = true, ...listOptions } = options
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: notesKeys.list(listOptions),
    queryFn: () => notesService.list(listOptions),
    enabled,
    staleTime: NOTE_STALE_TIME,
    gcTime: NOTES_LIST_GC_TIME,
    // Each row carries fresh `Date` instances so TanStack's `replaceEqualDeep` can never reuse
    // IPC rows, and on inline patches that shift index 0 it otherwise deep-walks all 15k rows.
    structuralSharing: false
  })

  // One shared refresher re-reads every mounted list on note events (`noteListTriggers`).
  useEffect(() => {
    const { request, release } = holdQueryRefresher(
      queryClient,
      notesKeys.lists(),
      createNoteListTriggers(queryClient)
    )

    // The background index build (vault open on a not-yet-indexed vault) writes
    // notes straight into the cache without per-note events, so the list would
    // sit stale until something else touched it. Refresh on its progress beats,
    // throttled — and always on the final 100% so the finished tree lands.
    let lastIndexInvalidateAt = 0
    const unsubIndexProgress = onVaultIndexProgress((progress) => {
      const now = Date.now()
      if (progress < 100 && now - lastIndexInvalidateAt < INDEX_PROGRESS_INVALIDATE_MS) return
      lastIndexInvalidateAt = now
      void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
    })

    // Dropped events may have been any note's: the lists and the tags may be stale.
    const unsubDropped = onNoteEventsDropped(() => {
      request(true)
      void queryClient.invalidateQueries({ queryKey: notesKeys.tags() })
    })

    return () => {
      release()
      unsubIndexProgress()
      unsubDropped()
    }
  }, [queryClient])

  // Journal entries are listed only on request (the sidebar, when the journal
  // folder is shown), and the Journal page's writes emit journal events, not
  // note events. They go through the same refresher; they carry no source, so
  // they count as urgent and rest at most the burst window.
  const includeJournals = listOptions.includeJournals === true
  useEffect(() => {
    if (!includeJournals) return undefined
    const { request, release } = holdQueryRefresher(
      queryClient,
      notesKeys.lists(),
      createNoteListTriggers(queryClient)
    )
    const refresh = (): void => request(true)
    const unsubJournal = subscribeToEvents(
      [
        (live) => onJournalEntryCreated(refresh, live),
        (live) => onJournalEntryUpdated(refresh, live),
        (live) => onJournalEntryDeleted(refresh, live)
      ],
      refresh
    )
    return () => {
      unsubJournal()
      release()
    }
  }, [includeJournals, queryClient])

  // Memoize data to avoid recreating object reference
  const data = useMemo(() => query.data ?? EMPTY_NOTES_LIST, [query.data])

  return {
    notes: data.notes,
    total: data.total,
    hasMore: data.hasMore,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: (...args) => void query.refetch(...args)
  }
}

// =============================================================================
// useNoteTags Hook - Tags with Caching
// =============================================================================

/**
 * Fetch all tags with TanStack Query caching. `useNoteMetadataEvents` (mounted once in App)
 * owns the events that refresh it.
 */
export function useNoteTagsQuery(options: { enabled?: boolean } = {}) {
  const { enabled = true } = options

  const query = useQuery({
    queryKey: notesKeys.tags(),
    queryFn: async () => {
      const { tags } = await tagsService.getAllWithCounts()
      return tags.map((t) => ({
        tag: t.name,
        color: t.color ?? '',
        count: t.count,
        icon: t.icon ?? null,
        categoryId: t.categoryId ?? null,
        sortOrder: t.sortOrder ?? 0
      }))
    },
    enabled,
    staleTime: METADATA_STALE_TIME,
    gcTime: NOTE_GC_TIME
  })

  // Memoize tags to avoid recreating array reference
  const tags = useMemo(() => query.data ?? EMPTY_TAGS, [query.data])

  return {
    tags,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch
  }
}

// =============================================================================
// useNoteFolders Hook - Folders with Caching
// =============================================================================

// Serialize per-folder read-modify-write config updates so rapid two-step
// icon -> color changes never overwrite each other with a stale getFolderConfig read.
const folderAppearanceQueues = new Map<string, Promise<unknown>>()

function enqueueFolderAppearance<T>(folderPath: string, task: () => Promise<T>): Promise<T> {
  const prev = folderAppearanceQueues.get(folderPath) ?? Promise.resolve()
  const next = prev.then(task)
  const tracked = next
    .then(
      () => undefined,
      () => undefined
    )
    .finally(() => {
      if (folderAppearanceQueues.get(folderPath) === tracked) {
        folderAppearanceQueues.delete(folderPath)
      }
    })
  folderAppearanceQueues.set(folderPath, tracked)
  return next
}

/**
 * Fetch all folders with TanStack Query caching. `useNoteMetadataEvents` (mounted once in App)
 * owns the events that refresh it.
 */
export function useNoteFoldersQuery(options: { enabled?: boolean } = {}) {
  const { enabled = true } = options
  const queryClient = useQueryClient()
  const tabActions = useTabActionsOptional()

  const query = useQuery({
    queryKey: notesKeys.folders(),
    queryFn: () => notesService.getFolders(),
    enabled,
    staleTime: METADATA_STALE_TIME,
    gcTime: NOTE_GC_TIME
  })

  const createFolderMutation = useMutation({
    mutationFn: (path: string) => notesService.createFolder(path),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: notesKeys.folders() })
    }
  })

  // Wrap in useCallback to provide stable reference (prevents infinite re-render loops)
  const createFolder = useCallback(
    async (path: string): Promise<boolean> => {
      try {
        const result = await createFolderMutation.mutateAsync(path)
        return result.success
      } catch {
        return false
      }
    },
    [createFolderMutation]
  )

  const updateFolderAppearanceMutation = useMutation({
    mutationFn: ({
      folderPath,
      patch
    }: {
      folderPath: string
      patch: { icon?: string | null; iconColor?: string | null }
    }) =>
      enqueueFolderAppearance(folderPath, async () => {
        const existing = await notesService.getFolderConfig(folderPath)
        const { icon: _icon, iconColor: _iconColor, ...rest } = existing ?? {}
        return notesService.setFolderConfig(folderPath, { ...rest, ...patch })
      }),
    onSuccess: (result, { folderPath, patch }) => {
      void queryClient.invalidateQueries({ queryKey: notesKeys.folders() })
      void queryClient.invalidateQueries({ queryKey: notesKeys.folderConfig(folderPath) })
      if (result.success) {
        tabActions?.updateTabIconByEntityId(folderPath, 'folder', {
          ...('icon' in patch ? { emoji: patch.icon } : {}),
          ...('iconColor' in patch ? { iconColor: patch.iconColor } : {})
        })
      }
    }
  })

  // Every caller fires and forgets, so the owner tells the user when the icon did not change.
  const setFolderIcon = useCallback(
    async (folderPath: string, icon: string | null): Promise<boolean> => {
      try {
        const patch = icon === null ? { icon: null, iconColor: null } : { icon }
        const result = await updateFolderAppearanceMutation.mutateAsync({ folderPath, patch })
        if (result.success) return true
        log.warn('Folder icon write refused', { folderPath, error: result.error })
      } catch (err) {
        log.error('Folder icon write failed', { folderPath, err })
      }
      toast.error(getI18n().getFixedT(null, 'notes')('phaseI.toasts.failedToUpdateIcon'))
      return false
    },
    [updateFolderAppearanceMutation]
  )

  const setFolderIconColor = useCallback(
    async (folderPath: string, iconColor: string | null): Promise<boolean> => {
      try {
        const result = await updateFolderAppearanceMutation.mutateAsync({
          folderPath,
          patch: { iconColor }
        })
        if (result.success) return true
        log.warn('Folder icon color write refused', { folderPath, error: result.error })
      } catch (err) {
        log.error('Folder icon color write failed', { folderPath, err })
      }
      toast.error(getI18n().getFixedT(null, 'notes')('phaseI.toasts.failedToUpdateIcon'))
      return false
    },
    [updateFolderAppearanceMutation]
  )

  // Memoize folders to avoid recreating array reference
  const folders = useMemo(() => query.data ?? EMPTY_FOLDERS, [query.data])

  return {
    folders,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
    createFolder,
    setFolderIcon,
    setFolderIconColor
  }
}

// =============================================================================
// useNoteLinks Hook - Links with Caching
// =============================================================================

/**
 * Fetch note links (incoming/outgoing) with caching.
 */
export function useNoteLinksQuery(noteId: string | null, options: { enabled?: boolean } = {}) {
  const { enabled = true } = options
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: notesKeys.links(noteId!),
    queryFn: () => notesService.getLinks(noteId!),
    enabled: enabled && !!noteId,
    staleTime: NOTE_STALE_TIME,
    gcTime: NOTE_GC_TIME
  })

  // Refresh links when notes change (links may be affected)
  useEffect(() => {
    if (!noteId) return undefined

    const refresh = () => rereadQueries(queryClient, notesKeys.links(noteId))

    // The links were read before these listeners went live, and a change in between sent its
    // event to nobody: read them again once they listen.
    const unsubNotes = subscribeToEvents(
      [
        // Only refresh on content changes, not all updates
        (live) =>
          onNoteUpdated((event) => {
            // Refresh if this note or any linked note changed
            if (
              event.id === noteId ||
              event.changes.content !== undefined ||
              event.changes.properties !== undefined
            ) {
              refresh()
            }
          }, live),
        // The index wrote links that touch this note. A note event comes before the index has
        // written the edit's links, so this is what shows them.
        (live) =>
          onNoteLinksChanged(({ sourceIds, targetIds }) => {
            if (sourceIds.includes(noteId) || targetIds.includes(noteId)) refresh()
          }, live),
        // A created note resolves any outgoing link that named its title.
        (live) => onNoteCreated(refresh, live),
        (live) => onNoteDeleted(refresh, live)
      ],
      refresh
    )
    // An arrow drawn or removed on any canvas can add or drop a connection, and
    // a canvas arriving by sync (or as a conflict copy) can bring its own.
    const unsubCanvasCreated = onCanvasCreated(refresh)
    const unsubCanvasUpdated = onCanvasUpdated(refresh)
    const unsubCanvasDeleted = onCanvasDeleted(refresh)

    return () => {
      unsubNotes()
      unsubCanvasCreated()
      unsubCanvasUpdated()
      unsubCanvasDeleted()
    }
  }, [noteId, queryClient])

  // Memoize data to avoid recreating object reference
  const data = useMemo(() => query.data ?? EMPTY_LINKS, [query.data])

  return {
    outgoing: data.outgoing,
    incoming: data.incoming,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch
  }
}

// =============================================================================
// Mutation Hooks
// =============================================================================

/**
 * Hook providing note mutation functions with optimistic updates.
 */
export function useNoteMutations() {
  const queryClient = useQueryClient()

  const createNote = useMutation({
    mutationFn: notesService.create,
    onSuccess: () => {
      // Invalidate lists to show new note
      void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
    }
  })

  const updateNote = useMutation({
    mutationFn: notesService.update,
    onSuccess: (result, variables) => {
      if (result.success && result.note) {
        // Update single note cache
        queryClient.setQueryData(notesKeys.note(variables.id), result.note)
        const patched = patchNoteUpdatedInLists(queryClient, {
          id: result.note.id,
          changes: {
            title: result.note.title,
            tags: result.note.tags,
            modified: result.note.modified,
            wordCount: result.note.wordCount,
            emoji: result.note.emoji,
            iconColor: result.note.iconColor,
            localOnly: result.note.localOnly,
            aliases: result.note.aliases
          },
          source: 'internal'
        })
        if (!patched) {
          void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
        }
      }
    }
  })

  const deleteNote = useMutation({
    mutationFn: notesService.delete,
    onSuccess: (result, noteId) => {
      // A note the delete left (kept, or its file could not go) stays cached.
      if (!result.success) return
      // Remove from cache
      queryClient.removeQueries({ queryKey: notesKeys.note(noteId) })
      // Invalidate lists
      void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
    }
  })

  // A refused rename rejects with its reason: the title field and the sidebar's inline rename
  // show a failure only from `catch`, so an envelope would snap the title back unexplained (#4008).
  const renameNote = useMutation({
    mutationFn: async ({ id, newTitle }: { id: string; newTitle: string }) =>
      unwrapIpcResult(await notesService.rename(id, newTitle), 'errors:note.renameFailed'),
    onSuccess: (result, variables) => {
      if (result.note) {
        const previous = queryClient.getQueryData<Note | null>(notesKeys.note(variables.id))
        queryClient.setQueryData(notesKeys.note(variables.id), result.note)
        const patched = patchNoteRenamedInLists(queryClient, {
          id: result.note.id,
          oldPath: previous?.path,
          newPath: result.note.path,
          newTitle: result.note.title,
          modified: result.note.modified
        })
        if (!patched) {
          void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
        }
      }
    }
  })

  const moveNote = useMutation({
    mutationFn: ({ id, newFolder }: { id: string; newFolder: string }) =>
      notesService.move(id, newFolder),
    onSuccess: (result, variables) => {
      if (result.success && result.note) {
        queryClient.setQueryData(notesKeys.note(variables.id), result.note)
        void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
        void queryClient.invalidateQueries({ queryKey: notesKeys.folders() })
      }
    }
  })

  return {
    createNote,
    updateNote,
    deleteNote,
    renameNote,
    moveNote
  }
}

// =============================================================================
// Prefetch Utilities
// =============================================================================

// Re-export types
export type { Note, NoteListFields, NoteListItem, NoteListResponse, NoteLinksResponse }
