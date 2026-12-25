// Ephemeral local telemetry capture server, real contract validator, privacy invariant
// checker, PostHog record transformer, and Release Decision snapshot aggregator (#7981).
import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import http from 'node:http'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { SPARSE_SAMPLE_DEFAULTS } from '../analytics/release-decision.mjs'

export const MAX_TELEMETRY_BODY_BYTES = 512 * 1024
export const DEFAULT_REHEARSAL_HMAC_KEY = 'memry-rehearsal-hmac-key-not-a-prod-secret'

// Node 24 executes `.ts` via native type-stripping, while `packages/contracts/src/*.ts` uses
// extensionless relative imports (`./redact`). Registering a scoped resolver hook before loading
// the contract modules lets `node` load the real Zod schemas with zero build step.
let tsHookRegistered = false
function ensureContractTsHook() {
  if (tsHookRegistered) return
  tsHookRegistered = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (error) {
        if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
          const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
          for (const ext of ['.ts', '.mts', '/index.ts']) {
            if (existsSync(base + ext)) {
              return { url: pathToFileURL(base + ext).href, shortCircuit: true }
            }
          }
        }
        throw error
      }
    }
  })
}

ensureContractTsHook()

const CONTRACTS_ROOT = path.resolve(import.meta.dirname, '../../packages/contracts/src')

// Dynamic imports run after `ensureContractTsHook()` above so extensionless `.ts` imports resolve.
const telemetryContracts = await import(
  pathToFileURL(path.join(CONTRACTS_ROOT, 'telemetry-api.ts')).href
)
const diagnosticsContracts = await import(
  pathToFileURL(path.join(CONTRACTS_ROOT, 'diagnostics-api.ts')).href
)

export const {
  TelemetryBatchSchema,
  TelemetryBatchEnvelopeSchema,
  TelemetryEventSchema,
  SafeDimensionValueSchema,
  TELEMETRY_DIMENSION_KEYS,
  MAX_TELEMETRY_DIMENSIONS,
  isAllowedTelemetryDimensionKey
} = telemetryContracts

export const { DiagnosticLogBatchSchema, DiagnosticReportSchema } = diagnosticsContracts

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/
const UNIX_HOME_PATH_PATTERN = /(?:\/Users\/|\/home\/)[^/\s:)'"]+|\/root(?=\/|\b)/
const WIN_HOME_PATH_PATTERN = /[A-Za-z]:\\Users\\[^\\\s:)'"]+/i
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/i
const API_KEY_PATTERN = /\b(?:sk|pk|rk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const EXACT_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SAFE_TOKEN_PATTERN = /^(?!.*@)(?!.*:\/\/)(?!.*[/\\]).{1,64}$/

const UUID_ALLOWED_PATHS = new Set(['installId', 'sessionId', 'accountId'])
const EVENT_ID_PATH_PATTERN = /^events\[\d+\]\.id$/
const SAFE_TOKEN_PATH_PATTERNS = [
  /^events\[\d+\]\.(action|objectType|source|errorCode)$/,
  /^events\[\d+\]\.dimensions\.[^.]+$/,
  /^lines\[\d+\]\.(scope|action|errorCode|workerName)$/,
  /^trigger\.(source|errorCode)$/
]

const { productEvent } = await import('../../apps/sync-server/src/services/posthog-transform.ts')

export function hashInstallId(hmacKey, installId) {
  if (typeof hmacKey !== 'string' || hmacKey.length === 0) {
    throw new Error('hmacKey must be a non-empty string')
  }
  return createHmac('sha256', hmacKey).update(installId).digest('hex')
}

const isUuidAllowedPath = (fieldPath) =>
  UUID_ALLOWED_PATHS.has(fieldPath) || EVENT_ID_PATH_PATTERN.test(fieldPath)

const isSafeTokenPath = (fieldPath) =>
  SAFE_TOKEN_PATH_PATTERNS.some((pattern) => pattern.test(fieldPath))

/**
 * Verifies strict privacy and contract invariants on a parsed telemetry/diagnostics payload.
 * Returns an array of sanitized violation descriptors (never echoes raw PII values).
 */
export function inspectPrivacyInvariants(kind, payload, options = {}) {
  const { vaultPaths = [], forbiddenStrings = [], requireRuntime = true } = options
  const violations = []
  // Field names can contain the same private text as values.
  const add = (rule) => violations.push({ rule, path: kind })

  const normalizedVaultPaths = vaultPaths.filter((p) => typeof p === 'string' && p.length > 0)
  const normalizedForbidden = forbiddenStrings
    .filter((s) => typeof s === 'string' && s.length > 0)
    .map((s) => s.toLowerCase())

  if (payload && typeof payload === 'object') {
    if (requireRuntime && payload.runtime !== 'tauri' && payload.runtime !== 'electron') {
      add('invalid_or_missing_runtime', 'runtime')
    }
    if (typeof payload.installId !== 'string' || !EXACT_UUID_PATTERN.test(payload.installId)) {
      add('invalid_install_id', 'installId')
    }
    if (kind === 'batch' && Array.isArray(payload.events)) {
      for (let i = 0; i < payload.events.length; i += 1) {
        const event = payload.events[i]
        if (!event || typeof event !== 'object') continue
        if (
          typeof event.occurredAt !== 'string' ||
          !Number.isFinite(Date.parse(event.occurredAt))
        ) {
          add('invalid_occurred_at', `events[${i}].occurredAt`)
        }
        if (event.dimensions && typeof event.dimensions === 'object') {
          for (const key of Object.keys(event.dimensions)) {
            if (!isAllowedTelemetryDimensionKey(key)) {
              add('disallowed_dimension_key', `events[${i}].dimensions.${key}`)
            }
          }
        }
      }
    }
  }

  const walk = (value, fieldPath) => {
    if (typeof value === 'string') {
      if (EMAIL_PATTERN.test(value)) add('email_leaked', fieldPath)
      if (UNIX_HOME_PATH_PATTERN.test(value) || WIN_HOME_PATH_PATTERN.test(value)) {
        add('home_path_leaked', fieldPath)
      }
      if (JWT_PATTERN.test(value) || BEARER_PATTERN.test(value) || API_KEY_PATTERN.test(value)) {
        add('secret_leaked', fieldPath)
      }
      for (const vaultPath of normalizedVaultPaths) {
        if (value.includes(vaultPath)) {
          add('vault_path_leaked', fieldPath)
          break
        }
      }
      const lower = value.toLowerCase()
      for (const forbidden of normalizedForbidden) {
        if (lower.includes(forbidden)) {
          add('raw_content_leaked', fieldPath)
          break
        }
      }
      if (UUID_PATTERN.test(value) && !isUuidAllowedPath(fieldPath)) {
        add('uuid_in_non_id_field', fieldPath)
      }
      if (
        isSafeTokenPath(fieldPath) &&
        (!SAFE_TOKEN_PATTERN.test(value) || UUID_PATTERN.test(value))
      ) {
        add('invalid_safe_token', fieldPath)
      }
      return
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        walk(value[i], `${fieldPath}[${i}]`)
      }
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) {
        walk(key, '')
        const nextPath = fieldPath ? `${fieldPath}.${key}` : key
        walk(nested, nextPath)
      }
    }
  }

  walk(payload, '')
  return violations
}

/**
 * Transforms a validated `TelemetryBatch` into PostHog-shaped event records matching
 * `apps/sync-server/src/services/posthog-transform.ts` (`productEvent`).
 */
export function transformBatchToPostHogRecords(batch, options = {}) {
  const hmacKey = options.hmacKey ?? DEFAULT_REHEARSAL_HMAC_KEY
  const environment = options.environment ?? 'production'
  const receivedAtMs = options.receivedAtMs ?? Date.now()
  const installHash = hashInstallId(hmacKey, batch.installId)
  const context = { installHash, environment, receivedAtMs }
  return batch.events.map((event) => productEvent(batch, event, context))
}

export function deduplicatePostHogRecords(records) {
  const seen = new Set()
  const unique = []
  const duplicates = []
  for (const record of records) {
    if (record.uuid && seen.has(record.uuid)) {
      duplicates.push(record.uuid)
      continue
    }
    if (record.uuid) seen.add(record.uuid)
    unique.push(record)
  }
  return { unique, duplicates }
}

function quantile(sortedValues, p) {
  if (sortedValues.length === 0) return undefined
  const idx = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil(sortedValues.length * p) - 1))
  return Math.round(sortedValues[idx])
}

/**
 * Aggregates deduplicated PostHog-shaped records into the snapshot shape consumed by
 * `evaluateReleaseDecision` in `scripts/analytics/release-decision.mjs`, matching the
 * installation-unit semantics of `scripts/analytics/queries/release-decision/01..06.sql`.
 */
export function buildReleaseDecisionSnapshot(records, options = {}) {
  const { unique } = deduplicatePostHogRecords(records)
  const targetVersion = options.version
  const scoped = targetVersion
    ? unique.filter((r) => {
        const props = r.properties ?? {}
        return (
          props.app_version === targetVersion ||
          (r.event === 'app_error_seen' &&
            props.error_code === 'UPDATE_INSTALL_DID_NOT_APPLY' &&
            props.target_app_version === targetVersion)
        )
      })
    : unique

  const launchKinds = new Map()
  for (const { event, properties: p, distinct_id } of scoped) {
    if (event === 'app_started' && (p.$session_id ?? p.session_id)) {
      launchKinds.set(
        JSON.stringify([p.install_hash ?? distinct_id, p.$session_id ?? p.session_id]),
        p.launch_kind
      )
    }
  }
  const activeInstalls = new Set()
  const windowsActiveInstalls = new Set()
  const attemptedInstallInstalls = new Set()
  const failedInstallInstalls = new Set()

  const firstMigStarted = new Set()
  const migrations = new Map()

  const autoOpenAttempted = new Set()
  const autoOpenFailed = new Set()
  const saveStateByInstall = new Map()

  const confirmedCrashInstalls = new Set()
  const uncleanShutdownInstalls = new Set()
  const hangs = new Map()
  const webview2FailedInstalls = new Set()

  const syncStateByInstall = new Map()
  const routineUsabilityDurations = []
  const routineUsabilityInstalls = new Set()

  const ensureSaveState = (key) => {
    let state = saveStateByInstall.get(key)
    if (!state) {
      state = { outstanding: new Map(), recovered: false, persisted: false, withheld: false }
      saveStateByInstall.set(key, state)
    }
    return state
  }

  const ensureSyncState = (key) => {
    let state = syncStateByInstall.get(key)
    if (!state) {
      state = { hadSuccess: false, hadError: false, lastSuccessMs: -1, lastErrorMs: -1 }
      syncStateByInstall.set(key, state)
    }
    return state
  }

  for (const record of scoped.toSorted(
    (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)
  )) {
    const props = record.properties ?? {}
    const installKey = props.install_hash ?? record.distinct_id
    const tsMs = Date.parse(record.timestamp ?? '')
    if (!installKey || !Number.isFinite(tsMs) || props.platform === 'ios') continue
    const session = props.$session_id ?? props.session_id

    if (record.event === 'app_started') {
      activeInstalls.add(installKey)
      if (props.platform === 'win32') windowsActiveInstalls.add(installKey)
      if (props.launch_kind === 'upgrade') attemptedInstallInstalls.add(installKey)
    }

    if (
      record.event === 'app_update_installed' &&
      (props.action === 'installed' || props.action === 'migrated')
    ) {
      attemptedInstallInstalls.add(installKey)
    }

    if (
      record.event === 'app_error_seen' &&
      props.error_code === 'UPDATE_INSTALL_DID_NOT_APPLY' &&
      (!targetVersion || props.target_app_version === targetVersion)
    ) {
      attemptedInstallInstalls.add(installKey)
      failedInstallInstalls.add(installKey)
    }

    if (['first', 'retry', 'sign_in_retry'].includes(props.migration_mode)) {
      if (record.event === 'migration_started' && props.migration_mode === 'first') {
        firstMigStarted.add(installKey)
        migrations.set(installKey, { failed: false })
      }
      const attempt = migrations.get(installKey)
      if (attempt && record.event === 'migration_failed') {
        attempt.failed = true
        delete attempt.completedAt
      }
      if (attempt && record.event === 'migration_completed') {
        attempt.completedAt = tsMs
        attempt.validation = props.migration_validation
        attempt.syncEnabled = false
        attempt.saveAttempted = false
        attempt.opened = false
        attempt.saved = false
        attempt.ready = false
        attempt.firstSync = undefined
      }
    }
    const upgrade = migrations.get(installKey)
    if (upgrade?.completedAt < tsMs) {
      if (record.event === 'vault_opened' && props.source === 'auto' && props.result === 'success')
        upgrade.opened = true
      if (record.event === 'app_launch_phase_completed' && props.action === 'note_readable')
        upgrade.ready = true
      if (
        ['note_save_outcome', 'note_save_failed', 'note_save_recovered'].includes(record.event) &&
        props.result !== 'skipped'
      ) {
        upgrade.saveAttempted = true
        if (record.event !== 'note_save_failed' && props.result === 'success') upgrade.saved = true
      }
      if (props.sync_state === 'enabled') {
        upgrade.syncEnabled = true
        if (record.event === 'sync_run_completed' && props.source === 'full')
          upgrade.firstSync ??= props.result === 'success'
      }
    }

    if (record.event === 'vault_opened' && props.source === 'auto') {
      autoOpenAttempted.add(installKey)
      if (props.result === 'failed') autoOpenFailed.add(installKey)
    }

    if (['note_save_outcome', 'note_save_failed', 'note_save_recovered'].includes(record.event)) {
      const state = ensureSaveState(installKey)
      const episode = JSON.stringify([
        session,
        props.surface,
        props.source,
        props.save_stage,
        props.value
      ])
      if (record.event === 'note_save_failed') {
        state.outstanding.set(episode, props.recovery_state)
      } else if (props.result === 'skipped') {
        state.withheld = true
      } else if (props.result === 'success') {
        state.persisted = true
        if (record.event === 'note_save_recovered' && state.outstanding.delete(episode))
          state.recovered = true
      }
    }

    if (record.event === 'app_crashed') {
      const crashKind = props.crash_kind ?? 'unclean_shutdown'
      if (crashKind === 'confirmed_dump') confirmedCrashInstalls.add(installKey)
      if (crashKind === 'unclean_shutdown') uncleanShutdownInstalls.add(installKey)
    }

    if (record.event === 'app_hang_detected') {
      const key = JSON.stringify([installKey, session, props.hang_kind])
      if (props.action === 'recovered') hangs.delete(key)
      else hangs.set(key, installKey)
    }

    if (
      record.event === 'app_error_seen' &&
      (props.error_code === 'WEBVIEW2_INSTALL_FAILED' || props.error_code === 'WEBVIEW2_MISSING')
    ) {
      webview2FailedInstalls.add(installKey)
    }

    if (record.event === 'sync_run_completed' || record.event === 'sync_error') {
      const syncState = ensureSyncState(installKey)
      if (
        record.event === 'sync_run_completed' &&
        props.source === 'full' &&
        props.result === 'success'
      ) {
        syncState.hadSuccess = true
        if (tsMs > syncState.lastSuccessMs) syncState.lastSuccessMs = tsMs
      }
      if (record.event === 'sync_error' || props.result === 'failed') {
        syncState.hadError = true
        if (tsMs > syncState.lastErrorMs) syncState.lastErrorMs = tsMs
      }
    }

    if (
      record.event === 'app_launch_phase_completed' &&
      (launchKinds.get(JSON.stringify([installKey, session])) ?? props.launch_kind) === 'routine' &&
      props.action === 'note_readable' &&
      typeof props.duration_ms === 'number'
    ) {
      routineUsabilityDurations.push(props.duration_ms)
      routineUsabilityInstalls.add(installKey)
    }
  }

  const attempts = [...migrations.values()]
  const completed = attempts.filter((a) => a.completedAt !== undefined)
  const saves = [...saveStateByInstall.values()]
  const outstanding = (status) =>
    saves.filter((s) => [...s.outstanding.values()].includes(status)).length
  const hangInstalls = new Set([...hangs.values()].filter((key) => activeInstalls.has(key)))

  let unresolvedSyncErrors = 0
  for (const state of syncStateByInstall.values()) {
    if (state.hadError && (!state.hadSuccess || state.lastErrorMs >= state.lastSuccessMs)) {
      unresolvedSyncErrors += 1
    }
  }

  const snapshot = {
    version: targetVersion ?? 'unknown',
    windowHours: options.windowHours ?? 24
  }

  if (options.telemetryHealth) {
    snapshot.telemetryHealth = options.telemetryHealth
  }

  if (attemptedInstallInstalls.size > 0) {
    snapshot.installs = {
      attemptedInstallations: attemptedInstallInstalls.size,
      failedInstallations: failedInstallInstalls.size
    }
  }

  if (firstMigStarted.size > 0) {
    snapshot.migration = {
      firstStartedInstallations: firstMigStarted.size,
      firstUnresolvedFailedInstallations: attempts.filter(
        (a) => a.failed && a.completedAt === undefined
      ).length,
      firstStartedWithoutOutcomeInstallations: attempts.filter(
        (a) => !a.failed && a.completedAt === undefined
      ).length,
      recoveredInstallations: completed.filter((a) => a.failed).length,
      validatedCleanInstallations: completed.filter((a) => a.validation === 'clean').length,
      postMigrationSaveAttempted: completed.filter((a) => a.saveAttempted).length,
      postMigrationSyncEnabledInstallations: completed.filter((a) => a.syncEnabled).length,
      postMigrationVaultOpened: completed.filter((a) => a.opened).length,
      postMigrationEditorReady: completed.filter((a) => a.ready).length,
      postMigrationSavedNote: completed.filter((a) => a.saved).length,
      postMigrationFirstSyncSucceeded: completed.filter((a) => a.firstSync).length
    }
  }

  if (autoOpenAttempted.size > 0 || saveStateByInstall.size > 0) {
    snapshot.reliability = {
      ...(autoOpenAttempted.size > 0
        ? {
            autoOpenAttemptedInstallations: autoOpenAttempted.size,
            autoOpenFailedInstallations: autoOpenFailed.size
          }
        : {}),
      ...(saveStateByInstall.size > 0
        ? {
            saveAttemptedInstallations: saves.filter((s) => s.persisted || s.outstanding.size)
              .length,
            saveSucceededInstallations: saves.filter((s) => s.persisted).length,
            saveWithheldInstallations: saves.filter((s) => s.withheld).length,
            savePendingInstallations: outstanding('pending_local'),
            saveRecoveredInstallations: saves.filter((s) => s.recovered).length,
            saveUnresolvedInstallations: outstanding('unresolved')
          }
        : {})
    }
  }

  if (activeInstalls.size > 0 || windowsActiveInstalls.size > 0) {
    snapshot.stability = {
      ...(activeInstalls.size > 0
        ? {
            activeInstallations: activeInstalls.size,
            confirmedCrashInstallations: confirmedCrashInstalls.size,
            uncleanShutdownInstallations: uncleanShutdownInstalls.size,
            hangInstallations: hangInstalls.size
          }
        : {}),
      ...(windowsActiveInstalls.size > 0
        ? {
            windowsActiveInstallations: windowsActiveInstalls.size,
            webview2FailedInstallations: webview2FailedInstalls.size
          }
        : {})
    }
  }

  if (syncStateByInstall.size > 0) {
    snapshot.sync = {
      syncingInstallations: syncStateByInstall.size,
      unresolvedErrorInstallations: unresolvedSyncErrors
    }
  }

  if (routineUsabilityDurations.length > 0) {
    const sorted = routineUsabilityDurations.toSorted((a, b) => a - b)
    snapshot.performance = {
      routineUsabilitySampleCount: sorted.length,
      routineUsabilityInstallations: routineUsabilityInstalls.size,
      routineUsabilityP95Ms:
        sorted.length >= SPARSE_SAMPLE_DEFAULTS.min_n_p95 ? quantile(sorted, 0.95) : undefined
    }
  }

  return snapshot
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume()
      resolve({ tooLarge: true, byteLength: declared, text: '' })
      return
    }
    const chunks = []
    let byteLength = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      byteLength += chunk.length
      if (byteLength > maxBytes) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        resolve({ tooLarge: true, byteLength, text: '' })
        return
      }
      resolve({ tooLarge: false, byteLength, text: Buffer.concat(chunks).toString('utf8') })
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body)
  })
  res.end(body)
}

/**
 * Starts an ephemeral loopback HTTP telemetry capture server (`127.0.0.1:0`) that validates
 * `/telemetry/batch`, `/telemetry/logs`, and `/diagnostics/report` with the real contract
 * schemas, checks privacy invariants, and transforms batches into PostHog-shaped records.
 */
export async function startTelemetryCaptureServer(options = {}) {
  const hmacKey = options.hmacKey ?? DEFAULT_REHEARSAL_HMAC_KEY
  const environment = options.environment ?? 'production'
  const maxBodyBytes = options.maxBodyBytes ?? MAX_TELEMETRY_BODY_BYTES
  const privacyOptions = {
    vaultPaths: options.vaultPaths ?? [],
    forbiddenStrings: options.forbiddenStrings ?? [],
    requireRuntime: options.requireRuntime ?? true
  }

  const state = {
    requests: [],
    totalBytes: 0,
    acceptedBatches: 0,
    rejectedBatches: 0,
    rawBatches: [],
    posthogRecords: [],
    deduplicatedRecords: [],
    duplicateUuids: [],
    logBatches: [],
    diagnosticReports: [],
    violations: []
  }

  const seenUuids = new Set()

  const handleRequest = async (req, res) => {
    try {
      await routeRequest(req, res)
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: 'INTERNAL_ERROR' })
      state.violations.push({
        rule: 'server_error',
        path: error instanceof Error ? error.name : 'unknown'
      })
    }
  }

  const routeRequest = async (req, res) => {
    const receivedAtMs = Date.now()
    const urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const { tooLarge, byteLength, text } = await readBoundedBody(req, maxBodyBytes)
    state.totalBytes += byteLength

    const entry = {
      method: req.method ?? 'UNKNOWN',
      path: urlPath,
      byteLength,
      status: 404,
      receivedAtMs,
      violations: []
    }

    if (tooLarge) {
      entry.status = 413
      entry.violations.push({ rule: 'body_too_large', path: urlPath })
      state.violations.push(...entry.violations)
      if (urlPath === '/telemetry/batch') state.rejectedBatches += 1
      state.requests.push(entry)
      sendJson(res, 413, { error: 'VALIDATION_BODY_TOO_LARGE' })
      return
    }

    if (req.method !== 'POST') {
      entry.status = 405
      state.requests.push(entry)
      sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' })
      return
    }

    let parsedJson = null
    try {
      parsedJson = JSON.parse(text)
    } catch {
      entry.status = 400
      entry.violations.push({ rule: 'invalid_json', path: urlPath })
      state.violations.push(...entry.violations)
      if (urlPath === '/telemetry/batch') state.rejectedBatches += 1
      state.requests.push(entry)
      sendJson(res, 400, { error: 'VALIDATION_ERROR' })
      return
    }

    if (urlPath === '/telemetry/batch') {
      const parsed = TelemetryBatchSchema.safeParse(parsedJson)
      if (!parsed.success) {
        entry.status = 400
        entry.violations = parsed.error.issues.map((issue) => ({
          rule: `schema:${issue.code}`,
          path: 'batch'
        }))
        state.violations.push(...entry.violations)
        state.rejectedBatches += 1
        state.requests.push(entry)
        sendJson(res, 400, { error: 'VALIDATION_ERROR', issues: entry.violations })
        return
      }
      const privacyViolations = inspectPrivacyInvariants('batch', parsedJson, privacyOptions)
      if (privacyViolations.length > 0) {
        entry.status = 422
        entry.violations = privacyViolations
        state.violations.push(...privacyViolations)
        state.rejectedBatches += 1
        state.requests.push(entry)
        sendJson(res, 422, { error: 'PRIVACY_INVARIANT_VIOLATION', issues: privacyViolations })
        return
      }
      state.acceptedBatches += 1
      state.rawBatches.push(parsed.data)
      const transformed = transformBatchToPostHogRecords(parsed.data, {
        hmacKey,
        environment,
        receivedAtMs
      })
      for (const record of transformed) {
        state.posthogRecords.push(record)
        if (seenUuids.has(record.uuid)) {
          state.duplicateUuids.push(record.uuid)
        } else {
          seenUuids.add(record.uuid)
          state.deduplicatedRecords.push(record)
        }
      }
      entry.status = 202
      state.requests.push(entry)
      sendJson(res, 202, { accepted: parsed.data.events.length, rejected: 0 })
      return
    }

    if (urlPath === '/telemetry/logs') {
      const parsed = DiagnosticLogBatchSchema.safeParse(parsedJson)
      if (!parsed.success) {
        entry.status = 400
        entry.violations = parsed.error.issues.map((issue) => ({
          rule: `schema:${issue.code}`,
          path: 'logs'
        }))
        state.violations.push(...entry.violations)
        state.requests.push(entry)
        sendJson(res, 400, { error: 'VALIDATION_ERROR', issues: entry.violations })
        return
      }
      const privacyViolations = inspectPrivacyInvariants('logs', parsedJson, privacyOptions)
      if (privacyViolations.length > 0) {
        entry.status = 422
        entry.violations = privacyViolations
        state.violations.push(...privacyViolations)
        state.requests.push(entry)
        sendJson(res, 422, { error: 'PRIVACY_INVARIANT_VIOLATION', issues: privacyViolations })
        return
      }
      state.logBatches.push(parsed.data)
      entry.status = 202
      state.requests.push(entry)
      sendJson(res, 202, { accepted: parsed.data.lines.length })
      return
    }

    if (urlPath === '/diagnostics/report') {
      const parsed = DiagnosticReportSchema.safeParse(parsedJson)
      if (!parsed.success) {
        entry.status = 400
        entry.violations = parsed.error.issues.map((issue) => ({
          rule: `schema:${issue.code}`,
          path: 'report'
        }))
        state.violations.push(...entry.violations)
        state.requests.push(entry)
        sendJson(res, 400, { error: 'VALIDATION_ERROR', issues: entry.violations })
        return
      }
      const privacyViolations = inspectPrivacyInvariants('report', parsedJson, privacyOptions)
      if (privacyViolations.length > 0) {
        entry.status = 422
        entry.violations = privacyViolations
        state.violations.push(...privacyViolations)
        state.requests.push(entry)
        sendJson(res, 422, { error: 'PRIVACY_INVARIANT_VIOLATION', issues: privacyViolations })
        return
      }
      state.diagnosticReports.push(parsed.data)
      entry.status = 202
      state.requests.push(entry)
      sendJson(res, 202, { incidentId: parsed.data.incidentId })
      return
    }

    entry.status = 404
    state.requests.push(entry)
    sendJson(res, 404, { error: 'NOT_FOUND' })
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res)
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    baseUrl,
    batchUrl: `${baseUrl}/telemetry/batch`,
    logsUrl: `${baseUrl}/telemetry/logs`,
    reportUrl: `${baseUrl}/diagnostics/report`,
    state,
    snapshot(snapshotOptions = {}) {
      return buildReleaseDecisionSnapshot(state.deduplicatedRecords, {
        ...snapshotOptions,
        telemetryHealth:
          snapshotOptions.telemetryHealth ??
          (state.acceptedBatches + state.rejectedBatches > 0
            ? {
                totalBatches: state.acceptedBatches + state.rejectedBatches,
                rejectedBatches: state.rejectedBatches
              }
            : undefined)
      })
    },
    async close() {
      await new Promise((resolve) => server.close(resolve))
    }
  }
}
