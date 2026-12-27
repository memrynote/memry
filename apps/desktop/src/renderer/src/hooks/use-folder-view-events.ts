/**
 * Global Event Handler for Folder-View Cache Invalidation
 *
 * This hook must be called once at the app level (App.tsx) to handle note events
 * even when folder-view tabs are unmounted.
 *
 * Scoped invalidation:
 * - Same-folder renames patch fully-loaded (`!hasMore`) folder/tag view caches in place
 *   (updating title, path, and modified with 0 IPC calls), invalidate partially-loaded
 *   (`hasMore`) matching folder scopes so SQL `OFFSET` pagination stays drift-free,
 *   invalidate paired folder scopes (`Work.md <-> Other.md`), and leave unrelated folders
 *   untouched.
 * - Moves, creates, deletes and content updates invalidate only the cached folder/tag
 *   scopes affected by the note's path/tags (falling back to all scopes when an event
 *   carries no path/id).
 * - Because `App.tsx` mounts one `QueryClient` per vault, all cache operations stay
 *   isolated per vault and reset cleanly on vault switches.
 */

import { useEffect } from 'react'
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query'
import {
  onNoteMoved,
  onNoteDeleted,
  onNoteCreated,
  onNoteUpdated,
  onNoteRenamed,
  type Note,
  type NoteCreatedEvent,
  type NoteDeletedEvent,
  type NoteListResponse,
  type NoteMovedEvent,
  type NoteRenamedEvent,
  type NoteUpdatedEvent
} from '@/services/notes-service'
import { subscribeToEvents } from '@/services/tauri-event'
import { folderViewKeys, type NoteWithProperties } from './use-folder-view'
import { journalKeys } from './journal-query-keys'
import {
  folderScopeMatchesNotePath,
  isJournalPath,
  isSameFolderRename,
  pairedFolderPathOf,
  parentFolderOf,
  tagScopeMatchesTags
} from './note-cache-patch'
import { notesKeys } from './use-notes-query'

/**
 * How long a burst of `notes:updated` events is coalesced before the affected
 * folder-view caches are invalidated.
 */
const NOTE_UPDATE_INVALIDATE_DELAY_MS = 3000

interface FolderViewPage {
  notes: NoteWithProperties[]
  hasMore: boolean
  total: number
}

function parseFolderViewKey(queryKey: readonly unknown[]): {
  kind: string
  scopeKeyStr: string
} | null {
  if (queryKey[0] !== 'folder-view') return null
  const kind = queryKey[1]
  const scopeKeyStr = queryKey[2]
  if (typeof kind !== 'string' || typeof scopeKeyStr !== 'string') return null
  return { kind, scopeKeyStr }
}

function pageDataContainsNote(
  data: InfiniteData<FolderViewPage> | undefined,
  noteId: string
): boolean {
  if (!data?.pages) return false
  return data.pages.some((page) => page.notes.some((note) => note.id === noteId))
}

function pageDataHasMore(data: InfiniteData<FolderViewPage> | undefined): boolean {
  if (!data?.pages || data.pages.length === 0) return false
  return data.pages[data.pages.length - 1]?.hasMore === true
}

function patchOrInvalidateRenamedNote(
  queryClient: QueryClient,
  event: { id: string; oldPath?: string; newPath: string; newTitle: string }
): void {
  const modifiedIso = new Date().toISOString()
  const oldPaired = event.oldPath ? pairedFolderPathOf(event.oldPath) : null
  const newPaired = pairedFolderPathOf(event.newPath)
  const pairedScopesToInvalidate = new Set<string>()
  if (oldPaired !== newPaired) {
    if (oldPaired) pairedScopesToInvalidate.add(`folder:${oldPaired}`)
    if (newPaired) pairedScopesToInvalidate.add(`folder:${newPaired}`)
  }

  // Paired folder note rename (`Work.md <-> Other.md`): invalidate both paired folder scopes
  // (notes + available-properties) so the renamed note leaves the old folder and joins the new one.
  if (pairedScopesToInvalidate.size > 0) {
    const allQueries = queryClient.getQueryCache().findAll({ queryKey: folderViewKeys.all })
    for (const query of allQueries) {
      const parsed = parseFolderViewKey(query.queryKey)
      if (!parsed || !pairedScopesToInvalidate.has(parsed.scopeKeyStr)) continue
      if (parsed.kind === 'views') continue
      void queryClient.invalidateQueries({ queryKey: query.queryKey })
    }
  }

  const noteQueries = queryClient
    .getQueryCache()
    .findAll({ queryKey: [...folderViewKeys.all, 'notes'] })

  for (const query of noteQueries) {
    const parsed = parseFolderViewKey(query.queryKey)
    if (!parsed) continue
    if (pairedScopesToInvalidate.has(parsed.scopeKeyStr)) continue

    const data = queryClient.getQueryData<InfiniteData<FolderViewPage>>(query.queryKey)
    const isFolderScope = parsed.scopeKeyStr.startsWith('folder:')
    const folderPath = isFolderScope ? parsed.scopeKeyStr.slice('folder:'.length) : null

    // A rename bumps `modified_at` in SQLite (`ORDER BY modified ASC`). If a matching folder
    // view is only partially loaded (`hasMore`), invalidate it so subsequent `OFFSET` pages
    // never skip or duplicate rows.
    if (
      folderPath !== null &&
      folderScopeMatchesNotePath(folderPath, event.newPath) &&
      pageDataHasMore(data)
    ) {
      void queryClient.invalidateQueries({ queryKey: query.queryKey })
      continue
    }

    if (!pageDataContainsNote(data, event.id)) continue

    if (queryClient.isFetching({ queryKey: query.queryKey }) > 0) {
      void queryClient.invalidateQueries({ queryKey: query.queryKey })
      continue
    }

    queryClient.setQueryData<InfiniteData<FolderViewPage>>(query.queryKey, (cached) => {
      if (!cached?.pages) return cached
      let anyChanged = false
      const nextPages = cached.pages.map((page) => {
        const idx = page.notes.findIndex((n) => n.id === event.id)
        if (idx < 0) return page
        const existing = page.notes[idx]
        if (existing.title === event.newTitle && existing.path === event.newPath) {
          return page
        }
        anyChanged = true
        const nextNotes = page.notes.slice()
        nextNotes[idx] = {
          ...existing,
          title: event.newTitle,
          path: event.newPath,
          modified: modifiedIso
        }
        return { ...page, notes: nextNotes }
      })
      return anyChanged ? { ...cached, pages: nextPages } : cached
    })
  }
}

function invalidateFolderScopesForPaths(
  queryClient: QueryClient,
  paths: readonly string[],
  options: { includeExists?: boolean } = {}
): void {
  const queries = queryClient.getQueryCache().findAll({ queryKey: folderViewKeys.all })
  for (const query of queries) {
    const parsed = parseFolderViewKey(query.queryKey)
    if (!parsed) continue
    if (!parsed.scopeKeyStr.startsWith('folder:')) continue
    if (parsed.kind === 'views') continue
    if (parsed.kind === 'exists' && !options.includeExists) continue

    const folderPath = parsed.scopeKeyStr.slice('folder:'.length)
    if (paths.some((path) => folderScopeMatchesNotePath(folderPath, path))) {
      void queryClient.invalidateQueries({ queryKey: query.queryKey })
    }
  }
}

function invalidateTagScopesByPredicate(
  queryClient: QueryClient,
  matchesScope: (
    scopeKeyStr: string,
    notesData: InfiniteData<FolderViewPage> | undefined
  ) => boolean
): void {
  const queries = queryClient.getQueryCache().findAll({ queryKey: folderViewKeys.all })
  const matchedScopes = new Set<string>()

  for (const query of queries) {
    const parsed = parseFolderViewKey(query.queryKey)
    if (!parsed || !parsed.scopeKeyStr.startsWith('tag:')) continue
    if (parsed.kind !== 'notes') continue
    const data = queryClient.getQueryData<InfiniteData<FolderViewPage>>(query.queryKey)
    if (matchesScope(parsed.scopeKeyStr, data)) {
      matchedScopes.add(parsed.scopeKeyStr)
    }
  }

  if (matchedScopes.size === 0) return

  for (const query of queries) {
    const parsed = parseFolderViewKey(query.queryKey)
    if (!parsed || !matchedScopes.has(parsed.scopeKeyStr)) continue
    if (parsed.kind === 'views') continue
    void queryClient.invalidateQueries({ queryKey: query.queryKey })
  }
}

function resolveCachedNotePath(queryClient: QueryClient, noteId: string): string | null {
  const cachedNote = queryClient.getQueryData<Note | null>(notesKeys.note(noteId))
  if (cachedNote?.path) return cachedNote.path

  const lists = queryClient.getQueriesData<NoteListResponse>({ queryKey: notesKeys.lists() })
  for (const [, data] of lists) {
    const found = data?.notes.find((item) => item.id === noteId)
    if (found?.path) return found.path
  }

  const folderNoteQueries = queryClient
    .getQueryCache()
    .findAll({ queryKey: [...folderViewKeys.all, 'notes'] })
  for (const query of folderNoteQueries) {
    const data = queryClient.getQueryData<InfiniteData<FolderViewPage>>(query.queryKey)
    if (!data?.pages) continue
    for (const page of data.pages) {
      const found = page.notes.find((item) => item.id === noteId)
      if (found?.path) return found.path
    }
  }

  return null
}

/**
 * Global event handler for folder-view cache invalidation.
 * Call this once in App.tsx to ensure all folder-view tabs stay in sync.
 */
export function useFolderViewEvents(): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    let updateTimer: ReturnType<typeof setTimeout> | null = null
    let pendingUpdateAll = false
    const pendingUpdatedIds = new Set<string>()

    const clearPendingUpdate = () => {
      if (updateTimer) {
        clearTimeout(updateTimer)
        updateTimer = null
      }
      pendingUpdateAll = false
      pendingUpdatedIds.clear()
    }

    const cancelPendingNoteUpdate = (noteId: string | undefined) => {
      if (!noteId) return
      pendingUpdatedIds.delete(noteId)
      if (!pendingUpdateAll && pendingUpdatedIds.size === 0 && updateTimer) {
        clearTimeout(updateTimer)
        updateTimer = null
      }
    }

    const invalidateAll = () => {
      clearPendingUpdate()
      void queryClient.invalidateQueries({ queryKey: folderViewKeys.all })
      void queryClient.invalidateQueries({ queryKey: journalKeys.propertyRows() })
    }

    const handleMoved = (event?: Partial<NoteMovedEvent>) => {
      if (!event || typeof event.oldPath !== 'string' || typeof event.newPath !== 'string') {
        invalidateAll()
        return
      }
      cancelPendingNoteUpdate(event.id)
      invalidateFolderScopesForPaths(queryClient, [event.oldPath, event.newPath], {
        includeExists: true
      })
      if (typeof event.id === 'string') {
        const nextFolder = parentFolderOf(event.newPath)
        const tagNoteQueries = queryClient
          .getQueryCache()
          .findAll({ queryKey: [...folderViewKeys.all, 'notes'] })
        for (const query of tagNoteQueries) {
          const parsed = parseFolderViewKey(query.queryKey)
          if (!parsed?.scopeKeyStr.startsWith('tag:')) continue
          const data = queryClient.getQueryData<InfiniteData<FolderViewPage>>(query.queryKey)
          if (!pageDataContainsNote(data, event.id)) continue
          queryClient.setQueryData<InfiniteData<FolderViewPage>>(query.queryKey, (cached) => {
            if (!cached?.pages) return cached
            return {
              ...cached,
              pages: cached.pages.map((page) => ({
                ...page,
                notes: page.notes.map((n) =>
                  n.id === event.id ? { ...n, path: event.newPath!, folder: nextFolder } : n
                )
              }))
            }
          })
        }
      }
      if (isJournalPath(event.oldPath) || isJournalPath(event.newPath)) {
        void queryClient.invalidateQueries({ queryKey: journalKeys.propertyRows() })
      }
    }

    const handleRenamed = (event?: Partial<NoteRenamedEvent>) => {
      if (
        !event ||
        typeof event.id !== 'string' ||
        typeof event.newTitle !== 'string' ||
        typeof event.newPath !== 'string'
      ) {
        invalidateAll()
        return
      }
      if (!isSameFolderRename(event.oldPath, event.newPath)) {
        handleMoved({ id: event.id, oldPath: event.oldPath, newPath: event.newPath })
        return
      }
      cancelPendingNoteUpdate(event.id)
      patchOrInvalidateRenamedNote(queryClient, {
        id: event.id,
        oldPath: event.oldPath,
        newPath: event.newPath,
        newTitle: event.newTitle
      })
      if (isJournalPath(event.newPath)) {
        void queryClient.invalidateQueries({ queryKey: journalKeys.propertyRows() })
      }
    }

    const handleCreated = (event?: Partial<NoteCreatedEvent>) => {
      const note = event?.note
      if (!note || typeof note.path !== 'string') {
        invalidateAll()
        return
      }
      cancelPendingNoteUpdate(note.id)
      invalidateFolderScopesForPaths(queryClient, [note.path], { includeExists: true })
      if (Array.isArray(note.tags) && note.tags.length > 0) {
        invalidateTagScopesByPredicate(queryClient, (scopeKeyStr) =>
          tagScopeMatchesTags(scopeKeyStr, note.tags)
        )
      }
      if (isJournalPath(note.path)) {
        void queryClient.invalidateQueries({ queryKey: journalKeys.propertyRows() })
      }
    }

    const handleDeleted = (event?: Partial<NoteDeletedEvent>) => {
      if (!event || (typeof event.path !== 'string' && typeof event.id !== 'string')) {
        invalidateAll()
        return
      }
      cancelPendingNoteUpdate(event.id)
      if (typeof event.path === 'string') {
        invalidateFolderScopesForPaths(queryClient, [event.path], { includeExists: true })
      }
      if (typeof event.id === 'string') {
        const noteId = event.id
        // Also catch any folder view that already loaded this note id (if path format differed).
        const queries = queryClient
          .getQueryCache()
          .findAll({ queryKey: [...folderViewKeys.all, 'notes'] })
        for (const query of queries) {
          const parsed = parseFolderViewKey(query.queryKey)
          if (!parsed?.scopeKeyStr.startsWith('folder:')) continue
          const data = queryClient.getQueryData<InfiniteData<FolderViewPage>>(query.queryKey)
          if (pageDataContainsNote(data, noteId)) {
            void queryClient.invalidateQueries({ queryKey: query.queryKey })
          }
        }
        invalidateTagScopesByPredicate(
          queryClient,
          (_scopeKeyStr, data) => pageDataContainsNote(data, noteId) || pageDataHasMore(data)
        )
      }
      if (typeof event.path === 'string' && isJournalPath(event.path)) {
        void queryClient.invalidateQueries({ queryKey: journalKeys.propertyRows() })
      }
    }

    const flushPendingUpdates = () => {
      updateTimer = null
      if (pendingUpdateAll) {
        invalidateAll()
        return
      }
      const ids = Array.from(pendingUpdatedIds)
      pendingUpdatedIds.clear()
      if (ids.length === 0) return

      const resolvedPaths: string[] = []
      const unresolvedIds: string[] = []
      let touchesJournal = false

      for (const id of ids) {
        const path = resolveCachedNotePath(queryClient, id)
        if (path) {
          resolvedPaths.push(path)
          if (isJournalPath(path)) touchesJournal = true
        } else {
          unresolvedIds.push(id)
        }
      }

      if (resolvedPaths.length > 0) {
        invalidateFolderScopesForPaths(queryClient, resolvedPaths)
      }

      // Any paginated (`hasMore`) or unloaded `tag:` view could hold an updated note on
      // a later page even when `resolveCachedNotePath` resolved its path from `notesKeys`.
      const idSet = new Set(ids)
      invalidateTagScopesByPredicate(queryClient, (_scopeKeyStr, data) => {
        if (!data?.pages || pageDataHasMore(data)) return true
        for (const id of idSet) {
          if (pageDataContainsNote(data, id)) return true
        }
        return false
      })

      if (unresolvedIds.length > 0) {
        // Conservatively invalidate folder views with unloaded pages or unknown membership.
        const queries = queryClient.getQueryCache().findAll({ queryKey: folderViewKeys.all })
        for (const query of queries) {
          const parsed = parseFolderViewKey(query.queryKey)
          if (!parsed || !parsed.scopeKeyStr.startsWith('folder:')) continue
          if (parsed.kind === 'views' || parsed.kind === 'exists') continue
          const notesData = queryClient.getQueryData<InfiniteData<FolderViewPage>>([
            'folder-view',
            'notes',
            parsed.scopeKeyStr
          ])
          if (!notesData || pageDataHasMore(notesData)) {
            void queryClient.invalidateQueries({ queryKey: query.queryKey })
          }
        }
        touchesJournal = true
      }

      if (touchesJournal) {
        void queryClient.invalidateQueries({ queryKey: journalKeys.propertyRows() })
      }
    }

    const handleUpdated = (event?: Partial<NoteUpdatedEvent>) => {
      if (!event?.id) {
        pendingUpdateAll = true
      } else {
        pendingUpdatedIds.add(event.id)
      }
      if (updateTimer) clearTimeout(updateTimer)
      updateTimer = setTimeout(flushPendingUpdates, NOTE_UPDATE_INVALIDATE_DELAY_MS)
    }

    // A folder view the app opened with read its notes before these listeners went live, and a
    // note changed in between sent its event to nobody (#4270): read again once they listen.
    const unsubNotes = subscribeToEvents(
      [
        (live) => onNoteMoved(handleMoved, live),
        (live) => onNoteDeleted(handleDeleted, live),
        (live) => onNoteCreated(handleCreated, live),
        (live) => onNoteUpdated(handleUpdated, live),
        (live) => onNoteRenamed(handleRenamed, live)
      ],
      invalidateAll
    )

    return () => {
      clearPendingUpdate()
      unsubNotes()
    }
  }, [queryClient])
}
