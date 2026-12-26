import { useCallback, useSyncExternalStore } from 'react'
import { useVaultScope } from '@/contexts/vault-scope'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { onSettingsChanged } from '@/services/settings-service'
import { subscribeToEvent } from '@/services/tauri-event'
import { onVaultStatusChanged } from '@/services/vault-service'
import { events } from '../../../generated/bindings'

type VaultSettingsGroup = 'general' | 'features'

interface VaultSettingsSnapshot<T extends object> {
  settings: T
  isLoading: boolean
  error: string | null
}

class VaultSettingsStore<T extends object> {
  readonly scope: string | null
  readonly group: VaultSettingsGroup
  private readonly defaults: T
  private read: () => Promise<T>
  private describeError: (error: unknown) => string
  private snapshot: VaultSettingsSnapshot<T>
  private readonly listeners = new Set<() => void>()
  private loaded = false
  private stale = false
  private loadedVaultPath: string | null = null
  // Each read owns the patches that landed after its snapshot, including local saves.
  private pending: Partial<T> | null = null
  private stopChanges: (() => void) | null = null
  private stopRetry: (() => void) | null = null
  private stopVaultWatch: (() => void) | null = null

  constructor(
    scope: string | null,
    group: VaultSettingsGroup,
    defaults: T,
    read: () => Promise<T>,
    describeError: (error: unknown) => string
  ) {
    this.scope = scope
    this.group = group
    this.defaults = defaults
    this.read = read
    this.describeError = describeError
    this.snapshot = { settings: defaults, isLoading: true, error: null }
  }

  updateHandlers(read: () => Promise<T>, describeError: (error: unknown) => string): void {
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
    const wasEmpty = this.listeners.size === 0
    this.listeners.add(listener)
    if (wasEmpty) {
      this.attachActiveListeners()
      if ((!this.loaded || this.stale) && !this.pending) {
        void this.load(this.scope)
      }
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.detachActiveListeners()
        // Never poison the cache after an initial IPC failure; allow next mount to retry.
        if (!this.loaded) {
          this.pending = null
          this.snapshot = { settings: this.defaults, isLoading: true, error: null }
        }
      }
    }
  }

  dispose(): void {
    this.detachActiveListeners()
    this.stopVaultWatch?.()
    this.stopVaultWatch = null
    this.pending = null
    this.listeners.clear()
  }

  private attachActiveListeners(): void {
    this.stopChanges ??= onSettingsChanged((event) => {
      if (event.key === this.group) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the group key identifies the settings patch
        this.applyPatch(event.value as Partial<T>)
      }
    })
    this.stopVaultWatch ??= subscribeToEvent(events.vaultStatusChangedEvent, ({ isOpen, path }) => {
      // During error recovery `stopRetry` owns vault status events so a single open
      // event never triggers duplicate reloads.
      if (this.stopRetry) return
      if (!isOpen) {
        this.stale = true
        this.pending = null
        return
      }
      if (this.scope !== null) {
        if (path !== this.scope) {
          this.stale = true
          this.pending = null
        } else if (this.stale && this.listeners.size > 0) {
          void this.load(path)
        }
        return
      }
      if (this.loadedVaultPath !== path || this.stale) {
        if (this.listeners.size > 0) void this.load(path)
        else this.stale = true
      }
    })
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
      // A deferred open publishes vault status after unlock, not a settings write.
      this.stopRetry ??= onVaultStatusChanged(({ isOpen, path }) => {
        if (!this.stopRetry) return
        if (isOpen) void this.load(path)
        else this.pending = null
      })
    }
  }
}

interface DisposableStore {
  dispose(): void
}

const UNSCOPED_KEY = '__unscoped__'
const stores = new Map<string, DisposableStore>()

function getStore<T extends object>(
  scope: string | null,
  group: VaultSettingsGroup,
  defaults: T,
  read: () => Promise<T>,
  describeError: (error: unknown) => string
): VaultSettingsStore<T> {
  const key = `${scope ?? UNSCOPED_KEY}\0${group}`
  const existing = stores.get(key)
  if (existing) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- key pairs the group name with its fixed settings shape T
    const typed = existing as VaultSettingsStore<T>
    typed.updateHandlers(read, describeError)
    return typed
  }
  const created = new VaultSettingsStore(scope, group, defaults, read, describeError)
  stores.set(key, created)
  return created
}

/** Test-only reset so cached settings and listeners do not leak across tests. */
export function resetVaultSettingsCache(): void {
  for (const store of stores.values()) store.dispose()
  stores.clear()
}

registerRendererCacheReset(resetVaultSettingsCache)

export function useVaultSettings<T extends object>(
  group: VaultSettingsGroup,
  defaults: T,
  read: () => Promise<T>,
  describeError: (error: unknown) => string = extractErrorMessage
) {
  const scope = useVaultScope()
  const store = getStore(scope, group, defaults, read, describeError)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  const setError = useCallback((error: string | null) => store.setError(error), [store])
  const applyPatch = useCallback((patch: Partial<T>) => store.applyPatch(patch), [store])

  return {
    settings: snapshot.settings,
    isLoading: snapshot.isLoading,
    error: snapshot.error,
    setError,
    applyPatch
  }
}
