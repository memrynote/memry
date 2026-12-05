import type {
  DeviceRevokedEvent,
  LinkingApprovedEvent,
  LinkingRequestEvent,
  SessionExpiredEvent,
  VaultRecoveryNeededEvent
} from '@memry/contracts/ipc-events'
import type {
  RepairDeviceKeysResult,
  ResolveVaultBindingResult,
  VaultBindingChoice,
  VaultBindingState
} from '@memry/contracts/ipc-sync-ops'

import { commands, events } from '../../../generated/bindings'
import { subscribeToEvent } from './tauri-event'

/**
 * The account's side of sync over its Rust commands and events: sign-out, the open vault's
 * account binding, and what sync learns about the session (expiry, revocation, linking).
 */
export const syncAccountService = {
  /** One teardown: sync stops, the keychain and `sync` settings clear, vaults stay. */
  logout: (): Promise<{ success: boolean; keychainWarning?: string }> =>
    commands.syncLogout().then(({ success, keychainWarning }) => ({
      success,
      ...(keychainWarning ? { keychainWarning } : {})
    })),

  /** Restores the device id when the account still lists this device's key, else signs out keeping the master key and the queue. */
  repairDeviceKeys: (): Promise<RepairDeviceKeysResult> => commands.syncRepairDeviceKeys(),

  getVaultBinding: (): Promise<VaultBindingState> => commands.syncGetVaultBinding(),

  resolveVaultBinding: (choice: VaultBindingChoice): Promise<ResolveVaultBindingResult> =>
    commands.syncResolveVaultBinding(choice).then(({ success, state, error }) => ({
      success,
      state,
      ...(error ? { error } : {})
    }))
}

export const onSessionExpired = (callback: (event: SessionExpiredEvent) => void): (() => void) =>
  subscribeToEvent(events.authSessionExpiredEvent, callback)

export const onDeviceRevoked = (callback: (event: DeviceRevokedEvent) => void): (() => void) =>
  subscribeToEvent(events.syncDeviceRemovedEvent, callback)

export const onLinkingRequest = (callback: (event: LinkingRequestEvent) => void): (() => void) =>
  subscribeToEvent(events.syncLinkingRequestedEvent, callback)

export const onLinkingApproved = (callback: (event: LinkingApprovedEvent) => void): (() => void) =>
  subscribeToEvent(events.syncLinkingApprovedEvent, callback)

/** `onListening` runs once the event reaches this page; a decision sent before then reaches nobody. */
export const onVaultBindingChanged = (
  callback: (state: VaultBindingState) => void,
  onListening?: () => void
): (() => void) => subscribeToEvent(events.syncVaultBindingChangedEvent, callback, onListening)

/** The master key cannot decrypt the account's data; the user restores it with the recovery phrase. */
export const onVaultRecoveryNeeded = (
  callback: (event: VaultRecoveryNeededEvent) => void
): (() => void) => subscribeToEvent(events.syncVaultRecoveryNeededEvent, callback)
