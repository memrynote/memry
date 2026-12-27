import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react'
import { useVaultScope } from '@/contexts/vault-scope'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { onSettingsChanged } from '@/services/settings-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { onVaultStatusChanged } from '@/services/vault-service'
import { events } from '../../../generated/bindings'

type VaultSettingsGroup = 'general' | 'features' | 'editor' | 'tasks' | 'noteEditor'

interface VaultSettingsSnapshot<T extends object> {
  settings: T
  isLoading: boolean
  error: string | null
}

interface ManagedSettingsStore {
  onVaultStatus(isOpen: boolean, path: string | null): void
  dispose(): void
}

const UNSCOPED_KEY = '__unscoped__'
const stores = new Map<string, ManagedSettingsStore>()
const defaultSnapshots = new WeakMap<object, VaultSettingsSnapshot<object>>()
let stopModuleVaultWatch: (() => void) | null = null

function storeKey(scope: string | null, group: VaultSettingsGroup): string {
  return `${scope ?? UNSCOPED_KEY}\0${group}`
}

function getDefaultSnapshot<T extends object>(defaults: T): VaultSettingsSnapshot<T> {
  let snapshot = defaultSnapshots.get(defaults)
  if (!snapshot) {
    snapshot = { settings: defaults, isLoading: true, error: null }
    defaultSnapshots.set(defaults, snapshot)
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- WeakMap keyed by `defaults: T` stores `VaultSettingsSnapshot<T>`
  return snapshot as VaultSettingsSnapshot<T>
}

function ensureModuleVaultWatch(): void {
  stopModuleVaultWatch ??= subscribeToEvent(events.vaultStatusChangedEvent, ({ isOpen, path }) => {
    for (const store of Array.from(stores.values())) {
      store.onVaultStatus(isOpen, path)
    }
  })
}

function evictStore(key: string, store: ManagedSettingsStore): void {
  if (stores.get(key) !== store) return
  store.dispose()
  stores.delete(key)
  if (stores.size === 0) {
    stopModuleVaultWatch?.()
    stopModuleVaultWatch = null
  }
}

class VaultSettingsStore<T extends object> implements ManagedSettingsStore {
  readonly key: string
  readonly scope: string | null
  readonly group: VaultSettingsGroup
  private readonly defaults: T
  private read: () => Promise<T>
  private describeError: (error: unknown) => string
  private snapshot: VaultSettingsSnapshot<T>
  private readonly listeners = new Set<() => void>()
  private loaded = false
  private stale = false
  private detachedByVaultSwitch = false
  private loadedVaultPath: string | null = null
  // Each read owns the patches that landed after its snapshot, including local saves.
  private pending: Partial<T> | null = null
  private stopChanges: (() => void) | null = null
  private stopRetry: (() => void) | null = null
  private detachToken = 0

  constructor(
    key: string,
    scope: string | null,
    group: VaultSettingsGroup,
    defaults: T,
    read: () => Promise<T>,
    describeError: (error: unknown) => string
  ) {
    this.key = key
    this.scope = scope
    this.group = group
    this.defaults = defaults
    this.read = read
    this.describeError = describeError
    this.snapshot = getDefaultSnapshot(defaults)
  }

  setHandlers(read: () => Promise<T>, describeError: (error: unknown) => string): void {
    this.read = read
    this.describeError = describeError
  }

  getSnapshot = (): VaultSettingsSnapshot<T> => this.snapshot

  private emit(next: VaultSettingsSnapshot<T>): void {
    if (
      next.settings === this.snapshot.settings &&
      next.isLoading === this.snapshot.isLoading &&
      next.error === this.snapshot.error
    ) {
      return
    }
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }

  setError = (error: string | null): void => {
    this.emit({ ...this.snapshot, error })
  }

  applyPatch = (patch: Partial<T>): void => {
    if (this.pending) Object.assign(this.pending, patch)
    const nextSettings = mergeSettingsPatch(this.snapshot.settings, patch)
    if (nextSettings !== this.snapshot.settings) {
      this.emit({ ...this.snapshot, settings: nextSettings })
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    // Cancel any deferred detach from a synchronous unmount+mount in the same commit.
    this.detachToken++
    const wasEmpty = this.listeners.size === 0
    this.listeners.add(listener)
    if (wasEmpty) {
      this.detachedByVaultSwitch = false
      this.attachChangeListener()
      if ((!this.loaded || this.stale) && !this.pending) {
        void this.load(this.scope)
      }
    } else if (!this.loaded && !this.pending && this.snapshot.error !== null) {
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
          this.detachActiveListeners()
          // Never poison the cache after an initial IPC failure, and release stores
          // whose vault was closed or switched away so evicted vaults never leak.
          if (!this.loaded || this.detachedByVaultSwitch) {
            if (!this.loaded) {
              this.snapshot = getDefaultSnapshot(this.defaults)
            }
            evictStore(this.key, this)
          }
        })
      }
    }
  }

  onVaultStatus(isOpen: boolean, path: string | null): void {
    // During error recovery `stopRetry` owns vault status events so a single open
    // event never triggers duplicate reloads.
    if (this.stopRetry) return
    if (!isOpen) {
      this.stale = true
      this.detachedByVaultSwitch = true
      this.pending = null
      this.detachActiveListeners()
      if (this.listeners.size === 0) evictStore(this.key, this)
      return
    }
    if (this.scope !== null) {
      if (path !== this.scope) {
        this.stale = true
        this.detachedByVaultSwitch = true
        this.pending = null
        this.detachActiveListeners()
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
    this.detachActiveListeners()
    this.pending = null
    this.listeners.clear()
  }

  private attachChangeListener(): void {
    if (this.stopChanges) return
    let active = true
    const unsub = onSettingsChanged((event) => {
      // Guard against both an in-flight `changesFor()` read resolving after detach
      // and another vault's write arriving during the `<Activity>` leaving window.
      if (!active || this.stale) return
      if (event.key === this.group) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the group key identifies the settings patch
        this.applyPatch(event.value as Partial<T>)
      }
    })
    this.stopChanges = () => {
      active = false
      unsub()
    }
  }

  private detachActiveListeners(): void {
    this.stopChanges?.()
    this.stopChanges = null
    this.stopRetry?.()
    this.stopRetry = null
  }

  private async load(openPath: string | null): Promise<void> {
    if (this.scope !== null && this.scope !== openPath) {
      this.pending = null
      return
    }
    const changes: Partial<T> = {}
    this.pending = changes
    this.stale = false
    try {
      const saved = await this.read()
      if (this.pending !== changes) return
      this.stopRetry?.()
      this.stopRetry = null
      this.pending = null
      this.loaded = true
      this.loadedVaultPath = openPath ?? getCachedVaultStatus()?.path ?? null
      this.emit({
        settings: { ...saved, ...changes },
        isLoading: false,
        error: null
      })
    } catch (err) {
      if (this.pending !== changes) return
      this.pending = null
      this.loaded = false
      this.emit({
        settings: this.snapshot.settings,
        isLoading: false,
        error: this.describeError(err)
      })
      if (this.listeners.size === 0) return
      // A deferred open publishes vault status after unlock, not a settings write.
      this.stopRetry ??= onVaultStatusChanged(({ isOpen, path }) => {
        if (!this.stopRetry) return
        if (isOpen) void this.load(path)
        else this.pending = null
      })
    }
  }
}

function getStore<T extends object>(
  scope: string | null,
  group: VaultSettingsGroup,
  defaults: T,
  read: () => Promise<T>,
  describeError: (error: unknown) => string
): VaultSettingsStore<T> {
  const key = storeKey(scope, group)
  const existing = stores.get(key)
  if (existing) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- key pairs the group name with its fixed settings shape T
    return existing as VaultSettingsStore<T>
  }
  const created = new VaultSettingsStore(key, scope, group, defaults, read, describeError)
  stores.set(key, created)
  ensureModuleVaultWatch()
  return created
}

/** Test-only helper to verify evicted vault stores are released. */
export function getVaultSettingsStoreCount(): number {
  return stores.size
}

/** Test-only reset so cached settings and listeners do not leak across tests. */
export function resetVaultSettingsCache(): void {
  for (const store of stores.values()) store.dispose()
  stores.clear()
  stopModuleVaultWatch?.()
  stopModuleVaultWatch = null
}

registerRendererCacheReset(resetVaultSettingsCache)

export function useVaultSettings<T extends object>(
  group: VaultSettingsGroup,
  defaults: T,
  read: () => Promise<T>,
  describeError: (error: unknown) => string = extractErrorMessage
) {
  const scope = useVaultScope()
  const key = storeKey(scope, group)

  // Always resolve the canonical store by `(scope, group)` at call time rather than
  // closing over a store instance, so a fiber preserved across `<Activity>` hide -> reveal
  // attaches to the live store instead of an evicted instance.
  useLayoutEffect(() => {
    getStore(scope, group, defaults, read, describeError).setHandlers(read, describeError)
  }, [scope, group, defaults, read, describeError])

  const subscribe = useCallback(
    (listener: () => void) =>
      getStore(scope, group, defaults, read, describeError).subscribe(listener),
    [scope, group, defaults, read, describeError]
  )

  const getSnapshot = useCallback((): VaultSettingsSnapshot<T> => {
    const existing = stores.get(key)
    if (!existing) return getDefaultSnapshot(defaults)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- key pairs the group name with its fixed settings shape T
    return (existing as VaultSettingsStore<T>).getSnapshot()
  }, [key, defaults])

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const setError = useCallback(
    (error: string | null) => getStore(scope, group, defaults, read, describeError).setError(error),
    [scope, group, defaults, read, describeError]
  )
  const applyPatch = useCallback(
    (patch: Partial<T>) => getStore(scope, group, defaults, read, describeError).applyPatch(patch),
    [scope, group, defaults, read, describeError]
  )

  return {
    settings: snapshot.settings,
    isLoading: snapshot.isLoading,
    error: snapshot.error,
    setError,
    applyPatch
  }
}
