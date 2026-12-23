import { ipcMain } from 'electron'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import fs from 'node:fs'
import path from 'node:path'
import sodium from 'libsodium-wrappers-sumo'
import { eq } from 'drizzle-orm'

import { syncDevices } from '@memry/db-schema/schema/sync-devices'
import { KEYCHAIN_ENTRIES } from '@memry/contracts/crypto'
import { SYNC_CHANNELS, SYNC_EVENTS } from '@memry/contracts/ipc-sync'
import {
  UploadAttachmentSchema,
  GetUploadProgressSchema,
  DownloadAttachmentSchema,
  DownloadNoteFilesSchema,
  GetDownloadProgressSchema,
  type DownloadNoteFilesResult,
  type NoteFilesRetry
} from '@memry/contracts/ipc-attachments'

import {
  AttachmentSyncService,
  AttachmentTooLargeError,
  type ProgressCallback,
  type TransferProgress,
  type UploadResult
} from '../sync/attachments'
import { SupersededDownloadError, UnsendableAttachmentError } from '../sync/attachment-errors'
import { classifyError } from '../sync/sync-errors'
import {
  getCachedMaxFileSize,
  invalidateCachedEntitlementLimits
} from '../billing/entitlement-cache'
import { trackMainError } from '../telemetry/diagnostics'
import { UploadQueue } from '../sync/upload-queue'
import {
  placeDownloadedFile,
  recordAttachmentFile,
  recordedFileOf,
  reusableAttachmentIds
} from '../sync/attachment-files'
import { DownloadQueue, DownloadQueueClearedError } from '../sync/download-queue'
import { onBootstrapElevationChange } from '../sync/bootstrap-session'
import { getBootstrapElevationFactor } from '../sync/bootstrap-session-state'
import {
  downloadsInBackground,
  isAttachmentAutoDownloadEnabled
} from '../sync/attachment-download-settings'
import { owedNoteDownloads } from '../sync/owed-note-downloads'
import {
  attachmentEvents,
  type AttachmentDownloadNeededEvent,
  type NoteFileDownload
} from '@memry/sync-client/attachment-events'
import {
  claimRequestedDownload,
  clearAttachmentDownloadFailure,
  holdsDownload,
  markDownloadFailed,
  markDownloadSucceeded,
  markDroppedDownloadOwed,
  missingDownload,
  releaseDownloadAttempt
} from '@memry/sync-client/attachment-download-state'
import type { DrizzleDb } from '@memry/sync-client/item-handlers/types'
import {
  DOWNLOAD_SETTLE_TIMEOUT_MS,
  enqueueUpload,
  clearUpload,
  isLocalOnlyNote,
  markUploadFailed,
  refuseUpload,
  registerAttachmentQueueReset,
  registerOutboxUploader,
  uploadFileState
} from '../sync/attachment-outbox'
import { recordAppWrite } from '../vault/app-writes'
import { applyDownloadedAttachmentName } from '../vault/attachment-rename'
import { releaseAbandonedCaseTwinBytes } from '../vault/case-twin-file'
import { caseTwinLandingFor, landCaseTwinDownload } from '../vault/case-twin-landing'
import { fileTextNoteChanged } from '../file-text'
import { getStatus as getVaultStatus } from '../vault/status'
import {
  recordAttachmentDownloadFailure,
  recordAttachmentUploadFailure,
  reportRefusedUpload
} from '../sync/sync-activity'

import {
  getDevicePublicKey,
  getOrInitializeLocalVaultKey,
  secureCleanup,
  retrieveKey
} from '../crypto'
import { getDatabase, isDatabaseInitialized } from '../database/client'
import { createLogger } from '../lib/logger'
import { recordDownloadedFileSize, recordUploadedFile } from '../sync/note-attachment-metadata'
import { registerManifestChecksumReader, settleBinaryHashCheck } from '../sync/binary-hash-check'
import { registerCommand } from './lib/register-command'
import { getNetworkMonitor } from '../sync/runtime-state'
import {
  oweUnsettledDownloads,
  outlived,
  settleDownloadsWithin,
  trackDownload,
  type SettlingDownload
} from '../sync/settling-downloads'
import { resolveSyncServerUrl } from '@memry/sync-client/sync-server-url'
import { getValidAccessToken } from '../sync/token-manager'
import { getOrCreateVaultUuid } from '../agent/storage/vault-id'
import { getMainI18n } from '../lib/main-i18n'

const logger = createLogger('IPC:Sync:Attachments')

// ============================================================================
// Attachment Service (lazy singleton)
// ============================================================================

let attachmentService: AttachmentSyncService | null = null
let uploadQueue: UploadQueue | null = null
let downloadQueue: DownloadQueue | null = null

// Save-time uploads still running, by note and path, null when the attempt
// ended without one. An outbox re-drive that reaches the same row joins the
// running upload: a second one would put the same file on the server twice
// under two attachment ids.
const savedUploads = new Map<string, Promise<UploadResult | null>>()
const savedUploadKey = (noteId: string, diskPath: string): string => `${noteId}\0${diskPath}`

/**
 * The attachment record tells the backfill which files the server already has
 * (#2651). Never throws: the transfer it records already succeeded.
 */
function recordFile(noteId: string, diskPath: string, attachmentId: string): void {
  const vaultPath = getVaultStatus().path
  if (!vaultPath || !isDatabaseInitialized()) return
  try {
    recordAttachmentFile(getDatabase(), vaultPath, noteId, diskPath, attachmentId)
  } catch (err) {
    logger.warn('Failed to record an attachment file', { noteId, err })
  }
}

/** A file missing while its vault is unreachable was not deleted: its job stays queued. */
function wasDeleted(noteId: string, diskPath: string): boolean {
  const vaultPath = getVaultStatus().path
  if (!vaultPath || !isDatabaseInitialized()) return !fs.existsSync(diskPath)
  return uploadFileState(getDatabase(), vaultPath, { noteId, diskPath }) === 'deleted'
}

/**
 * A pull's request a sync runtime restart dropped: owed, the re-driver asks
 * for it when nothing else does. A row the new runtime wrote keeps its own
 * window, and one it landed or a pull in it holds is not owed. Never throws:
 * the request it settles is already gone.
 */
function oweDownload(noteId: string, attachmentId: string): void {
  if (!isDatabaseInitialized()) return
  try {
    markDroppedDownloadOwed(getDatabase(), noteId, attachmentId)
  } catch (err) {
    logger.warn('Failed to record a dropped download as owed', { noteId, attachmentId, err })
  }
}

function heldAtRecordedPath(noteId: string, attachmentId: string): boolean {
  const vaultPath = getVaultStatus().path
  if (!vaultPath || !isDatabaseInitialized()) return false
  try {
    return recordedFileOf(getDatabase(), vaultPath, noteId, attachmentId) !== null
  } catch (err) {
    logger.warn('Failed to read the recorded attachment file', { noteId, err })
    return false
  }
}

const getOrCreateUploadQueue = (): UploadQueue | null => {
  if (uploadQueue) return uploadQueue
  const service = getOrCreateAttachmentService()
  if (!service) return null
  uploadQueue = new UploadQueue(
    service.uploadAttachment.bind(service),
    getNetworkMonitor() ?? undefined
  )
  return uploadQueue
}

/**
 * Every download — eager pull fan-out, re-driven failures, on-demand IPC and
 * canvas assets — funnels through this one queue, which is what bounds
 * concurrency, paces requests under the server's blob_download bucket and
 * turns a 429 into a single global pause (#1829). Same NetworkMonitor-binding
 * lifetime rules as the upload queue: it must die with the runtime.
 *
 * A live bootstrap session (#1837) multiplies the pacer ceiling by the granted
 * elevation factor; closing/expiring it reverts to the conservative base via
 * the same subscription.
 */
const getOrCreateDownloadQueue = (): DownloadQueue | null => {
  if (downloadQueue) return downloadQueue
  const service = getOrCreateAttachmentService()
  if (!service) return null
  downloadQueue = new DownloadQueue(
    service.downloadAttachment.bind(service),
    getNetworkMonitor() ?? undefined
  )
  downloadQueue.setPaceMultiplier(getBootstrapElevationFactor())
  onBootstrapElevationChange((factor) => downloadQueue?.setPaceMultiplier(factor))
  return downloadQueue
}

/**
 * Wrap a progress sink so it only fires when the broadcast payload would
 * actually change.
 *
 * Progress fires once per chunk: a 500-chunk transfer produced 500 structured
 * clones to every window for ~100 distinct percent values. The payload is only
 * (attachmentId, whole percent, phase), so an event repeating the previous
 * percent AND phase is byte-for-byte what the UI already has — dropping it
 * cannot leave anything stuck. The final 100% still goes out, because the first
 * chunk that rounds to 100 is a change like any other.
 *
 * The dedupe state is created per transfer, never module-level — a shared slot
 * would make two concurrent transfers suppress each other's events.
 */
const throttlePerTransfer = (
  send: (percent: number, progress: TransferProgress) => void
): ProgressCallback => {
  let lastKey: string | null = null
  return (progress) => {
    const percent =
      progress.totalChunks > 0
        ? Math.round((progress.chunksCompleted / progress.totalChunks) * 100)
        : 0
    const key = `${progress.phase}:${percent}`
    if (key === lastKey) return
    lastKey = key
    send(percent, progress)
  }
}

const createUploadProgressBroadcaster = (): ProgressCallback =>
  throttlePerTransfer((percent, progress) => {
    broadcastToAllWindows(SYNC_EVENTS.UPLOAD_PROGRESS, {
      attachmentId: progress.attachmentId,
      sessionId: '',
      progress: percent,
      status: progress.phase
    })
  })

const createDownloadProgressBroadcaster = (): ProgressCallback =>
  throttlePerTransfer((percent, progress) => {
    broadcastToAllWindows(SYNC_EVENTS.DOWNLOAD_PROGRESS, {
      attachmentId: progress.attachmentId,
      progress: percent,
      status: progress.phase
    })
  })

const getOrCreateAttachmentService = (): AttachmentSyncService | null => {
  if (attachmentService) return attachmentService

  attachmentService = new AttachmentSyncService({
    getVaultPath: () => getVaultStatus().path,
    beforeFileLands: async (filePath, attachmentId, sha256, fileOwnerId) => {
      // The note's file may be a peer-replaced one being compared with its attachment (#5608).
      if (fileOwnerId !== undefined) await settleBinaryHashCheck(fileOwnerId)
      const landAt = isDatabaseInitialized()
        ? landCaseTwinDownload(filePath, attachmentId, sha256, fileOwnerId)
        : filePath
      // The downloader renames the verified file in after this returns and
      // reports no landing, so the record stays in flight until it expires.
      recordAppWrite(landAt, { sha256 })
      return landAt
    },
    landingFor: async (filePath, attachmentId, fileOwnerId) => {
      await settleBinaryHashCheck(fileOwnerId)
      return isDatabaseInitialized()
        ? caseTwinLandingFor(filePath, attachmentId, fileOwnerId)
        : filePath
    },
    getMaxFileSize: () => getCachedMaxFileSize(),
    getAccessToken: () => getValidAccessToken(),
    getVaultKey: async () => {
      if (!isDatabaseInitialized()) return null
      const db = getDatabase()
      return getOrInitializeLocalVaultKey(db, getOrCreateVaultUuid(db)).catch(() => null)
    },
    getSigningKeys: async () => {
      const secretKey = await retrieveKey(KEYCHAIN_ENTRIES.DEVICE_SIGNING_KEY)
      if (!secretKey) return null
      const publicKey = getDevicePublicKey(secretKey)
      if (!isDatabaseInitialized()) {
        secureCleanup(secretKey)
        return null
      }
      const db = getDatabase()
      const device = db
        .select({ id: syncDevices.id })
        .from(syncDevices)
        .where(eq(syncDevices.isCurrentDevice, true))
        .get()
      if (!device) {
        secureCleanup(secretKey)
        return null
      }
      return { secretKey, publicKey, deviceId: device.id }
    },
    getDevicePublicKey: async (deviceId: string) => {
      if (!isDatabaseInitialized()) return null
      const db = getDatabase()
      const device = db
        .select({ signingPublicKey: syncDevices.signingPublicKey })
        .from(syncDevices)
        .where(eq(syncDevices.id, deviceId))
        .get()
      if (!device?.signingPublicKey) return null
      // oxlint-disable-next-line import/no-named-as-default-member -- libsodium is CJS whose members fill in at runtime and tests vi.mock the default export; a named import would change the module contract
      return sodium.from_base64(device.signingPublicKey, sodium.base64_variants.ORIGINAL)
    },
    getReusableAttachmentIds: (noteId: string, filePath: string) => {
      const vaultPath = getVaultStatus().path
      if (!vaultPath || !isDatabaseInitialized()) return []
      return reusableAttachmentIds(getDatabase(), vaultPath, noteId, filePath)
    },
    getSyncServerUrl: () => resolveSyncServerUrl()
  })

  return attachmentService
}

/** The server chunk hashes of an attachment, through the shared service (#3015). */
export async function getAttachmentChunkHashes(attachmentId: string): Promise<string[]> {
  const service = getOrCreateAttachmentService()
  if (!service) throw new Error('Sync not initialized')
  return service.chunkHashesOf(attachmentId)
}

/** Whether this device uploaded an attachment, through the shared service (#6721). */
export async function attachmentUploadedHere(attachmentId: string): Promise<boolean> {
  const service = getOrCreateAttachmentService()
  if (!service) throw new Error('Sync not initialized')
  return service.uploadedHere(attachmentId)
}

/**
 * Bound upload/download IO over the SHARED attachment singletons, for the
 * canvas asset service to reuse (no second queue/service). Uploads go through
 * the upload queue (network gating + backoff) and return the full manifest;
 * downloads go through the download queue as 'interactive' (an open canvas is
 * waiting on the bytes), which jumps the background work while still counting
 * against the shared concurrency bound and blob_download pacing. Returns null
 * only if the sync singletons cannot be constructed.
 */
export function getCanvasAssetIO(): {
  uploadAttachment: (canvasId: string, filePath: string) => Promise<UploadResult>
  downloadAttachment: (attachmentId: string, targetPath: string) => Promise<void>
  /**
   * Download into a directory; the file's name comes from the signed manifest.
   * Background work ('eager'), so a user-waiting download still goes first.
   */
  downloadAttachmentIntoDir: (
    ownerId: string,
    attachmentId: string,
    targetDir: string
  ) => Promise<{ filePath: string }>
} | null {
  const queue = getOrCreateUploadQueue()
  const service = getOrCreateAttachmentService()
  if (!queue || !service) return null
  return {
    uploadAttachment: (canvasId, filePath) =>
      queue.enqueue(canvasId, filePath, createUploadProgressBroadcaster()),
    downloadAttachment: async (attachmentId, targetPath) => {
      const dlQueue = getOrCreateDownloadQueue()
      if (!dlQueue) throw new Error('Sync not initialized')
      await dlQueue.enqueue({
        ownerId: attachmentId,
        attachmentId,
        targetPath,
        source: 'interactive'
      })
    },
    downloadAttachmentIntoDir: async (ownerId, attachmentId, targetDir) => {
      const dlQueue = getOrCreateDownloadQueue()
      if (!dlQueue) throw new Error('Sync not initialized')
      const { filePath } = await dlQueue.enqueue({
        ownerId,
        attachmentId,
        targetPath: targetDir,
        targetIsDir: true,
        source: 'eager'
      })
      return { filePath }
    }
  }
}

/**
 * Drop both attachment singletons so the next sync runtime builds them fresh.
 *
 * Nulling `uploadQueue` is not optional bookkeeping: the queue captured
 * `getNetworkMonitor()` at construction and only unsubscribes in `dispose()`, so
 * a queue reused across a runtime restart stays bound to the PREVIOUS,
 * now-stopped NetworkMonitor — whose `online` flag is frozen and which never
 * emits 'status-changed' again. The reconnect wake-up would be dead for the rest
 * of the session. `attachmentService` goes with it because its key/device
 * closures resolve `getDatabase()` lazily, so a carried-over service would sign
 * and encrypt vault A's leftovers with vault B's key.
 *
 * Pending uploads are rejected by `dispose()` rather than carried over. That is
 * deliberate and safe for note attachments: the intent row is persisted to the
 * attachment outbox BEFORE the upload is attempted, the rejection is recorded by
 * `markUploadFailed`, and the next sync runtime re-drives it via
 * `drainAttachmentOutbox()`. Carrying items across would be the actual data bug.
 *
 * Idempotent — the runtime teardown and session teardown both call it.
 * Owes the pull's requests still unsettled while the vault's database is open,
 * then resolves once every download has recorded its outcome, or after
 * `settleWithinMs` (REVIEW-5722).
 */
export function clearAttachmentState(
  settleWithinMs: number = DOWNLOAD_SETTLE_TIMEOUT_MS
): Promise<void> {
  oweUnsettledDownloads()
  if (uploadQueue) {
    uploadQueue.dispose()
    uploadQueue = null
  }
  if (downloadQueue) {
    // Rejects queued items and aborts running ones with
    // DownloadQueueClearedError; the download-needed callback releases their
    // claims instead of recording failures, and owes a pull's request so the
    // re-driver asks for it again.
    downloadQueue.dispose()
    downloadQueue = null
  }
  attachmentService = null
  return settleDownloadsWithin(settleWithinMs)
}

// ============================================================================
// Handler Registration
// ============================================================================

export function registerAttachmentHandlers(): void {
  registerCommand(
    SYNC_CHANNELS.UPLOAD_ATTACHMENT,
    UploadAttachmentSchema,
    async (input) => {
      const token = await getValidAccessToken()
      if (!token) return { success: false, error: getMainI18n().t('errors:auth.notAuthenticated') }

      const queue = getOrCreateUploadQueue()
      if (!queue)
        return { success: false, error: getMainI18n().t('errors:sync.engineNotInitialized') }

      try {
        const result = await queue.enqueue(
          input.noteId,
          input.filePath,
          createUploadProgressBroadcaster()
        )
        return { success: true, attachmentId: result.attachmentId, sessionId: result.sessionId }
      } catch (err) {
        logger.error('Attachment upload failed', err)
        return { success: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    'errors:attachment.uploadFailed'
  )

  registerCommand(
    SYNC_CHANNELS.GET_UPLOAD_PROGRESS,
    GetUploadProgressSchema,
    (input) => {
      const service = getOrCreateAttachmentService()
      if (!service) return null
      const progress = service.getUploadProgress(input.sessionId)
      if (!progress) return null
      return {
        progress:
          progress.totalChunks > 0
            ? Math.round((progress.chunksCompleted / progress.totalChunks) * 100)
            : 0,
        uploadedChunks: progress.chunksCompleted,
        totalChunks: progress.totalChunks,
        status: 'uploading' as const
      }
    },
    'errors:attachment.uploadProgressFailed'
  )

  registerCommand(
    SYNC_CHANNELS.DOWNLOAD_ATTACHMENT,
    DownloadAttachmentSchema,
    async (input) => {
      const token = await getValidAccessToken()
      if (!token) return { success: false, error: getMainI18n().t('errors:auth.notAuthenticated') }

      const queue = getOrCreateDownloadQueue()
      if (!queue)
        return { success: false, error: getMainI18n().t('errors:sync.engineNotInitialized') }

      try {
        const targetPath = input.targetPath ?? ''
        if (!targetPath) return { success: false, error: 'Target path is required' }

        const vaultStatus = getVaultStatus()
        let noteId: string | null = null
        if (vaultStatus.path) {
          const resolved = path.resolve(targetPath)
          const vaultAttachments = path.resolve(vaultStatus.path, 'attachments')
          if (!resolved.startsWith(vaultAttachments + path.sep) && resolved !== vaultAttachments) {
            return {
              success: false,
              error: 'Target path must be within the vault attachments directory'
            }
          }
          const [folder, ...rest] = path.relative(vaultAttachments, resolved).split(path.sep)
          if (rest.length > 0) noteId = folder
        }

        // 'interactive': the renderer is waiting on this file, so it goes ahead
        // of eager/re-driven work — but still inside the shared concurrency
        // bound and pacing, and it always runs regardless of the on-demand-only
        // toggle (this IS the on-demand path).
        const result = await queue.enqueue({
          ownerId: input.attachmentId,
          attachmentId: input.attachmentId,
          targetPath,
          source: 'interactive',
          onProgress: createDownloadProgressBroadcaster()
        })
        // A file in attachments/<noteId>/ is that note's: without the record
        // the backfill reads it as new and uploads a second copy.
        if (noteId) recordFile(noteId, result.filePath, input.attachmentId)
        return { success: true, filePath: result.filePath }
      } catch (err) {
        logger.error('Attachment download failed', err)
        trackMainError('sync_attachments', 'attachment_download_failed', err)
        return { success: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    'errors:attachment.downloadFailed'
  )

  registerCommand(
    SYNC_CHANNELS.GET_DOWNLOAD_PROGRESS,
    GetDownloadProgressSchema,
    (input) => {
      const service = getOrCreateAttachmentService()
      if (!service) return null
      const progress = service.getDownloadProgress(input.attachmentId)
      if (!progress) return null
      return {
        progress:
          progress.totalChunks > 0
            ? Math.round((progress.chunksCompleted / progress.totalChunks) * 100)
            : 0,
        downloadedChunks: progress.chunksCompleted,
        totalChunks: progress.totalChunks,
        status: 'downloading' as const
      }
    },
    'errors:attachment.downloadProgressFailed'
  )

  // Auto-download off: the pull left the note's files on the server, and
  // opening the note is what fetches them (#5616). The renderer waits for the
  // outcome to show progress and any failure.
  registerCommand(
    SYNC_CHANNELS.DOWNLOAD_NOTE_FILES,
    DownloadNoteFilesSchema,
    async ({ noteId }): Promise<DownloadNoteFilesResult> => {
      const vaultPath = getVaultStatus().path
      if (!vaultPath || !isDatabaseInitialized()) return { success: true }
      const db = getDatabase()
      const owed = owedNoteDownloads(db, vaultPath, noteId, getNetworkMonitor() !== null)
      // Read whatever the setting: a binary note whose file the server lost
      // before it ever landed would otherwise open as an empty page.
      const gone = owed.filter((file) => missingDownload(db, noteId, file.attachmentId) === 'gone')
      // On: the pull already asked for every other file in the background.
      const wanted = isAttachmentAutoDownloadEnabled(db)
        ? []
        : owed.filter((file) => !gone.includes(file))
      const failures = [
        ...gone.map(() => notOnServer('gone')),
        ...(wanted.length > 0 ? await requestNoteFiles(db, wanted) : [])
      ]
      // While any file can still arrive, the failure says how.
      const shown = failures.find((failure) => failure.retry !== 'none') ?? failures[0]
      return shown ? { success: false, ...shown } : { success: true }
    },
    'errors:attachment.downloadFailed'
  )

  // The sync runtime owns the queue's lifetime (it owns the NetworkMonitor the
  // queue binds to), so hand it the disposer to call on every teardown.
  registerAttachmentQueueReset(clearAttachmentState)

  registerOutboxUploader(
    async (noteId, diskPath) => {
      const running = savedUploads.get(savedUploadKey(noteId, diskPath))
      if (running) {
        // The save path records success and failure alike. Null from it means
        // it never uploaded (no token), so the drain does.
        const joined = await running.catch(() => undefined)
        if (joined !== null) return null
      }
      const queue = getOrCreateUploadQueue()
      if (!queue) throw new Error('Sync not initialized')
      let result: UploadResult
      try {
        result = await queue.enqueue(noteId, diskPath, createUploadProgressBroadcaster())
      } catch (err) {
        // The drain drops the row; the user still learns why.
        if (err instanceof UnsendableAttachmentError) reportRefusedUpload(noteId, diskPath, err)
        throw err
      }
      return { attachmentId: result.attachmentId, sha256: result.manifest.checksum }
    },
    () => getDatabase(),
    async (noteId, uploaded, diskPath) => {
      if (await recordUploadedFile(noteId, uploaded.attachmentId, uploaded.sha256)) {
        recordFile(noteId, diskPath, uploaded.attachmentId)
      }
    }
  )
  registerManifestChecksumReader({
    checksumOf: async (attachmentId, net) => {
      const service = getOrCreateAttachmentService()
      if (!service) throw new Error('Sync not initialized')
      return service.checksumOf(attachmentId, net)
    },
    // The read spends the server's blob_download budget, which the downloads pace.
    pace: async () => {
      const queue = getOrCreateDownloadQueue()
      if (!queue) throw new Error('Sync not initialized')
      await queue.pace()
    }
  })

  attachmentEvents.onSaved(({ noteId, diskPath }) => {
    void (async () => {
      // Persist intent BEFORE attempting: if the upload fails or the app quits
      // mid-transfer, the outbox row survives and the sync runtime's re-drive
      // retries it — previously a failed upload was logged and lost forever.
      if (isDatabaseInitialized()) {
        try {
          enqueueUpload(getDatabase(), noteId, diskPath)
        } catch (outboxErr) {
          logger.warn('Failed to persist attachment upload intent', { noteId, err: outboxErr })
        }
      }

      // Registered before the token wait, so a re-drive in that window joins it.
      const key = savedUploadKey(noteId, diskPath)
      const upload = (async (): Promise<UploadResult | null> => {
        // No sync runtime: the vault is held (kept local, another account's)
        // or sync has not started. The row waits for the runtime's re-drive.
        if (!getNetworkMonitor()) return null
        // A local-only note keeps its files on the device; the row stays queued.
        if (isDatabaseInitialized() && isLocalOnlyNote(getDatabase(), noteId)) return null
        if (!(await getValidAccessToken())) return null
        const queue = getOrCreateUploadQueue()
        return queue ? queue.enqueue(noteId, diskPath, createUploadProgressBroadcaster()) : null
      })()
      savedUploads.set(key, upload)
      try {
        const result = await upload
        if (!result) return
        if (isDatabaseInitialized()) {
          if (await recordUploadedFile(noteId, result.attachmentId, result.manifest.checksum)) {
            recordFile(noteId, diskPath, result.attachmentId)
          }
          // Outbox cleanup must never turn a successful upload into a failure.
          try {
            clearUpload(getDatabase(), noteId, diskPath)
          } catch (outboxErr) {
            logger.warn('Failed to clear attachment upload intent', { noteId, err: outboxErr })
          }
        }
      } catch (err) {
        // Deleted while the upload waited: drop the job, there is nothing to
        // retry and no failure to show.
        if (wasDeleted(noteId, diskPath)) {
          logger.info('Dropped the upload of a deleted attachment', { noteId })
          if (isDatabaseInitialized()) {
            try {
              clearUpload(getDatabase(), noteId, diskPath)
            } catch (outboxErr) {
              logger.warn('Failed to clear attachment upload intent', { noteId, err: outboxErr })
            }
          }
          return
        }
        // An empty file (#3414) or text in a media file (#5415) fails
        // identically on every retry: drop the row and remember the refusal,
        // so the backfill does not offer the unchanged file again (#5606).
        if (err instanceof UnsendableAttachmentError) {
          logger.info('Dropped an attachment upload that cannot succeed', {
            noteId,
            reason: err.name
          })
          if (isDatabaseInitialized()) {
            try {
              refuseUpload(getDatabase(), noteId, diskPath)
            } catch (outboxErr) {
              logger.warn('Failed to record a refused attachment upload', {
                noteId,
                err: outboxErr
              })
            }
          }
          reportRefusedUpload(noteId, diskPath, err)
          return
        }
        const message = err instanceof Error ? err.message : 'Unknown error'
        // Classify here: this is the only path that raises the plan preflight's
        // AttachmentTooLargeError, and nothing else on it ever calls
        // classifyError — so without this the `file_too_large` category never
        // reaches a user and they just get the generic "stays on this device".
        const { category } = classifyError(err)
        logger.error('Attachment upload failed', { noteId, diskPath, error: message, category })
        if (isDatabaseInitialized()) {
          try {
            markUploadFailed(getDatabase(), noteId, diskPath, message)
          } catch (outboxErr) {
            logger.warn('Failed to record attachment upload failure', { noteId, err: outboxErr })
          }
        }
        // electron-log alone kept this outage invisible for 58 days — the only
        // reason it surfaced was a server-side 413. Route it to telemetry too so
        // an attachment outage is visible from the client side.
        // A revoked device is already reported once by the engine (#3414).
        if (category !== 'device_revoked') {
          trackMainError('sync_attachments', 'attachment_upload_failed', err)
        }

        // The SERVER rejected on its own file-size limit, which means our cached
        // limit disagrees with the authority. Drop it so the next preflight has
        // no opinion and defers to the server instead of repeating a wrong call.
        // A local preflight rejection proves nothing about the server, so it must
        // not invalidate anything.
        //
        // The instanceof check is what separates the two: a local block and a
        // server 413 both classify as `file_too_large`, but only the local one is
        // an AttachmentTooLargeError. This relies on the invariant that
        // AttachmentTooLargeError is thrown ONLY outside any withRetry wrapper (it
        // is — the preflight throws before the first chunked request), so it is
        // never dead-lettered. Were it thrown inside retry, classifyError would
        // unwrap the DeadLetterError to file_too_large while `err` stayed a
        // DeadLetterError, and this guard would wrongly invalidate on a local block.
        if (category === 'file_too_large' && !(err instanceof AttachmentTooLargeError)) {
          logger.warn('Server rejected on plan file size — invalidating cached plan limits', {
            noteId
          })
          invalidateCachedEntitlementLimits()
        }

        recordAttachmentUploadFailure(diskPath, category, message)

        broadcastToAllWindows(SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED, {
          noteId,
          diskPath,
          error: message,
          errorCategory: category
        })
      } finally {
        if (savedUploads.get(key) === upload) savedUploads.delete(key)
      }
    })()
  })

  attachmentEvents.onDownloadNeeded((event) => {
    // Only the OUTCOME may settle the guard. The requester marks the attempt
    // in flight before emitting, so every exit from here has to either record
    // a result or release the claim — otherwise the attachment is never asked
    // for again for the life of the process.
    //
    // On-demand-only mode: background downloads (pull fan-out and re-drive
    // both arrive through this event) are suppressed, except the bytes a
    // held binary note file waits for. Releasing the claim — not recording
    // an outcome — keeps the attachment requestable the moment the toggle
    // flips back or the note is opened (DOWNLOAD_NOTE_FILES). Released before
    // the token wait, so an open never waits on a claim that downloads nothing.
    if (
      isDatabaseInitialized() &&
      !downloadsInBackground(getDatabase(), event.noteId, !!event.intoDir)
    ) {
      releaseDownloadAttempt(event.claim)
      return
    }
    void trackDownload(event, 'eager', async (download) => {
      const token = await getValidAccessToken()
      // Its vault closed during the wait, which owed it.
      if (outlived(download)) return null
      // The sync runtime restarted during the wait, and whoever asks in the new
      // one holds the download: asking too would count the server's 404 twice.
      if (!holdsDownload(event.claim)) {
        oweDownload(event.noteId, event.attachmentId)
        return null
      }
      if (!token) {
        releaseDownloadAttempt(event.claim)
        return null
      }
      return downloadAndRecord(event, download)
    })
  })
}

/** Why a file an open asked for did not arrive, and what can still bring it. */
interface NoteFileFailure {
  error: string
  retry: NoteFilesRetry
}

/**
 * The server answered 404 for the file: no probe until its window opens, so
 * Try again cannot help. `gone` once it answered so MISSING_PROBE_LIMIT times.
 */
function notOnServer(missing: 'gone' | 'missing'): NoteFileFailure {
  const key = missing === 'gone' ? 'downloadGone' : 'downloadMissing'
  return { error: getMainI18n().t(`errors:attachment.${key}`), retry: 'none' }
}

/** Download the files an open is waiting on, each on its own claim. */
async function requestNoteFiles(
  db: DrizzleDb,
  files: NoteFileDownload[]
): Promise<NoteFileFailure[]> {
  // No sync runtime: the vault is held (kept local, another account's), the
  // plan has no sync, or sync has not started. The server would refuse, so it
  // is not asked, the same as the save-time upload above. The open asks again
  // once sync runs.
  if (!getNetworkMonitor()) {
    return [
      { error: getMainI18n().t('errors:attachment.downloadNeedsSync'), retry: 'whenSyncRuns' }
    ]
  }
  if (!(await getValidAccessToken())) {
    return [{ error: getMainI18n().t('errors:auth.notAuthenticated'), retry: 'now' }]
  }
  const failures = await Promise.all(
    files.map(async (file): Promise<NoteFileFailure | null> => {
      const claim = claimRequestedDownload(db, file.noteId, file.attachmentId)
      // No claim: already on its way (its landing re-renders the note), landed,
      // or a 404 inside its window, read below.
      const request = claim ? { ...file, claim } : null
      const error = request
        ? await trackDownload(request, 'interactive', (download) =>
            downloadAndRecord(request, download)
          )
        : null
      const missing = missingDownload(db, file.noteId, file.attachmentId)
      if (missing) return notOnServer(missing)
      return error === null ? null : { error, retry: 'now' }
    })
  )
  return failures.filter((failure) => failure !== null)
}

/**
 * Download one file a note names and settle the claim its requester holds:
 * every exit records an outcome or releases the claim. Resolves with the
 * failure's message, or null when nothing is left to report.
 *
 * Invariant (VERIFY-5722): a download that outlives its wait or its session
 * records no outcome: every await of its settle runs before one last
 * outlived() check, and nothing between that check and its last write awaits.
 */
async function downloadAndRecord(
  {
    noteId,
    attachmentId,
    diskPath,
    intoDir,
    sizeHint,
    recencyHint,
    landed,
    claim
  }: AttachmentDownloadNeededEvent,
  download: SettlingDownload
): Promise<string | null> {
  const { source } = download
  const writesNothing = (): null => {
    logger.info('A download outlived its vault; it records nothing', { noteId, attachmentId })
    return null
  }
  // This device uploaded the file from where it lives (an embed from
  // outside the note's folder): a download would only duplicate it.
  if (intoDir && heldAtRecordedPath(noteId, attachmentId)) {
    markDownloadSucceeded(getDatabase(), noteId, attachmentId)
    return null
  }

  const queue = getOrCreateDownloadQueue()
  if (!queue) {
    releaseDownloadAttempt(claim)
    return getMainI18n().t('errors:sync.engineNotInitialized')
  }
  try {
    // Both paths FEED THE QUEUE instead of firing a download directly:
    // the queue owns concurrency, pacing, the global 429 pause and the
    // hybrid priority ordering (recently-used + small first).
    const result = await queue.enqueue({
      ownerId: noteId,
      attachmentId,
      targetPath: diskPath,
      ...(intoDir ? { targetIsDir: true } : { fileOwnerId: noteId }),
      source,
      ...(sizeHint !== undefined ? { sizeHint } : {}),
      ...(recencyHint !== undefined ? { recencyHint } : {})
    })
    if (outlived(download)) return writesNothing()
    let placed = result.filePath
    // The manifest froze this file's name at upload, so a device that
    // materializes it after an in-app rename (#1714) gets the OLD name.
    // The note body is the authority — rename to what it asks for before
    // anything is told the file exists.
    if (intoDir && isDatabaseInitialized()) {
      const vaultPath = getVaultStatus().path
      if (vaultPath) {
        placed = await placeDownloadedFile(getDatabase(), vaultPath, noteId, result.filePath)
      }
      placed = await applyDownloadedAttachmentName(noteId, placed)
    }
    // Embedded attachments land inside attachments/<noteId>/ — the note's
    // own fileSize (a binary-note concept) must not be overwritten by them.
    const size = intoDir ? null : (await fs.promises.stat(result.filePath)).size
    // VERIFY-5722R2: no await between this check and the writes below, so a
    // cut can never land after the owed row is cleared and before the outcome.
    if (outlived(download)) return writesNothing()
    markDownloadSucceeded(isDatabaseInitialized() ? getDatabase() : null, noteId, attachmentId)
    download.recorded = true
    if (intoDir) recordFile(noteId, placed, attachmentId)
    // The bytes are on disk now, but a note that is already open resolved
    // its attachment URLs when its blocks were built and never asks again.
    // Without this the file is invisible until the app is restarted —
    // reopening the note does not help, the editor never unmounts.
    broadcastToAllWindows(SYNC_EVENTS.ATTACHMENT_MATERIALIZED, { noteId })
    if (size !== null) {
      if (isDatabaseInitialized()) {
        recordDownloadedFileSize(noteId, attachmentId, size, result.manifest.checksum)
      }
      landed?.(() => outlived(download))
    }
    // The note was indexed before its file existed; text search reads a
    // PDF or image only once it is on disk.
    fileTextNoteChanged(noteId)
    return null
  } catch (err) {
    if (outlived(download)) {
      releaseDownloadAttempt(claim)
      return writesNothing()
    }
    download.recorded = true
    if (err instanceof SupersededDownloadError) {
      // A newer record named another attachment while this one
      // downloaded (#5580), or the note's row is gone (REVIEW-5662):
      // nothing is owed for it any more.
      logger.info('Dropped a download its note no longer names', { noteId, attachmentId })
      releaseDownloadAttempt(claim)
      if (isDatabaseInitialized()) {
        clearAttachmentDownloadFailure(getDatabase(), noteId, attachmentId)
      }
      return null
    }
    if (err instanceof DownloadQueueClearedError) {
      // Queue torn down (vault switch / runtime restart) before the transfer
      // finished. Not an outcome: release the claim and record no failure.
      // The new runtime's pull starts from its cursor and, with auto-download
      // on, an open asks for nothing, so a pull's request is owed (#5697).
      releaseDownloadAttempt(claim)
      if (source === 'eager') oweDownload(noteId, attachmentId)
      return null
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    // A 404 means the server does not have this attachment and never will:
    // persist that so the request is not replayed on every launch. Anything
    // else keeps its retry, on a backoff.
    const reason = markDownloadFailed(
      isDatabaseInitialized() ? getDatabase() : null,
      noteId,
      attachmentId,
      err
    )
    if (reason === 'missing' && isDatabaseInitialized()) {
      releaseAbandonedCaseTwinBytes(getDatabase(), noteId, attachmentId)
    }
    logger.error('Attachment download failed', {
      noteId,
      attachmentId,
      diskPath,
      reason,
      error: message
    })
    // Mirrors the upload path above — a download-side outage (auth, R2,
    // decrypt) must not repeat the 58-day blindness the upload path had.
    trackMainError('sync_attachments', 'attachment_download_failed', err)
    recordAttachmentDownloadFailure(diskPath, message)
    broadcastToAllWindows(SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED, {
      noteId,
      diskPath,
      error: message
    })
    return message
  }
}

export function unregisterAttachmentHandlers(): void {
  registerOutboxUploader(null, null, null)
  registerManifestChecksumReader(null)
  registerAttachmentQueueReset(null)
  void clearAttachmentState()
  attachmentEvents.removeAllListeners('saved')
  attachmentEvents.removeAllListeners('download-needed')

  ipcMain.removeHandler(SYNC_CHANNELS.UPLOAD_ATTACHMENT)
  ipcMain.removeHandler(SYNC_CHANNELS.GET_UPLOAD_PROGRESS)
  ipcMain.removeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT)
  ipcMain.removeHandler(SYNC_CHANNELS.GET_DOWNLOAD_PROGRESS)
  ipcMain.removeHandler(SYNC_CHANNELS.DOWNLOAD_NOTE_FILES)
}
