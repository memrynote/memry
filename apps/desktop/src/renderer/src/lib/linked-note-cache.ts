import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore
} from 'react'
import { QueryClientContext, type QueryClient } from '@tanstack/react-query'
import type { FileType } from '@memry/shared/file-types'
import { useVaultScope } from '@/contexts/vault-scope'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { notesService, type NoteListItem, type NoteListResponse } from '@/services/notes-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { events, type NoteListItemView } from '../../../generated/bindings'

export const FALLBACK_RELATED_TITLE = 'Related item'

export interface LinkedNoteInfo {
  title: string
  emoji: string | null
  iconColor: string | null
  fileType: FileType
}

const FALLBACK_INFO: LinkedNoteInfo = {
  title: FALLBACK_RELATED_TITLE,
  emoji: null,
  iconColor: null,
  fileType: 'markdown'
}

const EMPTY_INFO_RECORD: Record<string, LinkedNoteInfo> = {}

/** Matches `notesKeys.lists()` in `hooks/use-notes-query.ts` without importing that module. */
const NOTES_LIST_QUERY_KEY = ['notes', 'list'] as const

const listResponseIndex = new WeakMap<NoteListResponse, Map<string, LinkedNoteInfo>>()

function toLinkedNoteInfo(
  item: Pick<NoteListItem | NoteListItemView, 'title' | 'emoji' | 'iconColor' | 'fileType'>
): LinkedNoteInfo {
  const fileType: FileType = item.fileType ?? 'markdown'
  if (fileType !== 'markdown') {
    return {
      title: item.title?.trim() || FALLBACK_RELATED_TITLE,
      emoji: null,
      iconColor: null,
      fileType
    }
  }
  return {
    title: item.title?.trim() || FALLBACK_RELATED_TITLE,
    emoji: item.emoji?.trim() || null,
    iconColor: item.iconColor ?? null,
    fileType: 'markdown'
  }
}

function linkedNoteInfoEquals(a: LinkedNoteInfo | undefined, b: LinkedNoteInfo): boolean {
  return (
    a !== undefined &&
    a.title === b.title &&
    a.emoji === b.emoji &&
    a.iconColor === b.iconColor &&
    a.fileType === b.fileType
  )
}

function getIndexedList(response: NoteListResponse): Map<string, LinkedNoteInfo> {
  let indexed = listResponseIndex.get(response)
  if (!indexed) {
    indexed = new Map<string, LinkedNoteInfo>()
    for (const note of response.notes) {
      indexed.set(note.id, toLinkedNoteInfo(note))
    }
    listResponseIndex.set(response, indexed)
  }
  return indexed
}

function lookupFromQueryClient(
  queryClient: QueryClient | undefined,
  noteId: string
): LinkedNoteInfo | undefined {
  if (!queryClient) return undefined
  const queries = queryClient.getQueriesData<NoteListResponse>({ queryKey: NOTES_LIST_QUERY_KEY })
  for (const [, data] of queries) {
    if (!data?.notes) continue
    const found = getIndexedList(data).get(noteId)
    if (found) return found
  }
  return undefined
}

function defaultVersionKey(noteIds: readonly string[]): string {
  if (noteIds.length === 0) return ''
  let key = '0'
  for (let i = 0; i < noteIds.length; i++) key += ':0'
  return key
}

const UNSCOPED_KEY = '__unscoped__'
const stores = new Map<string, LinkedNoteStore>()
let stopModuleVaultWatch: (() => void) | null = null
// Bumped whenever a store is evicted so a recreated store after `<Activity>` hide -> reveal
// produces a distinct snapshot key and forces preserved fibers to pick up fresh data.
let evictedStoreEpoch = 0

function storeKey(scope: string | null): string {
  return scope ?? UNSCOPED_KEY
}

function ensureModuleVaultWatch(): void {
  stopModuleVaultWatch ??= subscribeToEvent(events.vaultStatusChangedEvent, ({ isOpen, path }) => {
    for (const store of Array.from(stores.values())) {
      store.onVaultStatus(isOpen, path)
    }
  })
}

function evictStore(key: string, store: LinkedNoteStore): void {
  if (stores.get(key) !== store) return
  evictedStoreEpoch++
  store.dispose()
  stores.delete(key)
  if (stores.size === 0) {
    stopModuleVaultWatch?.()
    stopModuleVaultWatch = null
  }
}

class LinkedNoteStore {
  readonly key: string
  readonly scope: string | null
  private readonly entries = new Map<string, LinkedNoteInfo>()
  private readonly inFlight = new Map<string, object>()
  private readonly versions = new Map<string, number>()
  private readonly listenersByNoteId = new Map<string, Set<() => void>>()
  private totalSubscriptions = 0
  private generation = 0
  private globalVersion: number
  private vaultActive = true
  private loadedVaultPath: string | null = null
  private queryClient: QueryClient | undefined
  private unsubNoteEvents: Array<() => void> = []
  private unsubQueryCache: (() => void) | null = null
  private detachToken = 0

  constructor(key: string, scope: string | null, initialGlobalVersion: number) {
    this.key = key
    this.scope = scope
    this.globalVersion = initialGlobalVersion
    this.loadedVaultPath = scope ?? getCachedVaultStatus()?.path ?? null
  }

  attachQueryClient(queryClient: QueryClient | undefined): void {
    if (queryClient === this.queryClient) return
    this.unsubQueryCache?.()
    this.unsubQueryCache = null
    this.queryClient = queryClient
    if (queryClient && this.totalSubscriptions > 0) {
      this.subscribeQueryCache(queryClient)
    }
  }

  getInfo(noteId: string, queryClient?: QueryClient): LinkedNoteInfo | undefined {
    const cached = this.entries.get(noteId)
    if (cached) return cached
    return lookupFromQueryClient(queryClient ?? this.queryClient, noteId)
  }

  getVersionKey(noteIds: readonly string[]): string {
    if (noteIds.length === 0) return ''
    let key = String(this.globalVersion)
    for (const id of noteIds) {
      key += `:${this.versions.get(id) ?? 0}`
    }
    return key
  }

  subscribe(noteIds: readonly string[], listener: () => void): () => void {
    if (noteIds.length === 0) return () => undefined
    // Cancel any deferred detach from synchronous row replacement in the same commit.
    this.detachToken++
    const wasEmpty = this.totalSubscriptions === 0
    this.totalSubscriptions++
    for (const id of noteIds) {
      let set = this.listenersByNoteId.get(id)
      if (!set) {
        set = new Set()
        this.listenersByNoteId.set(id, set)
      }
      set.add(listener)
    }
    if (wasEmpty) {
      if (this.vaultActive) this.attachNoteEvents()
      if (this.queryClient && !this.unsubQueryCache) {
        this.subscribeQueryCache(this.queryClient)
      }
    }

    return () => {
      for (const id of noteIds) {
        const set = this.listenersByNoteId.get(id)
        if (!set) continue
        set.delete(listener)
        if (set.size === 0) this.listenersByNoteId.delete(id)
      }
      this.totalSubscriptions = Math.max(0, this.totalSubscriptions - 1)
      if (this.totalSubscriptions === 0) {
        const token = ++this.detachToken
        queueMicrotask(() => {
          if (this.detachToken !== token || this.totalSubscriptions > 0) return
          // Genuine unmount (tab leave or hidden vault): drop listeners, clear cached
          // entries so edits while away are never shadowed, and release the QueryClient.
          this.detachNoteEvents()
          this.unsubQueryCache?.()
          this.unsubQueryCache = null
          this.queryClient = undefined
          this.clearCacheOnly(false)
          evictStore(this.key, this)
        })
      }
    }
  }

  ensureLoaded(noteId: string, queryClient?: QueryClient): void {
    if (!this.vaultActive) return
    if (this.getInfo(noteId, queryClient) !== undefined) return
    if (this.inFlight.has(noteId)) return

    const generation = this.generation
    const token = {}
    this.inFlight.set(noteId, token)

    void (async () => {
      try {
        const file = await notesService.getFile(noteId)
        if (this.generation !== generation || !this.vaultActive || this.entries.has(noteId)) return
        if (file) {
          this.entries.set(noteId, {
            title: file.title?.trim() || FALLBACK_RELATED_TITLE,
            emoji: null,
            iconColor: null,
            fileType: file.fileType
          })
          this.notifyNote(noteId)
          return
        }

        const note = await notesService.get(noteId)
        if (this.generation !== generation || !this.vaultActive || this.entries.has(noteId)) return
        this.entries.set(noteId, {
          title: note?.title?.trim() || FALLBACK_RELATED_TITLE,
          emoji: note?.emoji?.trim() || null,
          iconColor: note?.iconColor ?? null,
          fileType: 'markdown'
        })
        this.notifyNote(noteId)
      } catch {
        // Leave the entry uncached on IPC failure so a later render can retry cleanly.
      } finally {
        if (this.inFlight.get(noteId) === token) {
          this.inFlight.delete(noteId)
        }
      }
    })()
  }

  onVaultStatus(isOpen: boolean, path: string | null): void {
    if (!isOpen) {
      this.vaultActive = false
      this.loadedVaultPath = null
      this.detachNoteEvents()
      this.clearCacheOnly(true)
      if (this.totalSubscriptions === 0) evictStore(this.key, this)
      return
    }
    if (this.scope !== null) {
      if (path !== this.scope) {
        this.vaultActive = false
        this.detachNoteEvents()
        this.clearCacheOnly(false)
        if (this.totalSubscriptions === 0) evictStore(this.key, this)
      } else {
        const wasInactive = !this.vaultActive
        this.vaultActive = true
        if (this.totalSubscriptions > 0) {
          this.attachNoteEvents()
          if (wasInactive) this.refetchActive()
        }
      }
      return
    }
    const switched = !this.vaultActive || this.loadedVaultPath !== path
    this.vaultActive = true
    this.loadedVaultPath = path
    if (switched) {
      this.clearCacheOnly(true)
      if (this.totalSubscriptions > 0) {
        this.attachNoteEvents()
        this.refetchActive()
      } else {
        evictStore(this.key, this)
      }
    }
  }

  dispose(): void {
    this.detachToken++
    this.detachNoteEvents()
    this.unsubQueryCache?.()
    this.unsubQueryCache = null
    this.queryClient = undefined
    this.entries.clear()
    this.inFlight.clear()
    this.versions.clear()
    this.listenersByNoteId.clear()
    this.totalSubscriptions = 0
  }

  private clearCacheOnly(notify: boolean): void {
    this.generation++
    this.globalVersion++
    this.entries.clear()
    this.inFlight.clear()
    this.versions.clear()
    if (notify) this.notifyAll()
  }

  private refetchActive(): void {
    if (!this.vaultActive) return
    for (const noteId of this.listenersByNoteId.keys()) {
      this.ensureLoaded(noteId)
    }
  }

  private notifyAll(): void {
    const notified = new Set<() => void>()
    for (const set of this.listenersByNoteId.values()) {
      for (const listener of set) notified.add(listener)
    }
    for (const listener of notified) listener()
  }

  private notifyNote(noteId: string): void {
    this.versions.set(noteId, (this.versions.get(noteId) ?? 0) + 1)
    const set = this.listenersByNoteId.get(noteId)
    if (!set) return
    for (const listener of set) listener()
  }

  private subscribeQueryCache(queryClient: QueryClient): void {
    this.unsubQueryCache = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return
      const key = event.query.queryKey
      if (key[0] !== NOTES_LIST_QUERY_KEY[0] || key[1] !== NOTES_LIST_QUERY_KEY[1]) return
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `['notes', 'list', ...]` queries hold NoteListResponse
      const data = event.query.state.data as NoteListResponse | undefined
      if (!data?.notes) return
      const indexed = getIndexedList(data)
      for (const noteId of this.listenersByNoteId.keys()) {
        const fresh = indexed.get(noteId)
        if (!fresh) continue
        const previous = this.entries.get(noteId)
        // Drop any shadowed local entry so `getInfo` reads the fresh list cache,
        // and notify mounted indicators whenever the visible metadata changed.
        if (previous) {
          this.entries.delete(noteId)
          if (!linkedNoteInfoEquals(previous, fresh)) {
            this.notifyNote(noteId)
          }
        } else {
          this.notifyNote(noteId)
        }
      }
    })
  }

  private attachNoteEvents(): void {
    if (this.unsubNoteEvents.length > 0) return

    this.unsubNoteEvents = [
      subscribeToEvent(events.noteRenamedEvent, ({ id, newTitle }) => {
        if (!this.vaultActive) return
        const existing = this.getInfo(id)
        if (!existing && !this.listenersByNoteId.has(id)) return
        const base = existing ?? FALLBACK_INFO
        this.entries.set(id, {
          ...base,
          title: newTitle.trim() || FALLBACK_RELATED_TITLE
        })
        this.notifyNote(id)
      }),
      subscribeToEvent(events.noteUpdatedEvent, ({ id, changes }) => {
        if (!this.vaultActive) return
        if (!('title' in changes) && !('emoji' in changes) && !('iconColor' in changes)) {
          return
        }
        const existing = this.getInfo(id)
        if (!existing && !this.listenersByNoteId.has(id)) return
        const base = existing ?? FALLBACK_INFO
        const nextTitle =
          typeof changes.title === 'string'
            ? changes.title.trim() || FALLBACK_RELATED_TITLE
            : base.title
        const nextEmoji =
          'emoji' in changes
            ? typeof changes.emoji === 'string'
              ? changes.emoji.trim() || null
              : null
            : base.emoji
        const nextIconColor =
          'iconColor' in changes
            ? typeof changes.iconColor === 'string'
              ? changes.iconColor
              : null
            : base.iconColor
        this.entries.set(id, {
          ...base,
          title: nextTitle,
          emoji: base.fileType === 'markdown' ? nextEmoji : null,
          iconColor: base.fileType === 'markdown' ? nextIconColor : null
        })
        this.notifyNote(id)
      }),
      subscribeToEvent(events.noteDeletedEvent, ({ id }) => {
        if (!this.vaultActive) return
        const wasKnown =
          this.entries.has(id) ||
          this.listenersByNoteId.has(id) ||
          lookupFromQueryClient(this.queryClient, id) !== undefined
        if (!wasKnown) return
        this.entries.set(id, FALLBACK_INFO)
        this.notifyNote(id)
      }),
      subscribeToEvent(events.noteCreatedEvent, ({ note }) => {
        if (!this.vaultActive) return
        if (!this.entries.has(note.id) && !this.listenersByNoteId.has(note.id)) return
        this.entries.set(note.id, toLinkedNoteInfo(note))
        this.notifyNote(note.id)
      }),
      subscribeToEvent(events.noteEventsDroppedEvent, () => {
        if (!this.vaultActive) return
        this.clearCacheOnly(true)
        this.refetchActive()
      })
    ]
  }

  private detachNoteEvents(): void {
    for (const unsub of this.unsubNoteEvents) unsub()
    this.unsubNoteEvents = []
  }
}

function getLinkedNoteStore(scope: string | null): LinkedNoteStore {
  const key = storeKey(scope)
  let store = stores.get(key)
  if (!store) {
    store = new LinkedNoteStore(key, scope, evictedStoreEpoch)
    stores.set(key, store)
    ensureModuleVaultWatch()
  }
  return store
}

/** Test-only helper to verify evicted vault stores are released. */
export function getLinkedNoteStoreCount(): number {
  return stores.size
}

/** Test-only reset so cached linked notes and listeners do not leak across tests. */
export function resetLinkedNoteCache(): void {
  for (const store of stores.values()) store.dispose()
  stores.clear()
  stopModuleVaultWatch?.()
  stopModuleVaultWatch = null
  evictedStoreEpoch = 0
}

registerRendererCacheReset(resetLinkedNoteCache)

export function useLinkedNoteInfo(noteIds: readonly string[]): Record<string, LinkedNoteInfo> {
  const scope = useVaultScope()
  const key = storeKey(scope)
  const queryClient = useContext(QueryClientContext)

  const idsKey = noteIds.join('\0')
  const stableIds = useMemo(() => (idsKey ? idsKey.split('\0') : []), [idsKey])

  // Always resolve the canonical store by `scope` at call time rather than closing over
  // an evictable instance, so fibers preserved across `<Activity>` hide -> reveal re-bind
  // to the live canonical store instead of a disposed one.
  useLayoutEffect(() => {
    if (stableIds.length === 0) return
    getLinkedNoteStore(scope).attachQueryClient(queryClient)
  }, [scope, queryClient, stableIds.length])

  const subscribe = useCallback(
    (listener: () => void) => {
      if (stableIds.length === 0) return () => undefined
      const store = getLinkedNoteStore(scope)
      store.attachQueryClient(queryClient)
      return store.subscribe(stableIds, listener)
    },
    [scope, queryClient, stableIds]
  )

  const getSnapshot = useCallback(
    () => stores.get(key)?.getVersionKey(stableIds) ?? defaultVersionKey(stableIds),
    [key, stableIds]
  )

  const versionKey = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (stableIds.length === 0) return
    const store = getLinkedNoteStore(scope)
    for (const id of stableIds) {
      store.ensureLoaded(id, queryClient)
    }
  }, [scope, stableIds, queryClient])

  return useMemo(() => {
    if (stableIds.length === 0 || versionKey.length === 0) return EMPTY_INFO_RECORD
    const store = stores.get(key)
    const result: Record<string, LinkedNoteInfo> = {}
    for (const id of stableIds) {
      const info = store ? store.getInfo(id, queryClient) : lookupFromQueryClient(queryClient, id)
      if (info) result[id] = info
    }
    return result
  }, [key, stableIds, queryClient, versionKey])
}
