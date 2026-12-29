import { cors } from 'hono/cors'

import { createRouter } from './routes/router'
import { auth } from './routes/auth'
import { calendarChannels } from './routes/calendar-channels'
import { diagnostics } from './routes/diagnostics'
import { feedback } from './routes/feedback'
import { iosBeta } from './routes/ios-beta'
import { ocr } from './routes/ocr'
import { telemetry } from './routes/telemetry'
import { webhooks } from './routes/webhooks'
import { appStoreBilling } from './routes/app-store-billing'
import {
  cleanupConsumedSetupTokens,
  cleanupExpiredBootstrapSessions,
  cleanupExpiredGoogleCalendarChannels,
  cleanupExpiredLinkingSessions,
  cleanupExpiredOtpCodes,
  cleanupExpiredRefreshTokens,
  cleanupDeletedDocumentBodies,
  cleanupExpiredTombstones,
  cleanupExpiredUploadSessions,
  cleanupOrphanedBlobChunks,
  cleanupOrphanedPackObjects,
  cleanupStaleIdentifySessions,
  cleanupStaleRateLimits
} from './services/cleanup'
import { createLogger } from './lib/logger'
import { captureServerError } from './services/analytics'
import { syncReleaseDownloadCounts } from './services/release-downloads'
import { runPackBackfill } from './services/pack-backfill'
import { handlePackQueueMessage } from './services/pack-consumer'
import type { Bindings } from './types'

export { UserSyncState } from './durable-objects/user-sync-state'
export { LinkingSession } from './durable-objects/linking-session'
export { RateLimiter } from './durable-objects/rate-limiter'

const logger = createLogger('Server')

// Electron routes all requests through main process (no browser CORS).
// Only development servers need explicit origins; staging/production
// rely on ALLOWED_ORIGIN env var for any web-based clients.
// staging also allows the local Vite dev server: there is no deployed
// staging.memrynote.com, so billing/auth flows are exercised from a local
// landing build pointed at sync-staging. Production stays closed.
const ORIGIN_BY_ENV: Record<string, string[]> = {
  development: ['http://localhost:5173', 'http://localhost:3000'],
  staging: ['http://localhost:5173'],
  production: []
}

const app = createRouter((router) => {
  router.use('*', async (c, next) => {
    const origins = [...(ORIGIN_BY_ENV[c.env.ENVIRONMENT] ?? [])]
    if (c.env.ALLOWED_ORIGIN) {
      origins.push(c.env.ALLOWED_ORIGIN)
    }
    const middleware = cors({ origin: origins })
    return middleware(c, next)
  })

  /** Keys already reported by the development-only missing-secret warning below. */
  const warnedMissingSecrets = new Set<string>()

  router.use('*', async (c, next) => {
    const env = c.env.ENVIRONMENT
    if (!env) {
      throw new Error('ENVIRONMENT binding is required (development | staging | production)')
    }

    const requiredSecrets = [
      'JWT_PUBLIC_KEY',
      'JWT_PRIVATE_KEY',
      'RESEND_API_KEY',
      'OTP_HMAC_KEY',
      'RECOVERY_DUMMY_SECRET',
      'WEBHOOK_HMAC_KEY',
      'PADDLE_WEBHOOK_SECRET',
      'PADDLE_CHECKOUT_TOKEN_SECRET',
      'PADDLE_API_KEY',
      'TELEMETRY_HMAC_KEY',
      'POSTHOG_KEY'
    ] as const

    for (const key of requiredSecrets) {
      const value = c.env[key]
      const missing = typeof value !== 'string' || value.length === 0

      if (missing && env !== 'development') {
        throw new Error(`Missing required secret: ${key}`)
      }

      if (missing && env === 'development') {
        // Once per key per isolate, not once per request. This middleware runs on
        // every request, so a dev/CI deployment that intentionally leaves optional
        // secrets unbound (the E2E sync harness binds none of them) used to bury
        // the test log under thousands of identical lines.
        if (!warnedMissingSecrets.has(key)) {
          warnedMissingSecrets.add(key)
          logger.warn('Missing secret binding', { key })
        }
      }
    }

    await next()
  })

  router.route('/auth', auth)
  router.route('/auth/billing/app-store', appStoreBilling)
  router.route('/telemetry', telemetry)
  router.route('/diagnostics', diagnostics)
  router.route('/feedback', feedback)
  router.route('/ios-beta', iosBeta)
  router.route('/webhooks', webhooks)
  router.route('/calendar/channels', calendarChannels)
  router.route('/ocr', ocr)
})

// GitHub release download counts are a once-a-day pull, so they ride their own
// trigger rather than the 6-hourly cleanup sweep (see wrangler.toml [triggers]).
const DAILY_CRON = '0 4 * * *'

const scheduled: ExportedHandlerScheduledHandler<Bindings> = async (event, env, _ctx) => {
  const tasks: Array<[string, Promise<unknown>]> = [
    // Action names are verbatim here rather than prefixed at the call site: the
    // cleanups keep the `cleanup_` action names they have always emitted, while
    // the daily release pull is not a cleanup and must not inherit that prefix.
    ['cleanup_expired_otp_codes', cleanupExpiredOtpCodes(env.DB)],
    ['cleanup_expired_linking_sessions', cleanupExpiredLinkingSessions(env.DB)],
    ['cleanup_expired_upload_sessions', cleanupExpiredUploadSessions(env.DB, env.STORAGE)],
    ['cleanup_stale_rate_limits', cleanupStaleRateLimits(env.DB)],
    ['cleanup_consumed_setup_tokens', cleanupConsumedSetupTokens(env.DB)],
    ['cleanup_expired_tombstones', cleanupExpiredTombstones(env.DB, env.STORAGE, env)],
    ['cleanup_deleted_document_bodies', cleanupDeletedDocumentBodies(env.DB, env.STORAGE, env)],
    ['cleanup_orphaned_blob_chunks', cleanupOrphanedBlobChunks(env.DB, env.STORAGE)],
    ['cleanup_orphaned_pack_objects', cleanupOrphanedPackObjects(env.DB, env.STORAGE)],
    ['cleanup_expired_gcal_channels', cleanupExpiredGoogleCalendarChannels(env.DB)],
    ['cleanup_stale_identify_sessions', cleanupStaleIdentifySessions(env.DB)],
    ['cleanup_expired_bootstrap_sessions', cleanupExpiredBootstrapSessions(env.DB)],
    ['cleanup_expired_refresh_tokens', cleanupExpiredRefreshTokens(env.DB)],
    // Pack backfill (#1839) rides the 6-hourly trigger: it enqueues bounded
    // per-vault backfill messages and the queue consumer builds (#5278, see
    // pack-backfill.ts), resumed via watermarks until every vault is packed.
    ['pack_backfill', runPackBackfill(env.DB, env.STORAGE, env.PACK_BACKFILL_QUEUE)]
  ]

  if (event.cron === DAILY_CRON) {
    tasks.push(['release_download_counts', syncReleaseDownloadCounts(env)])
  }

  const results = await Promise.allSettled(tasks.map(([, promise]) => promise))

  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') {
      // captureServerError logs + pushes a redacted log line and an event to PostHog
      await captureServerError(env, {
        error: result.reason,
        source: 'cron',
        action: tasks[i][0],
        // No hardcoded 500 any more: an error that carries its own status says
        // so (GitHub's rate limiter answering the release pull is a handled
        // 403, not a server fault), and everything else still defaults to 500
        // inside captureServerError.
        handled: true
      })
    }
  }
}

export { app }

// Queue consumer for pack compaction (#1839) and for the pack backfill queue
// (#5278): the body says which, so one handler serves both. Thin on purpose — message
// validation, retry semantics, and all compaction logic live in
// services/pack-consumer.ts / services/pack-compaction.ts so they stay
// testable without real Queues.
const queue: ExportedHandlerQueueHandler<Bindings> = async (batch, env, _ctx) => {
  // Messages are processed SEQUENTIALLY even if the platform delivers a
  // batch: each message can build packs (hundreds of subrequests), and
  // concurrent builds would make the invocation's subrequest budget
  // unpredictable. wrangler.toml pins max_batch_size = 1; this loop is the
  // belt to that suspenders.
  for (const message of batch.messages) {
    try {
      await handlePackQueueMessage(env, message.body)
    } catch (error) {
      logger.error('pack compaction failed; retrying delivery', {
        messageId: message.id,
        error: error instanceof Error ? error.message : String(error)
      })
      // Throwing inside the queue handler makes the platform retry every
      // message of the batch (at-least-once); the core is idempotent, so a
      // redelivery is at worst one no-op pass. markAllFailed vs retry per
      // message: with batch size 1 they are equivalent.
      throw error
    }
  }
}

export default { fetch: app.fetch, scheduled, queue }
