import {
  EmptyAttachmentError,
  SupersededDownloadError,
  TextInMediaFileError
} from '../sync/attachment-errors'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { invokeHandler, mockIpcMain, resetIpcMocks } from '@tests/utils/mock-ipc'
import { SYNC_CHANNELS, SYNC_EVENTS } from '@memry/contracts/ipc-sync'
import type * as HttpClientModule from '../sync/http-client'
import type * as AttachmentOutboxModule from '../sync/attachment-outbox'
import type * as AttachmentDownloadStateModule from '@memry/sync-client/attachment-download-state'

// ============================================================================
// Mocks
// ============================================================================

const attachmentMocks = vi.hoisted(() => ({
  sent: [] as Array<{ channel: string; payload: unknown }>,
  stat: vi.fn(),
  existsSync: vi.fn(),
  service: {
    uploadAttachment: vi.fn(),
    downloadAttachment: vi.fn(),
    getUploadProgress: vi.fn(),
    getDownloadProgress: vi.fn(),
    setProgressCallback: vi.fn(),
    checksumOf: vi.fn(),
    uploadedHere: vi.fn()
  },
  queue: {
    enqueue: vi.fn(),
    dispose: vi.fn()
  }
}))

vi.mock('node:fs', () => ({
  default: {
    existsSync: attachmentMocks.existsSync,
    promises: {
      stat: attachmentMocks.stat
    }
  }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: unknown) => {
      mockIpcMain.handle(channel, handler as Parameters<typeof mockIpcMain.handle>[1])
    }),
    removeHandler: vi.fn((channel: string) => {
      mockIpcMain.removeHandler(channel)
    })
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => [
      {
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, payload: unknown) =>
            attachmentMocks.sent.push({ channel, payload })
        }
      }
    ])
  },
  net: { fetch: vi.fn() }
}))

// The real electron-store is never touched in tests; the entitlement cache reads
// and writes through this fake so the plan-limit invalidation can be asserted.
const storeData = vi.hoisted(() => ({ sync: {} as Record<string, unknown> }))
vi.mock('../store', () => ({
  store: {
    get: (key: string) => (storeData as unknown as Record<string, unknown>)[key],
    set: (key: string, value: unknown) => {
      ;(storeData as unknown as Record<string, unknown>)[key] = value
    }
  }
}))

// Keep the REAL AttachmentTooLargeError class identity. `classifyError` narrows
// with `instanceof` against the class from http-client, so a stand-in here would
// silently classify as `unknown` and the test would prove nothing.
vi.mock('../sync/attachments', async () => {
  const actual = await vi.importActual<typeof HttpClientModule>('../sync/http-client')
  return {
    AttachmentSyncService: vi.fn().mockImplementation(function AttachmentSyncServiceMock() {
      return attachmentMocks.service
    }),
    AttachmentTooLargeError: actual.AttachmentTooLargeError
  }
})

vi.mock('../sync/upload-queue', () => ({
  UploadQueue: vi.fn().mockImplementation(function UploadQueueMock() {
    return attachmentMocks.queue
  })
}))

// The outbox uploader is only reachable as a registered callback. Keep the real
// module and just record what gets registered, so the uploader's own progress
// wiring can be driven directly.
type OutboxUploader = Parameters<typeof AttachmentOutboxregisterOutboxUploader>[0]
const outboxUploaders = vi.hoisted(() => [] as OutboxUploader[])
const outboxRecorders = vi.hoisted(
  () => [] as Parameters<typeof AttachmentOutboxregisterOutboxUploader>[2][]
)
vi.mock('../sync/attachment-outbox', async (importOriginal) => {
  const actual = await importOriginal<typeof AttachmentOutboxModule>()
  return {
    ...actual,
    clearUpload: vi.fn(actual.clearUpload),
    isLocalOnlyNote: vi.fn(() => false),
    markUploadFailed: vi.fn(actual.markUploadFailed),
    refuseUpload: vi.fn(actual.refuseUpload),
    registerOutboxUploader: (...args: Parameters<typeof actual.registerOutboxUploader>): void => {
      outboxUploaders.push(args[0])
      outboxRecorders.push(args[2])
      actual.registerOutboxUploader(...args)
    }
  }
})

const mockOnSaved = vi.fn()
const mockOnDownloadNeeded = vi.fn()
const mockRemoveAll = vi.fn()
vi.mock('@memry/sync-client/attachment-events', () => ({
  attachmentEvents: {
    onSaved: (fn: unknown) => mockOnSaved(fn),
    onDownloadNeeded: (fn: unknown) => mockOnDownloadNeeded(fn),
    removeAllListeners: (evt: string) => mockRemoveAll(evt)
  }
}))

vi.mock('@memry/sync-client/attachment-download-state', async (importOriginal) => {
  const actual = await importOriginal<typeof AttachmentDownloadStateModule>()
  return {
    ...actual,
    markDownloadSucceeded: vi.fn(actual.markDownloadSucceeded),
    clearAttachmentDownloadFailure: vi.fn()
  }
})

vi.mock('../sync/crdt-network-update', async () => await import('../sync/crdt-writeback'))
vi.mock('../sync/crdt-writeback-port', async () => {
  const writeback = await import('../sync/crdt-writeback')
  return { crdtWriteback: () => writeback }
})
vi.mock('../sync/crdt-writeback', () => ({}))

// The eager download-needed gate reads this from the sync layer; flip it in
// tests that exercise the on-demand-only mode.
const autoDownloadSettings = vi.hoisted(() => ({ enabled: true }))
vi.mock('../sync/attachment-download-settings', () => ({
  downloadsInBackground: vi.fn(() => autoDownloadSettings.enabled),
  isAttachmentAutoDownloadEnabled: vi.fn(() => autoDownloadSettings.enabled)
}))

const mockApplyDownloadedAttachmentName = vi.hoisted(() =>
  vi.fn(async (_noteId: string, placed: string) => placed)
)
vi.mock('../vault/case-twin-file', () => ({
  releaseAbandonedCaseTwinBytes: vi.fn()
}))
vi.mock('../vault/case-twin-landing', () => ({
  landCaseTwinDownload: vi.fn((filePath: string) => filePath)
}))
vi.mock('../vault/attachment-rename', () => ({
  applyDownloadedAttachmentName: (...args: unknown[]) => mockApplyDownloadedAttachmentName(...args)
}))

vi.mock('../vault/status', async () => await import('../vault/index'))
vi.mock('../vault/index', () => ({
  getStatus: vi.fn().mockReturnValue({ path: null })
}))

const mockFileTextNoteChanged = vi.hoisted(() => vi.fn())
vi.mock('../file-text', () => ({
  fileTextNoteChanged: (...args: unknown[]) => mockFileTextNoteChanged(...args)
}))

vi.mock('../crypto', () => ({
  getDevicePublicKey: vi.fn(() => new Uint8Array(32)),
  getOrInitializeLocalVaultKey: vi.fn().mockResolvedValue(new Uint8Array(32)),
  secureCleanup: vi.fn(),
  retrieveKey: vi.fn().mockResolvedValue(new Uint8Array(64))
}))

vi.mock('../agent/storage/vault-id', () => ({
  getOrCreateVaultUuid: vi.fn(() => 'vault-1')
}))

vi.mock('../database/client', () => ({
  getDatabase: vi.fn(),
  isDatabaseInitialized: vi.fn().mockReturnValue(false)
}))

vi.mock('../lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

vi.mock('../sync/note-attachment-metadata', () => ({
  recordDownloadedFileSize: vi.fn(),
  recordUploadedFile: vi.fn(async () => true)
}))

vi.mock('../sync/binary-hash-check', () => ({
  registerManifestChecksumReader: vi.fn(),
  settleBinaryHashCheck: vi.fn(async () => {})
}))

const mockRecordAttachmentFile = vi.hoisted(() => vi.fn())
const mockRecordedFileOf = vi.hoisted(() => vi.fn((): string | null => null))
const mockPlaceDownloadedFile = vi.hoisted(() =>
  vi.fn(async (_db: unknown, _vault: string, _noteId: string, file: string) => file)
)
vi.mock('../sync/attachment-files', () => ({
  placeDownloadedFile: (...args: Parameters<typeof mockPlaceDownloadedFile>) =>
    mockPlaceDownloadedFile(...args),
  recordAttachmentFile: (...args: unknown[]) => mockRecordAttachmentFile(...args),
  recordedFileOf: (...args: unknown[]) => mockRecordedFileOf(...args),
  reusableAttachmentIds: () => []
}))

vi.mock('../sync/runtime-state', () => ({
  getNetworkMonitor: vi.fn().mockReturnValue(null)
}))

vi.mock('../sync/token-manager', () => ({
  getValidAccessToken: vi.fn().mockResolvedValue(null)
}))

vi.mock('libsodium-wrappers-sumo', () => ({
  default: {
    from_base64: vi.fn(() => new Uint8Array(32)),
    to_base64: vi.fn(() => 'b64'),
    base64_variants: { ORIGINAL: 0 }
  }
}))

import {
  attachmentUploadedHere,
  clearAttachmentState,
  getCanvasAssetIO,
  registerAttachmentHandlers,
  unregisterAttachmentHandlers
} from './sync-attachment-handlers'
import { getStatus as getVaultStatus } from '../vault/index'
import { getNetworkMonitor } from '../sync/runtime-state'
import {
  clearUpload,
  isLocalOnlyNote,
  markUploadFailed,
  refuseUpload,
  resetAttachmentQueue,
  type registerOutboxUploader as AttachmentOutboxregisterOutboxUploader
} from '../sync/attachment-outbox'
import { UploadQueue } from '../sync/upload-queue'
import type { NetworkMonitor } from '../sync/network'
import { getValidAccessToken } from '../sync/token-manager'
import { isDatabaseInitialized } from '../database/client'
import { recordDownloadedFileSize, recordUploadedFile } from '../sync/note-attachment-metadata'
import { registerManifestChecksumReader, settleBinaryHashCheck } from '../sync/binary-hash-check'
import { appWriteCheck, resetAppWrites } from '../vault/app-writes'
import { releaseAbandonedCaseTwinBytes } from '../vault/case-twin-file'
import { landCaseTwinDownload } from '../vault/case-twin-landing'
import {
  clearAttachmentDownloadFailure,
  markDownloadRequested,
  markDownloadSucceeded,
  resetAttachmentDownloadSession
} from '@memry/sync-client/attachment-download-state'
import type { AttachmentDownloadNeededEvent } from '@memry/sync-client/attachment-events'
import {
  AttachmentSyncService,
  AttachmentTooLargeError,
  type TransferProgress
} from '../sync/attachments'
import { SyncServerError } from '../sync/http-client'
import { setCachedEntitlementFromStatus, getCachedMaxFileSize } from '../billing/entitlement-cache'
import type { BillingStatus } from '../billing/paddle-billing'

/** What a pull hands the listener: the request, and the claim it took for it. */
const pullRequest = (
  event: Omit<AttachmentDownloadNeededEvent, 'claim'>
): AttachmentDownloadNeededEvent => ({
  ...event,
  claim: markDownloadRequested(event.noteId, event.attachmentId)!
})

describe('sync-attachment-handlers', () => {
  beforeEach(() => {
    resetIpcMocks()
    storeData.sync = {}
    autoDownloadSettings.enabled = true
    attachmentMocks.sent = []
    attachmentMocks.service.uploadAttachment.mockReset()
    attachmentMocks.service.downloadAttachment
      .mockReset()
      .mockResolvedValue({ filePath: '/tmp/file.pdf', manifest: { checksum: 'sha-down' } })
    attachmentMocks.service.getUploadProgress.mockReset()
    attachmentMocks.service.getDownloadProgress.mockReset()
    attachmentMocks.service.setProgressCallback.mockReset()
    attachmentMocks.stat.mockReset().mockResolvedValue({ size: 1234 })
    attachmentMocks.existsSync.mockReset().mockReturnValue(true)
    vi.mocked(clearUpload).mockClear()
    vi.mocked(markUploadFailed).mockClear()
    vi.mocked(refuseUpload).mockClear()
    attachmentMocks.queue.enqueue.mockReset().mockResolvedValue({
      attachmentId: 'attachment-1',
      sessionId: 'session-1',
      manifest: { checksum: 'sha-up' }
    })
    attachmentMocks.queue.dispose.mockReset()
    vi.mocked(UploadQueue).mockClear()
    // A sync runtime is up unless a test says otherwise; saves upload only then.
    vi.mocked(getNetworkMonitor).mockReturnValue({
      online: true,
      on: vi.fn(),
      removeListener: vi.fn()
    } as unknown as NetworkMonitor)
    outboxUploaders.length = 0
    outboxRecorders.length = 0
    mockOnSaved.mockClear()
    mockOnDownloadNeeded.mockClear()
    mockRemoveAll.mockClear()
    vi.mocked(getValidAccessToken).mockResolvedValue(null)
    vi.mocked(getVaultStatus).mockReturnValue({ path: null } as any)
    vi.mocked(isDatabaseInitialized).mockReturnValue(false)
    void clearAttachmentState()
    resetAttachmentDownloadSession()
  })

  afterEach(() => {
    unregisterAttachmentHandlers()
    resetAppWrites()
  })

  // #given handlers are registered
  it('registers all 5 attachment IPC channels on registerAttachmentHandlers', () => {
    // #when
    registerAttachmentHandlers()

    // #then
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.UPLOAD_ATTACHMENT)).toBeDefined()
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.GET_UPLOAD_PROGRESS)).toBeDefined()
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT)).toBeDefined()
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.GET_DOWNLOAD_PROGRESS)).toBeDefined()
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.DOWNLOAD_NOTE_FILES)).toBeDefined()
  })

  it('subscribes to attachmentEvents on register', () => {
    // #when
    registerAttachmentHandlers()

    // #then
    expect(mockOnSaved).toHaveBeenCalledTimes(1)
    expect(mockOnDownloadNeeded).toHaveBeenCalledTimes(1)
  })

  it('removes handlers and event listeners on unregister', () => {
    // #given
    registerAttachmentHandlers()

    // #when
    unregisterAttachmentHandlers()

    // #then
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.UPLOAD_ATTACHMENT)).toBeUndefined()
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.GET_UPLOAD_PROGRESS)).toBeUndefined()
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT)).toBeUndefined()
    expect(mockIpcMain._getHandler(SYNC_CHANNELS.GET_DOWNLOAD_PROGRESS)).toBeUndefined()
    expect(mockRemoveAll).toHaveBeenCalledWith('saved')
    expect(mockRemoveAll).toHaveBeenCalledWith('download-needed')
  })

  it('clearAttachmentState disposes the upload queue and resets the service', () => {
    // #given the module still holds singletons from a prior session
    registerAttachmentHandlers()

    // #when
    void clearAttachmentState()

    // #then — safe to call multiple times without throwing
    expect(() => clearAttachmentState()).not.toThrow()
  })

  // ==========================================================================
  // Runtime-restart lifecycle (vault switch, sign-out/in)
  //
  // The queue captures getNetworkMonitor() once, at construction, and only
  // unsubscribes in dispose(). Reusing it across a runtime restart leaves it
  // bound to the previous, now-stopped monitor: its `online` flag is frozen and
  // it can never emit 'status-changed' again, so the reconnect wake-up is dead
  // for the rest of the session and vault A's leftovers upload under vault B.
  // ==========================================================================

  it('registers its disposer with the sync runtime on register and clears it on unregister', () => {
    const dispose = vi.fn()
    attachmentMocks.queue.dispose = dispose

    registerAttachmentHandlers()
    vi.mocked(getNetworkMonitor).mockReturnValue({ id: 'monitor-a' } as unknown as NetworkMonitor)
    getCanvasAssetIO()

    // #when the sync runtime tears down
    void resetAttachmentQueue()

    // #then the IPC layer's queue went with it
    expect(dispose).toHaveBeenCalledTimes(1)

    unregisterAttachmentHandlers()
    void resetAttachmentQueue()

    // #then a deregistered handler set is not reachable from the runtime
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('rebuilds the upload queue against the CURRENT NetworkMonitor after a runtime reset', () => {
    const monitorA = { id: 'monitor-a' } as unknown as NetworkMonitor
    const monitorB = { id: 'monitor-b' } as unknown as NetworkMonitor

    // #given a first runtime built the queue
    vi.mocked(getNetworkMonitor).mockReturnValue(monitorA)
    registerAttachmentHandlers()
    expect(getCanvasAssetIO()).not.toBeNull()
    expect(vi.mocked(UploadQueue).mock.calls).toHaveLength(1)
    expect(vi.mocked(UploadQueue).mock.calls[0][1]).toBe(monitorA)

    // #when that runtime stops and a second one starts with a fresh monitor
    void resetAttachmentQueue()
    expect(attachmentMocks.queue.dispose).toHaveBeenCalledTimes(1)
    vi.mocked(getNetworkMonitor).mockReturnValue(monitorB)
    expect(getCanvasAssetIO()).not.toBeNull()

    // #then a NEW queue was constructed, bound to the live monitor
    expect(vi.mocked(UploadQueue).mock.calls).toHaveLength(2)
    expect(vi.mocked(UploadQueue).mock.calls[1][1]).toBe(monitorB)
  })

  it('does not rebuild the queue while a single runtime is alive', () => {
    const monitorA = { id: 'monitor-a' } as unknown as NetworkMonitor
    vi.mocked(getNetworkMonitor).mockReturnValue(monitorA)
    registerAttachmentHandlers()

    getCanvasAssetIO()
    getCanvasAssetIO()
    getCanvasAssetIO()

    // The singleton is still a singleton — the fix scopes its lifetime to the
    // runtime, it does not make every caller build a new queue.
    expect(vi.mocked(UploadQueue).mock.calls).toHaveLength(1)
    expect(attachmentMocks.queue.dispose).not.toHaveBeenCalled()
  })

  it('uploads through the queue after authentication and maps upload progress', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    attachmentMocks.service.getUploadProgress.mockReturnValue({
      attachmentId: 'attachment-1',
      chunksCompleted: 2,
      totalChunks: 4,
      phase: 'uploading'
    })
    registerAttachmentHandlers()

    await expect(
      invokeHandler(SYNC_CHANNELS.UPLOAD_ATTACHMENT, {
        noteId: 'note-1',
        filePath: '/vault/attachments/file.pdf'
      })
    ).resolves.toEqual({
      success: true,
      attachmentId: 'attachment-1',
      sessionId: 'session-1'
    })

    expect(attachmentMocks.queue.enqueue).toHaveBeenCalledWith(
      'note-1',
      '/vault/attachments/file.pdf',
      expect.any(Function)
    )

    await expect(
      invokeHandler(SYNC_CHANNELS.GET_UPLOAD_PROGRESS, { sessionId: 'session-1' })
    ).resolves.toEqual({
      progress: 50,
      uploadedChunks: 2,
      totalChunks: 4,
      status: 'uploading'
    })
  })

  it('downloads only inside the vault attachments directory with a per-transfer progress callback', async () => {
    vi.mocked(getNetworkMonitor).mockReturnValue(null)
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(getVaultStatus).mockReturnValue({ path: '/vault' } as any)
    registerAttachmentHandlers()

    await expect(
      invokeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT, {
        attachmentId: 'attachment-1',
        targetPath: '/vault/attachments/file.pdf'
      })
    ).resolves.toEqual({ success: true, filePath: '/tmp/file.pdf' })

    // Interactive IPC downloads run inside the shared DownloadQueue, which
    // injects its pacer alongside the per-transfer progress callback.
    expect(attachmentMocks.service.downloadAttachment).toHaveBeenCalledWith(
      'attachment-1',
      '/vault/attachments/file.pdf',
      {
        onProgress: expect.any(Function),
        pace: expect.any(Function),
        upcoming: expect.any(Function),
        signal: expect.any(AbortSignal)
      }
    )
    // The shared slot is never touched, so nothing can clear a concurrent
    // transfer's progress.
    expect(attachmentMocks.service.setProgressCallback).not.toHaveBeenCalled()

    await expect(
      invokeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT, {
        attachmentId: 'attachment-1',
        targetPath: '/outside/file.pdf'
      })
    ).resolves.toEqual({
      success: false,
      error: 'Target path must be within the vault attachments directory'
    })
  })

  it('collapses per-chunk upload progress to whole-percent changes and still delivers 100%', async () => {
    // #given an upload whose progress callback is captured from the queue
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    let onProgress: ((progress: TransferProgress) => void) | null = null
    attachmentMocks.queue.enqueue.mockImplementation(
      async (_noteId: string, _filePath: string, cb: (progress: TransferProgress) => void) => {
        onProgress = cb
        return {
          attachmentId: 'attachment-1',
          sessionId: 'session-1',
          manifest: { checksum: 'sha-up' }
        }
      }
    )
    registerAttachmentHandlers()

    await invokeHandler(SYNC_CHANNELS.UPLOAD_ATTACHMENT, {
      noteId: 'note-1',
      filePath: '/vault/attachments/big.bin'
    })
    expect(onProgress).not.toBeNull()

    // #when 500 chunks complete, one event each
    const totalChunks = 500
    for (let i = 1; i <= totalChunks; i++) {
      onProgress!({
        attachmentId: 'attachment-1',
        phase: 'uploading',
        chunksCompleted: i,
        totalChunks,
        bytesTransferred: i,
        totalBytes: totalChunks
      })
    }

    // #then at most one broadcast per distinct whole percent
    const events = attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.UPLOAD_PROGRESS)
    expect(events.length).toBeLessThanOrEqual(101)
    const percents = events.map((e) => (e.payload as { progress: number }).progress)
    expect(new Set(percents).size).toBe(percents.length)
    // #then the terminal event still reaches the UI
    expect(events.at(-1)?.payload).toEqual({
      attachmentId: 'attachment-1',
      sessionId: '',
      progress: 100,
      status: 'uploading'
    })
  })

  it('gives each concurrent download its own progress callback and throttle state', async () => {
    // #given a slow download that is still in flight when a second one finishes
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    const callbacks = new Map<string, (progress: TransferProgress) => void>()
    let releaseSlow: (() => void) | null = null
    attachmentMocks.service.downloadAttachment.mockImplementation(
      async (
        attachmentId: string,
        _targetPath: string,
        opts?: { onProgress?: (progress: TransferProgress) => void }
      ) => {
        if (opts?.onProgress) callbacks.set(attachmentId, opts.onProgress)
        if (attachmentId === 'attachment-slow') {
          await new Promise<void>((resolve) => {
            releaseSlow = resolve
          })
        }
        return { filePath: `/tmp/${attachmentId}.pdf` }
      }
    )
    registerAttachmentHandlers()

    const slow = invokeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT, {
      attachmentId: 'attachment-slow',
      targetPath: '/tmp/slow.pdf'
    })
    await expect(
      invokeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT, {
        attachmentId: 'attachment-fast',
        targetPath: '/tmp/fast.pdf'
      })
    ).resolves.toEqual({ success: true, filePath: '/tmp/attachment-fast.pdf' })

    // #then both transfers hold distinct callbacks, not one shared slot
    expect(callbacks.size).toBe(2)
    expect(callbacks.get('attachment-slow')).not.toBe(callbacks.get('attachment-fast'))
    expect(attachmentMocks.service.setProgressCallback).not.toHaveBeenCalled()

    // #when both report the same percent, after one transfer already finished
    const halfway = (attachmentId: string): TransferProgress => ({
      attachmentId,
      phase: 'downloading',
      chunksCompleted: 5,
      totalChunks: 10,
      bytesTransferred: 5,
      totalBytes: 10
    })
    callbacks.get('attachment-fast')!(halfway('attachment-fast'))
    callbacks.get('attachment-slow')!(halfway('attachment-slow'))
    releaseSlow?.()
    await expect(slow).resolves.toEqual({ success: true, filePath: '/tmp/attachment-slow.pdf' })

    // #then neither transfer swallowed the other's event
    expect(attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.DOWNLOAD_PROGRESS)).toEqual(
      [
        {
          channel: SYNC_EVENTS.DOWNLOAD_PROGRESS,
          payload: { attachmentId: 'attachment-fast', progress: 50, status: 'downloading' }
        },
        {
          channel: SYNC_EVENTS.DOWNLOAD_PROGRESS,
          payload: { attachmentId: 'attachment-slow', progress: 50, status: 'downloading' }
        }
      ]
    )
  })

  it('hands canvas asset uploads a fresh broadcaster and sends downloads straight to the service', async () => {
    vi.mocked(getNetworkMonitor).mockReturnValue(null)
    // #given the canvas asset IO bound over the shared singletons
    const io = getCanvasAssetIO()
    expect(io).not.toBeNull()

    // #when two canvas uploads and a canvas download run through it
    await io!.uploadAttachment('canvas-1', '/vault/attachments/canvas-1.png')
    await io!.uploadAttachment('canvas-2', '/vault/attachments/canvas-2.png')
    await io!.downloadAttachment('attachment-1', '/vault/attachments/canvas-1.png')

    // #then each upload carries its own callback, never one shared instance
    expect(attachmentMocks.queue.enqueue).toHaveBeenCalledWith(
      'canvas-1',
      '/vault/attachments/canvas-1.png',
      expect.any(Function)
    )
    expect(attachmentMocks.queue.enqueue.mock.calls[0][2]).not.toBe(
      attachmentMocks.queue.enqueue.mock.calls[1][2]
    )
    // Canvas asset downloads ride the same DownloadQueue ('interactive'), so
    // they count against the shared concurrency bound and blob_download pacing.
    expect(attachmentMocks.service.downloadAttachment).toHaveBeenCalledWith(
      'attachment-1',
      '/vault/attachments/canvas-1.png',
      {
        pace: expect.any(Function),
        upcoming: expect.any(Function),
        signal: expect.any(AbortSignal)
      }
    )
  })

  it('gives the outbox uploader its own throttled progress broadcaster', async () => {
    // #given the uploader registered with the attachment outbox
    registerAttachmentHandlers()
    const uploader = outboxUploaders.findLast(Boolean)
    expect(uploader).toBeDefined()

    // #when the outbox drains one queued attachment
    await expect(uploader!('note-1', '/vault/attachments/outbox.pdf')).resolves.toEqual({
      attachmentId: 'attachment-1',
      sha256: 'sha-up'
    })
    expect(attachmentMocks.queue.enqueue).toHaveBeenCalledWith(
      'note-1',
      '/vault/attachments/outbox.pdf',
      expect.any(Function)
    )

    // #then the broadcaster it was handed dedupes on its own state
    const broadcaster = attachmentMocks.queue.enqueue.mock.calls[0][2] as (
      progress: TransferProgress
    ) => void
    const halfway: TransferProgress = {
      attachmentId: 'attachment-1',
      phase: 'uploading',
      chunksCompleted: 1,
      totalChunks: 2,
      bytesTransferred: 1,
      totalBytes: 2
    }
    broadcaster(halfway)
    broadcaster({ ...halfway })

    expect(attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.UPLOAD_PROGRESS)).toEqual([
      {
        channel: SYNC_EVENTS.UPLOAD_PROGRESS,
        payload: { attachmentId: 'attachment-1', sessionId: '', progress: 50, status: 'uploading' }
      }
    ])
  })

  it('does not upload a file saved into a local-only note', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    vi.mocked(isLocalOnlyNote).mockClear().mockReturnValue(true)
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void

    try {
      onSaved({ noteId: 'note-local', diskPath: '/vault/attachments/note-local/a.html' })
      await vi.waitFor(() =>
        expect(vi.mocked(isLocalOnlyNote).mock.calls.map((call) => call[1])).toEqual(['note-local'])
      )

      expect(attachmentMocks.queue.enqueue).not.toHaveBeenCalled()
    } finally {
      vi.mocked(isLocalOnlyNote).mockReturnValue(false)
    }
  })

  it('joins a save-time upload of the same file instead of uploading it a second time', async () => {
    // #given a saved file whose upload is still waiting in the queue
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    let finishSavedUpload: (result: { attachmentId: string; sessionId: string }) => void = () => {}
    attachmentMocks.queue.enqueue.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSavedUpload = resolve
        })
    )
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/saved.png' })
    await vi.waitFor(() => expect(attachmentMocks.queue.enqueue).toHaveBeenCalledTimes(1))

    // #when the outbox re-drive reaches the same row before that upload ends
    const uploader = outboxUploaders.findLast(Boolean)!
    const drained = uploader('note-1', '/vault/attachments/saved.png')
    finishSavedUpload({ attachmentId: 'attachment-saved', sessionId: 'session-saved' })

    // #then one upload ran, and the save path, not the drain, records it
    await expect(drained).resolves.toBeNull()
    expect(attachmentMocks.queue.enqueue).toHaveBeenCalledTimes(1)
  })

  it('joins a save-time upload that is still waiting for its access token', async () => {
    // #given a saved file whose upload has not got its token yet
    let grantToken: (token: string) => void = () => {}
    vi.mocked(getValidAccessToken).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          grantToken = resolve
        })
    )
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/waiting.png' })

    // #when the outbox re-drive reaches the same row during that wait
    const uploader = outboxUploaders.findLast(Boolean)!
    const drained = uploader('note-1', '/vault/attachments/waiting.png')
    grantToken('token-1')

    // #then one upload ran, and the save path, not the drain, records it
    await expect(drained).resolves.toBeNull()
    expect(attachmentMocks.queue.enqueue).toHaveBeenCalledTimes(1)
  })

  it('leaves the failure of a joined save-time upload to the save path', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    let failSavedUpload: (error: Error) => void = () => {}
    attachmentMocks.queue.enqueue.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failSavedUpload = reject
        })
    )
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/failing.png' })
    await vi.waitFor(() => expect(attachmentMocks.queue.enqueue).toHaveBeenCalledTimes(1))

    const uploader = outboxUploaders.findLast(Boolean)!
    const drained = uploader('note-1', '/vault/attachments/failing.png')
    failSavedUpload(new Error('server said no'))

    // Resolving null keeps the drain from counting the same failure again.
    await expect(drained).resolves.toBeNull()
    expect(attachmentMocks.queue.enqueue).toHaveBeenCalledTimes(1)
  })

  it('uploads the row itself when the save-time attempt had no token', async () => {
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/signed-out.png' })

    const uploader = outboxUploaders.findLast(Boolean)!
    await expect(uploader('note-1', '/vault/attachments/signed-out.png')).resolves.toEqual({
      attachmentId: 'attachment-1',
      sha256: 'sha-up'
    })
    expect(attachmentMocks.queue.enqueue).toHaveBeenCalledTimes(1)
  })

  // A vault the binding gate holds (kept local, or another account's) has no
  // sync runtime, and nothing of it may leave the device (#2651).
  it('keeps a saved file on the device while no sync runtime runs for the vault', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(getNetworkMonitor).mockReturnValue(null)
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void

    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/note-1/held.png' })
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(attachmentMocks.queue.enqueue).not.toHaveBeenCalled()
  })

  // A file saved offline and deleted before reconnect must stay deleted: no
  // failure to show, and no row left to retry (#2651).
  it('drops the job of a saved file deleted before its upload ran', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    attachmentMocks.queue.enqueue.mockImplementationOnce(async () => {
      attachmentMocks.existsSync.mockReturnValue(false)
      throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    })
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void

    onSaved({ noteId: 'note-1', diskPath: '/vault/sources/deleted.txt' })

    await vi.waitFor(() =>
      expect(clearUpload).toHaveBeenCalledWith(undefined, 'note-1', '/vault/sources/deleted.txt')
    )
    expect(markUploadFailed).not.toHaveBeenCalled()
    expect(
      attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED)
    ).toEqual([])
  })

  // #3414: a zero-byte file fails identically on every retry.
  it('drops the job of an empty saved file without reporting a failure (#3414)', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    attachmentMocks.queue.enqueue.mockRejectedValueOnce(
      new EmptyAttachmentError('Cannot upload empty file')
    )
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void

    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/empty.bin' })

    await vi.waitFor(() =>
      expect(refuseUpload).toHaveBeenCalledWith(undefined, 'note-1', '/vault/attachments/empty.bin')
    )
    expect(markUploadFailed).not.toHaveBeenCalled()
    expect(
      attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED)
    ).toEqual([])
  })

  // #5415: a media file holding text is refused for good; the user is told why.
  it('drops the job of a media file holding text and reports why', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    attachmentMocks.queue.enqueue.mockRejectedValueOnce(new TextInMediaFileError('Holds text'))
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void

    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/sunset.png' })

    await vi.waitFor(() =>
      expect(refuseUpload).toHaveBeenCalledWith(
        undefined,
        'note-1',
        '/vault/attachments/sunset.png'
      )
    )
    expect(markUploadFailed).not.toHaveBeenCalled()
    expect(
      attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED)
    ).toEqual([
      {
        channel: SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED,
        payload: {
          noteId: 'note-1',
          diskPath: '/vault/attachments/sunset.png',
          error: 'Holds text',
          reason: 'Holds text'
        }
      }
    ])
  })

  it('reports a media file holding text that the outbox re-drive refuses (#5415)', async () => {
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    attachmentMocks.queue.enqueue.mockRejectedValueOnce(new TextInMediaFileError('Holds text'))
    registerAttachmentHandlers()

    const uploader = outboxUploaders.findLast(Boolean)!
    await expect(uploader('note-1', '/vault/attachments/sunset.png')).rejects.toBeInstanceOf(
      TextInMediaFileError
    )
    expect(
      attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED)
    ).toEqual([
      {
        channel: SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED,
        payload: {
          noteId: 'note-1',
          diskPath: '/vault/attachments/sunset.png',
          error: 'Holds text',
          reason: 'Holds text'
        }
      }
    ])
  })

  // A vault on a drive that is away for a moment hides the file without it
  // being deleted; the job must stay queued for the re-drive.
  it('keeps the job of a saved file whose vault went away before its upload ran', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    vi.mocked(getVaultStatus).mockReturnValue({ path: '/unplugged-drive/vault' } as any)
    attachmentMocks.queue.enqueue.mockImplementationOnce(async () => {
      attachmentMocks.existsSync.mockReturnValue(false)
      throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    })
    registerAttachmentHandlers()
    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void

    onSaved({ noteId: 'note-1', diskPath: '/unplugged-drive/vault/sources/photo.png' })

    await vi.waitFor(() =>
      expect(vi.mocked(markUploadFailed).mock.calls.map((call) => call.slice(1))).toEqual([
        ['note-1', '/unplugged-drive/vault/sources/photo.png', 'ENOENT: no such file']
      ])
    )
    expect(clearUpload).not.toHaveBeenCalled()
  })

  it('maps download progress and uploads saved attachments from event callbacks', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    attachmentMocks.service.getDownloadProgress.mockReturnValue({
      attachmentId: 'attachment-1',
      chunksCompleted: 3,
      totalChunks: 6,
      phase: 'downloading'
    })
    registerAttachmentHandlers()

    await expect(
      invokeHandler(SYNC_CHANNELS.GET_DOWNLOAD_PROGRESS, { attachmentId: 'attachment-1' })
    ).resolves.toEqual({
      progress: 50,
      downloadedChunks: 3,
      totalChunks: 6,
      status: 'downloading'
    })

    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/saved.pdf' })

    await vi.waitFor(() =>
      expect(attachmentMocks.queue.enqueue).toHaveBeenCalledWith(
        'note-1',
        '/vault/attachments/saved.pdf',
        expect.any(Function)
      )
    )
  })

  it('covers auth failures, missing progress, and zero-chunk progress mapping', async () => {
    registerAttachmentHandlers()

    await expect(
      invokeHandler(SYNC_CHANNELS.UPLOAD_ATTACHMENT, {
        noteId: 'note-1',
        filePath: '/vault/attachments/file.pdf'
      })
    ).resolves.toEqual({ success: false, error: 'Not authenticated' })

    await expect(
      invokeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT, {
        attachmentId: 'attachment-1',
        targetPath: '/vault/attachments/file.pdf'
      })
    ).resolves.toEqual({ success: false, error: 'Not authenticated' })

    expect(
      await invokeHandler(SYNC_CHANNELS.GET_UPLOAD_PROGRESS, { sessionId: 'missing' })
    ).toBeNull()
    attachmentMocks.service.getUploadProgress.mockReturnValue({
      attachmentId: 'attachment-1',
      chunksCompleted: 0,
      totalChunks: 0,
      phase: 'uploading'
    })
    await expect(
      invokeHandler(SYNC_CHANNELS.GET_UPLOAD_PROGRESS, { sessionId: 'zero' })
    ).resolves.toEqual({
      progress: 0,
      uploadedChunks: 0,
      totalChunks: 0,
      status: 'uploading'
    })
  })

  it('uploads and downloads attachment events, recording metadata only when the DB is ready', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    registerAttachmentHandlers()

    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/saved.pdf' })
    await vi.waitFor(() =>
      expect(recordUploadedFile).toHaveBeenCalledWith('note-1', 'attachment-1', 'sha-up')
    )

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
    }) => void
    onDownloadNeeded(
      pullRequest({
        noteId: 'note-1',
        attachmentId: 'attachment-1',
        diskPath: '/vault/attachments/file.pdf'
      })
    )
    await vi.waitFor(() =>
      expect(attachmentMocks.service.downloadAttachment).toHaveBeenCalledWith(
        'attachment-1',
        '/vault/attachments/file.pdf',
        expect.objectContaining({ pace: expect.any(Function), fileOwnerId: 'note-1' })
      )
    )
    // The file's bytes are recorded as the app's when it lands, not when the download is
    // queued: a queued download outlives the record's expiry (#5255).
    // A case twin's download lands where its note's file is now (#5560).
    const { beforeFileLands } = vi.mocked(AttachmentSyncService).mock.calls[0][0]
    vi.mocked(landCaseTwinDownload).mockReturnValueOnce('/vault/Other/file.pdf')
    await expect(
      beforeFileLands?.('/vault/attachments/file.pdf', 'attachment-1', 'sha', 'note-1')
    ).resolves.toBe('/vault/Other/file.pdf')
    expect(landCaseTwinDownload).toHaveBeenCalledWith(
      '/vault/attachments/file.pdf',
      'attachment-1',
      'sha',
      'note-1'
    )
    // The watcher then takes the downloaded bytes at the land path for the app's own.
    expect(appWriteCheck('/vault/Other/file.pdf')?.({ sha256: 'sha' })).toBe(true)
    expect(appWriteCheck('/vault/attachments/file.pdf')).toBeNull()
    await vi.waitFor(() =>
      expect(recordDownloadedFileSize).toHaveBeenCalledWith(
        'note-1',
        'attachment-1',
        1234,
        'sha-down'
      )
    )
  })

  // A late upload kept off its note: its file holds other bytes now (#5608).
  it('records no file for an upload kept off its note', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    vi.mocked(getVaultStatus).mockReturnValue({ path: '/vault' } as any)
    vi.mocked(recordUploadedFile).mockClear().mockResolvedValue(false)
    mockRecordAttachmentFile.mockClear()
    registerAttachmentHandlers()

    try {
      const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
        noteId: string
        diskPath: string
      }) => void
      onSaved({ noteId: 'note-1', diskPath: '/vault/Pictures/saved.png' })
      await vi.waitFor(() => expect(clearUpload).toHaveBeenCalled())
      const drained = '/vault/Pictures/drained.png'
      const uploaded = (await outboxUploaders.findLast(Boolean)!('note-1', drained))!
      await outboxRecorders.findLast(Boolean)!('note-1', uploaded, drained)

      expect(recordUploadedFile).toHaveBeenCalledTimes(2)
      expect(mockRecordAttachmentFile).not.toHaveBeenCalled()
    } finally {
      vi.mocked(recordUploadedFile).mockResolvedValue(true)
    }
  })

  it('asks the shared attachment service whether this device uploaded an attachment (#6721)', async () => {
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    registerAttachmentHandlers()
    attachmentMocks.service.uploadedHere.mockResolvedValueOnce(true)

    await expect(attachmentUploadedHere('att-1')).resolves.toBe(true)
    expect(attachmentMocks.service.uploadedHere).toHaveBeenCalledWith('att-1')
  })

  it("lands a note's download once its file's check against its attachment answered", async () => {
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    registerAttachmentHandlers()
    // The check reads a manifest through the shared attachment service.
    attachmentMocks.service.checksumOf.mockResolvedValueOnce('sha-old')
    const reader = vi.mocked(registerManifestChecksumReader).mock.calls.at(-1)?.[0]
    const net = { signal: new AbortController().signal, pace: vi.fn(async () => {}) }
    await expect(reader?.checksumOf('att-old', net)).resolves.toBe('sha-old')
    expect(attachmentMocks.service.checksumOf).toHaveBeenCalledWith('att-old', net)
    // It spends the downloads' pacing budget (#5617).
    await expect(reader?.pace()).resolves.toBeUndefined()

    let answer = (): void => {}
    vi.mocked(settleBinaryHashCheck).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        answer = resolve
      })
    )
    vi.mocked(landCaseTwinDownload).mockClear().mockReturnValueOnce('/vault/Pictures/p.png')
    const { beforeFileLands } = vi.mocked(AttachmentSyncService).mock.calls.at(-1)![0]

    const landing = beforeFileLands?.('/vault/Pictures/p.png', 'att-new', 'sha', 'img')
    await Promise.resolve()
    expect(settleBinaryHashCheck).toHaveBeenCalledWith('img')
    expect(landCaseTwinDownload).not.toHaveBeenCalled()
    answer()

    await expect(landing).resolves.toBe('/vault/Pictures/p.png')
    expect(landCaseTwinDownload).toHaveBeenCalledWith(
      '/vault/Pictures/p.png',
      'att-new',
      'sha',
      'img'
    )
  })

  // The record is what lets the backfill tell a new file on a note with
  // references from one that already went up or came down (#2651).
  it('records the file of every upload and every embedded download', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    vi.mocked(getVaultStatus).mockReturnValue({ path: '/vault' } as any)
    mockRecordAttachmentFile.mockClear()
    registerAttachmentHandlers()

    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/note-1/aaaaaa-saved.png' })
    await vi.waitFor(() => expect(mockRecordAttachmentFile).toHaveBeenCalledTimes(1))

    const uploader = outboxUploaders.findLast(Boolean)!
    const drained = '/vault/attachments/note-1/bbbbbb-drained.png'
    await outboxRecorders.findLast(Boolean)!('note-1', await uploader('note-1', drained), drained)
    mockPlaceDownloadedFile.mockResolvedValueOnce('/vault/sources/file.pdf')
    mockApplyDownloadedAttachmentName.mockClear()
    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
      intoDir?: boolean
    }) => void
    onDownloadNeeded(
      pullRequest({
        noteId: 'note-1',
        attachmentId: 'attachment-9',
        diskPath: '/vault/attachments/note-1',
        intoDir: true
      })
    )
    await vi.waitFor(() => expect(mockRecordAttachmentFile).toHaveBeenCalledTimes(3))

    expect(mockRecordAttachmentFile.mock.calls.map((call) => call.slice(1))).toEqual([
      ['/vault', 'note-1', '/vault/attachments/note-1/aaaaaa-saved.png', 'attachment-1'],
      ['/vault', 'note-1', '/vault/attachments/note-1/bbbbbb-drained.png', 'attachment-1'],
      ['/vault', 'note-1', '/vault/sources/file.pdf', 'attachment-9']
    ])
    expect(mockPlaceDownloadedFile.mock.calls.at(-1)?.slice(1)).toEqual([
      '/vault',
      'note-1',
      '/tmp/file.pdf'
    ])
    expect(mockApplyDownloadedAttachmentName).toHaveBeenCalledWith(
      'note-1',
      '/vault/sources/file.pdf'
    )
  })

  it("records a file the download IPC puts in a note's folder", async () => {
    vi.mocked(getNetworkMonitor).mockReturnValue(null)
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    vi.mocked(getVaultStatus).mockReturnValue({ path: '/vault' } as any)
    attachmentMocks.service.downloadAttachment.mockImplementation(async (_id, targetPath) => ({
      filePath: targetPath
    }))
    mockRecordAttachmentFile.mockClear()
    registerAttachmentHandlers()

    await expect(
      invokeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT, {
        attachmentId: 'attachment-7',
        targetPath: '/vault/attachments/note-1/report.pdf'
      })
    ).resolves.toEqual({ success: true, filePath: '/vault/attachments/note-1/report.pdf' })
    await invokeHandler(SYNC_CHANNELS.DOWNLOAD_ATTACHMENT, {
      attachmentId: 'attachment-8',
      targetPath: '/vault/attachments/loose.pdf'
    })

    expect(mockRecordAttachmentFile.mock.calls.map((call) => call.slice(1))).toEqual([
      ['/vault', 'note-1', '/vault/attachments/note-1/report.pdf', 'attachment-7']
    ])
  })

  it('does not download an embedded attachment this device already holds at its recorded path', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    vi.mocked(getVaultStatus).mockReturnValue({ path: '/vault' } as any)
    mockRecordedFileOf.mockReturnValue('/vault/sources/x.txt')
    vi.mocked(markDownloadSucceeded).mockClear()
    try {
      registerAttachmentHandlers()
      const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
        noteId: string
        attachmentId: string
        diskPath: string
        intoDir?: boolean
      }) => void

      onDownloadNeeded(
        pullRequest({
          noteId: 'note-1',
          attachmentId: 'attachment-src',
          diskPath: '/vault/attachments/note-1',
          intoDir: true
        })
      )
      await vi.waitFor(() =>
        expect(vi.mocked(markDownloadSucceeded).mock.calls.map((call) => call.slice(1))).toEqual([
          ['note-1', 'attachment-src']
        ])
      )

      expect(attachmentMocks.service.downloadAttachment).not.toHaveBeenCalled()
    } finally {
      mockRecordedFileOf.mockReturnValue(null)
    }
  })

  it('renames a downloaded embedded attachment to the name the note body carries', async () => {
    // #given a device materializing a file whose in-app rename (#1714) already
    // synced: the manifest still names it as it was at upload
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    mockApplyDownloadedAttachmentName.mockClear()
    registerAttachmentHandlers()

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
      intoDir?: boolean
    }) => void
    onDownloadNeeded(
      pullRequest({
        noteId: 'note-1',
        attachmentId: 'attachment-1',
        diskPath: '/vault/attachments/note-1',
        intoDir: true
      })
    )

    // #then the file on THIS device ends up under the body's current name
    await vi.waitFor(() =>
      expect(mockApplyDownloadedAttachmentName).toHaveBeenCalledWith('note-1', '/tmp/file.pdf')
    )
  })

  it('has text search read a downloaded attachment once it is on disk', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    mockFileTextNoteChanged.mockClear()
    mockApplyDownloadedAttachmentName.mockClear()
    registerAttachmentHandlers()

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
      intoDir?: boolean
    }) => void
    onDownloadNeeded(
      pullRequest({
        noteId: 'note-1',
        attachmentId: 'attachment-1',
        diskPath: '/vault/attachments/note-1',
        intoDir: true
      })
    )

    await vi.waitFor(() => expect(mockFileTextNoteChanged).toHaveBeenCalledWith('note-1'))
    expect(mockApplyDownloadedAttachmentName.mock.invocationCallOrder[0]).toBeLessThan(
      mockFileTextNoteChanged.mock.invocationCallOrder[0]
    )
  })

  it('leaves a binary note download out of the attachment rename reconcile', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    mockApplyDownloadedAttachmentName.mockClear()
    registerAttachmentHandlers()

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
    }) => void
    onDownloadNeeded(
      pullRequest({
        noteId: 'note-1',
        attachmentId: 'attachment-1',
        diskPath: '/vault/attachments/file.pdf'
      })
    )

    // A binary note IS the file — its name comes from the note, not from a
    // block ref, so the attachments-folder reconcile has no business here.
    await vi.waitFor(() => expect(recordDownloadedFileSize).toHaveBeenCalled())
    expect(mockApplyDownloadedAttachmentName).not.toHaveBeenCalled()
  })

  it('tells the requester once a binary note blob has landed (#5415)', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    registerAttachmentHandlers()
    const landed = vi.fn()

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
      landed: () => void
    }) => void
    onDownloadNeeded(
      pullRequest({
        noteId: 'note-1',
        attachmentId: 'attachment-1',
        diskPath: '/vault/Sunset.png',
        landed
      })
    )

    await vi.waitFor(() => expect(landed).toHaveBeenCalledTimes(1))
  })

  it('tells the case twin owner when the server answers a download as gone (#5560)', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    const gone = Object.assign(new Error('Not found'), { statusCode: 404 })
    attachmentMocks.service.downloadAttachment.mockRejectedValueOnce(gone)
    registerAttachmentHandlers()

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
    }) => void
    onDownloadNeeded(
      pullRequest({ noteId: 'note-1', attachmentId: 'attachment-1', diskPath: '/vault/p.png' })
    )

    await vi.waitFor(() =>
      expect(releaseAbandonedCaseTwinBytes).toHaveBeenCalledWith(
        undefined,
        'note-1',
        'attachment-1'
      )
    )
  })

  it('broadcasts failures from async attachment event callbacks', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    attachmentMocks.queue.enqueue.mockRejectedValueOnce(new Error('upload boom'))
    attachmentMocks.service.downloadAttachment.mockRejectedValueOnce(new Error('download boom'))
    registerAttachmentHandlers()

    const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
      noteId: string
      diskPath: string
    }) => void
    onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/saved.pdf' })
    await vi.waitFor(() =>
      expect(attachmentMocks.sent).toContainEqual({
        channel: SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED,
        payload: {
          noteId: 'note-1',
          diskPath: '/vault/attachments/saved.pdf',
          error: 'upload boom',
          errorCategory: 'unknown'
        }
      })
    )

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (event: {
      noteId: string
      attachmentId: string
      diskPath: string
    }) => void
    onDownloadNeeded(
      pullRequest({
        noteId: 'note-1',
        attachmentId: 'attachment-1',
        diskPath: '/vault/attachments/file.pdf'
      })
    )
    await vi.waitFor(() =>
      expect(attachmentMocks.sent).toContainEqual({
        channel: SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED,
        payload: {
          noteId: 'note-1',
          diskPath: '/vault/attachments/file.pdf',
          error: 'download boom'
        }
      })
    )
  })

  it('drops a download its note no longer names without reporting a failure', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
    vi.mocked(isDatabaseInitialized).mockReturnValue(true)
    attachmentMocks.service.downloadAttachment.mockRejectedValueOnce(
      new SupersededDownloadError('note-1', 'attachment-1')
    )
    registerAttachmentHandlers()

    const onDownloadNeeded = mockOnDownloadNeeded.mock.calls[0][0] as (
      event: AttachmentDownloadNeededEvent
    ) => void
    onDownloadNeeded({
      noteId: 'note-1',
      attachmentId: 'attachment-1',
      diskPath: '/vault/Pictures/p.png',
      claim: markDownloadRequested('note-1', 'attachment-1')!
    })
    await vi.waitFor(() => expect(attachmentMocks.service.downloadAttachment).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(
      attachmentMocks.sent.filter((e) => e.channel === SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED)
    ).toEqual([])
    expect(recordDownloadedFileSize).not.toHaveBeenCalled()
    // The owed row of the attachment the note no longer names is cleared.
    expect(vi.mocked(clearAttachmentDownloadFailure).mock.calls.map(([, ...ids]) => ids)).toEqual([
      ['note-1', 'attachment-1']
    ])
  })

  // ==========================================================================
  // Plan file-size failures — the category has to survive the trip to the
  // renderer, and a server rejection has to correct the cache that produced it.
  // ==========================================================================

  describe('plan file-size failures', () => {
    const uploadFailed = (): Record<string, unknown> | undefined =>
      attachmentMocks.sent.find((s) => s.channel === SYNC_EVENTS.ATTACHMENT_UPLOAD_FAILED)
        ?.payload as Record<string, unknown> | undefined

    const driveSavedUpload = async (err: unknown): Promise<void> => {
      vi.mocked(getValidAccessToken).mockResolvedValue('token-1')
      attachmentMocks.queue.enqueue.mockRejectedValueOnce(err)
      registerAttachmentHandlers()

      const onSaved = mockOnSaved.mock.calls[0][0] as (event: {
        noteId: string
        diskPath: string
      }) => void
      onSaved({ noteId: 'note-1', diskPath: '/vault/attachments/report.pdf' })
      await vi.waitFor(() => expect(uploadFailed()).toBeDefined())
    }

    const cachePlanLimit = (maxFileSize: number): void => {
      setCachedEntitlementFromStatus({
        plan: 'plus',
        status: 'active',
        source: 'paddle',
        email: null,
        limits: { storageLimit: 0, maxFileSize, maxVaults: 0, versionHistoryDays: 0 },
        usage: { storageUsed: 0 },
        expiresAt: null,
        canManageBilling: false
      } as BillingStatus)
    }

    it('tags a local plan-preflight rejection as file_too_large', async () => {
      // This is the only path that raises AttachmentTooLargeError. Without the
      // category the renderer can only show the generic "stays on this device".
      await driveSavedUpload(
        new AttachmentTooLargeError(
          'File is larger than your plan allows: 6 MB exceeds 5 MB',
          6 * 1024 * 1024,
          5 * 1024 * 1024
        )
      )

      expect(uploadFailed()).toMatchObject({
        noteId: 'note-1',
        diskPath: '/vault/attachments/report.pdf',
        errorCategory: 'file_too_large'
      })
    })

    it('tags a server 413 STORAGE_FILE_TOO_LARGE as file_too_large', async () => {
      await driveSavedUpload(
        new SyncServerError(
          'Failed to initiate upload: STORAGE_FILE_TOO_LARGE',
          413,
          'STORAGE_FILE_TOO_LARGE'
        )
      )

      expect(uploadFailed()).toMatchObject({ errorCategory: 'file_too_large' })
    })

    it('a server plan-limit rejection invalidates the cached limit', async () => {
      // The server just contradicted the cached number, so keeping it would make
      // every later preflight re-apply an answer the authority already rejected.
      cachePlanLimit(5 * 1024 * 1024)
      expect(getCachedMaxFileSize()).toBe(5 * 1024 * 1024)

      await driveSavedUpload(
        new SyncServerError(
          'Failed to initiate upload: STORAGE_FILE_TOO_LARGE',
          413,
          'STORAGE_FILE_TOO_LARGE'
        )
      )

      expect(getCachedMaxFileSize()).toBeNull()
    })

    it('a local preflight rejection leaves the cache alone', async () => {
      // The local preflight is downstream of the cache — it is not evidence
      // about the server, so it must not discard a limit the server never
      // disputed.
      cachePlanLimit(5 * 1024 * 1024)

      await driveSavedUpload(
        new AttachmentTooLargeError('File is larger than your plan allows', 6, 5)
      )

      expect(getCachedMaxFileSize()).toBe(5 * 1024 * 1024)
    })

    it('an unrelated server failure keeps its own category and the cache', async () => {
      cachePlanLimit(5 * 1024 * 1024)

      await driveSavedUpload(new SyncServerError('boom', 500, 'boom'))

      expect(uploadFailed()).toMatchObject({ errorCategory: 'server_error' })
      expect(getCachedMaxFileSize()).toBe(5 * 1024 * 1024)
    })
  })
})
