import { createReadStream } from 'node:fs'
import { stat, open, rename, readFile, writeFile, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import sodium from 'libsodium-wrappers-sumo'
import { net } from 'electron'

import { createLogger } from '../lib/logger'
import { getMainI18n } from '../lib/main-i18n'
import { secureDeleteFile } from '../lib/secure-fs'
import { openUploadFile } from './upload-file'
import { ensureDirectory, sanitizeFilename } from '../vault/file-ops'
import { encrypt, decrypt, wrapFileKey, unwrapFileKey } from '../crypto/encryption'
import { generateFileKey } from '../crypto/keys'
import { secureCleanup } from '../crypto/index'
import { signPayload, verifySignature } from '../crypto/signatures'
import { CBOR_FIELD_ORDER } from '@memry/contracts/cbor-ordering'
import {
  EmptyAttachmentError,
  SupersededDownloadError,
  TextInMediaFileError
} from './attachment-errors'
import { mediaFileHoldsText } from './media-signature'
import {
  NetworkError,
  SyncServerError,
  RateLimitError,
  AttachmentTooLargeError,
  parseRetryAfterHeader,
  getSyncVaultHeaders,
  type FetchFn
} from './http-client'
import {
  AttachmentPresigner,
  PRESIGN_EXPIRY_SAFETY_MS,
  fetchChunkFromPresignedUrl,
  putChunkToPresignedUrl
} from './attachment-presign'
import { AttachmentDownloadPrefetch } from './attachment-download-prefetch'
import { withRetry, DeadLetterError, type RetryOptions } from '@memry/sync-client/retry'
import { ManifestSignatureError } from '@memry/sync-client/push'
import { recordBootstrapBytes } from './bootstrap-metrics'

import type {
  DirectChunkEntry,
  UploadInitRequest,
  UploadInitResponse,
  UploadStatusResponse
} from '@memry/contracts/blob-api'

const log = createLogger('Attachments')

const CHUNK_SIZE = 8 * 1024 * 1024
const MAX_ATTACHMENT_SIZE = 500 * 1024 * 1024
const MAX_CONCURRENT_CHUNKS = 4

// ============================================================================
// Types
// ============================================================================

export interface ChunkRef {
  index: number
  hash: string
  encryptedHash: string
  size: number
}

export interface AttachmentManifest {
  id: string
  filename: string
  mimeType: string
  size: number
  checksum: string
  chunks: ChunkRef[]
  chunkSize: number
  createdAt: number
}

export interface EncryptedAttachmentManifest {
  encryptedManifest: string
  manifestNonce: string
  encryptedFileKey: string
  keyNonce: string
  manifestSignature: string
  signerDeviceId: string
}

export interface UploadResult {
  attachmentId: string
  sessionId: string
  manifest: AttachmentManifest
}

export interface DownloadResult {
  filePath: string
  manifest: AttachmentManifest
}

/**
 * Network shaping for a download, injected by the DownloadQueue: `pace` is
 * awaited before every manifest/chunk request (client-side pacing against the
 * server's blob_download bucket), `isOnline` feeds withRetry's offline wait.
 */
export interface DownloadNetOptions {
  pace?: () => Promise<void>
  isOnline?: () => boolean
  signal?: AbortSignal
}

/**
 * Sidecar persisted next to a partial download after every landed chunk, so a
 * failed or interrupted transfer resumes at the first missing chunk — across
 * retries AND process restarts — instead of restarting at chunk 0.
 */
interface DownloadResumeState {
  version: 1
  attachmentId: string
  /** Whole-file checksum from the manifest; a changed manifest voids the resume. */
  checksum: string
  chunkCount: number
  /** Chunks 0..chunksDone-1 are decrypted, verified and on disk. */
  chunksDone: number
  bytesWritten: number
}

/**
 * Errors worth resuming from: the landed chunks are fine, only the transport
 * failed. Everything else (integrity mismatch, decrypt failure, 4xx, fs
 * errors) discards the partial so the next attempt starts clean.
 */
function isResumableDownloadError(err: unknown): boolean {
  const cause = err instanceof DeadLetterError ? err.lastError : err
  if (cause instanceof NetworkError || cause instanceof RateLimitError) return true
  if (cause instanceof SyncServerError) return cause.statusCode >= 500
  if (cause instanceof DOMException && cause.name === 'AbortError') return true
  return false
}

/**
 * Disk-space exhaustion (ENOSPC, EDQUOT, ...) is not an ordinary fs error:
 * every chunk that landed before the write failed is decrypted and verified,
 * and only the NEXT append ran out of room. The partial stays valid, so it
 * must survive (the transfer resumes at the missing chunk once space returns)
 * instead of being wiped into a from-zero loop that fails identically.
 */
function isDiskSpaceError(err: unknown): boolean {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- loosely typed value (unknown, column or error) named as its contract type; a runtime guard would change behavior
  const code = (err as NodeJS.ErrnoException | null)?.code
  return code === 'ENOSPC' || code === 'EDQUOT'
}

/**
 * 'completed' and 'failed' are terminal: exactly one of them is emitted for
 * every transfer that reported any progress at all, and nothing follows it for
 * that attachmentId. The renderer keys its transfer overlay by attachmentId and
 * has no other way to learn a transfer ended — without a terminal phase a
 * transfer that dies below 100% pins its overlay for the life of the window.
 * Age heuristics are not an option: 'waiting_network' is legitimately silent for
 * long stretches and would be torn down while still live.
 */
export interface TransferProgress {
  attachmentId: string
  phase:
    | 'hashing'
    | 'encrypting'
    | 'uploading'
    | 'downloading'
    | 'decrypting'
    | 'waiting_network'
    | 'completed'
    | 'failed'
  chunksCompleted: number
  totalChunks: number
  bytesTransferred: number
  totalBytes: number
}

export type ProgressCallback = (progress: TransferProgress) => void

interface UploadState {
  sessionId: string
  attachmentId: string
  completedChunks: Set<number>
  totalChunks: number
  totalBytes: number
}

/**
 * Per-transfer state of the direct-to-R2 download path (#1836). URLs come from
 * the service's shared cache (AttachmentDownloadPrefetch); one refresh is
 * allowed on an expired/rejected URL before the transfer drops to the proxied
 * path for good — that keeps a broken presign deployment from doubling every
 * chunk's latency forever.
 */
interface DirectDownloadState {
  refreshUsed: boolean
  fallbackToProxied: boolean
}

export interface AttachmentSyncDeps {
  getAccessToken: () => Promise<string | null>
  getVaultKey: () => Promise<Uint8Array | null>
  getSigningKeys: () => Promise<{
    secretKey: Uint8Array
    publicKey: Uint8Array
    deviceId: string
  } | null>
  getDevicePublicKey: (deviceId: string) => Promise<Uint8Array | null>
  getSyncServerUrl: () => string
  /**
   * Cached plan file-size limit in plaintext bytes, or null when unknown.
   * Null must mean "let the server decide" — the cache is only warm after a
   * billing fetch, so a cold cache must never block an upload.
   */
  getMaxFileSize?: () => number | null
  /**
   * Attachments already on the server that may hold this file's bytes. An
   * upload whose content matches one of them returns it instead of a new id.
   */
  getReusableAttachmentIds?: (noteId: string, filePath: string) => string[]
  /** The open vault; an upload reads only files inside it. */
  getVaultPath: () => string | null
  /**
   * Called right before a downloaded file appears at its path. The vault
   * watcher must read that write as this download, not as an edit: a binary
   * note's file read as an edit ticks the note's clock and uploads the bytes
   * the server already holds (#5255). Returns the path the file lands at: a
   * case twin's download asked for at a path its note has since left lands at
   * the note's file now (#5560). `sha256` is the manifest's checksum of the
   * bytes, already verified. `fileOwnerId` is the note whose own file the
   * download lands on; throwing `SupersededDownloadError` drops the landing.
   */
  beforeFileLands?: (
    filePath: string,
    attachmentId: string,
    sha256: string,
    fileOwnerId?: string
  ) => string | Promise<string>
  /**
   * Where `beforeFileLands` would land a binary note's file, with none of its
   * effects, and throwing as it does. A file already holding the bytes skips
   * the chunks only when it would land on itself (REVIEW-5700).
   */
  landingFor?: (
    filePath: string,
    attachmentId: string,
    fileOwnerId: string
  ) => string | Promise<string>
  fetchFn?: FetchFn
}

function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB`
  return `${mb.toFixed(mb % 1 === 0 ? 0 : 1)} MB`
}

// ============================================================================
// Helpers — File Chunking (T148)
// ============================================================================

async function readFileChunks(file: FileHandle): Promise<Buffer[]> {
  const chunks: Buffer[] = []
  return new Promise((resolve, reject) => {
    const stream = file.createReadStream({ highWaterMark: CHUNK_SIZE, start: 0, autoClose: false })
    let currentChunk = Buffer.alloc(0)

    stream.on('data', (data: Buffer) => {
      currentChunk = Buffer.concat([currentChunk, data])
      while (currentChunk.length >= CHUNK_SIZE) {
        chunks.push(currentChunk.subarray(0, CHUNK_SIZE))
        currentChunk = currentChunk.subarray(CHUNK_SIZE)
      }
    })

    stream.on('end', () => {
      if (currentChunk.length > 0) {
        chunks.push(currentChunk)
      }
      resolve(chunks)
    })

    stream.on('error', reject)
  })
}

// ============================================================================
// Helpers — Hashing (T149)
// ============================================================================

function sha256Hex(data: Uint8Array): string {
  const hash = sodium.crypto_hash_sha256(data)
  // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
  return sodium.to_hex(hash)
}

// ============================================================================
// Helpers — Binary HTTP
// ============================================================================

async function binaryFetch(
  method: 'GET' | 'PUT' | 'HEAD' | 'POST' | 'DELETE',
  url: string,
  token: string,
  body?: Uint8Array | string,
  fetchFn?: FetchFn,
  signal?: AbortSignal
): Promise<Response> {
  const fetchImpl = fetchFn ?? ((...args: Parameters<typeof net.fetch>) => net.fetch(...args))

  const headers: Record<string, string> = {}
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
    Object.assign(headers, await getSyncVaultHeaders())
  }
  if (body instanceof Uint8Array) {
    headers['Content-Type'] = 'application/octet-stream'
  } else if (typeof body === 'string') {
    headers['Content-Type'] = 'application/json'
  }

  const fetchBody = body instanceof Uint8Array ? Buffer.from(body) : (body ?? undefined)

  let response: Response
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      body: fetchBody,
      ...(signal ? { signal } : {})
    })
  } catch (err) {
    log.warn('fetch failed', { method, url, err })
    throw new NetworkError(getMainI18n().t('errors:sync.serverUnreachable'))
  }

  if (response.status === 429) {
    const retryAfter = parseRetryAfterHeader(response.headers.get('Retry-After'))
    throw new RateLimitError(retryAfter)
  }

  return response
}

// ============================================================================
// Helpers — Parallel execution with concurrency limit
// ============================================================================

async function parallelMap<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let nextIndex = 0

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await fn(items[idx])
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

// ============================================================================
// Helpers — Download resume sidecar
// ============================================================================

/** Atomic-enough sidecar write: tmp + rename, so a crash never half-writes it. */
async function persistResumeState(statePath: string, state: DownloadResumeState): Promise<void> {
  const tmpPath = `${statePath}.tmp`
  await writeFile(tmpPath, JSON.stringify(state), { mode: 0o600 })
  await rename(tmpPath, statePath)
}

/** Stream a file through an incremental sha256 state without loading it whole. */
function hashFileInto(
  hashState: ReturnType<typeof sodium.crypto_hash_sha256_init>,
  filePath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = createReadStream(filePath, { highWaterMark: CHUNK_SIZE })
    stream.on('data', (data) => {
      sodium.crypto_hash_sha256_update(hashState, data)
    })
    stream.on('end', () => resolve())
    stream.on('error', reject)
  })
}

/**
 * Whether the file at `filePath` holds exactly the manifest's bytes. Size
 * first, then hash: a same-size edit is other bytes.
 */
async function holdsManifestBytes(
  filePath: string,
  manifest: Pick<AttachmentManifest, 'size' | 'checksum'>
): Promise<boolean> {
  try {
    if ((await stat(filePath)).size !== manifest.size) return false
    const hashState = sodium.crypto_hash_sha256_init()
    await hashFileInto(hashState, filePath)
    // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
    return sodium.to_hex(sodium.crypto_hash_sha256_final(hashState)) === manifest.checksum
  } catch {
    // Not on disk, or unreadable: the download replaces it.
    return false
  }
}

// ============================================================================
// AttachmentSyncService
// ============================================================================

export { AttachmentTooLargeError }

const toB64 = (bytes: Uint8Array): string =>
  // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
  sodium.to_base64(bytes, sodium.base64_variants.ORIGINAL)

const fromB64 = (s: string): Uint8Array =>
  // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
  sodium.from_base64(s, sodium.base64_variants.ORIGINAL)

/**
 * §14.7: the attachment id is the manifest's own `id`, as memry-core's
 * fetch_with_manifest checks. A server answer naming another attachment, from
 * the single GET or under a batch key, is refused before anything acts on it: a
 * download would land that file under this id (#5652), and a deleted-asset
 * release would free that attachment's chunks on the server (#5664). A plain
 * Error, so markDownloadFailed counts it transient (never abandoned or pruned)
 * and every chunkHashesOf caller keeps its work for a later pass. It logs
 * nothing: the caller that gives up the work reports this message once, and
 * a batch prefetch stays quiet because its download refuses the manifest again.
 */
function requireOwnManifest(attachmentId: string, manifest: AttachmentManifest): void {
  if (manifest.id === attachmentId) return
  throw new Error(`Manifest names attachment ${manifest.id}, not ${attachmentId}`)
}

export class AttachmentSyncService {
  private deps: AttachmentSyncDeps
  private activeUploads = new Map<string, UploadState>()
  private activeDownloads = new Map<string, TransferProgress>()
  private onProgress: ProgressCallback | null = null
  /**
   * Presigned-URL collaborator (#1836). One per service so a definitive
   * "unavailable" answer from the server is remembered across transfers
   * instead of being re-probed on every download.
   */
  private readonly presigner: AttachmentPresigner
  private readonly prefetch: AttachmentDownloadPrefetch

  constructor(deps: AttachmentSyncDeps) {
    this.deps = deps
    this.presigner = new AttachmentPresigner({
      getSyncServerUrl: deps.getSyncServerUrl,
      ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {})
    })
    this.prefetch = new AttachmentDownloadPrefetch({
      chunkHashesOf: async (attachmentId, encrypted) => {
        const vaultKey = await deps.getVaultKey()
        if (!vaultKey) throw new Error('Vault is locked — no vault key')
        return this.manifestChunkHashes(attachmentId, encrypted, vaultKey)
      }
    })
  }

  setProgressCallback(cb: ProgressCallback | null): void {
    this.onProgress = cb
  }

  // ==========================================================================
  // Upload (T151, T152)
  // ==========================================================================

  async uploadAttachment(
    noteId: string,
    filePath: string,
    onProgress?: ProgressCallback,
    options?: { signal?: AbortSignal; isOnline?: () => boolean }
  ): Promise<UploadResult> {
    const [token, vaultKey, signingKeys] = await this.requireAuth()
    const fileKey = generateFileKey()
    // Remember the last payload so the terminal emit can reuse its attachmentId
    // and counts. Null until the first progress event, which is precisely the
    // window in which the renderer has no entry that could be stranded — so
    // failures before it need (and get) no terminal emit.
    let lastProgress: TransferProgress | null = null
    const emit = (p: TransferProgress): void => {
      lastProgress = p
      ;(onProgress ?? this.onProgress)?.(p)
    }
    const emitTerminal = (phase: 'completed' | 'failed'): void => {
      if (lastProgress) emit({ ...lastProgress, phase })
    }
    // Set once the session is registered below, so the finally can drop it on
    // every exit — success, throw, or abort — instead of only the happy path.
    let trackedSessionId: string | null = null
    let file: FileHandle | null = null

    try {
      const vaultPath = this.deps.getVaultPath()
      if (!vaultPath) throw new Error('No vault is open')
      file = await openUploadFile(vaultPath, filePath)
      const fileStat = await file.stat()
      if (fileStat.size > MAX_ATTACHMENT_SIZE) {
        throw new Error(
          getMainI18n().t('errors:attachment.exceedsMaxSize', {
            size: `${(fileStat.size / (1024 * 1024)).toFixed(1)}MB`,
            limit: `${MAX_ATTACHMENT_SIZE / (1024 * 1024)}MB`
          })
        )
      }
      if (fileStat.size === 0) {
        throw new EmptyAttachmentError(getMainI18n().t('errors:attachment.emptyFile'))
      }
      if (await mediaFileHoldsText(file, path.extname(filePath).slice(1), fileStat.size)) {
        throw new TextInMediaFileError(getMainI18n().t('errors:attachment.textInMediaFile'))
      }

      // Plan preflight, before the expensive read+hash+encrypt pass below. The
      // server stays authoritative; this only avoids doing all that work just to
      // eat a 413. Fails open: a null limit means the cache is cold or was
      // written by an older version, so defer to the server as before.
      const planMaxFileSize = this.deps.getMaxFileSize?.() ?? null
      if (planMaxFileSize !== null && fileStat.size > planMaxFileSize) {
        throw new AttachmentTooLargeError(
          getMainI18n().t('errors:attachment.exceedsPlanLimit', {
            size: formatBytes(fileStat.size),
            limit: formatBytes(planMaxFileSize)
          }),
          fileStat.size,
          planMaxFileSize
        )
      }

      // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
      const attachmentId = sodium.to_hex(sodium.randombytes_buf(16))
      const filename = path.basename(filePath)
      log.info('starting upload', { attachmentId, noteId, filename, size: fileStat.size })

      const chunks = await readFileChunks(file)
      await file.close()
      file = null
      const totalChunks = chunks.length

      const netOpts: { signal?: AbortSignal; isOnline?: () => boolean } = {}
      if (options?.signal) netOpts.signal = options.signal
      if (options?.isOnline) netOpts.isOnline = options.isOnline

      const candidates = this.deps.getReusableAttachmentIds?.(noteId, filePath) ?? []
      if (candidates.length > 0) {
        const checksumState = sodium.crypto_hash_sha256_init()
        for (const chunk of chunks) sodium.crypto_hash_sha256_update(checksumState, chunk)
        // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
        const checksum = sodium.to_hex(sodium.crypto_hash_sha256_final(checksumState))
        const uploaded = await this.findUploadedCopy(
          token,
          vaultKey,
          candidates,
          { checksum, size: fileStat.size },
          netOpts
        )
        if (uploaded) {
          log.info('file already on the server, reusing its attachment', {
            attachmentId: uploaded.id,
            noteId
          })
          return { attachmentId: uploaded.id, sessionId: '', manifest: uploaded }
        }
      }

      const wholeFileHashState = sodium.crypto_hash_sha256_init()
      const chunkRefs: ChunkRef[] = []
      const encryptedChunks: { data: Uint8Array; ref: ChunkRef }[] = []

      for (let i = 0; i < totalChunks; i++) {
        emit({
          attachmentId,
          phase: 'hashing',
          chunksCompleted: i,
          totalChunks,
          bytesTransferred: 0,
          totalBytes: fileStat.size
        })

        const chunk = chunks[i]
        sodium.crypto_hash_sha256_update(wholeFileHashState, chunk)
        const plaintextHash = sha256Hex(chunk)

        const { ciphertext, nonce } = encrypt(chunk, fileKey)
        const encryptedWithNonce = new Uint8Array(nonce.length + ciphertext.length)
        encryptedWithNonce.set(nonce, 0)
        encryptedWithNonce.set(ciphertext, nonce.length)

        const encryptedHash = sha256Hex(encryptedWithNonce)

        const ref: ChunkRef = {
          index: i,
          hash: plaintextHash,
          encryptedHash,
          size: chunk.length
        }
        chunkRefs.push(ref)
        encryptedChunks.push({ data: encryptedWithNonce, ref })

        emit({
          attachmentId,
          phase: 'encrypting',
          chunksCompleted: i + 1,
          totalChunks,
          bytesTransferred: 0,
          totalBytes: fileStat.size
        })
      }

      // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
      const wholeFileHash = sodium.to_hex(sodium.crypto_hash_sha256_final(wholeFileHashState))

      const manifest: AttachmentManifest = {
        id: attachmentId,
        filename,
        mimeType: guessMimeType(filename),
        size: fileStat.size,
        checksum: wholeFileHash,
        chunks: chunkRefs,
        chunkSize: CHUNK_SIZE,
        createdAt: Date.now()
      }

      // Every chunk goes on the wire as nonce || ciphertext, so the encrypted
      // total is larger than the plaintext. Declare it explicitly: the server
      // reserves storage quota against this, and can otherwise only derive it by
      // assuming today's chunk framing. The encryption loop above has already
      // finished, so this is exact.
      const encryptedSize = encryptedChunks.reduce((sum, c) => sum + c.data.byteLength, 0)

      const sessionInfo = await this.initiateUploadSession(
        token,
        attachmentId,
        filename,
        fileStat.size,
        totalChunks,
        encryptedSize,
        {
          ...netOpts,
          chunkHashes: encryptedChunks.map((c) => c.ref.encryptedHash)
        }
      )
      const sessionId = sessionInfo.sessionId

      // Direct-to-R2 opt-in (#1836): encryption finished above, so every
      // ciphertext hash is already known and initiate could hand back presigned
      // PUTs. Absent URLs (old server, or a deployment without R2 presign
      // credentials) leave the legacy proxied flow byte-identical.
      const putUrls = new Map(Object.entries(sessionInfo.chunkUrls ?? {}))
      const putUrlExpiresAtMs = sessionInfo.urlExpiresAt
        ? sessionInfo.urlExpiresAt * 1000 - PRESIGN_EXPIRY_SAFETY_MS
        : 0
      const directEntries: DirectChunkEntry[] = []
      const directPutFailed = new Set<string>()

      const uploadState: UploadState = {
        sessionId,
        attachmentId,
        completedChunks: new Set(),
        totalChunks,
        totalBytes: fileStat.size
      }
      this.activeUploads.set(sessionId, uploadState)
      trackedSessionId = sessionId

      const existingChunks = await this.checkResumableSession(token, sessionId, netOpts)
      if (existingChunks) {
        for (const idx of existingChunks) {
          uploadState.completedChunks.add(idx)
        }
        log.info('resuming upload', {
          sessionId,
          existingChunks: existingChunks.length,
          totalChunks
        })
      }

      const chunksToUpload = encryptedChunks.filter(
        (c) => !uploadState.completedChunks.has(c.ref.index)
      )

      let bytesUploaded =
        uploadState.completedChunks.size > 0
          ? Array.from(uploadState.completedChunks).reduce(
              (sum, idx) => sum + (chunkRefs[idx]?.size ?? 0),
              0
            )
          : 0

      await parallelMap(chunksToUpload, MAX_CONCURRENT_CHUNKS, async (chunk) => {
        const onWaitingNetwork = (): void => {
          emit({
            attachmentId,
            phase: 'waiting_network',
            chunksCompleted: uploadState.completedChunks.size,
            totalChunks,
            bytesTransferred: bytesUploaded,
            totalBytes: fileStat.size
          })
        }

        // Presigned PUT first (#1836): one raw attempt, no auth headers — the
        // URL signature is the authorization. Any failure (403 past expiry
        // included) drops THIS chunk to the proxied path, which carries its
        // own retry budget; the direct path never retries so a dead URL costs
        // at most one round trip per transfer.
        let uploadedDirect = false
        if (Date.now() < putUrlExpiresAtMs && !directPutFailed.has(chunk.ref.encryptedHash)) {
          const directUrl = putUrls.get(chunk.ref.encryptedHash)
          if (directUrl) {
            try {
              await putChunkToPresignedUrl(
                directUrl,
                chunk.data,
                { fetchFn: this.deps.fetchFn },
                netOpts.signal ? { signal: netOpts.signal } : undefined
              )
              directEntries.push({
                i: chunk.ref.index,
                h: chunk.ref.encryptedHash,
                b: chunk.data.byteLength
              })
              uploadedDirect = true
            } catch (err) {
              directPutFailed.add(chunk.ref.encryptedHash)
              log.warn('presigned chunk PUT failed; using worker proxy for it', {
                index: chunk.ref.index,
                err
              })
            }
          }
        }
        if (!uploadedDirect) {
          await this.uploadChunk(token, sessionId, chunk.ref.index, chunk.data, {
            ...netOpts,
            onWaitingNetwork
          })
        }

        uploadState.completedChunks.add(chunk.ref.index)
        bytesUploaded += chunk.ref.size

        emit({
          attachmentId,
          phase: 'uploading',
          chunksCompleted: uploadState.completedChunks.size,
          totalChunks,
          bytesTransferred: bytesUploaded,
          totalBytes: fileStat.size
        })
      })

      const encryptedManifest = this.encryptManifest(manifest, fileKey, vaultKey, signingKeys)
      await this.completeUploadSession(
        token,
        sessionId,
        encryptedManifest,
        directEntries.length > 0 ? directEntries : null,
        netOpts
      )

      log.info('upload complete', { attachmentId, sessionId })
      emitTerminal('completed')

      return { attachmentId, sessionId, manifest }
    } catch (err) {
      // Every failure past the first progress event lands here: a rejected
      // initiate/chunk/complete response, a dead-lettered or aborted retry, a
      // cancelled upload. The attachmentId is minted per call, so a queue-level
      // retry reports under a NEW id — this attempt's id is finished either way
      // and must be stamped terminal rather than left in flight forever.
      emitTerminal('failed')
      throw err
    } finally {
      // The transfer is over by the time finally runs, so this can never orphan
      // an in-flight upload. The key is a server-issued session id unique to
      // this call, so the entry can only ever be ours (cancelUpload may have
      // dropped it already — deleting a missing key is a no-op).
      if (trackedSessionId !== null) this.activeUploads.delete(trackedSessionId)
      await file?.close()
      secureCleanup(fileKey)
      secureCleanup(signingKeys.secretKey)
    }
  }

  // ==========================================================================
  // Download (T151 download side)
  // ==========================================================================

  async downloadAttachment(
    attachmentId: string,
    targetPath: string,
    opts?: {
      targetIsDir?: boolean
      onProgress?: ProgressCallback
      /** Attachment ids queued to download next; their manifests share one call. */
      upcoming?: () => string[]
      /** The note whose own file `targetPath` is (#5580). */
      fileOwnerId?: string
    } & DownloadNetOptions
  ): Promise<DownloadResult> {
    const [token, vaultKey] = await this.requireAuth()
    // Per-call callback wins over the shared slot, mirroring uploadAttachment:
    // two concurrent downloads that both went through the singleton clobbered
    // each other, and whichever finished first cleared it for the survivor.
    // See uploadAttachment: lastProgress carries the id/counts the terminal emit
    // reuses, and stays null while no renderer entry exists to strand.
    let lastProgress: TransferProgress | null = null
    const emit = (p: TransferProgress): void => {
      lastProgress = p
      ;(opts?.onProgress ?? this.onProgress)?.(p)
    }
    const emitTerminal = (phase: 'completed' | 'failed'): void => {
      if (lastProgress) emit({ ...lastProgress, phase })
    }

    log.info('starting download', { attachmentId })

    const netOpts: DownloadNetOptions = {}
    if (opts?.pace) netOpts.pace = opts.pace
    if (opts?.isOnline) netOpts.isOnline = opts.isOnline
    if (opts?.signal) netOpts.signal = opts.signal

    const batchUrl = `${this.deps.getSyncServerUrl()}/sync/attachments/manifests/batch`
    const encryptedManifest =
      (await this.prefetch.takeManifest(attachmentId, opts?.upcoming, async (attachmentIds) => {
        // The server charges one blob_download token per id, so the pacer does too.
        for (let i = 0; i < attachmentIds.length; i++) await netOpts.pace?.()
        const body = JSON.stringify({ attachmentIds })
        return binaryFetch('POST', batchUrl, token, body, this.deps.fetchFn, netOpts.signal)
      })) ?? (await this.fetchManifest(token, attachmentId, netOpts))

    const signerPublicKey = await this.deps.getDevicePublicKey(encryptedManifest.signerDeviceId)
    if (!signerPublicKey) {
      throw new Error(
        `Unknown signer device: ${encryptedManifest.signerDeviceId}. Cannot verify manifest.`
      )
    }

    const { manifest, fileKey } = this.decryptManifest(encryptedManifest, vaultKey, signerPublicKey)
    // Set once this transfer is registered below; identifies OUR entry so the
    // finally can drop it on every exit without touching anyone else's.
    let trackedProgress: TransferProgress | null = null

    try {
      // Before any chunk request or write.
      requireOwnManifest(attachmentId, manifest)
      const totalChunks = manifest.chunks.length
      // Embedded-attachment flow: the caller only knows the note's attachments
      // directory — the filename lives in the (signed, decrypted) manifest.
      // basename + sanitize so a crafted manifest cannot escape the directory.
      const destPath = opts?.targetIsDir
        ? path.join(targetPath, sanitizeFilename(path.basename(manifest.filename)))
        : targetPath

      if (opts?.targetIsDir) {
        try {
          const existing = await stat(destPath)
          if (existing.size === manifest.size) {
            log.debug('attachment already materialized, skipping download', {
              attachmentId,
              path: destPath
            })
            return { filePath: destPath, manifest }
          }
        } catch {
          // not on disk yet — proceed with the download
        }
      }

      // A binary note's file a re-drive finds already holding these bytes, as
      // after a runtime restart dropped a request the new one landed
      // (VERIFY-5683). Only a landing on this same file skips the chunks: a
      // case twin's lands elsewhere. The landing runs then, its checks and
      // records included; a landing elsewhere runs once, after the download.
      if (
        opts?.fileOwnerId !== undefined &&
        (await holdsManifestBytes(destPath, manifest)) &&
        ((await this.deps.landingFor?.(destPath, attachmentId, opts.fileOwnerId)) ?? destPath) ===
          destPath
      ) {
        const landAt = await this.deps.beforeFileLands?.(
          destPath,
          attachmentId,
          manifest.checksum,
          opts.fileOwnerId
        )
        if ((landAt ?? destPath) === destPath) {
          log.debug('binary note file already holds the attachment, skipping download', {
            attachmentId
          })
          return { filePath: destPath, manifest }
        }
      }

      // Chunks are appended to this partial file in index order as they land —
      // never held in RAM as a whole file — and survive transient failures and
      // process restarts, so a retry resumes at the first missing chunk. The
      // final file appears at destPath only through the atomic rename below.
      // The partial is keyed by DESTINATION, not just attachment id: the same
      // attachment can be materialized at two paths concurrently (binary note
      // + canvas asset), and a failed transfer's cleanup must never delete the
      // bytes its survivor is appending to. Same destination across restarts
      // still maps to the same partial, which is what resume needs.
      const destDir = path.dirname(destPath)
      await ensureDirectory(destDir)
      const partialPath = path.join(
        destDir,
        `.${sanitizeFilename(attachmentId)}.${sanitizeFilename(path.basename(destPath))}.mrypart`
      )
      const statePath = `${partialPath}.json`
      const orderedChunks = [...manifest.chunks].toSorted((a, b) => a.index - b.index)

      const resumeFrom = await this.loadResumableState(partialPath, statePath, manifest)

      const downloadProgress: TransferProgress = {
        attachmentId,
        phase: 'downloading',
        chunksCompleted: resumeFrom.chunksDone,
        totalChunks,
        bytesTransferred: resumeFrom.bytesWritten,
        totalBytes: manifest.size
      }
      this.activeDownloads.set(attachmentId, downloadProgress)
      trackedProgress = downloadProgress
      if (resumeFrom.chunksDone > 0) {
        log.info('resuming download', {
          attachmentId,
          chunksDone: resumeFrom.chunksDone,
          totalChunks
        })
      }

      // The whole-file checksum must cover the resumed bytes too, so rebuild
      // the hash state from the partial on disk before continuing it.
      const wholeFileHashState = sodium.crypto_hash_sha256_init()
      if (resumeFrom.chunksDone > 0) {
        await hashFileInto(wholeFileHashState, partialPath)
      }

      let bytesDownloaded = resumeFrom.bytesWritten
      let landedAt = destPath
      let handle: Awaited<ReturnType<typeof open>> | null = null
      // Direct-to-R2 state for THIS transfer (#1836): URLs arm lazily over the
      // remaining chunks and degrade to the proxied path on any presign
      // trouble (server unavailable, expired URL past its one refresh).
      const directState: DirectDownloadState = {
        refreshUsed: false,
        fallbackToProxied: false
      }
      try {
        handle = await open(partialPath, resumeFrom.chunksDone > 0 ? 'a' : 'w', 0o600)

        for (let i = resumeFrom.chunksDone; i < totalChunks; i++) {
          const chunkRef = orderedChunks[i]
          const pendingHashes = orderedChunks.slice(i).map((c) => c.encryptedHash)
          const encryptedData = await this.downloadChunkDirectOrProxied(
            token,
            chunkRef.encryptedHash,
            pendingHashes,
            directState,
            {
              ...netOpts,
              onWaitingNetwork: () => emit({ ...downloadProgress, phase: 'waiting_network' })
            }
          )

          const nonce = encryptedData.subarray(0, 24)
          const ciphertext = encryptedData.subarray(24)
          const plaintext = decrypt(ciphertext, nonce, fileKey)

          const actualHash = sha256Hex(plaintext)
          if (actualHash !== chunkRef.hash) {
            throw new Error(
              `Chunk integrity failure at index ${chunkRef.index}: expected ${chunkRef.hash}, got ${actualHash}`
            )
          }

          sodium.crypto_hash_sha256_update(wholeFileHashState, plaintext)
          await handle.write(Buffer.from(plaintext))
          // fsync before the sidecar records the chunk as landed: the sidecar
          // must never claim bytes the OS still holds only in its page cache.
          await handle.sync()
          bytesDownloaded += chunkRef.size
          await persistResumeState(statePath, {
            version: 1,
            attachmentId,
            checksum: manifest.checksum,
            chunkCount: totalChunks,
            chunksDone: i + 1,
            bytesWritten: bytesDownloaded
          })

          downloadProgress.chunksCompleted = i + 1
          downloadProgress.bytesTransferred = bytesDownloaded
          downloadProgress.phase = 'decrypting'
          emit({ ...downloadProgress })
        }

        await handle.close()
        handle = null

        // oxlint-disable-next-line import/no-named-as-default-member -- default import required: tests vi.mock libsodium-wrappers-sumo with only a default export
        const wholeHash = sodium.to_hex(sodium.crypto_hash_sha256_final(wholeFileHashState))
        if (wholeHash !== manifest.checksum) {
          throw new Error(`File integrity failure: expected ${manifest.checksum}, got ${wholeHash}`)
        }

        try {
          landedAt =
            (await this.deps.beforeFileLands?.(
              destPath,
              attachmentId,
              manifest.checksum,
              opts?.fileOwnerId
            )) ?? destPath
          await rename(partialPath, landedAt)
        } catch (renameErr) {
          if (renameErr instanceof SupersededDownloadError) throw renameErr
          log.error('failed to write attachment', { filePath: destPath, err: renameErr })
          if (isDiskSpaceError(renameErr)) {
            throw new Error(getMainI18n().t('errors:attachment.diskFull'), { cause: renameErr })
          }
          throw new Error(getMainI18n().t('errors:attachment.writeFailed'), { cause: renameErr })
        }
        await unlink(statePath).catch(() => {})
      } catch (err) {
        if (handle) await handle.close().catch(() => {})
        if (!isResumableDownloadError(err) && !isDiskSpaceError(err)) {
          // Integrity/decrypt/fs failures poison the partial; 4xx means the
          // blob is gone and the partial would be an orphan. Start clean.
          // Disk-space errors are the exception: the verified prefix and its
          // sidecar stay put so a later attempt resumes instead of re-asking
          // the server for bytes it already has.
          await secureDeleteFile(partialPath).catch(() => {})
          await unlink(statePath).catch(() => {})
        }
        if (isDiskSpaceError(err)) {
          // Raw errno strings are useless in the UI; surface the localized,
          // actionable message. The plain Error classifies as transient
          // downstream (markDownloadFailed), so the redriver's exponential
          // backoff — not an immediate retry loop — decides when to resume.
          log.warn('download hit a full disk; keeping validated prefix for resume', {
            attachmentId,
            path: destPath,
            chunksDone: downloadProgress.chunksCompleted
          })
          throw new Error(getMainI18n().t('errors:attachment.diskFull'), { cause: err })
        }
        throw err
      }

      log.info('download complete', { attachmentId, path: landedAt })
      emitTerminal('completed')
      // Bootstrap throughput (#1835); no-op outside a fresh-device bootstrap.
      recordBootstrapBytes('attachments', bytesDownloaded)

      return { filePath: landedAt, manifest }
    } catch (err) {
      // Chunk fetch/decrypt failures, integrity mismatches and write failures
      // all reach here. The already-materialized early return above is silent by
      // design: it emits no progress, so there is nothing to terminate.
      emitTerminal('failed')
      throw err
    } finally {
      // Unlike uploads, the key here is the attachmentId, which a concurrent
      // download of the same attachment shares — it overwrites this entry when
      // it registers. Only remove the entry if it is still ours, so a transfer
      // that loses that race cannot blank out the live one's progress.
      if (this.activeDownloads.get(attachmentId) === trackedProgress) {
        this.activeDownloads.delete(attachmentId)
      }
      secureCleanup(fileKey)
    }
  }

  // ==========================================================================
  // Progress queries
  // ==========================================================================

  getUploadProgress(sessionId: string): TransferProgress | null {
    const state = this.activeUploads.get(sessionId)
    if (!state) return null
    return {
      attachmentId: state.attachmentId,
      phase: 'uploading',
      chunksCompleted: state.completedChunks.size,
      totalChunks: state.totalChunks,
      bytesTransferred: 0,
      totalBytes: state.totalBytes
    }
  }

  getDownloadProgress(attachmentId: string): TransferProgress | null {
    return this.activeDownloads.get(attachmentId) ?? null
  }

  async cancelUpload(sessionId: string): Promise<void> {
    this.activeUploads.delete(sessionId)

    // Drop the server-side session too, otherwise the storage reserved at
    // initiate stays counted against the user until the 24h TTL sweep.
    // Best-effort: the sweep is still the backstop if this fails.
    try {
      const token = await this.deps.getAccessToken()
      if (token) {
        const url = `${this.deps.getSyncServerUrl()}/sync/attachments/upload/${sessionId}`
        await binaryFetch('DELETE', url, token, undefined, this.deps.fetchFn)
      }
    } catch (err) {
      log.warn('failed to release cancelled upload session on server', { sessionId, err })
    }

    log.info('upload cancelled', { sessionId })
  }

  // ==========================================================================
  // Server communication
  // ==========================================================================

  private async initiateUploadSession(
    token: string,
    attachmentId: string,
    filename: string,
    totalSize: number,
    chunkCount: number,
    encryptedSize: number,
    options?: { signal?: AbortSignal; isOnline?: () => boolean } & {
      /** Ciphertext hashes enabling presigned PUTs (#1836); omit → proxied. */
      chunkHashes?: string[]
    }
  ): Promise<UploadInitResponse> {
    const url = `${this.deps.getSyncServerUrl()}/sync/attachments/upload/initiate`
    const body: UploadInitRequest = {
      attachmentId,
      filename,
      totalSize,
      chunkCount,
      encryptedSize,
      ...(options?.chunkHashes && options.chunkHashes.length > 0
        ? { chunkHashes: options.chunkHashes }
        : {})
    }

    const retryOpts: Partial<RetryOptions> = {
      maxRetries: 3,
      baseDelayMs: 2000
    }
    if (options?.signal) retryOpts.signal = options.signal
    if (options?.isOnline) retryOpts.isOnline = options.isOnline

    const { value: resp } = await withRetry(
      () => binaryFetch('POST', url, token, JSON.stringify(body), this.deps.fetchFn),
      retryOpts
    )
    if (!resp.ok) {
      const errBody = await resp.text()
      // Pass the raw body through as serverError so classifyError can tell a
      // file-too-large rejection apart from a storage-quota one (both are 413).
      throw new SyncServerError(`Failed to initiate upload: ${errBody}`, resp.status, errBody)
    }

    // chunkUrls/urlExpiresAt are optional contract fields: absent from an old
    // server or one without presign credentials → proxied upload flow.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse / response.json / require returns any; the asserted type is the wire or persisted contract and a runtime guard here would change behavior
    return (await resp.json()) as UploadInitResponse
  }

  private async checkResumableSession(
    token: string,
    sessionId: string,
    options?: { signal?: AbortSignal; isOnline?: () => boolean }
  ): Promise<number[] | null> {
    const url = `${this.deps.getSyncServerUrl()}/sync/attachments/upload/${sessionId}`

    try {
      const retryOpts: Partial<RetryOptions> = {
        maxRetries: 2,
        baseDelayMs: 1000
      }
      if (options?.signal) retryOpts.signal = options.signal
      if (options?.isOnline) retryOpts.isOnline = options.isOnline

      const { value: resp } = await withRetry(
        () => binaryFetch('GET', url, token, undefined, this.deps.fetchFn),
        retryOpts
      )

      if (resp.status === 410) {
        log.info('session expired, starting fresh', { sessionId })
        return null
      }
      if (!resp.ok) return null

      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse / response.json / require returns any; the asserted type is the wire or persisted contract and a runtime guard here would change behavior
      const data = (await resp.json()) as UploadStatusResponse
      return data.uploadedChunks.length > 0 ? data.uploadedChunks : null
    } catch {
      log.warn('checkResumableSession failed, starting fresh', { sessionId })
      return null
    }
  }

  private async uploadChunk(
    token: string,
    sessionId: string,
    chunkIndex: number,
    data: Uint8Array,
    options?: { signal?: AbortSignal; isOnline?: () => boolean; onWaitingNetwork?: () => void }
  ): Promise<void> {
    const url = `${this.deps.getSyncServerUrl()}/sync/attachments/upload/${sessionId}/chunk/${chunkIndex}`
    const retryOpts: Partial<RetryOptions> = {
      maxRetries: 5,
      baseDelayMs: 2000,
      onRetry: (_attempt, error) => {
        if (error instanceof NetworkError) options?.onWaitingNetwork?.()
      }
    }
    if (options?.signal) retryOpts.signal = options.signal
    if (options?.isOnline) retryOpts.isOnline = options.isOnline

    const { value: resp } = await withRetry(
      () => binaryFetch('PUT', url, token, data, this.deps.fetchFn),
      retryOpts
    )

    if (!resp.ok) {
      const errBody = await resp.text()
      throw new SyncServerError(`Failed to upload chunk ${chunkIndex}: ${errBody}`, resp.status)
    }
  }

  private async completeUploadSession(
    token: string,
    sessionId: string,
    encryptedManifest: EncryptedAttachmentManifest,
    directChunks: DirectChunkEntry[] | null,
    options?: { signal?: AbortSignal; isOnline?: () => boolean }
  ): Promise<void> {
    const url = `${this.deps.getSyncServerUrl()}/sync/attachments/upload/${sessionId}/complete`
    // directChunks is additive (#1836): only chunks actually PUT straight to
    // R2 are reported; the server head-verifies them before crediting quota.
    // Omitted entirely when the transfer was fully proxied (old-server safe).
    const body = JSON.stringify(
      directChunks && directChunks.length > 0
        ? { ...encryptedManifest, directChunks }
        : encryptedManifest
    )

    const retryOpts: Partial<RetryOptions> = {
      maxRetries: 3,
      baseDelayMs: 2000
    }
    if (options?.signal) retryOpts.signal = options.signal
    if (options?.isOnline) retryOpts.isOnline = options.isOnline

    const { value: resp } = await withRetry(
      () => binaryFetch('POST', url, token, body, this.deps.fetchFn),
      retryOpts
    )

    if (!resp.ok) {
      const errBody = await resp.text()
      throw new SyncServerError(`Failed to complete upload: ${errBody}`, resp.status)
    }
  }

  /**
   * withRetry with two download-specific twists:
   *
   * - `pace` runs before every attempt, so retries spend pacing tokens too.
   * - A 429 is NOT retried per item. binaryFetch surfaces it as RateLimitError,
   *   which withRetry would sleep on locally — but a rate limit is global by
   *   nature, so it must reach the DownloadQueue, which pauses EVERYTHING for
   *   Retry-After instead of letting the other in-flight items keep hammering.
   *   withRetry only aborts immediately on 4xx SyncServerErrors, so the 429 is
   *   smuggled through as one and unwrapped back to the original on the way out.
   */
  private async retryingRequest<T>(
    doRequest: () => Promise<T>,
    opts: {
      maxRetries: number
      baseDelayMs: number
      onWaitingNetwork?: () => void
    } & DownloadNetOptions
  ): Promise<T> {
    let rateLimited: RateLimitError | null = null
    const retryOpts: Partial<RetryOptions> = {
      maxRetries: opts.maxRetries,
      baseDelayMs: opts.baseDelayMs,
      retryOn429: false,
      onRetry: (_attempt, error) => {
        if (error instanceof NetworkError) opts.onWaitingNetwork?.()
      }
    }
    if (opts.signal) retryOpts.signal = opts.signal
    if (opts.isOnline) retryOpts.isOnline = opts.isOnline

    try {
      const { value } = await withRetry(async () => {
        await opts.pace?.()
        try {
          return await doRequest()
        } catch (err) {
          if (err instanceof RateLimitError) {
            rateLimited = err
            throw new SyncServerError('Rate limited', 429)
          }
          throw err
        }
      }, retryOpts)
      return value
    } catch (err) {
      const rateLimitedErr = rateLimited as RateLimitError | null
      if (rateLimitedErr && err instanceof SyncServerError && err.statusCode === 429) {
        throw rateLimitedErr
      }
      throw err
    }
  }

  /**
   * The first candidate attachment that holds exactly these bytes. A candidate
   * the server no longer has, or one this device cannot verify or decrypt, is
   * not a match. A transport failure throws, so the upload is retried rather
   * than made a second time.
   */
  private async findUploadedCopy(
    token: string,
    vaultKey: Uint8Array,
    candidates: string[],
    content: { checksum: string; size: number },
    netOpts: DownloadNetOptions
  ): Promise<AttachmentManifest | null> {
    for (const attachmentId of candidates) {
      try {
        const encrypted = await this.fetchManifest(token, attachmentId, netOpts)
        const signer = await this.deps.getDevicePublicKey(encrypted.signerDeviceId)
        if (!signer) continue
        const { manifest, fileKey } = this.decryptManifest(encrypted, vaultKey, signer)
        secureCleanup(fileKey)
        if (manifest.size === content.size && manifest.checksum === content.checksum) {
          return manifest
        }
      } catch (err) {
        if (isResumableDownloadError(err)) throw err
        log.debug('candidate attachment is not a match', { attachmentId, err })
      }
    }
    return null
  }

  /**
   * The server chunk hashes of an uploaded attachment, read from its signed
   * manifest, for freeing a deleted note's attachments (#3015). An empty list
   * means the server has no manifest for the id, so there is nothing to free.
   * Any other failure throws, a manifest naming another attachment included,
   * and the caller keeps the work for a later pass.
   */
  async chunkHashesOf(attachmentId: string): Promise<string[]> {
    const [token, vaultKey] = await this.requireAuth()
    let encrypted: EncryptedAttachmentManifest
    try {
      encrypted = await this.fetchManifest(token, attachmentId)
    } catch (err) {
      if (err instanceof SyncServerError && err.statusCode === 404) return []
      throw err
    }
    return this.manifestChunkHashes(attachmentId, encrypted, vaultKey)
  }

  /**
   * Whether this device uploaded the attachment: its manifest names this device
   * as signer and verifies (#6721). False when the server has no manifest for
   * the id or another device signed it. Any other failure throws.
   */
  async uploadedHere(attachmentId: string): Promise<boolean> {
    const [token, vaultKey, signingKeys] = await this.requireAuth()
    let encrypted: EncryptedAttachmentManifest
    try {
      encrypted = await this.fetchManifest(token, attachmentId)
    } catch (err) {
      if (err instanceof SyncServerError && err.statusCode === 404) return false
      throw err
    }
    // Another signer, a removed device included, is never this device: its key
    // may be gone, so verifying first would fail the release forever.
    if (encrypted.signerDeviceId !== signingKeys.deviceId) return false
    await this.verifiedManifest(attachmentId, encrypted, vaultKey)
    return true
  }

  /**
   * The whole-file sha256 of an uploaded attachment, read from its signed
   * manifest (#5608). Throws when the server has no manifest for the id, or
   * it cannot be fetched or verified, or it names another attachment.
   */
  async checksumOf(attachmentId: string, netOpts: DownloadNetOptions): Promise<string> {
    const [token, vaultKey] = await this.requireAuth()
    const encrypted = await this.fetchManifest(token, attachmentId, netOpts)
    return (await this.verifiedManifest(attachmentId, encrypted, vaultKey)).checksum
  }

  private async manifestChunkHashes(
    attachmentId: string,
    encrypted: EncryptedAttachmentManifest,
    vaultKey: Uint8Array
  ): Promise<string[]> {
    const manifest = await this.verifiedManifest(attachmentId, encrypted, vaultKey)
    return manifest.chunks.map((chunk) => chunk.encryptedHash)
  }

  private async verifiedManifest(
    attachmentId: string,
    encrypted: EncryptedAttachmentManifest,
    vaultKey: Uint8Array
  ): Promise<AttachmentManifest> {
    const signer = await this.deps.getDevicePublicKey(encrypted.signerDeviceId)
    if (!signer) throw new Error(`Unknown signer device: ${encrypted.signerDeviceId}`)
    const { manifest, fileKey } = this.decryptManifest(encrypted, vaultKey, signer)
    secureCleanup(fileKey)
    requireOwnManifest(attachmentId, manifest)
    return manifest
  }

  private async fetchManifest(
    token: string,
    attachmentId: string,
    netOpts?: DownloadNetOptions
  ): Promise<EncryptedAttachmentManifest> {
    const url = `${this.deps.getSyncServerUrl()}/sync/attachments/${attachmentId}/manifest`
    // The ok-check lives INSIDE the retried request so a 5xx is retried while a
    // 404/410 still aborts on the first answer (withRetry throws 4xx through),
    // which is what keeps the permanent-failure classification exact.
    return this.retryingRequest(
      async () => {
        const resp = await binaryFetch(
          'GET',
          url,
          token,
          undefined,
          this.deps.fetchFn,
          netOpts?.signal
        )
        if (!resp.ok) {
          throw new SyncServerError(`Failed to fetch manifest for ${attachmentId}`, resp.status)
        }
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse / response.json / require returns any; the asserted type is the wire or persisted contract and a runtime guard here would change behavior
        return (await resp.json()) as EncryptedAttachmentManifest
      },
      { maxRetries: 3, baseDelayMs: 2000, ...netOpts }
    )
  }

  private async downloadChunk(
    token: string,
    encryptedHash: string,
    netOpts?: DownloadNetOptions & { onWaitingNetwork?: () => void }
  ): Promise<Uint8Array> {
    const url = `${this.deps.getSyncServerUrl()}/sync/attachments/chunks/${encryptedHash}`
    return this.retryingRequest(
      async () => {
        const resp = await binaryFetch(
          'GET',
          url,
          token,
          undefined,
          this.deps.fetchFn,
          netOpts?.signal
        )
        if (!resp.ok) {
          throw new SyncServerError(`Failed to download chunk ${encryptedHash}`, resp.status)
        }
        // Read the body inside the retried attempt: a connection cut mid-body
        // must burn this attempt, not escape the retry budget.
        const arrayBuffer = await resp.arrayBuffer()
        return new Uint8Array(arrayBuffer)
      },
      { maxRetries: 5, baseDelayMs: 2000, ...netOpts }
    )
  }

  /**
   * One chunk, presigned-first (#1836): GET it straight from R2 when a valid
   * URL is at hand, otherwise (or after failure) through the Worker proxy.
   *
   * Both paths spend the SAME pacing tokens — retryingRequest awaits `pace`
   * before every attempt, direct ones included — because R2's own limits are
   * invisible to us while the client-side pacer remains the only throughput
   * knob. Resume stays chunk-level: chunks are separate R2 objects, so the
   * sidecar semantics from #1829 are untouched.
   */
  private async downloadChunkDirectOrProxied(
    token: string,
    encryptedHash: string,
    pendingHashes: string[],
    state: DirectDownloadState,
    netOpts?: DownloadNetOptions & { onWaitingNetwork?: () => void }
  ): Promise<Uint8Array> {
    const url = await this.nextPresignedDownloadUrl(
      token,
      encryptedHash,
      pendingHashes,
      state,
      netOpts
    )
    if (!url) {
      return this.downloadChunk(token, encryptedHash, netOpts)
    }

    try {
      return await this.fetchPresignedChunk(url, netOpts)
    } catch (err) {
      const refreshable = err instanceof SyncServerError && err.statusCode === 403
      if (refreshable && !state.refreshUsed) {
        // Expired/rejected signature: re-request the batch exactly once, then
        // accept the proxy as the answer.
        state.refreshUsed = true
        log.info('presigned chunk URL rejected; refreshing batch once', {
          hash: encryptedHash.slice(0, 12)
        })
        for (const h of pendingHashes) this.prefetch.forget(h)
        const retryUrl = await this.nextPresignedDownloadUrl(
          token,
          encryptedHash,
          pendingHashes,
          state,
          netOpts
        )
        if (retryUrl) {
          try {
            return await this.fetchPresignedChunk(retryUrl, netOpts)
          } catch (retryErr) {
            log.warn('refreshed presigned URL also failed; falling back to proxy', {
              hash: encryptedHash.slice(0, 12),
              err: retryErr
            })
          }
        }
      } else if (!refreshable) {
        log.warn('direct chunk download failed; falling back to proxy for this transfer', {
          hash: encryptedHash.slice(0, 12),
          err
        })
      }
      state.fallbackToProxied = true
      return this.downloadChunk(token, encryptedHash, netOpts)
    }
  }

  /** Presigned GET under the shared retry/pacing wrapper. */
  private fetchPresignedChunk(
    url: string,
    netOpts?: DownloadNetOptions & { onWaitingNetwork?: () => void }
  ): Promise<Uint8Array> {
    return this.retryingRequest(
      () =>
        fetchChunkFromPresignedUrl(
          url,
          { fetchFn: this.deps.fetchFn },
          netOpts?.signal ? { signal: netOpts.signal } : undefined
        ),
      { maxRetries: 3, baseDelayMs: 2000, ...netOpts }
    )
  }

  /**
   * Return a live URL for `hash`, presigning `pendingHashes` when it has none.
   * Null means "use the proxied path" without flipping any fallback state — the
   * NEXT chunk may legitimately get URLs again (the presign call failed
   * transiently).
   */
  private async nextPresignedDownloadUrl(
    token: string,
    hash: string,
    pendingHashes: string[],
    state: DirectDownloadState,
    netOpts?: DownloadNetOptions
  ): Promise<string | null> {
    if (state.fallbackToProxied || !this.presigner.available) return null
    return this.prefetch.presignedUrl(hash, pendingHashes, (hashes) =>
      this.presigner.fetchBatch(token, hashes, netOpts)
    )
  }

  /**
   * Decide where to restart a download. Returns chunk 0 unless a partial file
   * and its sidecar both exist, agree with THIS manifest (id, checksum, chunk
   * count), and the bytes on disk are exactly the chunks the sidecar claims.
   * Anything inconsistent discards the pair — resuming must never be able to
   * produce a file the final checksum would reject for stale-partial reasons.
   */
  private async loadResumableState(
    partialPath: string,
    statePath: string,
    manifest: AttachmentManifest
  ): Promise<{ chunksDone: number; bytesWritten: number }> {
    const fresh = { chunksDone: 0, bytesWritten: 0 }
    let state: DownloadResumeState
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse / response.json / require returns any; the asserted type is the wire or persisted contract and a runtime guard here would change behavior
      state = JSON.parse(await readFile(statePath, 'utf-8')) as DownloadResumeState
    } catch {
      // No sidecar (or unreadable): any partial lying around is unaccounted for.
      await unlink(partialPath).catch(() => {})
      await unlink(statePath).catch(() => {})
      return fresh
    }

    const orderedChunks = [...manifest.chunks].toSorted((a, b) => a.index - b.index)
    const expectedBytes = orderedChunks
      .slice(0, state.chunksDone)
      .reduce((sum, c) => sum + c.size, 0)

    let onDiskSize = -1
    try {
      onDiskSize = (await stat(partialPath)).size
    } catch {
      // partial vanished — fall through to discard below
    }

    const valid =
      state.version === 1 &&
      state.attachmentId === manifest.id &&
      state.checksum === manifest.checksum &&
      state.chunkCount === manifest.chunks.length &&
      Number.isInteger(state.chunksDone) &&
      state.chunksDone > 0 &&
      state.chunksDone <= manifest.chunks.length &&
      onDiskSize === expectedBytes &&
      state.bytesWritten === expectedBytes

    if (!valid) {
      await unlink(partialPath).catch(() => {})
      await unlink(statePath).catch(() => {})
      return fresh
    }

    return { chunksDone: state.chunksDone, bytesWritten: state.bytesWritten }
  }

  // ==========================================================================
  // Crypto — Manifest encryption/decryption
  // ==========================================================================

  private encryptManifest(
    manifest: AttachmentManifest,
    fileKey: Uint8Array,
    vaultKey: Uint8Array,
    signingKeys: { secretKey: Uint8Array; publicKey: Uint8Array; deviceId: string }
  ): EncryptedAttachmentManifest {
    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest))
    const { ciphertext: encManifest, nonce: manifestNonce } = encrypt(manifestBytes, fileKey)
    const { wrappedKey, nonce: keyNonce } = wrapFileKey(fileKey, vaultKey)

    const signaturePayload: Record<string, unknown> = {
      encryptedManifest: toB64(encManifest),
      manifestNonce: toB64(manifestNonce),
      encryptedFileKey: toB64(wrappedKey),
      keyNonce: toB64(keyNonce)
    }

    const signature = signPayload(
      signaturePayload,
      CBOR_FIELD_ORDER.ATTACHMENT_MANIFEST,
      signingKeys.secretKey
    )

    return {
      encryptedManifest: toB64(encManifest),
      manifestNonce: toB64(manifestNonce),
      encryptedFileKey: toB64(wrappedKey),
      keyNonce: toB64(keyNonce),
      manifestSignature: toB64(signature),
      signerDeviceId: signingKeys.deviceId
    }
  }

  private decryptManifest(
    encrypted: EncryptedAttachmentManifest,
    vaultKey: Uint8Array,
    signerPublicKey: Uint8Array
  ): { manifest: AttachmentManifest; fileKey: Uint8Array } {
    const signaturePayload: Record<string, unknown> = {
      encryptedManifest: encrypted.encryptedManifest,
      manifestNonce: encrypted.manifestNonce,
      encryptedFileKey: encrypted.encryptedFileKey,
      keyNonce: encrypted.keyNonce
    }

    const verified = verifySignature(
      signaturePayload,
      CBOR_FIELD_ORDER.ATTACHMENT_MANIFEST,
      fromB64(encrypted.manifestSignature),
      signerPublicKey
    )

    if (!verified) {
      // Typed, not a bare Error: the download failure classifier reads the
      // name to stop re-probing a manifest no retry can verify (#2218).
      throw new ManifestSignatureError(encrypted.signerDeviceId)
    }

    const wrappedKey = fromB64(encrypted.encryptedFileKey)
    const keyNonce = fromB64(encrypted.keyNonce)
    const fileKey = unwrapFileKey(wrappedKey, keyNonce, vaultKey)

    const encManifest = fromB64(encrypted.encryptedManifest)
    const manifestNonce = fromB64(encrypted.manifestNonce)
    const manifestBytes = decrypt(encManifest, manifestNonce, fileKey)

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse / response.json / require returns any; the asserted type is the wire or persisted contract and a runtime guard here would change behavior
    const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as AttachmentManifest
    return { manifest, fileKey }
  }

  // ==========================================================================
  // Internal utilities
  // ==========================================================================

  private async requireAuth(): Promise<
    [string, Uint8Array, { secretKey: Uint8Array; publicKey: Uint8Array; deviceId: string }]
  > {
    const [token, vaultKey, signingKeys] = await Promise.all([
      this.deps.getAccessToken(),
      this.deps.getVaultKey(),
      this.deps.getSigningKeys()
    ])

    if (!token) throw new Error('Not authenticated — no access token')
    if (!vaultKey) throw new Error('Vault is locked — no vault key')
    if (!signingKeys) throw new Error('Device keys not available')

    return [token, vaultKey, signingKeys]
  }
}

// ============================================================================
// Mime type heuristic
// ============================================================================

function guessMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase()
  const mimeMap: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.zip': 'application/zip',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json',
    '.csv': 'text/csv'
  }
  return mimeMap[ext] ?? 'application/octet-stream'
}
