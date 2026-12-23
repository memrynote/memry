/**
 * Notes Query Hooks
 * TanStack Query based hooks for notes with caching and stale-while-revalidate.
 *
 * @module hooks/use-notes-query
 */

import { useEffect, useCallback, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type {
  FolderInfo,
  Note,
  NoteLinksResponse,
  NoteListFields,
  NoteListItem,
  NoteListResponse
} from '@memry/rpc/notes'
import type { NoteEventSource } from '@memry/contracts/notes-api'

// Types are re-exported at the end of this file
import {
  notesService,
  onNoteCreated,
  onNoteUpdated,
  onNoteDeleted,
  onNoteRenamed,
  onNoteMoved,
  onNoteExternalChange,
  onTagsChanged,
  onFolderConfigUpdated
} from '@/services/notes-service'
import {
  onJournalEntryCreated,
  onJournalEntryUpdated,
  onJournalEntryDeleted
} from '@/services/journal-service'
import { onVaultIndexProgress } from '@/services/vault-service'
import { onCanvasCreated, onCanvasDeleted, onCanvasUpdated } from '@/services/canvas-service'
import { tagsService } from '@/services/tags-service'
import { useTabActionsOptional } from '@/contexts/tabs'
import { createLogger } from '@/lib/logger'

/**
 * Minimum spacing between notes-list refetches driven by background index-build
 * progress. The build emits every 10 files; refetching the whole list that
 * often on a large vault would drown the renderer.
 */
const INDEX_PROGRESS_INVALIDATE_MS = 2000

/**
 * Minimum spacing between notes-list refetches driven by note events. A folder
 * rename or a sync pull sends one event per note, and a refetch per event
 * queued one full `listNotes` per note in main: renaming a 2,500-note folder
 * kept main busy for minutes after the move itself was done.
 */
const NOTE_EVENT_INVALIDATE_MS = 250

/**
 * How long the lists rest after a refetch, as a multiple of what that refetch
 * took. A bootstrap writes back ~10k bodies about 250 ms apart, so the fixed
 * window above alone let nearly every write-back rerun the whole list
 * (listNotes plus getTagsForNotes: 264 s of SQLite in a 15 min profile,
 * #5398). Resting by cost keeps list refetches to about a tenth of main's time
 * however fast the events come, and leaves a small vault's lists as fast as
 * before.
 */
const LIST_REFETCH_REST_FACTOR = 10

const log = createLogger('NotesQuery')

/**
 * The longest rest. The cost includes IPC and main-loop queueing, so a 3 s
 * list call during a bootstrap earned a 30 s rest and a user's own edit
 * reached the list after 36 s.
 */
const LIST_REFETCH_REST_MAX_MS = 2500

/**
 * A list refetch that has not settled by then is given up on: the next
 * refetch cancels it (`invalidateQueries` cancels an in-flight fetch), so one
 * hung call cannot hold the lists stale for good.
 */
const LIST_REFETCH_WATCHDOG_MS = 15_000

interface QueryRefresher {
  holders: number
  /** `urgent`: a user's or the app's own change, which rests at most the burst window. */
  request: (urgent: boolean) => void
  dispose: () => void
}

/** Subscribes `request` to the events that change one query's answer. */
type RefreshTriggers = (request: (urgent: boolean) => void) => Array<() => void>

const queryRefreshers = new WeakMap<QueryClient, Map<string, QueryRefresher>>()

/**
 * The one event subscription per query client and query key that refetches
 * that query, shared by every mounted hook: each hook used to subscribe and
 * invalidate on its own, so N mounted lists refetched N times per event, and
 * the folders refetched (a walk of every vault directory) once per note a
 * bootstrap created (#5390). A request with the lists idle refetches at once, so a single edit
 * shows immediately. A request while a refetch runs or rests is folded into
 * one refetch after the rest, which starts after the last event and so lands
 * the same list an unbatched run would. Only sync write-backs earn the long
 * rest: an urgent request (any non-sync event) refetches at most the burst
 * window after the last refetch settled.
 */
function createQueryRefresher(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  triggers: RefreshTriggers
): QueryRefresher {
  // The refetch in flight, 0 when none: a refetch the watchdog gave up on
  // settles later under a stale id and is ignored.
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
        afterMs: LIST_REFETCH_WATCHDOG_MS
      })
      inFlight = 0
      if (pending) refetch()
    }, LIST_REFETCH_WATCHDOG_MS)
    void queryClient.invalidateQueries({ queryKey }).finally(() => {
      if (inFlight !== id || disposed) return
      inFlight = 0
      if (watchdog) clearTimeout(watchdog)
      watchdog = null
      settledAt = Date.now()
      const earned = (settledAt - startedAt) * LIST_REFETCH_REST_FACTOR
      rest(
        urgentPending
          ? NOTE_EVENT_INVALIDATE_MS
          : Math.min(LIST_REFETCH_REST_MAX_MS, Math.max(NOTE_EVENT_INVALIDATE_MS, earned))
      )
    })
  }
  const request = (urgent: boolean): void => {
    if (!inFlight && !resting) {
      refetch()
      return
    }
    pending = true
    if (!urgent) return
    urgentPending = true
    if (resting) {
      clearTimeout(resting)
      rest(Math.max(0, settledAt + NOTE_EVENT_INVALIDATE_MS - Date.now()))
    }
  }
  const unsubscribers = triggers(request)
  return {
    holders: 0,
    request,
    dispose: () => {
      disposed = true
      if (resting) clearTimeout(resting)
      if (watchdog) clearTimeout(watchdog)
      for (const unsubscribe of unsubscribers) unsubscribe()
    }
  }
}

function holdQueryRefresher(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  triggers: RefreshTriggers
): {
  request: (urgent: boolean) => void
  release: () => void
} {
  const key = JSON.stringify(queryKey)
  let byKey = queryRefreshers.get(queryClient)
  if (!byKey) {
    byKey = new Map()
    queryRefreshers.set(queryClient, byKey)
  }
  let refresher = byKey.get(key)
  if (!refresher) {
    refresher = createQueryRefresher(queryClient, queryKey, triggers)
    byKey.set(key, refresher)
  }
  const refreshers = byKey
  const held = refresher
  held.holders++
  return {
    request: held.request,
    release: () => {
      if (--held.holders > 0) return
      held.dispose()
      refreshers.delete(key)
    }
  }
}

// Only a sync write-back waits long. Renames and moves carry no source.
const bySource =
  (request: (urgent: boolean) => void) =>
  (event: { source: NoteEventSource }): void =>
    request(event.source !== 'sync')

const noteListTriggers: RefreshTriggers = (request) => [
  onNoteCreated(bySource(request)),
  onNoteDeleted(bySource(request)),
  onNoteUpdated(bySource(request)),
  onNoteRenamed(() => request(true)),
  onNoteMoved(() => request(true))
]

const folderTriggers: RefreshTriggers = (request) => [
  onNoteCreated(bySource(request)),
  onNoteDeleted(bySource(request)),
  onNoteMoved(() => request(true)),
  onNoteRenamed(() => request(true)),
  onFolderConfigUpdated(() => request(true))
]

function holdNoteListRefresher(queryClient: QueryClient): {
  request: (urgent: boolean) => void
  release: () => void
} {
  return holdQueryRefresher(queryClient, notesKeys.lists(), noteListTriggers)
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
  folders: () => [...notesKeys.all, 'folders'] as const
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
const METADATA_STALE_TIME = 60_000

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
  const { enabled = true } = options
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: notesKeys.note(id!),
    queryFn: () => notesService.get(id!),
    enabled: enabled && !!id,
    staleTime: NOTE_STALE_TIME,
    gcTime: NOTE_GC_TIME
  })

  // Subscribe to note events for cache invalidation
  useEffect(() => {
    if (!id) return undefined

    const unsubUpdated = onNoteUpdated((event) => {
      if (event.id === id) {
        // Invalidate this specific note
        void queryClient.invalidateQueries({ queryKey: notesKeys.note(id) })
      }
    })

    const unsubRenamed = onNoteRenamed((event) => {
      if (event.id === id) {
        void queryClient.invalidateQueries({ queryKey: notesKeys.note(id) })
      }
    })

    // A folder rename or move sends no rename event for the notes inside it, only this one.
    const unsubMoved = onNoteMoved((event) => {
      if (event.id !== id) return
      const key = notesKeys.note(id)
      queryClient.setQueryData<Note | null>(key, (cached) =>
        cached ? { ...cached, path: event.newPath } : cached
      )
      // A read in flight began before the move and would answer the old path: read again.
      if (queryClient.isFetching({ queryKey: key }) > 0) {
        void queryClient.invalidateQueries({ queryKey: key })
      }
    })

    const unsubDeleted = onNoteDeleted((event) => {
      if (event.id === id) {
        // Remove from cache
        queryClient.removeQueries({ queryKey: notesKeys.note(id) })
      }
    })

    const unsubExternal = onNoteExternalChange((event) => {
      if (event.id === id) {
        void queryClient.invalidateQueries({ queryKey: notesKeys.note(id) })
      }
    })

    return () => {
      unsubUpdated()
      unsubRenamed()
      unsubMoved()
      unsubDeleted()
      unsubExternal()
    }
  }, [id, queryClient])

  return {
    note: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: (...args) => void query.refetch(...args)
  }
}

// =============================================================================
// useNotesList Hook - Notes List with Caching
// =============================================================================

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
    gcTime: NOTES_LIST_GC_TIME
  })

  // Subscribe to note events for list invalidation
  useEffect(() => {
    const { release } = holdNoteListRefresher(queryClient)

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

    return () => {
      release()
      unsubIndexProgress()
    }
  }, [queryClient])

  // Journal entries are listed only on request (the sidebar, when the journal
  // folder is shown), and the Journal page's writes emit journal events, not
  // note events. They go through the same refresher; they carry no source, so
  // they count as urgent and rest at most the burst window.
  const includeJournals = listOptions.includeJournals === true
  useEffect(() => {
    if (!includeJournals) return undefined
    const { request, release } = holdNoteListRefresher(queryClient)
    const refresh = (): void => request(true)
    const unsubscribers = [
      onJournalEntryCreated(refresh),
      onJournalEntryUpdated(refresh),
      onJournalEntryDeleted(refresh)
    ]
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe()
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
 * Fetch all tags with TanStack Query caching.
 */
export function useNoteTagsQuery(options: { enabled?: boolean } = {}) {
  const { enabled = true } = options
  const queryClient = useQueryClient()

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

  useEffect(() => {
    const unsubscribe = onTagsChanged(() => {
      void queryClient.invalidateQueries({ queryKey: notesKeys.tags() })
    })

    return unsubscribe
  }, [queryClient])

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

const folderAppearanceWrites = new Map<string, Promise<unknown>>()

function normalizeFolderAppearanceKey(folderPath: string): string {
  const normalized = folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  return normalized === '.' ? '' : normalized
}

function runFolderAppearanceInOrder<T>(folderPath: string, run: () => Promise<T>): Promise<T> {
  const key = normalizeFolderAppearanceKey(folderPath)
  const next = (folderAppearanceWrites.get(key) ?? Promise.resolve()).then(run)
  const settled = next.catch(() => {})
  folderAppearanceWrites.set(key, settled)
  void settled.then(() => {
    if (folderAppearanceWrites.get(key) === settled) folderAppearanceWrites.delete(key)
  })
  return next
}

/**
 * Fetch all folders with TanStack Query caching.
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

  useEffect(
    () => holdQueryRefresher(queryClient, notesKeys.folders(), folderTriggers).release,
    [queryClient]
  )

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
      runFolderAppearanceInOrder(folderPath, async () => {
        const existing = await notesService.getFolderConfig(folderPath)
        return notesService.setFolderConfig(folderPath, { ...existing, ...patch })
      }),
    onSuccess: (result, { folderPath, patch }) => {
      void queryClient.invalidateQueries({ queryKey: notesKeys.folders() })
      if (result.success) {
        tabActions?.updateTabIconByEntityId(folderPath, 'folder', {
          ...('icon' in patch ? { emoji: patch.icon } : {}),
          ...('iconColor' in patch ? { iconColor: patch.iconColor } : {})
        })
      }
    }
  })

  const setFolderIcon = useCallback(
    async (folderPath: string, icon: string | null): Promise<boolean> => {
      try {
        const patch = icon === null ? { icon: null, iconColor: null } : { icon }
        const result = await updateFolderAppearanceMutation.mutateAsync({ folderPath, patch })
        return result.success
      } catch {
        return false
      }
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
        return result.success
      } catch {
        return false
      }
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

    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: notesKeys.links(noteId) })
    }

    // Only refresh on content changes, not all updates
    const unsubUpdated = onNoteUpdated((event) => {
      // Refresh if this note or any linked note changed
      if (
        event.id === noteId ||
        event.changes.content !== undefined ||
        event.changes.properties !== undefined
      ) {
        refresh()
      }
    })

    // A created note resolves any outgoing link that named its title.
    const unsubCreated = onNoteCreated(refresh)
    const unsubDeleted = onNoteDeleted(refresh)
    // An arrow drawn or removed on any canvas can add or drop a connection, and
    // a canvas arriving by sync (or as a conflict copy) can bring its own.
    const unsubCanvasCreated = onCanvasCreated(refresh)
    const unsubCanvasUpdated = onCanvasUpdated(refresh)
    const unsubCanvasDeleted = onCanvasDeleted(refresh)

    return () => {
      unsubUpdated()
      unsubCreated()
      unsubDeleted()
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
        // Invalidate lists in background
        void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
      }
    }
  })

  const deleteNote = useMutation({
    mutationFn: notesService.delete,
    onSuccess: (_, noteId) => {
      // Remove from cache
      queryClient.removeQueries({ queryKey: notesKeys.note(noteId) })
      // Invalidate lists
      void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
    }
  })

  const renameNote = useMutation({
    mutationFn: ({ id, newTitle }: { id: string; newTitle: string }) =>
      notesService.rename(id, newTitle),
    onSuccess: (result, variables) => {
      if (result.success && result.note) {
        queryClient.setQueryData(notesKeys.note(variables.id), result.note)
        void queryClient.invalidateQueries({ queryKey: notesKeys.lists() })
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
