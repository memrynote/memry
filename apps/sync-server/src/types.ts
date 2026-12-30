import type { EncryptionKeyState } from '@memry/contracts/auth-api'
import type { SelfHostedIdentity } from '@memry/contracts/self-hosted'
import type { ConsumeResponse } from './durable-objects/rate-limiter'
import type { SyncSubscription } from './lib/sync-types'
import type { SyncMiddlewareState } from './middleware/sync-middleware-state'
import type { PackCompactionMessageBody } from './services/pack-queue'
import type { SyncAccess } from './services/entitlements'
import type { PrivateSockets, SocketUpgrade } from './standalone/socket'
import type { PrivateSessions } from './standalone/owner/sessions'
import type { ClientIdentity } from './lib/client-identity'

export type Bindings = {
  DB: D1Database
  STORAGE: R2Bucket
  // Public OCR language data under ocr/v1/ (routes/ocr.ts). Not user data.
  OCR_DATA: R2Bucket
  USER_SYNC_STATE: DurableObjectNamespace
  LINKING_SESSION: DurableObjectNamespace
  RATE_LIMITER: DurableObjectNamespace
  ENVIRONMENT: string
  LOCAL_ADMIN_SYNC_EMAILS?: string
  ALLOWED_ORIGIN?: string
  JWT_PUBLIC_KEY: string
  JWT_PRIVATE_KEY: string
  privateIdentity?: SelfHostedIdentity
  privateSessions?: PrivateSessions
  privateSockets?: PrivateSockets
  socketUpgrade?: SocketUpgrade
  RESEND_API_KEY: string
  FEEDBACK_RECIPIENT: string
  OTP_HMAC_KEY: string
  // Staging/dev-only fixed OTP for automated test sign-ins (never set in
  // production, and ignored whenever ENVIRONMENT is not staging/development).
  STAGING_TEST_OTP_EMAIL?: string
  STAGING_TEST_OTP_CODE?: string
  GOOGLE_CLIENT_ID: string
  GOOGLE_CLIENT_SECRET: string
  GOOGLE_REDIRECT_URI: string
  GOOGLE_DESKTOP_CLIENT_ID?: string
  GOOGLE_DESKTOP_CLIENT_SECRET?: string
  // The iOS app's own OAuth client. Its id is the audience the native sign-in
  // ID token carries, and there is no secret because a public client has
  // nowhere to keep one.
  GOOGLE_IOS_CLIENT_ID?: string
  // The web-type OAuth client the Android app names as `serverClientId`.
  // Credential Manager mints the ID token for this audience; the Android-type
  // clients that authorise the package carry no id the server sees.
  GOOGLE_ANDROID_SERVER_CLIENT_ID?: string
  WEB_OAUTH_REDIRECT_URI?: string
  MIN_APP_VERSION: string
  // #2299: snapshot claims are honoured only once this is set and the desktop
  // `min_write_version` is at or above it (07 §7.7.1). Unset in wrangler.toml
  // for every environment; set during the rollout.
  CRDT_CLAIM_MIN_DESKTOP_VERSION?: string
  RECOVERY_DUMMY_SECRET: string
  WEBHOOK_HMAC_KEY: string
  PADDLE_WEBHOOK_SECRET: string
  PADDLE_CHECKOUT_TOKEN_SECRET: string
  PADDLE_API_KEY?: string
  PADDLE_ENVIRONMENT?: string
  // Recurring price ids, needed to switch an existing subscription's plan/cadence.
  // Same values the landing checkout uses; absent → change-plan reports 503.
  PADDLE_PRICE_PLUS_MONTHLY?: string
  PADDLE_PRICE_PLUS_ANNUAL?: string
  PADDLE_PRICE_PRO_MONTHLY?: string
  PADDLE_PRICE_PRO_ANNUAL?: string
  // App Store billing. Bundle id every signed transaction must carry, and the comma list of
  // accepted App Store environments (Production, Sandbox). Xcode is never accepted: its JWS is
  // signed by a local certificate. Either unset -> the App Store routes answer 503.
  APPLE_BUNDLE_ID?: string
  APPLE_APP_STORE_ENVIRONMENTS?: string
  TELEMETRY_HMAC_KEY: string
  POSTHOG_KEY?: string
  // App Store Connect API key and external TestFlight group for the desktop iPhone beta
  // invite (routes/ios-beta.ts). Same values as landing's /api/subscribe. Absent -> 503.
  ASC_KEY_ID?: string
  ASC_ISSUER_ID?: string
  ASC_PRIVATE_KEY?: string
  ASC_BETA_GROUP_ID?: string
  POSTHOG_HOST?: string
  GITHUB_TOKEN?: string
  // R2 presign (direct-to-R2 attachment transfers, #1836). All four optional:
  // absent/incomplete → presign endpoints degrade to a typed "unavailable" and
  // clients fall back to the proxied blob paths. Never commit real values.
  R2_ACCESS_KEY_ID?: string
  R2_SECRET_ACCESS_KEY?: string
  R2_S3_ENDPOINT?: string
  R2_S3_BUCKET?: string
  // Bootstrap session signing key (#1837). Optional like the presign set:
  // absent → the bootstrap endpoints answer a typed 501 and rate-limit
  // elevation returns null everywhere, so unconfigured deployments behave
  // exactly as before. Never commit real values.
  BOOTSTRAP_SESSION_HMAC_KEY?: string
  // Pack compaction queue (#1839). Optional so local dev without Queues keeps
  // working: an absent binding makes enqueuePackCompaction a no-op, and the
  // cron backfill, which only enqueues, packs nothing.
  PACK_QUEUE?: Queue<PackCompactionMessageBody>
  // Pack backfill queue (#5278): the cron's per-vault backfill messages and
  // their chains, apart from PACK_QUEUE so nudges never wait behind them.
  // Absent: the cron enqueues nothing and packs nothing.
  PACK_BACKFILL_QUEUE?: Queue<PackCompactionMessageBody>
  // Step 14 rollback switch (#5392): `*` or comma-separated vault ids that get
  // no packs, no coverage and no bootstrap backfill (pack-list.ts,
  // packCoverageDisabled). Unset in wrangler.toml for every environment.
  PACK_COVERAGE_DISABLED?: string
  // Socket items budget in bytes (#2300). Unset = 64 KiB; "0" turns every
  // changes_available frame back to hint-only. It can lower the cap, never raise it.
  SYNC_SOCKET_ITEMS_MAX_BYTES?: string
  fetch?: typeof fetch
}

export type AppContext = {
  Bindings: Bindings
  Variables: {
    consumeRateLimit?: (
      key: string,
      windowSeconds: number,
      cost: number
    ) => Promise<ConsumeResponse>
    compareSecrets?: (left: string, right: string) => Promise<boolean>
    userId?: string
    deviceId?: string
    tokenJti?: string
    sessionNonce?: string
    registrationId?: string
    setupDeviceKey?: string
    setupKeyState?: EncryptionKeyState
    vaultId?: string
    syncEntitlement?: SyncAccess
    syncSubscription?: SyncSubscription
    client?: ClientIdentity
    syncMiddlewareState?: SyncMiddlewareState
  }
}
