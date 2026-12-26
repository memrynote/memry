import { useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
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

class LinkedNoteStore {
  readonly scope: string | null
  private readonly entries = new Map<string, LinkedNoteInfo>()
  private readonly inFlight = new Map<string, object>()
  private readonly versions = new Map<string, number>()
  private readonly listenersByNoteId = new Map<string, Set<() => void>>()
  private totalSubscriptions = 0
  private generation = 0
  private globalVersion = 0
  private loadedVaultPath: string | null = null
  private queryClient: QueryClient | undefined
  private unsubEvents: Array<() => void> = []
  private stopVaultWatch: (() => void) | null = null

  constructor(scope: string | null) {
    this.scope = scope
    this.loadedVaultPath = scope ?? getCachedVaultStatus()?.path ?? null
  }

  setQueryClient(queryClient: QueryClient | undefined): void {
    if (queryClient) this.queryClient = queryClient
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
    if (wasEmpty) this.attachEvents()

    return () => {
      for (const id of noteIds) {
        const set = this.listenersByNoteId.get(id)
        if (!set) continue
        set.delete(listener)
        if (set.size === 0) this.listenersByNoteId.delete(id)
      }
      this.totalSubscriptions = Math.max(0, this.totalSubscriptions - 1)
      if (this.totalSubscriptions === 0) this.detachEvents()
    }
  }

  ensureLoaded(noteId: string, queryClient?: QueryClient): void {
    if (this.getInfo(noteId, queryClient) !== undefined) return
    if (this.inFlight.has(noteId)) return

    const generation = this.generation
    const token = {}
    this.inFlight.set(noteId, token)

    void (async () => {
      try {
        const file = await notesService.getFile(noteId)
        if (this.generation !== generation || this.entries.has(noteId)) return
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
        if (this.generation !== generation || this.entries.has(noteId)) return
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

  dispose(): void {
    this.detachEvents()
    this.stopVaultWatch?.()
    this.stopVaultWatch = null
    this.entries.clear()
    this.inFlight.clear()
    this.versions.clear()
    this.listenersByNoteId.clear()
    this.totalSubscriptions = 0
  }

  private clearForReset(): void {
    this.generation++
    this.globalVersion++
    this.entries.clear()
    this.inFlight.clear()
    this.versions.clear()
    const notified = new Set<() => void>()
    for (const [noteId, set] of this.listenersByNoteId) {
      for (const listener of set) notified.add(listener)
      this.ensureLoaded(noteId)
    }
    for (const listener of notified) listener()
  }

  private notifyNote(noteId: string): void {
    this.versions.set(noteId, (this.versions.get(noteId) ?? 0) + 1)
    const set = this.listenersByNoteId.get(noteId)
    if (!set) return
    for (const listener of set) listener()
  }

  private attachEvents(): void {
    if (this.unsubEvents.length > 0) return

    this.unsubEvents = [
      subscribeToEvent(events.noteRenamedEvent, ({ id, newTitle }) => {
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
        const wasKnown =
          this.entries.has(id) ||
          this.listenersByNoteId.has(id) ||
          lookupFromQueryClient(this.queryClient, id) !== undefined
        if (!wasKnown) return
        this.entries.set(id, FALLBACK_INFO)
        this.notifyNote(id)
      }),
      subscribeToEvent(events.noteCreatedEvent, ({ note }) => {
        if (!this.entries.has(note.id) && !this.listenersByNoteId.has(note.id)) return
        this.entries.set(note.id, toLinkedNoteInfo(note))
        this.notifyNote(note.id)
      }),
      subscribeToEvent(events.noteEventsDroppedEvent, () => {
        this.clearForReset()
      })
    ]

    this.stopVaultWatch ??= subscribeToEvent(events.vaultStatusChangedEvent, ({ isOpen, path }) => {
      if (!isOpen) {
        this.loadedVaultPath = null
        this.clearForReset()
        return
      }
      if (this.scope !== null) {
        if (path !== this.scope) {
          this.generation++
          this.globalVersion++
          this.entries.clear()
          this.inFlight.clear()
          this.versions.clear()
        }
        return
      }
      if (this.loadedVaultPath !== path) {
        this.loadedVaultPath = path
        this.clearForReset()
      }
    })
  }

  private detachEvents(): void {
    for (const unsub of this.unsubEvents) unsub()
    this.unsubEvents = []
  }
}

const UNSCOPED_KEY = '__unscoped__'
const stores = new Map<string, LinkedNoteStore>()

function getLinkedNoteStore(scope: string | null): LinkedNoteStore {
  const key = scope ?? UNSCOPED_KEY
  let store = stores.get(key)
  if (!store) {
    store = new LinkedNoteStore(scope)
    stores.set(key, store)
  }
  return store
}

/** Test-only reset so cached linked notes and listeners do not leak across tests. */
export function resetLinkedNoteCache(): void {
  for (const store of stores.values()) store.dispose()
  stores.clear()
}

registerRendererCacheReset(resetLinkedNoteCache)

export function useLinkedNoteInfo(noteIds: readonly string[]): Record<string, LinkedNoteInfo> {
  const scope = useVaultScope()
  const queryClient = useContext(QueryClientContext)
  const store = getLinkedNoteStore(scope)
  store.setQueryClient(queryClient)

  const idsKey = noteIds.join('\0')
  const stableIds = useMemo(() => (idsKey ? idsKey.split('\0') : []), [idsKey])

  const subscribe = useMemo(
    () => (listener: () => void) => store.subscribe(stableIds, listener),
    [store, stableIds]
  )
  const getSnapshot = useMemo(() => () => store.getVersionKey(stableIds), [store, stableIds])

  const versionKey = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    for (const id of stableIds) {
      store.ensureLoaded(id, queryClient)
    }
  }, [store, stableIds, queryClient])

  return useMemo(() => {
    if (stableIds.length === 0 || versionKey.length === 0) return EMPTY_INFO_RECORD
    const result: Record<string, LinkedNoteInfo> = {}
    for (const id of stableIds) {
      const info = store.getInfo(id, queryClient)
      if (info) result[id] = info
    }
    return result
  }, [store, stableIds, queryClient, versionKey])
}
