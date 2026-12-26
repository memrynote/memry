import {
  isAllowedTelemetryDimensionKey,
  type TelemetryBatch,
  type TelemetryEvent
} from '@memry/contracts/telemetry-api'
import { redactText } from '@memry/contracts/redact'

import { createLogger } from '../lib/logger'
import { uuidv5 } from '../lib/uuid-v5'
import type { SyncEntitlementStatus, SyncPlan } from './entitlements'
import type { PostHogEvent } from './posthog'

const logger = createLogger('PostHogTransform')

// Fixed UUIDv4 namespace for deriving deterministic `$exception` UUIDv5
// deduplication IDs from the originating `TelemetryEvent.id`.
const EXCEPTION_UUID_NAMESPACE = '8b5c6e40-2f8a-4e8d-9d4e-7b6a5c4d3e2f'

export const exceptionEventUuid = (eventId: string): string =>
  uuidv5(EXCEPTION_UUID_NAMESPACE, eventId)

// Pure transform: today's anonymous-by-design TelemetryBatch → PostHog-native
// events. Kept free of I/O so the golden tests can pin every mapping. The live
// route and any future tooling MUST import this module rather than reimplement it.

export interface TransformContext {
  installHash: string
  /**
   * HMAC of the account id (`hashTelemetryId`), NEVER the raw account id.
   * Deliberately named `accountHash`, not `accountId`, for the same reason
   * `installHash` is: PostHog is a third-party sink and only ever sees opaque
   * hashes. See ACCOUNT_HASH_PATTERN below.
   */
  accountHash?: string
  environment: string
  /**
   * Billing plan of the signed-in account, resolved ONCE PER SESSION by the
   * route (same claim that gates `$identify`) rather than per batch — the
   * desktop flushes every ~30s and a plan changes maybe twice a year, so a
   * per-batch D1 read would buy nothing. Undefined for anonymous batches and
   * for every batch after the first of a session; PostHog keeps the person
   * property from the batch that did carry it.
   *
   * A category, never an identifier: `free | plus | pro | believer` plus the
   * entitlement status, so "canceled pro" cannot be miscounted as a paying
   * user. Nothing account-identifying is added by this pair.
   */
  plan?: SyncPlan
  planStatus?: SyncEntitlementStatus
  /** Server receive timestamp in ms, used to compute `ingest_delay_ms`. */
  receivedAtMs?: number
}

// THE ONE-WAY DOOR. `hashTelemetryId` returns exactly 64 lowercase hex chars.
// Anything else reaching this field is a bug — most plausibly a raw account id
// — and must never become a `distinct_id`, because a `$identify` merge in
// PostHog is PERMANENT and IRREVERSIBLE: a leaked raw account id cannot be
// un-leaked or re-keyed afterwards. Shape-checking here rather than trusting
// call sites means the failure mode of a future mistake is "telemetry stays
// anonymous", not "raw account ids are now in a third-party product forever".
// Do not relax this to a truthiness check.
// Value of PostHog's `$lib` for everything that arrives through the telemetry
// pipeline. The landing site's posthog-js reports `web`; desktop reported
// nothing at all, so Error Tracking's `library` filter dropped it.
const posthogLib = (batch: TelemetryBatch): string => {
  if (batch.platform === 'ios') return 'memry-ios'
  if (batch.platform === 'android') return 'memry-android'
  return 'memry-desktop'
}

const ACCOUNT_HASH_PATTERN = /^[0-9a-f]{64}$/

export const isAccountHash = (value: string | undefined): value is string =>
  typeof value === 'string' && ACCOUNT_HASH_PATTERN.test(value)

export const resolveDistinctId = (ctx: TransformContext): string =>
  isAccountHash(ctx.accountHash) ? ctx.accountHash : ctx.installHash

export const personProperties = (
  batch: TelemetryBatch,
  ctx: TransformContext
): Record<string, unknown> => ({
  platform: batch.platform,
  arch: batch.arch,
  locale: batch.locale,
  app_version: batch.appVersion,
  build_channel: batch.buildChannel,
  auth_state: batch.authState,
  sync_state: batch.syncState,
  timezone_offset_minutes: batch.timezoneOffsetMinutes,
  environment: ctx.environment,
  ...(batch.runtime ? { runtime: batch.runtime } : {}),
  // Spread, not an unconditional key: writing `plan: undefined` on the ~119 of
  // every 120 batches that do not resolve it would send `$set: {plan: null}`
  // and wipe the person property set by the session's first batch.
  ...(ctx.plan ? { plan: ctx.plan, plan_status: ctx.planStatus } : {})
})

// Emitted once per session by the caller (see claimIdentifySession in the
// route), not on every batch: $identify is idempotent in PostHog but bills as an
// identified event. The merge it performs is PERMANENT and cannot be undone.
export const identifyEvent = (
  batch: TelemetryBatch,
  ctx: TransformContext
): PostHogEvent | null => {
  // Not `resolveDistinctId`: that falls back to installHash, which would make
  // $identify alias the anonymous person onto itself. No valid account hash
  // means no merge at all.
  if (!isAccountHash(ctx.accountHash)) return null
  return {
    event: '$identify',
    distinct_id: ctx.accountHash,
    properties: {
      $anon_distinct_id: ctx.installHash,
      $set: personProperties(batch, ctx),
      environment: ctx.environment
    }
  }
}

// page_viewed is the one rename: $pageview unlocks path analysis and the native
// web-analytics views. Every other name is preserved so existing dashboards and
// the 50-event contract stay legible.
const EVENT_NAME_OVERRIDES: Record<string, string> = {
  page_viewed: '$pageview'
}

const METRIC_KEYS = [
  ['durationMs', 'duration_ms'],
  ['itemCount', 'item_count'],
  ['byteCount', 'byte_count'],
  ['queueCount', 'queue_count'],
  ['resultCount', 'result_count'],
  ['retryCount', 'retry_count'],
  ['activeSeconds', 'active_seconds'],
  ['value', 'value'],
  ['memoryRssMb', 'memory_rss_mb'],
  ['syncQueueAgeMs', 'sync_queue_age_ms'],
  ['suppressedCount', 'suppressed_count']
] as const

const copyAllowlistedDimensions = (
  target: Record<string, unknown>,
  event: TelemetryEvent
): void => {
  if (!event.dimensions) return
  for (const [key, value] of Object.entries(event.dimensions)) {
    if (!isAllowedTelemetryDimensionKey(key)) {
      logger.warn('Dropped non-allowlisted telemetry dimension key', {
        metric: 'telemetry_health',
        outcome: 'dimension_stripped'
      })
      continue
    }
    target[key] = value
  }
}

export const productEvent = (
  batch: TelemetryBatch,
  event: TelemetryEvent,
  ctx: TransformContext
): PostHogEvent => {
  const properties: Record<string, unknown> = {}

  // Client-supplied dimensions MUST be written first and filtered against the
  // allowlist. Every server-derived assignment below runs AFTER this call so it
  // unconditionally overwrites any colliding key — trusted values must always
  // win over client input. Do not "tidy" this by moving it to the end.
  copyAllowlistedDimensions(properties, event)

  properties.surface = event.surface
  properties.action = event.action
  properties.environment = ctx.environment
  // Always carry the opaque install hash as an event property even when the
  // batch is signed in (`distinct_id = accountHash`), so installation-level
  // counts and denominators remain exact across multi-device accounts (#7981).
  properties.install_hash = ctx.installHash
  properties.session_id = batch.sessionId
  // PostHog's own session key, tracking the batch's session id (a UUID from
  // randomUUID in the desktop telemetry runtime). Without it every desktop event
  // lands session-less, so the whole platform collapsed to `uniq($session_id) = 1`
  // and every Error Tracking issue read `sessions: 0` (#2132). `session_id` stays
  // alongside it: existing dashboards break down on that name.
  properties.$session_id = batch.sessionId
  // Error Tracking's `library` filter reads $lib, and a null $lib silently
  // excluded every desktop issue from it.
  properties.$lib = posthogLib(batch)
  properties.$lib_version = batch.appVersion
  properties.$set = personProperties(batch, ctx)

  // platform / app_version / build_channel are ALSO event properties, not only
  // person properties via $set. Two reasons, both load-bearing:
  //  1. A person property records the LATEST value, so "app version split" built
  //     on $set answers "which version is each install on now", not "which
  //     version emitted this event" — wrong for adoption and regression charts.
  //  2. Dashboards built before this migration break down on the event property
  //     `platform` (e.g. "Installs by Platform"). Emitting only $set would leave
  //     those tiles silently empty after cutover instead of failing loudly.
  properties.platform = batch.platform
  properties.app_version = batch.appVersion
  properties.build_channel = batch.buildChannel
  if (batch.runtime) properties.runtime = batch.runtime
  if (typeof batch.clientQueueDepth === 'number') {
    properties.client_queue_depth = batch.clientQueueDepth
  }

  const occurredAtMs = Date.parse(event.occurredAt)
  if (Number.isFinite(occurredAtMs)) {
    const receivedAtMs = ctx.receivedAtMs ?? Date.now()
    properties.ingest_delay_ms = Math.max(0, Math.round(receivedAtMs - occurredAtMs))
  }

  // `anonymous | signed_in | signed_out`. An EVENT property as well as a person
  // one for the same reason as platform above: the person property answers
  // "is this install signed in now", which is the wrong question for "how many
  // of yesterday's active users had never signed up". Its counterpart `plan`
  // stays person-only — it is resolved once per session, so as an event
  // property it would be null on almost every row.
  properties.auth_state = batch.authState
  properties.sync_state = batch.syncState

  if (event.objectType) properties.object_type = event.objectType
  if (event.source) properties.source = event.source
  if (event.result) properties.result = event.result
  if (event.errorCode) properties.error_code = event.errorCode

  for (const [from, to] of METRIC_KEYS) {
    const value = event.metrics?.[from]
    if (typeof value === 'number') properties[to] = value
  }

  // Flat properties, not a nested object: PostHog breaks down and thresholds on
  // top-level properties, and the whole point of #1584 is that
  // `error_code='server_error'` alone could not answer "was this a permanent
  // 400 or a transient 503" or "how many of these will never succeed". Written
  // after the dimensions loop like every other server-derived property, so a
  // client cannot spoof them.
  if (event.failure) {
    if (typeof event.failure.httpStatus === 'number') {
      properties.http_status = event.failure.httpStatus
    }
    if (event.failure.serverCode) properties.server_code = event.failure.serverCode
    if (typeof event.failure.retryable === 'boolean') {
      properties.retryable = event.failure.retryable
    }
  }

  return {
    event: EVENT_NAME_OVERRIDES[event.name] ?? event.name,
    distinct_id: resolveDistinctId(ctx),
    properties,
    timestamp: event.occurredAt,
    uuid: event.id
  }
}

// --- stack frames ---------------------------------------------------------
//
// Error Tracking renders code locations ONLY from `$exception_list[].stacktrace`
// (see https://posthog.com/docs/error-tracking/installation/manual). A stack
// pasted into `value` is dead text: every desktop issue read "No stacktrace
// available" until this parser landed, while the landing site's posthog-js —
// which sends real frames — showed them fine.
//
// The desktop sends the stack as text because that is the only shape that
// survives the client-side frame filter + redaction in
// packages/contracts/src/telemetry-api.ts (buildErrorDetail). Parsing it back
// into frames here, rather than shipping a frame array from the client, keeps
// that privacy pipeline untouched and needs no desktop release to take effect.

interface RawFrame {
  platform: 'custom'
  lang: 'javascript'
  function: string
  filename: string
  lineno?: number
  colno?: number
  resolved: boolean
  in_app: boolean
}

// A 4000-char stack is ~40 frames; 50 is headroom, not a real-world truncation.
const MAX_FRAMES = 50

// "~/app/sync.ts:12:5" → filename + position. Lazy prefix with an anchored
// numeric tail so a `file:///…` URL keeps its scheme colons and only the last
// two numeric segments are read as line/column.
const LOCATION = /^(.*?)(?::(\d+))?(?::(\d+))?$/

// Frames we did not write: symbolifying or blaming them wastes triage time, and
// PostHog's UI hides non-in_app frames by default (falling back to showing all
// when an exception has none, so a fully-vendor stack is never blank).
const isVendorFrame = (filename: string): boolean =>
  filename.startsWith('node:') ||
  filename.startsWith('internal/') ||
  filename.includes('node_modules') ||
  filename.includes('electron/js2c')

const JSC_FRAME =
  /^([A-Za-z0-9_$. <>#/-]*)@((?:tauri|https?|file|app|asset|webkit-masked-url):\/\/\S+:\d+(?::\d+)?|\[native code\])$/

// "    at fn (file:line:col)" / "    at file:line:col" / "    at Object.<anonymous> (file)"
// and WebKit/JavaScriptCore "fn@tauri://localhost/assets/index.js:line:col" / "forEach@[native code]".
// Anything that is not a frame line was already dropped client-side by
// keepStackFrameLines, so a non-match here means a shape we cannot place.
const parseFrame = (line: string): RawFrame | null => {
  let fn: string
  let location: string

  const v8Body = /^\s*at\s+(.+)$/.exec(line)?.[1]
  if (v8Body) {
    const parenthesized = /^(.*?)\s+\((.+)\)$/.exec(v8Body)
    fn = parenthesized ? parenthesized[1] : '<anonymous>'
    // V8 writes an anonymous async frame as `at async <path>:line:col` — no
    // parentheses, but the `async` keyword still there. Left in place it becomes
    // part of the filename ("async /tmp/…/index.js"), which then matches no source
    // file and no in_app rule. Production stacks are full of these.
    location = parenthesized ? parenthesized[2] : v8Body.replace(/^async\s+/, '')
  } else {
    const jsc = JSC_FRAME.exec(line)
    if (!jsc) return null
    fn = jsc[1].trim() || '<anonymous>'
    location = jsc[2]
  }

  const match = LOCATION.exec(location)
  if (!match) return null
  const filename = match[1]
  if (!filename) return null

  const lineno = match[2] ? Number(match[2]) : undefined
  const colno = match[3] ? Number(match[3]) : undefined

  return {
    platform: 'custom',
    lang: 'javascript',
    // `custom` frames are shown verbatim. Claiming `web:javascript` would enter
    // PostHog's symbolification path, which needs uploaded source maps and a
    // chunk id per frame — we ship neither, so it would resolve to nothing.
    function: fn,
    filename,
    ...(lineno !== undefined ? { lineno } : {}),
    ...(colno !== undefined ? { colno } : {}),
    resolved: true,
    in_app: filename !== '[native code]' && !isVendorFrame(filename)
  }
}

// Defense in depth: the client already redacted, re-run in mask mode (no hasher)
// so a stack that reached us from an older/edited client cannot leak a home path.
export const parseStackFrames = (stack: string): RawFrame[] => {
  const frames = redactText(stack, {})
    .split('\n')
    .map(parseFrame)
    .filter((frame): frame is RawFrame => frame !== null)
  // Cap BEFORE reversing: the innermost frames are the throw site, so a deep
  // stack must lose its outermost callers, never the frame that actually failed.
  // Reversed after, because PostHog treats the LAST frame as the throw site
  // while a JS stack string is innermost-first — unreversed, every issue blames
  // the outermost caller.
  return frames.slice(0, MAX_FRAMES).toReversed()
}

// Desktop versions are calendar-shaped ("2026.821.2"). Numeric segment compare;
// an unparseable version or the untagged dev placeholder ("0.0.0") is treated as
// current so dev/E2E builds and future format changes fail open (forward the
// event) rather than silently dropping telemetry.
const parseVersion = (value: string): number[] | null => {
  const parts = value.split('.').map((part) => Number(part))
  if (parts.length === 0 || parts.some((part) => !Number.isFinite(part) || part < 0)) return null
  if (parts.every((part) => part === 0)) return null
  return parts
}

const isVersionBefore = (value: string, reference: readonly number[]): boolean => {
  const parts = parseVersion(value)
  if (!parts) return false
  for (let i = 0; i < reference.length; i += 1) {
    const own = parts[i] ?? 0
    if (own !== reference[i]) return own < reference[i]
  }
  return false
}

// First desktop release carrying the #1579 tripwire fix (`4e58ba112`): the
// eligibility gate plus the 30-minute per-type throttle on
// `local_mutation_dropped`.
const DROP_TRIPWIRE_FIX_VERSION = [2026, 821, 0] as const

/**
 * The pre-fix desktop shipped the `local_mutation_dropped` tripwire once per
 * polled row with no throttle and no eligibility gate — at peak 45% of the
 * project's ENTIRE PostHog event volume, triple-billed as product event +
 * `$exception` + log line (#1579). Those installs exist until their users
 * update; this server-side filter is the only place they can be silenced.
 * Fixed clients throttle the same signal to a diagnostic trickle, which is why
 * the gate is version-scoped rather than dropping the signal outright.
 */
export const isLegacyMutationDropNoise = (batch: TelemetryBatch, event: TelemetryEvent): boolean =>
  event.name === 'app_log_recorded' &&
  event.dimensions?.log_action === 'local_mutation_dropped' &&
  isVersionBefore(batch.appVersion, DROP_TRIPWIRE_FIX_VERSION)

// `toErrorCode` falls back to the error's constructor name, so every bare
// `new Error('...')` in the codebase reports errorCode `Error`. Pinning the
// fingerprint to that collapsed ~30 unrelated failures — offline network
// errors, a Squirrel read-only-volume update failure, `data.db failed PRAGMA
// quick_check`, missing agent API keys — into ONE issue, titled after whichever
// stack the first sample happened to carry (#2134). A generic constructor name
// is not a code: it says nothing about what failed, so it must not group.
//
// Omitting the fingerprint hands grouping back to PostHog's pattern hash, which
// reads the type, the message and the stack frames — the failures above split
// into their own issues instead of one meaningless bucket.
const NON_DISCRIMINATING_ERROR_CODES = new Set([
  'Error',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'AggregateError',
  'UnknownError',
  'StringError'
])

const isGroupableErrorCode = (errorCode: string | undefined): errorCode is string =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- narrowing cast at a trust boundary; the type cannot express the runtime value without a behavior-changing parser
  Boolean(errorCode) && !NON_DISCRIMINATING_ERROR_CODES.has(errorCode as string)

// Error Tracking requires the event name to be exactly `$exception`; a plain
// `exception` lands in Events and never reaches the Error Tracking product.
//
// $exception_fingerprint is set explicitly to our own errorCode. Left unset,
// PostHog derives a hash from the exception pattern — pinning it to errorCode
// reproduces the grouping semantics of the retired "errors by code" panel.
export const exceptionEvent = (
  batch: TelemetryBatch,
  event: TelemetryEvent,
  ctx: TransformContext
): PostHogEvent | null => {
  if (!event.errorCode && !event.error) return null

  // The desktop demotes expected failures to warn-level `app_log_recorded`
  // lines precisely so they stay OUT of Error Tracking (#1587) — but this
  // transform used to promote any errorCode back into a `$exception`, which is
  // how log-derived tripwires (`local_mutation_dropped` → fingerprint
  // `calendar_source`) became stackless Error Tracking issues. Only error-level
  // log lines carry a defect; the rest stay queryable as events and logs.
  if (event.name === 'app_log_recorded' && event.action !== 'error') return null

  // type only needs a label, so falling back to the event name is harmless here.
  const type = event.errorCode ?? event.name
  // Defense in depth: the client already redacted, re-run in mask mode (no hasher).
  const message = event.error?.message ? redactText(event.error.message, {}) : ''
  // `value` is the issue title in Error Tracking, so it holds the message ALONE.
  // It used to carry `message + "\n\n" + stack`, which made every title a wall of
  // frames — and the frames still did not render, because the UI reads them from
  // `stacktrace` (below) and never parses `value`.
  const value = message || type

  const componentStack = event.error?.componentStack ?? ''
  // React's component stack uses the same "    at X (…)" shape, so it parses with
  // the same frame reader. It is only promoted to the frame list when there is no
  // JS stack at all — component names are not call frames, but for a render crash
  // with no other location they are the only "where" we have.
  const frames = parseStackFrames(event.error?.stack ?? '')
  const stacktraceFrames = frames.length > 0 ? frames : parseStackFrames(componentStack)

  const properties: Record<string, unknown> = {}
  copyAllowlistedDimensions(properties, event)

  properties.$exception_list = [
    {
      type,
      value,
      mechanism: { handled: true, synthetic: false },
      // Omitted entirely when nothing parsed. An empty `frames: []` would
      // claim we resolved a stack and found none — utility-process crashes
      // and log-derived errors genuinely have no JS stack to report.
      ...(stacktraceFrames.length > 0
        ? { stacktrace: { type: 'raw', frames: stacktraceFrames } }
        : {})
    }
  ]
  properties.$exception_level = 'error'
  // The `value || type` fallback above is silent by design, which made a
  // reporting site that ships no message look identical to a failure that
  // genuinely has none — four of the top ten issues were titled after their
  // own error code and nobody could tell why (#1989). This flag is what a
  // dashboard counts to catch the next instrumentation hole.
  if (!message) properties.exception_message_missing = true
  // Kept raw alongside the frames: for a React error the component tree is
  // the fastest read during triage, and flattening it into frames would lose
  // the nesting.
  if (componentStack) properties.$exception_component_stack = redactText(componentStack, {})
  // Unlike `type`, the fingerprint must NOT fall back to event.name: that would
  // collapse every distinct error without an errorCode into one Error Tracking
  // issue (all grouped under e.g. "app_error_seen"), defeating the pinning this
  // comment block exists to justify. Omit the key when there is no errorCode,
  // and equally when the code is only a generic constructor name
  // (NON_DISCRIMINATING_ERROR_CODES), so PostHog falls back to its own
  // pattern-hash grouping instead. Do not "simplify" this back to an
  // unconditional assignment.
  if (isGroupableErrorCode(event.errorCode)) properties.$exception_fingerprint = event.errorCode

  properties.$session_id = batch.sessionId
  properties.$lib = posthogLib(batch)
  properties.$lib_version = batch.appVersion
  properties.install_hash = ctx.installHash
  properties.surface = event.surface
  properties.action = event.action
  properties.app_version = batch.appVersion
  properties.build_channel = batch.buildChannel
  properties.platform = batch.platform
  properties.auth_state = batch.authState
  properties.environment = ctx.environment
  if (batch.runtime) properties.runtime = batch.runtime
  if (event.source) properties.source = event.source
  if (event.result) properties.result = event.result
  if (event.errorCode) properties.error_code = event.errorCode
  if (event.failure) {
    if (typeof event.failure.httpStatus === 'number') {
      properties.http_status = event.failure.httpStatus
    }
    if (event.failure.serverCode) properties.server_code = event.failure.serverCode
    if (typeof event.failure.retryable === 'boolean') {
      properties.retryable = event.failure.retryable
    }
  }

  return {
    event: '$exception',
    distinct_id: resolveDistinctId(ctx),
    properties,
    timestamp: event.occurredAt,
    uuid: exceptionEventUuid(event.id)
  }
}
