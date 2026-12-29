import { Hono, type MiddlewareHandler } from 'hono'
import { AppError, ErrorCodes, errorHandler } from '../lib/errors'
import { createLogger } from '../lib/logger'
import { securityHeaders } from '../middleware/security'
import { logCrdtTraffic } from '../services/sync-telemetry'
import type { AppContext } from '../types'
import { blob } from './blob'
import { bootstrap } from './bootstrap'
import { devices } from './devices'
import { linking } from './linking'
import { sync } from './sync'

const logger = createLogger('Server')

const MAX_BODY_BYTES_API = 1 * 1024 * 1024
// Sync routes carry encrypted payloads the routes themselves cap at 5MB
// decoded (MAX_UPDATE_BYTES, MAX_ENCRYPTED_DATA_BYTES); base64 plus the JSON
// envelope needs headroom above that, or those route checks are unreachable.
const MAX_BODY_BYTES_SYNC = 8 * 1024 * 1024
const MAX_BODY_BYTES_BLOB = 10 * 1024 * 1024
// Raised from 128 KiB to 512 KiB so valid 50-event error batches with stack
// traces, 50-line diagnostic log batches, and 200-line incident reports do not
// fail with 413 (which desktop ShipQueue treats as a permanent drop).
const MAX_BODY_BYTES_TELEMETRY = 512 * 1024

// A body over the cap dies HERE, before any route runs. For `/sync/crdt/*` that
// meant the route's own `snapshot_rejected` / `updates_rejected` event — the one
// carrying `totalBytes`, the single most useful number for diagnosing an
// oversized CRDT payload — was never emitted, and the only trace left was a bare
// 413 with no size in it. Emit the route's event here instead, with the size we
// observed, so a rejection stays diagnosable wherever it is caught. `totalBytes`
// is the ENCODED request body (base64 + JSON envelope), roughly 4/3 of the
// decoded snapshot the route would have measured.
const CRDT_REJECTION_EVENT: Record<string, 'snapshot_rejected' | 'updates_rejected'> = {
  '/sync/crdt/snapshot': 'snapshot_rejected',
  '/sync/crdt/updates': 'updates_rejected',
  '/sync/crdt/updates/push-batch': 'updates_rejected'
}

const logOversizedCrdtBody = (path: string, observedBytes: number): void => {
  const event = CRDT_REJECTION_EVENT[path]
  if (!event) return

  logCrdtTraffic({
    endpoint: path,
    event,
    totalBytes: observedBytes,
    latencyMs: 0,
    reason: 'body_limit_exceeded'
  })
}

const bodyLimitError = (path: string, observedBytes: number, maxBodyBytes: number) => {
  logOversizedCrdtBody(path, observedBytes)
  if (path.startsWith('/telemetry/') || path.startsWith('/diagnostics/')) {
    logger.warn('Telemetry payload exceeded body size limit', {
      metric: 'telemetry_health',
      outcome: 'body_too_large',
      path,
      observedBytes,
      maxBodyBytes
    })
  }
  throw new AppError(ErrorCodes.VALIDATION_BODY_TOO_LARGE, 'Request body too large', 413)
}

const METHOD_WITHOUT_BODY = new Set(['GET', 'HEAD', 'OPTIONS'])

const getMaxBodyBytes = (path: string): number => {
  if (path.startsWith('/telemetry/') || path.startsWith('/diagnostics/')) {
    return MAX_BODY_BYTES_TELEMETRY
  }

  const isBlobRoute = path.includes('/blob') || path.includes('/attachments/')
  if (isBlobRoute) {
    return MAX_BODY_BYTES_BLOB
  }

  return path.startsWith('/sync/') ? MAX_BODY_BYTES_SYNC : MAX_BODY_BYTES_API
}

// `observedBytes` is what was counted before the read stopped: exact when the
// body fits, and a lower bound (just past the cap) when it does not — the stream
// is deliberately abandoned rather than buffered to measure a payload we are
// about to reject.
interface BodyLimitCheck {
  withinLimit: boolean
  observedBytes: number
}

const isBodyWithinLimit = async (
  request: Request,
  maxBodyBytes: number
): Promise<BodyLimitCheck> => {
  if (!request.body) {
    return { withinLimit: true, observedBytes: 0 }
  }

  const reader = request.clone().body?.getReader()
  if (!reader) {
    return { withinLimit: true, observedBytes: 0 }
  }

  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        return { withinLimit: true, observedBytes: totalBytes }
      }

      totalBytes += value.byteLength
      if (totalBytes > maxBodyBytes) {
        return { withinLimit: false, observedBytes: totalBytes }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

const bodyLimit: MiddlewareHandler<AppContext> = async (c, next) => {
  const maxBodyBytes = getMaxBodyBytes(c.req.path)

  const contentLength = c.req.header('Content-Length')
  if (contentLength && Number(contentLength) > maxBodyBytes) {
    bodyLimitError(c.req.path, Number(contentLength), maxBodyBytes)
  }

  if (!METHOD_WITHOUT_BODY.has(c.req.method)) {
    const { withinLimit, observedBytes } = await isBodyWithinLimit(c.req.raw, maxBodyBytes)
    if (!withinLimit) {
      bodyLimitError(c.req.path, observedBytes, maxBodyBytes)
    }
  }

  await next()
}

export function createRouter(configure: (app: Hono<AppContext>) => void) {
  const app = new Hono<AppContext>()
  app.onError(errorHandler)
  app.use('*', securityHeaders)
  app.use('*', bodyLimit)
  configure(app)

  app.get('/health', (c) => c.json({ status: 'ok' }))
  app.route('/auth/linking', linking)
  app.route('/devices', devices)
  // Mount `/sync/bootstrap` before `/sync` so bootstrap requests hit their own
  // middleware stack directly without traversing `sync` and `blob` first.
  app.route('/sync/bootstrap', bootstrap)
  app.route('/sync', sync)
  app.route('/sync', blob)

  return app
}
