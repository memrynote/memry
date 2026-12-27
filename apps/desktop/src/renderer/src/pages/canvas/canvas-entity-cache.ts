/**
 * Shared bounded LRU cache + in-flight deduplicator + single-owner live event
 * invalidator for canvas card entities.
 *
 * Keeps recently seen entity states warm across pan-out and canvas tab switches
 * without unbounded memory growth, coalesces duplicate concurrent loads (including
 * shared `tasksService.listProjects()`), guards against out-of-order stale writes
 * via per-key versions and vault-scoped generations, and invalidates or refreshes
 * cached entries immediately when Tauri entity events arrive or the vault switches.
 */

import {
  notesService,
  onNoteUpdated,
  onNoteDeleted,
  onNoteRenamed,
  onNoteMoved,
  onNoteEventsDropped,
  type FileMetadata
} from '@/services/notes-service'
import {
  tasksService,
  onTaskChange,
  onTaskUpdated,
  onTaskDeleted,
  onTaskCompleted,
  onProjectCreated,
  onProjectUpdated,
  onProjectDeleted
} from '@/services/tasks-service'
import { calendarService, onCalendarChanged } from '@/services/calendar-service'
import { subscribeToEvent, subscribeToEvents } from '@/services/tauri-event'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import { createLogger } from '@/lib/logger'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { events } from '../../../../generated/bindings'
import { entityKey } from './canvas-cards'
import type { CanvasEntityType } from '@memry/contracts/canvas-api'

const log = createLogger('SpatialCanvas')

export const MAX_CANVAS_ENTITY_CACHE = 256

export type CanvasEntityState =
  | { status: 'loading' }
  | { status: 'dangling' }
  | {
      status: 'ready'
      kind: 'note'
      title: string
      emoji: string | null
      iconColor?: string | null
      body: string
    }
  | { status: 'ready'; kind: 'task'; title: string; completed: boolean; dueDate: string | null }
  | {
      status: 'ready'
      kind: 'calendar_event'
      title: string
      startAt: string
      endAt: string | null
      isAllDay: boolean
    }
  | {
      status: 'ready'
      kind: 'project'
      title: string
      color: string
      description: string | null
      taskCount: number
      completedCount: number
      overdueCount: number
    }
  | {
      status: 'ready'
      kind: 'file'
      title: string
      fileType: FileMetadata['fileType']
      /** Vault-relative, so the card can say which folder the file lives in. */
      path: string
      absolutePath: string
      fileSize: number | null
    }

export const DANGLING: CanvasEntityState = { status: 'dangling' }

export interface CanvasEntityFetchToken {
  gen: number
  version: number
}

export function shallowEqualEntityState(a: CanvasEntityState, b: CanvasEntityState): boolean {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.keys is string[]; keys come from a CanvasEntityState value
  const ak = Object.keys(a) as (keyof CanvasEntityState)[]
  const bk = Object.keys(b)
  if (ak.length !== bk.length) {
    return false
  }
  return ak.every(
    (key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]
  )
}

type Subscriber = {
  heldKeys: () => ReadonlySet<string>
  onUpdate: (updates: ReadonlyArray<readonly [string, CanvasEntityState]>) => void
}

const lruCache = new Map<string, CanvasEntityState>()
const inFlight = new Map<string, Promise<CanvasEntityState>>()
const keyVersions = new Map<string, number>()
const subscribers = new Set<Subscriber>()
const noteReadyWaiters = new Set<() => void>()

type ProjectListItem = Awaited<ReturnType<typeof tasksService.listProjects>>['projects'][number]

let projectsInFlight: Promise<ProjectListItem[]> | null = null
let listenersAttached = false
let noteListenersReady = false
let activeVaultPath: string | null = null
let unsubscribes: Array<() => void> = []
/** Monotonic generation incremented on cache reset/vault switch to discard stale writes. */
let cacheGeneration = 0

function getKeyVersion(key: string): number {
  return keyVersions.get(key) ?? 0
}

function bumpKeyVersion(key: string): number {
  const next = getKeyVersion(key) + 1
  keyVersions.set(key, next)
  return next
}

export function getCanvasEntityFetchToken(key: string): CanvasEntityFetchToken {
  return { gen: cacheGeneration, version: getKeyVersion(key) }
}

export function isCanvasEntityFetchTokenCurrent(
  key: string,
  token: CanvasEntityFetchToken
): boolean {
  return cacheGeneration === token.gen && getKeyVersion(key) === token.version
}

function touchLru(key: string, state: CanvasEntityState): void {
  if (lruCache.has(key)) {
    lruCache.delete(key)
  }
  lruCache.set(key, state)
  if (lruCache.size > MAX_CANVAS_ENTITY_CACHE) {
    const oldest = lruCache.keys().next().value
    if (oldest !== undefined) {
      lruCache.delete(oldest)
    }
  }
}

export function getCachedCanvasEntity(key: string): CanvasEntityState | undefined {
  const value = lruCache.get(key)
  if (!value) return undefined
  // Promote to MRU on read.
  lruCache.delete(key)
  lruCache.set(key, value)
  return value
}

function isHeldByAnySubscriber(key: string): boolean {
  for (const sub of subscribers) {
    if (sub.heldKeys().has(key)) return true
  }
  return false
}

function notifySubscribers(key: string, state: CanvasEntityState): void {
  const batch: ReadonlyArray<readonly [string, CanvasEntityState]> = [[key, state]]
  for (const sub of subscribers) {
    if (sub.heldKeys().has(key)) {
      sub.onUpdate(batch)
    }
  }
}

function fetchProjectsDeduped(): Promise<ProjectListItem[]> {
  if (projectsInFlight) return projectsInFlight
  const promise = tasksService
    .listProjects()
    .then(({ projects }) => projects)
    .finally(() => {
      if (projectsInFlight === promise) {
        projectsInFlight = null
      }
    })
  projectsInFlight = promise
  return promise
}

// oxlint-disable-next-line typescript/consistent-return -- the switch is exhaustive over the entity union
async function fetchEntityFromService(
  entityType: CanvasEntityType,
  entityId: string
): Promise<CanvasEntityState> {
  switch (entityType) {
    case 'note': {
      const note = await notesService.get(entityId)
      if (!note) return DANGLING
      return {
        status: 'ready',
        kind: 'note',
        title: note.title,
        emoji: note.emoji ?? null,
        iconColor: note.iconColor ?? null,
        body: note.content
      }
    }
    case 'task': {
      const task = await tasksService.get(entityId)
      if (!task || task.archivedAt) return DANGLING
      return {
        status: 'ready',
        kind: 'task',
        title: task.title,
        completed: task.completedAt !== null,
        dueDate: task.dueDate
      }
    }
    case 'calendar_event': {
      const event = await calendarService.getEvent(entityId)
      if (!event || event.archivedAt) return DANGLING
      return {
        status: 'ready',
        kind: 'calendar_event',
        title: event.title,
        startAt: event.startAt,
        endAt: event.endAt,
        isAllDay: event.isAllDay
      }
    }
    case 'project': {
      const projects = await fetchProjectsDeduped()
      const project = projects.find((candidate) => candidate.id === entityId)
      if (!project || project.archivedAt) return DANGLING
      return {
        status: 'ready',
        kind: 'project',
        title: project.name,
        color: project.color,
        description: project.description,
        taskCount: project.taskCount,
        completedCount: project.completedCount,
        overdueCount: project.overdueCount
      }
    }
    case 'file': {
      const file = await notesService.getFile(entityId)
      if (!file) return DANGLING
      return {
        status: 'ready',
        kind: 'file',
        title: file.title,
        fileType: file.fileType,
        path: file.path,
        absolutePath: file.absolutePath,
        fileSize: file.fileSize
      }
    }
  }
}

/**
 * Loads one entity, reusing the LRU cache and deduplicating concurrent in-flight
 * calls for the same key. Pass `force = true` after an invalidation event.
 */
export function loadCanvasEntity(
  entityType: CanvasEntityType,
  entityId: string,
  options?: { force?: boolean }
): Promise<CanvasEntityState> {
  const key = entityKey(entityType, entityId)
  if (!options?.force) {
    const cached = getCachedCanvasEntity(key)
    if (cached) return Promise.resolve(cached)
    const pending = inFlight.get(key)
    if (pending) return pending
  } else {
    bumpKeyVersion(key)
  }

  const token = getCanvasEntityFetchToken(key)
  const promise = fetchEntityFromService(entityType, entityId)
    .then((state) => {
      if (isCanvasEntityFetchTokenCurrent(key, token)) {
        touchLru(key, state)
      }
      return state
    })
    .finally(() => {
      if (inFlight.get(key) === promise) {
        inFlight.delete(key)
      }
    })

  inFlight.set(key, promise)
  return promise
}

function invalidateOrRefresh(entityType: CanvasEntityType, entityId: string): void {
  const key = entityKey(entityType, entityId)
  lruCache.delete(key)
  inFlight.delete(key)
  bumpKeyVersion(key)

  if (!isHeldByAnySubscriber(key)) {
    return
  }

  const promise = loadCanvasEntity(entityType, entityId, { force: true })
  const token = getCanvasEntityFetchToken(key)

  void promise
    .then((state) => {
      if (!isCanvasEntityFetchTokenCurrent(key, token)) return
      notifySubscribers(key, state)
    })
    .catch((err: unknown) => {
      if (!isCanvasEntityFetchTokenCurrent(key, token)) return
      log.error('Failed to refresh canvas card entity', err)
      trackRendererError('canvas_card_refresh', err)
      touchLru(key, DANGLING)
      notifySubscribers(key, DANGLING)
    })
}

function markDangling(entityType: CanvasEntityType, entityId: string): void {
  const key = entityKey(entityType, entityId)
  inFlight.delete(key)
  bumpKeyVersion(key)
  if (isHeldByAnySubscriber(key)) {
    touchLru(key, DANGLING)
    notifySubscribers(key, DANGLING)
  } else {
    lruCache.delete(key)
  }
}

function refreshAllProjects(): void {
  projectsInFlight = null
  const heldProjectIds = new Set<string>()

  for (const key of Array.from(lruCache.keys())) {
    if (key.startsWith('project:')) {
      lruCache.delete(key)
      inFlight.delete(key)
      bumpKeyVersion(key)
    }
  }

  for (const sub of subscribers) {
    for (const key of sub.heldKeys()) {
      if (key.startsWith('project:')) {
        heldProjectIds.add(key.slice('project:'.length))
      }
    }
  }

  for (const projectId of heldProjectIds) {
    invalidateOrRefresh('project', projectId)
  }
}

function refreshAllNotesAndFiles(): void {
  const heldNotes = new Set<string>()
  const heldFiles = new Set<string>()

  for (const key of Array.from(lruCache.keys())) {
    if (key.startsWith('note:') || key.startsWith('file:')) {
      lruCache.delete(key)
      inFlight.delete(key)
      bumpKeyVersion(key)
    }
  }

  for (const sub of subscribers) {
    for (const key of sub.heldKeys()) {
      if (key.startsWith('note:')) {
        heldNotes.add(key.slice('note:'.length))
      } else if (key.startsWith('file:')) {
        heldFiles.add(key.slice('file:'.length))
      }
    }
  }

  for (const id of heldNotes) {
    invalidateOrRefresh('note', id)
  }
  for (const id of heldFiles) {
    invalidateOrRefresh('file', id)
  }
}

function refreshNoteOrFile(id: string): void {
  invalidateOrRefresh('note', id)
  invalidateOrRefresh('file', id)
}

function handleVaultStatusChange(isOpen: boolean, path: string | null): void {
  if (!isOpen || (activeVaultPath !== null && path !== activeVaultPath)) {
    clearCanvasEntityCacheEntries()
  }
  activeVaultPath = isOpen ? path : null
}

function ensureListeners(): void {
  if (listenersAttached) return
  listenersAttached = true
  // Seed from the current vault status so a direct Vault A -> Vault B switch
  // sees the path change on the first event (matching linked-note-cache.ts).
  activeVaultPath = getCachedVaultStatus()?.path ?? null

  unsubscribes = [
    subscribeToEvents(
      [
        (live) => onNoteUpdated((event) => refreshNoteOrFile(event.id), live),
        (live) => onNoteRenamed((event) => refreshNoteOrFile(event.id), live),
        (live) => onNoteMoved((event) => invalidateOrRefresh('file', event.id), live),
        (live) =>
          onNoteDeleted((event) => {
            markDangling('note', event.id)
            markDangling('file', event.id)
          }, live),
        ...(typeof onNoteEventsDropped === 'function'
          ? [(live: () => void) => onNoteEventsDropped(refreshAllNotesAndFiles, live)]
          : [])
      ],
      () => {
        noteListenersReady = true
        for (const notify of Array.from(noteReadyWaiters)) {
          notify()
        }
        noteReadyWaiters.clear()
      }
    ),
    onTaskChange(['created', 'moved'], refreshAllProjects),
    onTaskUpdated((event) => {
      invalidateOrRefresh('task', event.id)
      refreshAllProjects()
    }),
    onTaskCompleted((event) => {
      invalidateOrRefresh('task', event.id)
      refreshAllProjects()
    }),
    onTaskDeleted((event) => {
      markDangling('task', event.id)
      refreshAllProjects()
    }),
    ...(typeof onProjectCreated === 'function'
      ? [
          onProjectCreated((event) => {
            projectsInFlight = null
            if (event.project?.id) {
              invalidateOrRefresh('project', event.project.id)
            }
          })
        ]
      : []),
    onProjectUpdated((event) => {
      projectsInFlight = null
      invalidateOrRefresh('project', event.id)
    }),
    onProjectDeleted((event) => {
      projectsInFlight = null
      markDangling('project', event.id)
    }),
    onCalendarChanged((event) => {
      if (event.entityType === 'calendar_event') {
        invalidateOrRefresh('calendar_event', event.id)
      }
    })
  ]

  // Only attach the raw Tauri vault-switch listener when running under Tauri;
  // jsdom unit tests reset module caches via `registerRendererCacheReset`.
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    unsubscribes.push(
      subscribeToEvent(events.vaultStatusChangedEvent, ({ isOpen, path }) => {
        handleVaultStatusChange(isOpen, path)
      })
    )
  }
}

export function clearCanvasEntityCacheEntries(): void {
  cacheGeneration++
  lruCache.clear()
  inFlight.clear()
  keyVersions.clear()
  projectsInFlight = null
}

export function subscribeCanvasEntityCache(subscriber: Subscriber): () => void {
  ensureListeners()
  subscribers.add(subscriber)
  return () => {
    subscribers.delete(subscriber)
  }
}

export function isNoteEntityListenerReady(): boolean {
  ensureListeners()
  return noteListenersReady
}

export function onNoteEntityListenerReady(callback: () => void): () => void {
  ensureListeners()
  if (noteListenersReady) {
    callback()
    return () => {}
  }
  noteReadyWaiters.add(callback)
  return () => {
    noteReadyWaiters.delete(callback)
  }
}

/** Full reset of cache entries, listeners, and waiters (used on tests/teardown). */
export function resetCanvasEntityCache(): void {
  clearCanvasEntityCacheEntries()
  for (const unsubscribe of unsubscribes) {
    unsubscribe()
  }
  unsubscribes = []
  subscribers.clear()
  noteReadyWaiters.clear()
  listenersAttached = false
  noteListenersReady = false
  activeVaultPath = null
}

registerRendererCacheReset(resetCanvasEntityCache)
