import type { SyncErrorCategory, SyncStatusValue } from './ipc-sync-ops'

// ============================================================================
// Event Channel Constants
// ============================================================================

export const EVENT_CHANNELS = {
  STATUS_CHANGED: 'sync:status-changed',
  ITEM_SYNCED: 'sync:item-synced',
  LINKING_REQUEST: 'sync:linking-request',
  LINKING_APPROVED: 'sync:linking-approved',
  UPLOAD_PROGRESS: 'sync:upload-progress',
  DOWNLOAD_PROGRESS: 'sync:download-progress',
  INITIAL_SYNC_PROGRESS: 'sync:initial-sync-progress',
  QUEUE_CLEARED: 'sync:queue-cleared',
  SESSION_EXPIRED: 'auth:session-expired',
  TOKEN_REFRESHED: 'auth:token-refreshed',
  OTP_DETECTED: 'auth:otp-detected',
  CLOCK_SKEW_WARNING: 'sync:clock-skew-warning',
  OAUTH_CALLBACK: 'auth:oauth-callback',
  OAUTH_ERROR: 'auth:oauth-error',
  ATTACHMENT_UPLOAD_FAILED: 'sync:attachment-upload-failed',
  ATTACHMENT_MATERIALIZED: 'sync:attachment-materialized',
  DEVICE_REMOVED: 'sync:device-removed',
  DEVICE_RENAMED: 'sync:device-renamed',
  LINKING_FINALIZED: 'sync:linking-finalized',
  ITEM_RECOVERED: 'sync:item-recovered',
  ITEM_CORRUPT: 'sync:item-corrupt',
  SECURITY_WARNING: 'sync:security-warning',
  CERTIFICATE_PIN_FAILED: 'sync:certificate-pin-failed',
  VAULT_RECOVERY_NEEDED: 'sync:vault-recovery-needed',
  VAULT_BINDING_CHANGED: 'sync:vault-binding-changed'
} as const

// ============================================================================
// Event Payloads (Main -> Renderer)
// ============================================================================

export interface SyncStatusChangedEvent {
  status: SyncStatusValue
  lastSyncAt?: number
  pendingCount: number
  error?: string
  errorCategory?: SyncErrorCategory
  offlineSince?: number
  /**
   * Name of the note the error is about. Only set for `note_too_large`, where
   * an unnamed "a note is too large" leaves the user with nothing to act on.
   * Optional: an older main process sends none and the renderer falls back to
   * the unnamed message.
   */
  errorNoteTitle?: string
}

export interface ItemSyncedEvent {
  itemId: string
  type: string
  operation: 'push' | 'pull'
  itemOperation?: 'create' | 'update' | 'delete'
}

export interface LinkingRequestEvent {
  sessionId: string
  newDeviceName: string
  newDevicePlatform: string
}

export interface LinkingApprovedEvent {
  sessionId: string
}

/**
 * `status` is the transfer phase ('hashing' | 'encrypting' | 'uploading' |
 * 'waiting_network'), plus the terminal 'completed' and 'failed' that main emits
 * once when the transfer ends. The terminal values are additive to an existing
 * free-form field — the payload shape is unchanged, and a receiver that does not
 * know them simply treats them as one more phase.
 */
export interface UploadProgressEvent {
  attachmentId: string
  /**
   * Additive: the vault-relative file the transfer moves
   * (`attachments/<noteId>/<storedFilename>`), which a file block matches its
   * own file against. Electron's main never sends it; a receiver that does not
   * know it ignores it.
   */
  diskPath?: string
  sessionId: string
  progress: number
  status: string
}

/** Same `status` contract as {@link UploadProgressEvent}; phases are 'downloading' | 'decrypting'. */
export interface DownloadProgressEvent {
  attachmentId: string
  /** Same contract as {@link UploadProgressEvent.diskPath}. */
  diskPath?: string
  progress: number
  status: string
}

/**
 * Additive: `'packs'` (#1840) is emitted only while a fresh device is applying
 * compaction packs, between the bootstrap session opening and the first
 * item-granular pull. Every other phase is unchanged, and a renderer that does
 * not know this value renders it exactly as it renders any other phase — the
 * payload shape did not move.
 */
export type InitialSyncPhase = 'manifest' | 'packs' | 'notes' | 'tasks' | 'attachments' | 'complete'

export interface InitialSyncProgressEvent {
  phase: InitialSyncPhase
  totalItems: number
  processedItems: number
  currentItemType?: string
}

export interface QueueClearedEvent {
  itemCount: number
  duration: number
}

/**
 * 'refresh_rejected' — the server rejected the refresh token itself (401
 * AUTH_INVALID_TOKEN). Unlike 'token_expired' this can never resolve on its
 * own: the client stops refreshing entirely and the user must sign in again.
 * 'credentials_missing' — the keychain holds no refresh token, so there is
 * nothing left to refresh with.
 * 'token_expired' is advisory: the server rejected a refresh but the client
 * keeps retrying, so the session may still recover.
 */
export type SessionExpiredReason =
  | 'token_expired'
  | 'device_revoked'
  | 'server_error'
  | 'refresh_rejected'
  | 'credentials_missing'

export interface SessionExpiredEvent {
  reason: SessionExpiredReason
}

/** Only these reasons end the session. A network failure never sends any. */
export const isSessionEndedReason = (reason: SessionExpiredReason): boolean =>
  reason === 'refresh_rejected' || reason === 'credentials_missing'

export interface OtpDetectedEvent {
  code: string
}

export interface OAuthCallbackEvent {
  code: string
  state: string
}

export interface ClockSkewWarningEvent {
  localTime: number
  serverTime: number
  skewSeconds: number
}

export interface OAuthErrorEvent {
  error: string
}

/**
 * An attachment this device did not have is now on disk.
 *
 * A note that is already open resolved its attachment URLs when its blocks were
 * built, and nothing re-runs that: BlockNote calls `resolveFileUrl` once per
 * block, and the inline PDF preview latches its load error and never retries.
 * So a file that lands a second later is invisible until the whole renderer is
 * torn down — closing the note is not enough, because the editor stays mounted.
 * This is the signal that lets those blocks ask again.
 *
 * Deliberately carries only the note id. The renderer re-resolves whatever that
 * note references rather than matching on a path, so it does not need to agree
 * with main about how a ref maps onto this device's disk.
 */
export interface AttachmentMaterializedEvent {
  noteId: string
}

export interface AttachmentUploadFailedEvent {
  noteId: string
  diskPath: string
  error: string
  /**
   * Why the upload failed, so the renderer can say something actionable instead
   * of the generic "it stays on this device". Optional: an older main process
   * sends this event without it, and the renderer must still handle that.
   */
  errorCategory?: SyncErrorCategory
  /**
   * A localized sentence saying why the file will never upload, shown under the
   * generic message. Optional: only a refused file sets it.
   */
  reason?: string
}

export interface DeviceRevokedEvent {
  unsyncedCount: number
}

export interface DeviceRenamedEvent {
  deviceId: string
  name: string
}

export interface LinkingFinalizedEvent {
  deviceId?: string
  error?: string
}

export interface ItemRecoveredEvent {
  itemId: string
  type: string
}

export interface ItemCorruptEvent {
  itemId: string
  type: string
  error: string
}

export interface SecurityWarningEvent {
  itemId: string
  itemType: string
  signerDeviceId: string
  reason: 'signature_verification_failed'
  attemptCount: number
  permanent: boolean
}

export interface QuarantinedItemInfo {
  itemId: string
  itemType: string
  signerDeviceId: string
  failedAt: number
  attemptCount: number
  lastError: string
  permanent: boolean
}

export interface CertificatePinFailedEvent {
  hostname: string
  actualHash: string
  expectedHashes: string[]
}

/**
 * The local device holds key material that cannot decrypt this vault — its
 * master key no longer matches (`vault-key-mismatch`), or the master key is gone
 * while a verifier still exists (`master-key-missing`). The renderer surfaces a
 * recovery prompt (re-derive the master key from the recovery phrase) rather
 * than a generic sync error. Only emitted for a persistent mismatch, never for
 * a transient unreadable-secret failure (which just retries).
 */
export interface VaultRecoveryNeededEvent {
  reason: 'vault-key-mismatch' | 'master-key-missing'
}
