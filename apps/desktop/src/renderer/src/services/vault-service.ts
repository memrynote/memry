import type {
  AccountVaultInfo,
  VaultStatus as BaseVaultStatus,
  VaultConfig,
  SelectVaultResponse,
  GetVaultsResponse
} from '@memry/contracts/vault-api'
import {
  commands,
  events,
  type GetVaultsResponse as WireVaultsResponse,
  type SelectVaultResponse as WireSelectResponse,
  type VaultInfo as WireVaultInfo,
  type MovesRecovered,
  type VaultNoticeList
} from '../../../generated/bindings'
import { createLogger } from '../lib/logger'
import { registerRendererCacheReset } from '../lib/renderer-cache-registry'
import { subscribeToEvent } from './tauri-event'

const log = createLogger('VaultService')

export interface VaultStatus extends BaseVaultStatus {
  movesRecovered?: MovesRecovered
  notMoved?: string
}

export interface IndexRecoveredEvent {
  reason: 'missing' | 'corrupt'
  filesIndexed: number
  duration: number
}

/** `skip_serializing_if` fields are absent on the wire; the generated type also allows null. */
function toVaultInfo(wire: WireVaultInfo): GetVaultsResponse['vaults'][number] {
  const { vaultUuid, isMissing, accentColor, icon, ...rest } = wire
  return {
    ...rest,
    ...(vaultUuid != null && { vaultUuid }),
    ...(isMissing != null && { isMissing }),
    ...(accentColor != null && { accentColor }),
    ...(icon != null && { icon })
  }
}

function toVaults(wire: WireVaultsResponse): GetVaultsResponse {
  return { ...wire, vaults: wire.vaults.map(toVaultInfo) }
}

function toSelectResponse(wire: WireSelectResponse): SelectVaultResponse {
  const { vault, error, errorCode, ...rest } = wire
  return {
    ...rest,
    vault: vault ? toVaultInfo(vault) : vault,
    ...(error != null && { error }),
    // The Rust side only ever sends the two codes the contract names.
    ...(errorCode === 'already-exists' || errorCode === 'invalid-name' ? { errorCode } : {})
  }
}

/** A Tauri event as the renderer subscribes to it: a synchronous unsubscribe. */
function subscribe<T>(
  event: { listen: (handler: (event: { payload: T }) => void) => Promise<() => void> },
  callback: (payload: T) => void,
  onRegistered?: () => void
): () => void {
  let active = true
  const registered = event.listen((received) => {
    if (active) callback(received.payload)
  })
  registered
    .then(() => {
      if (active) onRegistered?.()
    })
    .catch((error: unknown) => log.warn('vault event subscription failed', error))
  return () => {
    active = false
    void registered.then((unlisten) => unlisten()).catch(() => undefined)
  }
}

/** The open vault's path, which `vault_reveal` takes. */
async function openVaultPath(): Promise<string | null> {
  return (await commands.vaultGetStatus()).path
}

async function readStatus(callback: (status: VaultStatus) => void): Promise<void> {
  try {
    callback(newestStatus(await commands.vaultGetStatus()))
  } catch (error) {
    log.warn('initial vault status failed', error)
  }
}

type WireStatus = Awaited<ReturnType<typeof commands.vaultGetStatus>>

/** The highest-revision status this window received, as an event or as an answer. */
let newest: WireStatus | null = null

registerRendererCacheReset(() => {
  newest = null
})

/**
 * `wire`, unless the window already received a newer status. An answer and the events travel
 * apart, so a status read while a reindex ran can land after the event that ended it, and the
 * palette would say "Indexing…" until the next status (#3967). Rust orders them by revision.
 */
function newestStatus(wire: WireStatus): VaultStatus {
  if (newest === null || wire.revision >= newest.revision) newest = wire
  const { indexBuilt, indexTotal, movesRecovered, notMoved, revision: _revision, ...rest } = newest
  return {
    ...rest,
    ...(indexBuilt != null && { indexBuilt }),
    ...(indexTotal != null && { indexTotal }),
    ...(movesRecovered != null && { movesRecovered }),
    ...(notMoved != null && { notMoved })
  }
}

/**
 * Vault service for the renderer. The picker, the registry, the lifecycle, the config and the
 * sandbox go to the Rust `vault_*` commands.
 */
export const vaultService = {
  /**
   * Select a vault folder. If no path provided, shows folder picker dialog.
   */
  select: (path?: string): Promise<SelectVaultResponse> => {
    return commands.vaultSelect(path ?? null).then(toSelectResponse)
  },

  /**
   * Create `<parentPath>/<name>` as a new folder and open it as the vault.
   */
  create: (parentPath: string, name: string): Promise<SelectVaultResponse> => {
    return commands.vaultCreate(parentPath, name).then(toSelectResponse)
  },

  getDefaultParent: (): Promise<string> => {
    return commands.vaultGetDefaultParent()
  },

  /**
   * Get all known vaults and current vault path.
   */
  getAll: (): Promise<GetVaultsResponse> => {
    return commands.vaultList().then(toVaults)
  },

  /**
   * Get current vault status.
   */
  getStatus: (): Promise<VaultStatus> => {
    return commands.vaultGetStatus().then(newestStatus)
  },

  /**
   * The vault this window was created for, read synchronously. Null on the picker.
   */
  getStartupPath: (): string | null => {
    return window.__MEMRY_STARTUP__?.startupVault ?? null
  },

  /**
   * Get current vault configuration.
   */
  getConfig: (): Promise<VaultConfig> => {
    return commands.vaultGetConfig()
  },

  /**
   * Update vault configuration.
   */
  updateConfig: (config: Partial<VaultConfig>): Promise<VaultConfig> => {
    return commands.vaultUpdateConfig(config)
  },

  /**
   * Close the current vault.
   */
  close: (): Promise<void> => {
    return commands.vaultClose().then(() => undefined)
  },

  /**
   * Switch to a different vault.
   */
  switch: (vaultPath: string): Promise<SelectVaultResponse> => {
    return commands.vaultSwitch(vaultPath).then(toSelectResponse)
  },

  /**
   * "Move this vault now": imports the folder an open refused as not moved, then opens it.
   */
  moveElectron: (vaultPath: string): Promise<SelectVaultResponse> => {
    return commands.vaultMoveElectron(vaultPath).then(toSelectResponse)
  },

  /**
   * Remove a vault from the known list (doesn't delete files).
   */
  remove: (vaultPath: string): Promise<void> => {
    return commands.vaultRemove(vaultPath).then(() => undefined)
  },

  /**
   * Trigger manual reindex of current vault.
   */
  reindex: async (): Promise<void> => {
    await commands.vaultReindex()
  },

  reveal: async (): Promise<void> => {
    const path = await openVaultPath()
    if (path) await commands.vaultReveal(path)
  },

  /**
   * List all vaults in the signed-in account (local + cloud-only).
   */
  listAccount: (): Promise<AccountVaultInfo[]> => {
    return commands.vaultListAccount()
  },

  /**
   * Provision + open a cloud-only vault locally.
   */
  downloadRemote: (vaultUuid: string, parentPath?: string): Promise<SelectVaultResponse> => {
    return commands.vaultDownloadRemote(vaultUuid, parentPath ?? null).then(toSelectResponse)
  },

  /**
   * Purge a vault from the signed-in account. Never touches local files.
   */
  deleteFromAccount: (vaultUuid: string): Promise<void> => {
    return commands.vaultDeleteFromAccount(vaultUuid).then(() => undefined)
  },

  /**
   * Set a listed vault's icon, or reset it to the default with null. Synced
   * account-wide once the vault syncs.
   */
  setIcon: (path: string, icon: string | null): Promise<void> => {
    return commands.vaultSetIcon(path, icon).then(() => undefined)
  },

  /**
   * Generate the sandbox vault when missing, stale or `reset`; resolves to its path.
   */
  prepareSandbox: (reset?: boolean): Promise<{ path: string }> => {
    return commands.vaultPrepareSandbox(reset ?? null)
  }
}

/**
 * Subscribe to vault list display changes (an icon set here or synced in).
 * Returns unsubscribe function.
 */
export function onVaultListChanged(callback: () => void): () => void {
  return subscribe(events.vaultListChangedEvent, () => callback())
}

/**
 * Subscribe to vault status events only, without issuing an extra `vault_get_status` read
 * on registration. Used by the shared `useVault` store, which issues one deduplicated
 * `vault_get_status` read immediately and only re-reads in `onListening` if that initial
 * read settled before the listener went live.
 */
export function onVaultStatusEvent(
  callback: (status: VaultStatus) => void,
  onListening?: () => void
): () => void {
  return subscribe(
    events.vaultStatusChangedEvent,
    (status) => callback(newestStatus(status)),
    onListening
  )
}

/**
 * Subscribe to vault status changes. Events before the subscription are not replayed, so the
 * status is read once after it is registered and delivered as the first update.
 * Returns unsubscribe function.
 */
export function onVaultStatusChanged(callback: (status: VaultStatus) => void): () => void {
  return subscribe(
    events.vaultStatusChangedEvent,
    (status) => callback(newestStatus(status)),
    () => {
      void readStatus(callback)
    }
  )
}

/**
 * Subscribe to the open vault's notices (`vault_notices_list`). The list is read once the
 * subscription is registered and again after each change, so a window that mounts after the
 * open still gets it; an answer older than a later one is dropped.
 * Returns unsubscribe function.
 */
export function onVaultNotices(callback: (list: VaultNoticeList) => void): () => void {
  let asked = 0
  let closed = false
  const read = async (): Promise<void> => {
    const ask = ++asked
    try {
      const list = await commands.vaultNoticesList()
      if (ask === asked && !closed) callback(list)
    } catch (error) {
      log.warn('vault notices read failed', error)
    }
  }
  const unsubscribe = subscribe(
    events.vaultNoticesChangedEvent,
    () => void read(),
    () => void read()
  )
  return () => {
    closed = true
    unsubscribe()
  }
}

/**
 * Subscribe to reindex progress, as the percentage Electron's `vault:index-progress` carried.
 * Returns unsubscribe function.
 */
export function onVaultIndexProgress(
  callback: (progress: number) => void,
  onListening?: () => void
): () => void {
  return subscribeToEvent(
    events.vaultIndexProgressEvent,
    ({ indexBuilt, indexTotal }) =>
      callback(indexTotal === 0 ? 100 : Math.round((indexBuilt * 100) / indexTotal)),
    onListening
  )
}

/**
 * Subscribe to vault errors.
 * Returns unsubscribe function.
 */
export function onVaultError(callback: (error: string) => void): () => void {
  return subscribe(events.vaultErrorEvent, (event) => callback(event.message))
}

// A successful replacement can report the same path with no closed status in between.
// All mounted readers in this window share the picker's post-open read.
type OpenReader = (path: string, read: Promise<VaultConfig>) => Promise<void>
const openReaders = new Set<OpenReader>()

export function onVaultOpened(reader: OpenReader): () => void {
  openReaders.add(reader)
  return () => openReaders.delete(reader)
}

export async function refreshOpenedVault(path: string): Promise<void> {
  const read = vaultService.getConfig()
  await Promise.all([read, ...Array.from(openReaders, (reader) => reader(path, read))])
}

/** Settings saved in any window or changed by the open vault's watcher. */
export function onVaultConfigChanged(callback: (config: VaultConfig) => void): () => void {
  return subscribe(events.vaultConfigChangedEvent, callback)
}

/**
 * Subscribe to vault index recovery events.
 * Fired when index database is automatically rebuilt. The Tauri build reports `missing` for a
 * first open and `corrupt` for a repair; the content rebuild (and its counts) is Step 12's.
 * Returns unsubscribe function.
 */
export function onVaultIndexRecovered(callback: (event: IndexRecoveredEvent) => void): () => void {
  return subscribe(events.vaultIndexRecoveredEvent, (event) =>
    callback({
      reason: event.reason === 'missing' ? 'missing' : 'corrupt',
      filesIndexed: 0,
      duration: 0
    })
  )
}
