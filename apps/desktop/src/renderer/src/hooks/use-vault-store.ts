import { getI18n } from 'react-i18next'
import type { VaultConfig } from '@memry/contracts/vault-api'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { registerRendererCacheReset } from '@/lib/renderer-cache-registry'
import { getCachedVaultStatus, setCachedVaultStatus } from '@/lib/vault-status-cache'
import {
  getVaultSwitchState,
  isVaultRevealHeld,
  subscribeVaultSwitchState
} from '@/lib/vault-switch-state'
import {
  type IndexRecoveredEvent,
  type VaultStatus,
  onVaultConfigChanged,
  onVaultError,
  onVaultIndexProgress,
  onVaultIndexRecovered,
  onVaultOpened,
  onVaultStatusEvent,
  vaultService
} from '@/services/vault-service'

const log = createLogger('VaultStore')

const UNSCOPED_KEY = '__unscoped__'

export interface VaultSnapshot {
  status: VaultStatus | null
  config: VaultConfig | null
  isLoading: boolean
  error: string | null
  recoveryInfo: IndexRecoveredEvent | null
}

const DEFAULT_VAULT_SNAPSHOT: VaultSnapshot = {
  status: null,
  config: null,
  isLoading: true,
  error: null,
  recoveryInfo: null
}

// Referentially stable read-only snapshots keyed by cached VaultStatus object so
// `getSnapshot` never mutates `stores` or allocates a new object per render call.
const seededStatusSnapshots = new WeakMap<VaultStatus, VaultSnapshot>()

function getSeededSnapshot(status: VaultStatus): VaultSnapshot {
  let snapshot = seededStatusSnapshots.get(status)
  if (!snapshot) {
    snapshot = {
      status,
      config: null,
      isLoading: false,
      error: null,
      recoveryInfo: null
    }
    seededStatusSnapshots.set(status, snapshot)
  }
  return snapshot
}

function storeKey(scope: string | null): string {
  return scope ?? UNSCOPED_KEY
}

let liveStatus: VaultStatus | null = null
let liveStatusLoaded = false
let inFlightStatus: Promise<VaultStatus> | null = null

let liveConfig: { path: string | null; config: VaultConfig | null; revision: number } | null = null
let inFlightConfig: { promise: Promise<VaultConfig>; revision: number } | null = null
let configRevision = 0

let backendCleanups: Array<() => void> | null = null
let statusListenerLive = false
let statusReadCompletedBeforeListenerLive = false
let statusEventReceived = false
let recoveryClearTimer: ReturnType<typeof setTimeout> | undefined
let globalDetachToken = 0

const stores = new Map<string, VaultScopeStore>()

function activeSubscriberCount(): number {
  let total = 0
  for (const store of stores.values()) total += store.listenerCount
  return total
}

function syncGlobalCachedStatus(candidate: VaultStatus | null): void {
  if (!candidate) return
  if (isVaultRevealHeld()) return
  if (!candidate.isOpen && getVaultSwitchState().pending) return
  setCachedVaultStatus(candidate)
}

function detachBackendListeners(): void {
  if (!backendCleanups) return
  for (const stop of backendCleanups) stop()
  backendCleanups = null
  statusListenerLive = false
  statusReadCompletedBeforeListenerLive = false
  statusEventReceived = false
  clearTimeout(recoveryClearTimer)
  recoveryClearTimer = undefined
}

function attachBackendListeners(): void {
  if (backendCleanups) return
  statusListenerLive = false
  statusReadCompletedBeforeListenerLive = false
  statusEventReceived = false
  backendCleanups = [
    onVaultStatusEvent(
      (next) => {
        statusEventReceived = true
        broadcastStatus(next)
      },
      () => {
        statusListenerLive = true
        if (statusReadCompletedBeforeListenerLive && !statusEventReceived) {
          statusReadCompletedBeforeListenerLive = false
          void vaultService
            .getStatus()
            .then((vaultStatus) => {
              if (backendCleanups) broadcastStatus(vaultStatus)
            })
            .catch((err: unknown) => log.warn('Post-listen vault status refresh failed', err))
        }
      }
    ),
    onVaultIndexProgress(() => {
      // Progress is tracked in status.indexProgress
    }),
    onVaultError((errorMsg) => {
      const message = extractErrorMessage(errorMsg, '')
      for (const store of stores.values()) {
        store.setError(message)
      }
    }),
    onVaultOpened(async (path, read) => {
      await applyConfigPromise(path, read)
    }),
    onVaultConfigChanged((next) => {
      const rev = ++configRevision
      inFlightConfig = null
      const activePath = liveStatus?.path ?? null
      liveConfig = { path: activePath, config: next, revision: rev }
      for (const store of stores.values()) {
        if (store.scope === null || store.scope === activePath || activePath === null) {
          store.setConfig(next)
        }
      }
    }),
    onVaultIndexRecovered((event) => {
      for (const store of stores.values()) {
        store.setRecoveryInfo(event)
      }
      clearTimeout(recoveryClearTimer)
      recoveryClearTimer = setTimeout(() => {
        recoveryClearTimer = undefined
        for (const store of stores.values()) {
          store.setRecoveryInfo(null)
        }
      }, 10000)
    }),
    subscribeVaultSwitchState(() => {
      // Update the global vault-status-cache from `liveStatus` only, never from
      // an outgoing scoped store (whose `latestStatus` still holds the previous vault).
      syncGlobalCachedStatus(liveStatus)
      for (const store of stores.values()) {
        store.flushHeldStatus()
      }
    })
  ]
}

async function applyConfigPromise(
  path: string | null,
  read: Promise<VaultConfig>,
  targetScope?: string | null
): Promise<void> {
  const rev = ++configRevision
  inFlightConfig = { promise: read, revision: rev }
  try {
    const next = await read
    if (rev !== configRevision) return
    if (inFlightConfig?.revision === rev) inFlightConfig = null
    const resolvedPath = path ?? liveStatus?.path ?? null
    liveConfig = { path: resolvedPath, config: next, revision: rev }
    for (const store of stores.values()) {
      if (
        store.scope === null ||
        store.scope === resolvedPath ||
        (targetScope !== undefined && store.scope === targetScope)
      ) {
        store.setConfig(next)
      }
    }
  } catch (err) {
    if (inFlightConfig?.revision === rev) inFlightConfig = null
    throw err
  }
}

function broadcastStatus(next: VaultStatus): void {
  const previous = liveStatus
  liveStatus = next
  liveStatusLoaded = true
  syncGlobalCachedStatus(next)

  if (previous && previous.path !== next.path) {
    if (next.isOpen) {
      void applyConfigPromise(next.path, vaultService.getConfig()).catch((err: unknown) =>
        log.warn('Failed to read the newly opened vault config', err)
      )
    } else {
      configRevision++
      inFlightConfig = null
      liveConfig = { path: null, config: null, revision: configRevision }
      stores.get(UNSCOPED_KEY)?.setConfig(null)
    }
    // Evict unobserved scoped stores belonging to vaults we just left.
    for (const [key, store] of Array.from(stores.entries())) {
      if (store.scope !== null && store.scope !== next.path && store.listenerCount === 0) {
        stores.delete(key)
      }
    }
  } else if (next.isOpen && next.path && liveConfig?.path === null) {
    // Config resolved before initial status; bind it to the opened vault path and deliver
    // to any scoped stores waiting on that path.
    liveConfig = { ...liveConfig, path: next.path }
    for (const store of stores.values()) {
      if (store.scope === next.path) {
        store.setConfig(liveConfig.config)
      }
    }
  }

  for (const store of stores.values()) {
    store.applyStatus(next, { setErrorFromStatus: Boolean(next.error) })
  }
}

function ensureSharedStatus(): Promise<VaultStatus> {
  if (inFlightStatus) return inFlightStatus
  const promise = vaultService
    .getStatus()
    .then((vaultStatus) => {
      if (inFlightStatus === promise) inFlightStatus = null
      if (!statusListenerLive) {
        statusReadCompletedBeforeListenerLive = true
      }
      broadcastStatus(vaultStatus)
      return vaultStatus
    })
    .catch((err: unknown) => {
      if (inFlightStatus === promise) inFlightStatus = null
      throw err
    })
  inFlightStatus = promise
  return promise
}

function ensureSharedConfig(scope: string | null): Promise<void> {
  if (inFlightConfig?.revision === configRevision) {
    return inFlightConfig.promise.then(() => undefined)
  }
  return applyConfigPromise(liveStatus?.path ?? scope, vaultService.getConfig(), scope)
}

export class VaultScopeStore {
  readonly key: string
  readonly scope: string | null
  private snapshot: VaultSnapshot
  private readonly listeners = new Set<() => void>()
  private detachToken = 0
  latestStatus: VaultStatus | null = null

  constructor(key: string, scope: string | null) {
    this.key = key
    this.scope = scope
    const cached = liveStatus ?? getCachedVaultStatus()
    const initialStatus = cached && (scope === null || cached.path === scope) ? cached : null
    const initialConfig =
      liveConfig &&
      liveConfig.config !== null &&
      (scope === null ||
        liveConfig.path === scope ||
        (initialStatus !== null && liveConfig.path === null))
        ? liveConfig.config
        : null
    this.latestStatus = initialStatus
    this.snapshot = {
      status: initialStatus,
      config: initialConfig,
      isLoading: initialStatus === null,
      error: null,
      recoveryInfo: null
    }
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  getSnapshot = (): VaultSnapshot => this.snapshot

  private emit(partial: Partial<VaultSnapshot>): void {
    const next: VaultSnapshot = {
      status: partial.status !== undefined ? partial.status : this.snapshot.status,
      config: partial.config !== undefined ? partial.config : this.snapshot.config,
      isLoading: partial.isLoading !== undefined ? partial.isLoading : this.snapshot.isLoading,
      error: partial.error !== undefined ? partial.error : this.snapshot.error,
      recoveryInfo:
        partial.recoveryInfo !== undefined ? partial.recoveryInfo : this.snapshot.recoveryInfo
    }
    if (
      next.status === this.snapshot.status &&
      next.config === this.snapshot.config &&
      next.isLoading === this.snapshot.isLoading &&
      next.error === this.snapshot.error &&
      next.recoveryInfo === this.snapshot.recoveryInfo
    ) {
      return
    }
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }

  setError(error: string | null): void {
    this.emit({ error })
  }

  setConfig(config: VaultConfig | null): void {
    this.emit({ config })
  }

  setRecoveryInfo(recoveryInfo: IndexRecoveredEvent | null): void {
    this.emit({ recoveryInfo })
  }

  applyStatus(next: VaultStatus, options?: { setErrorFromStatus?: boolean }): void {
    if (this.scope !== null && next.path !== this.scope) return
    this.latestStatus = next
    const errorPatch = options?.setErrorFromStatus
      ? { error: extractErrorMessage(next.error, '') }
      : {}
    if (!next.isOpen && getVaultSwitchState().pending) {
      if (options?.setErrorFromStatus) this.emit(errorPatch)
      return
    }
    if (isVaultRevealHeld()) {
      if (options?.setErrorFromStatus) this.emit(errorPatch)
      return
    }
    this.emit({ status: next, ...errorPatch })
  }

  flushHeldStatus(): void {
    const latest = this.latestStatus
    if (!latest || isVaultRevealHeld()) return
    if (!latest.isOpen && getVaultSwitchState().pending) return
    this.emit({ status: latest })
  }

  subscribe = (listener: () => void): (() => void) => {
    globalDetachToken++
    this.detachToken++
    const wasEmpty = this.listeners.size === 0
    this.listeners.add(listener)
    attachBackendListeners()
    if (wasEmpty) {
      void this.ensureInitialState()
    }

    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0 && this.scope !== null) {
        const localToken = ++this.detachToken
        queueMicrotask(() => {
          if (this.detachToken !== localToken || this.listeners.size > 0) return
          if (stores.get(this.key) === this) stores.delete(this.key)
        })
      }
      if (activeSubscriberCount() === 0) {
        const token = ++globalDetachToken
        queueMicrotask(() => {
          if (globalDetachToken !== token || activeSubscriberCount() > 0) return
          detachBackendListeners()
          liveStatusLoaded = false
          inFlightStatus = null
          inFlightConfig = null
          for (const [k, s] of Array.from(stores.entries())) {
            if (s.listenerCount === 0) stores.delete(k)
          }
        })
      }
    }
  }

  private async ensureInitialState(): Promise<void> {
    const tasks: Array<Promise<unknown>> = []

    if (liveStatusLoaded && liveStatus !== null) {
      if (this.scope === null || liveStatus.path === this.scope) {
        this.applyStatus(liveStatus, { setErrorFromStatus: true })
      }
    } else {
      tasks.push(
        ensureSharedStatus().then((vaultStatus) => {
          if (this.scope === null || vaultStatus.path === this.scope) {
            this.emit({ error: extractErrorMessage(vaultStatus.error, '') })
          }
          return vaultStatus
        })
      )
    }

    const scopeMatchesLive =
      this.scope === null ||
      !liveStatusLoaded ||
      liveStatus === null ||
      liveStatus.path === this.scope

    if (
      liveConfig !== null &&
      (this.scope === null ||
        liveConfig.path === this.scope ||
        (liveStatus?.path === this.scope && liveConfig.path === null))
    ) {
      this.setConfig(liveConfig.config)
    } else if (scopeMatchesLive) {
      tasks.push(ensureSharedConfig(this.scope))
    }

    if (tasks.length === 0) {
      this.emit({ isLoading: false })
      return
    }

    try {
      await Promise.all(tasks)
    } catch (err) {
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadVaultStatus')
      )
      this.emit({ error: message })
    } finally {
      this.emit({ isLoading: false })
    }
  }
}

export function getVaultScopeStore(scope: string | null): VaultScopeStore {
  const key = storeKey(scope)
  const existing = stores.get(key)
  if (existing) return existing
  const created = new VaultScopeStore(key, scope)
  stores.set(key, created)
  return created
}

/**
 * Pure read-only snapshot getter for `useSyncExternalStore` — never mutates `stores`
 * during render and always returns a referentially stable snapshot.
 */
export function getVaultReadSnapshot(scope: string | null): VaultSnapshot {
  const existing = stores.get(storeKey(scope))
  if (existing) return existing.getSnapshot()
  const cached = liveStatus ?? getCachedVaultStatus()
  if (cached && (scope === null || cached.path === scope)) {
    return getSeededSnapshot(cached)
  }
  return DEFAULT_VAULT_SNAPSHOT
}

export function clearVaultConfigInStore(scope: string | null): void {
  configRevision++
  inFlightConfig = null
  liveConfig = { path: null, config: null, revision: configRevision }
  getVaultScopeStore(scope).setConfig(null)
  if (scope !== null) stores.get(UNSCOPED_KEY)?.setConfig(null)
}

export async function updateVaultConfigInStore(
  scope: string | null,
  updates: Partial<VaultConfig>
): Promise<string | null> {
  try {
    const rev = configRevision
    const newConfig = await vaultService.updateConfig(updates)
    if (rev === configRevision) {
      configRevision++
      inFlightConfig = null
      const activePath = liveStatus?.path ?? scope
      liveConfig = { path: activePath, config: newConfig, revision: configRevision }
      for (const store of stores.values()) {
        if (store.scope === null || store.scope === activePath || store.scope === scope) {
          store.setConfig(newConfig)
        }
      }
    }
    return null
  } catch (err) {
    const message = extractErrorMessage(
      err,
      getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToUpdateConfig')
    )
    getVaultScopeStore(scope).setError(message)
    return message
  }
}

export function clearVaultRecoveryInStore(): void {
  clearTimeout(recoveryClearTimer)
  recoveryClearTimer = undefined
  for (const store of stores.values()) {
    store.setRecoveryInfo(null)
  }
}

export function getLatestVaultPath(scope: string | null): string | null {
  return stores.get(storeKey(scope))?.latestStatus?.path ?? liveStatus?.path ?? null
}

/** Test-only helper to inspect active vault scope stores. */
export function getVaultStoreCount(): number {
  return stores.size
}

/** Test-only reset so shared vault status/config and listeners never leak across tests. */
export function resetVaultStoreCache(): void {
  globalDetachToken++
  detachBackendListeners()
  liveStatus = null
  liveStatusLoaded = false
  inFlightStatus = null
  liveConfig = null
  inFlightConfig = null
  configRevision = 0
  stores.clear()
}

registerRendererCacheReset(resetVaultStoreCache)
