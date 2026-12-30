import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Context } from 'hono'

import { CRDT_SNAPSHOT_NOT_COVERED } from '@memry/contracts/sync-api'

import { createLogger } from './logger'
import type { AnalyticsEnv, ServerErrorCaptureInput } from '../services/analytics'
import type { AppContext } from '../types'

const logger = createLogger('ErrorHandler')

export const ErrorCodes = {
  AUTH_INVALID_TOKEN: 'AUTH_INVALID_TOKEN',
  AUTH_TOKEN_EXPIRED: 'AUTH_TOKEN_EXPIRED',
  AUTH_DEVICE_REVOKED: 'AUTH_DEVICE_REVOKED',
  AUTH_CREDENTIAL_INVALID: 'AUTH_CREDENTIAL_INVALID',
  AUTH_CREDENTIAL_EXPIRED: 'AUTH_CREDENTIAL_EXPIRED',
  AUTH_CREDENTIAL_USED: 'AUTH_CREDENTIAL_USED',
  INSTANCE_MISMATCH: 'INSTANCE_MISMATCH',
  INSTANCE_RESTORED: 'INSTANCE_RESTORED',
  AUTH_INVALID_OTP: 'AUTH_INVALID_OTP',
  AUTH_OTP_EXPIRED: 'AUTH_OTP_EXPIRED',
  AUTH_OTP_MAX_ATTEMPTS: 'AUTH_OTP_MAX_ATTEMPTS',
  AUTH_RATE_LIMITED: 'AUTH_RATE_LIMITED',
  AUTH_INVALID_PROVIDER: 'AUTH_INVALID_PROVIDER',
  AUTH_DEVICE_NOT_FOUND: 'AUTH_DEVICE_NOT_FOUND',
  AUTH_TOKEN_ROTATION_FAILED: 'AUTH_TOKEN_ROTATION_FAILED',
  // The account already holds MAX_DEVICES_PER_USER active devices (#2944).
  // Servers before this code sent 409 VALIDATION_ERROR for the same refusal.
  AUTH_DEVICE_LIMIT_REACHED: 'AUTH_DEVICE_LIMIT_REACHED',

  LINKING_SESSION_NOT_FOUND: 'LINKING_SESSION_NOT_FOUND',
  LINKING_SESSION_EXPIRED: 'LINKING_SESSION_EXPIRED',
  LINKING_INVALID_TRANSITION: 'LINKING_INVALID_TRANSITION',
  LINKING_DUPLICATE_SESSION: 'LINKING_DUPLICATE_SESSION',
  LINKING_CONCURRENT_ATTEMPT: 'LINKING_CONCURRENT_ATTEMPT',
  LINKING_SECRET_INVALID: 'LINKING_SECRET_INVALID',
  LINKING_IP_MISMATCH: 'LINKING_IP_MISMATCH',
  LINKING_ACCOUNT_MISMATCH: 'LINKING_ACCOUNT_MISMATCH',

  SYNC_ITEM_NOT_FOUND: 'SYNC_ITEM_NOT_FOUND',
  SYNC_VERSION_CONFLICT: 'SYNC_VERSION_CONFLICT',
  SYNC_INVALID_SIGNATURE: 'SYNC_INVALID_SIGNATURE',
  // A per-item rejection: the item signature verified but its delete
  // attestation did not (protocol 04 §4.8.4). Distinct from
  // SYNC_INVALID_SIGNATURE, which clients read as a device-key mismatch.
  // Builds before #5247 B17b treat it as an unknown per-item refusal.
  SYNC_INVALID_DELETE_ATTESTATION: 'SYNC_INVALID_DELETE_ATTESTATION',
  SYNC_INVALID_CURSOR: 'SYNC_INVALID_CURSOR',
  SYNC_BATCH_TOO_LARGE: 'SYNC_BATCH_TOO_LARGE',
  // A single push item the record schema refuses. Reported per item in
  // `rejected[]` rather than as a request-level 400, so the rest of the batch
  // still commits and the client can retire the one row that can never be
  // accepted (#2320).
  SYNC_INVALID_ITEM: 'SYNC_INVALID_ITEM',
  SYNC_REPLAY_DETECTED: 'SYNC_REPLAY_DETECTED',
  SYNC_DELETE_WINS: 'SYNC_DELETE_WINS',
  SYNC_VERSION_INCOMPATIBLE: 'SYNC_VERSION_INCOMPATIBLE',
  SYNC_PAYMENT_REQUIRED: 'SYNC_PAYMENT_REQUIRED',
  // A Paddle billing route called while the App Store bills the winning grant.
  BILLING_MANAGED_BY_APP_STORE: 'BILLING_MANAGED_BY_APP_STORE',
  // A signed App Store transaction or notification that fails verification or does not belong to the caller.
  BILLING_APP_STORE_INVALID: 'BILLING_APP_STORE_INVALID',
  SYNC_VAULT_LIMIT_EXCEEDED: 'SYNC_VAULT_LIMIT_EXCEEDED',
  SYNC_VAULT_NOT_FOUND: 'SYNC_VAULT_NOT_FOUND',
  // A coversThrough snapshot push below the cursor of a snapshot another
  // device wrote (#2299): a per-note 409, never retried until the next pull.
  CRDT_SNAPSHOT_NOT_COVERED,

  // Bootstrap sessions (#1837): a fresh-device pull window. NOT_ELIGIBLE is a
  // typed 409 (the device already synced this vault) so the client can fall
  // back to steady-state pacing without guessing; SESSION_LIMIT is the
  // per-user concurrent cap answering 429; INVALID covers expired, forged or
  // revoked tokens on the dedicated bootstrap endpoints. IDENTITY_MISMATCH is
  // the 403 for a valid token presented by any other authenticated context —
  // renewal/close require the session's own identity. SESSION_EXPIRED is the
  // typed end-of-life once the absolute max session lifetime is spent; the
  // client falls back to steady-state pacing exactly as it does for INVALID.
  BOOTSTRAP_NOT_ELIGIBLE: 'BOOTSTRAP_NOT_ELIGIBLE',
  BOOTSTRAP_SESSION_LIMIT: 'BOOTSTRAP_SESSION_LIMIT',
  BOOTSTRAP_SESSION_INVALID: 'BOOTSTRAP_SESSION_INVALID',
  BOOTSTRAP_IDENTITY_MISMATCH: 'BOOTSTRAP_IDENTITY_MISMATCH',
  BOOTSTRAP_SESSION_EXPIRED: 'BOOTSTRAP_SESSION_EXPIRED',
  BOOTSTRAP_UNAVAILABLE: 'BOOTSTRAP_UNAVAILABLE',

  CRYPTO_INVALID_PAYLOAD: 'CRYPTO_INVALID_PAYLOAD',
  CRYPTO_DECRYPTION_FAILED: 'CRYPTO_DECRYPTION_FAILED',
  CRYPTO_INVALID_VERSION: 'CRYPTO_INVALID_VERSION',

  STORAGE_QUOTA_EXCEEDED: 'STORAGE_QUOTA_EXCEEDED',
  STORAGE_FILE_TOO_LARGE: 'STORAGE_FILE_TOO_LARGE',
  STORAGE_BLOB_NOT_FOUND: 'STORAGE_BLOB_NOT_FOUND',
  STORAGE_UPLOAD_FAILED: 'STORAGE_UPLOAD_FAILED',
  STORAGE_UNAUTHORIZED: 'STORAGE_UNAUTHORIZED',
  STORAGE_VERSION_CONFLICT: 'STORAGE_VERSION_CONFLICT',
  STORAGE_HASH_MISMATCH: 'STORAGE_HASH_MISMATCH',
  // Presigned R2 URLs are not configured on this deployment (secrets absent) —
  // a typed, permanent signal so clients fall back to the proxied blob paths.
  STORAGE_PRESIGN_UNAVAILABLE: 'STORAGE_PRESIGN_UNAVAILABLE',

  UPLOAD_SESSION_NOT_FOUND: 'UPLOAD_SESSION_NOT_FOUND',
  UPLOAD_SESSION_EXPIRED: 'UPLOAD_SESSION_EXPIRED',
  UPLOAD_CHUNK_CONFLICT: 'UPLOAD_CHUNK_CONFLICT',
  UPLOAD_INCOMPLETE: 'UPLOAD_INCOMPLETE',
  ATTACHMENT_NOT_FOUND: 'ATTACHMENT_NOT_FOUND',

  CLIENT_UPGRADE_REQUIRED: 'CLIENT_UPGRADE_REQUIRED',
  PLATFORM_WRITES_DISABLED: 'PLATFORM_WRITES_DISABLED',

  VALIDATION_ERROR: 'VALIDATION_ERROR',
  VALIDATION_INVALID_EMAIL: 'VALIDATION_INVALID_EMAIL',
  VALIDATION_BODY_TOO_LARGE: 'VALIDATION_BODY_TOO_LARGE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  RATE_LIMITED: 'RATE_LIMITED',

  // Queues answered the compaction nudge with backpressure (#1997). Never
  // reaches a client: the nudge runs in waitUntil after the response is sent,
  // so this code exists purely to classify the failure as expected telemetry.
  PACK_ENQUEUE_RATE_LIMITED: 'PACK_ENQUEUE_RATE_LIMITED',

  WS_RATE_LIMITED: 'WS_RATE_LIMITED',
  WS_TOKEN_EXPIRED: 'WS_TOKEN_EXPIRED',
  WS_INVALID_CONNECTION: 'WS_INVALID_CONNECTION'
} as const

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes]

export class AppError extends Error {
  readonly code: ErrorCode
  readonly statusCode: number
  /** Extra fields for the `error` object of the response, e.g. a refusal's cursor. */
  details?: Record<string, unknown>

  constructor(code: ErrorCode, message: string, statusCode = 500) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.statusCode = statusCode
  }
}

export const formatErrorResponse = (
  error: AppError
): { error: { code: ErrorCode; message: string } & Record<string, unknown> } => ({
  error: {
    ...error.details,
    code: error.code,
    message: error.message
  }
})

// Loaded on demand: services/analytics reaches this module back through
// services/telemetry (AppError), so a static import here is a cycle.
const captureServerErrorLazily = async (
  env: AnalyticsEnv,
  input: ServerErrorCaptureInput
): Promise<void> => {
  const { captureServerError } = await import('../services/analytics')
  return captureServerError(env, input)
}

const scheduleServerErrorCapture = (
  err: Error,
  c: Context<AppContext>,
  metadata: {
    statusCode: number
    errorCode: string
    handled: boolean
  }
): void => {
  if (!c.req) return

  let executionCtx: { waitUntil?: (promise: Promise<unknown>) => void } | undefined
  try {
    executionCtx = c.executionCtx
  } catch {
    return
  }
  if (!executionCtx?.waitUntil) return

  executionCtx.waitUntil(
    captureServerErrorLazily(c.env, {
      error: err,
      method: c.req.method,
      path: c.req.path,
      source: 'ErrorHandler',
      action: 'request_failed',
      statusCode: metadata.statusCode,
      errorCode: metadata.errorCode,
      handled: metadata.handled,
      userId: c.get('userId'),
      deviceId: c.get('deviceId'),
      vaultId: c.get('vaultId')
    })
  )
}

export const errorHandler = (err: Error, c: Context<AppContext>): Response => {
  if (err instanceof AppError) {
    scheduleServerErrorCapture(err, c, {
      statusCode: err.statusCode,
      errorCode: err.code,
      handled: true
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
    return c.json(formatErrorResponse(err), { status: err.statusCode as ContentfulStatusCode })
  }

  logger.error(err.message, { code: 'UNHANDLED_ERROR', stack: err.stack })
  scheduleServerErrorCapture(err, c, {
    statusCode: 500,
    errorCode: 'UNHANDLED_ERROR',
    handled: false
  })
  const fallback = new AppError(ErrorCodes.INTERNAL_ERROR, 'Internal server error', 500)
  return c.json(formatErrorResponse(fallback), 500)
}
