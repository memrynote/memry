import { useCallback, useSyncExternalStore } from 'react'
import { useVaultScope } from '@/contexts/vault-scope'
import { createLogger } from '@/lib/logger'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import { notesService } from '@/services/notes-service'
import { onPropertyDefinitionChanged } from '@/services/tags-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { events } from '../../../generated/bindings'

const log = createLogger('Hook:CalendarProperties')

const UNSCOPED_KEY = '__unscoped__'
const EMPTY_NAMES: ReadonlySet<string> = new Set()

const stores = new Map<string, CalendarPropertiesStore>()
let stopModuleVaultWatch: (() => void) | null = null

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

function evictStore(key: string, store: CalendarPropertiesStore): void {
  if (stores.get(key) !== store) return
  store.dispose()
  stores.delete(key)
  if (stores.size === 0) {
    stopModuleVaultWatch?.()
    stopModuleVaultWatch = null
  }
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) {
    if (!b.has(item)) return false
  }
  return true
}

class CalendarPropertiesStore {
  readonly key: string
  readonly scope: string | null
  private snapshot: ReadonlySet<string> = EMPTY_NAMES
  private readonly listeners = new Set<() => void>()
  private loaded = false
  private loadFailed = false
  private stale = false
  private detachedByVaultSwitch = false
  private loadedVaultPath: string | null = null
  private pending: Map<string, boolean> | null = null
  private mutationSeq = new Map<string, number>()
  private vaultEpoch = 0
  private stopChanges: (() => void) | null = null
  private detachToken = 0

  constructor(key: string, scope: string | null) {
    this.key = key
    this.scope = scope
  }

  getSnapshot = (): ReadonlySet<string> => this.snapshot

  private emit(next: ReadonlySet<string>): void {
    if (setsEqual(this.snapshot, next)) return
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.detachToken++
    const wasEmpty = this.listeners.size === 0
    this.listeners.add(listener)
    if (wasEmpty) {
      this.detachedByVaultSwitch = false
      this.attachChangeListener()
      if ((!this.loaded || this.stale) && !this.pending) {
        void this.load(this.scope)
      }
    } else if (!this.loaded && !this.pending && this.loadFailed) {
      void this.load(this.scope)
    }

    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        const token = ++this.detachToken
        queueMicrotask(() => {
          if (this.detachToken !== token || this.listeners.size > 0) return
          this.stale = true
          this.pending = null
          this.detachChangeListener()
          if (!this.loaded || this.detachedByVaultSwitch) {
            if (!this.loaded) this.snapshot = EMPTY_NAMES
            evictStore(this.key, this)
          }
        })
      }
    }
  }

  setEnabled = async (name: string, show: boolean): Promise<void> => {
    const epoch = this.vaultEpoch
    const seq = (this.mutationSeq.get(name) ?? 0) + 1
    this.mutationSeq.set(name, seq)
    const hadBefore = this.snapshot.has(name)

    if (this.pending) this.pending.set(name, show)
    const next = new Set(this.snapshot)
    if (show) next.add(name)
    else next.delete(name)
    this.emit(next)

    try {
      await notesService.setCalendarPropertyVisibility(name, show)
    } catch (err) {
      log.error('Failed to set calendar property visibility', err)
      if (this.vaultEpoch !== epoch || this.mutationSeq.get(name) !== seq) return
      if (this.pending) this.pending.set(name, hadBefore)
      const rolledBack = new Set(this.snapshot)
      if (hadBefore) rolledBack.add(name)
      else rolledBack.delete(name)
      this.emit(rolledBack)
    }
  }

  onVaultStatus(isOpen: boolean, path: string | null): void {
    if (!isOpen) {
      this.vaultEpoch++
      this.mutationSeq.clear()
      this.stale = true
      this.detachedByVaultSwitch = true
      this.pending = null
      this.detachChangeListener()
      this.emit(EMPTY_NAMES)
      if (this.listeners.size === 0) evictStore(this.key, this)
      return
    }
    if (this.scope !== null) {
      if (path !== this.scope) {
        this.vaultEpoch++
        this.mutationSeq.clear()
        this.stale = true
        this.detachedByVaultSwitch = true
        this.pending = null
        this.detachChangeListener()
        if (this.listeners.size === 0) evictStore(this.key, this)
      } else if (this.listeners.size > 0) {
        this.detachedByVaultSwitch = false
        this.attachChangeListener()
        if ((this.stale || !this.loaded) && !this.pending) {
          void this.load(path)
        }
      }
      return
    }
    if (this.loadedVaultPath !== path || this.stale) {
      this.vaultEpoch++
      this.mutationSeq.clear()
      if (this.listeners.size > 0) {
        this.detachedByVaultSwitch = false
        this.attachChangeListener()
        void this.load(path)
      } else {
        this.stale = true
        this.detachedByVaultSwitch = true
        evictStore(this.key, this)
      }
    }
  }

  dispose(): void {
    this.detachToken++
    this.detachChangeListener()
    this.pending = null
    this.listeners.clear()
  }

  private attachChangeListener(): void {
    if (this.stopChanges) return
    let active = true
    const unsub = onPropertyDefinitionChanged(() => {
      if (!active || this.stale) return
      void this.load(this.scope)
    })
    this.stopChanges = () => {
      active = false
      unsub()
    }
  }

  private detachChangeListener(): void {
    this.stopChanges?.()
    this.stopChanges = null
  }

  private async load(openPath: string | null): Promise<void> {
    if (this.scope !== null && this.scope !== openPath) {
      this.pending = null
      return
    }
    const changes = new Map<string, boolean>()
    this.pending = changes
    this.stale = false
    try {
      const list = await notesService.getCalendarPropertyNames()
      if (this.pending !== changes) return
      this.pending = null
      this.loaded = true
      this.loadFailed = false
      this.loadedVaultPath = openPath ?? getCachedVaultStatus()?.path ?? null
      const merged = new Set(list)
      for (const [name, show] of changes) {
        if (show) merged.add(name)
        else merged.delete(name)
      }
      this.emit(merged)
    } catch (err: unknown) {
      if (this.pending !== changes) return
      this.pending = null
      this.loaded = false
      this.loadFailed = true
      log.error('Failed to load calendar property names', err)
    }
  }
}

function getStore(scope: string | null): CalendarPropertiesStore {
  const key = storeKey(scope)
  const existing = stores.get(key)
  if (existing) return existing
  const created = new CalendarPropertiesStore(key, scope)
  stores.set(key, created)
  ensureModuleVaultWatch()
  return created
}

/** Test-only helper to verify evicted vault stores are released. */
export function getCalendarPropertiesStoreCount(): number {
  return stores.size
}

/** Test-only reset so cached property names and listeners do not leak across tests. */
export function resetCalendarPropertiesCache(): void {
  for (const store of stores.values()) store.dispose()
  stores.clear()
  stopModuleVaultWatch?.()
  stopModuleVaultWatch = null
}

registerRendererCacheReset(resetCalendarPropertiesCache)

export function useCalendarProperties() {
  const scope = useVaultScope()
  const key = storeKey(scope)

  const subscribe = useCallback(
    (listener: () => void) => getStore(scope).subscribe(listener),
    [scope]
  )

  const getSnapshot = useCallback((): ReadonlySet<string> => {
    const existing = stores.get(key)
    return existing ? existing.getSnapshot() : EMPTY_NAMES
  }, [key])

  const names = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const setEnabled = useCallback(
    (name: string, show: boolean) => getStore(scope).setEnabled(name, show),
    [scope]
  )

  const isEnabled = useCallback((name: string) => names.has(name), [names])

  return { isEnabled, setEnabled }
}
