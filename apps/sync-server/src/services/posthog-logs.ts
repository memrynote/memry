import { redactLogLine, redactText } from '@memry/contracts/redact'
import type { DiagnosticLogLine, DiagnosticReport } from '@memry/contracts/diagnostics-api'
import type {
  TelemetryBatch,
  TelemetryEvent,
  TelemetryRuntime
} from '@memry/contracts/telemetry-api'

import { createLogger } from '../lib/logger'

import type { PostHogEnv } from './posthog'

// Log lines → PostHog Logs, a plain OTLP receiver. No OpenTelemetry SDK: the
// endpoint accepts OTLP-JSON over HTTP with the project token as a bearer, which
// is the same shape as the Loki pusher this replaces and suits a Worker.
//
// Retention is 14 days. Anything that must outlive that cannot rely on this path.

const logger = createLogger('PostHogLogs')

const DEFAULT_HOST = 'https://us.i.posthog.com'

// The public ingest path is `/i/v1/logs`, NOT `/v1/logs`. Only the internal
// capture-logs service binds both; on the edge host `/v1/logs` is an unrouted
// 404, and because every push here is fire-and-forget the failure is invisible.
// Same `/i/` prefix as `/i/v1/traces` and `/i/v1/metrics`. Do not "simplify" it.
const LOGS_PATH = '/i/v1/logs'

const POSTHOG_LOGS_TIMEOUT_MS = 5_000
const POSTHOG_LOGS_RETRY_DELAY_MS = 100
const MAX_PAST_SKEW_MS = 14 * 24 * 60 * 60 * 1000
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000
const TRIGGER_STACK_CAP = 4000

let warnedMissingKey = false

export interface LogRecord {
  level: 'info' | 'warn' | 'error'
  app: 'desktop' | 'server'
  kind?: 'error' | 'log' | 'report'
  distinctId?: string
  /** Optional ISO-8601 source timestamp; converted to OTLP `timeUnixNano` with safe bounds. */
  timestampIso?: string
  line: Record<string, unknown>
}

const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })

const isRetryableStatus = (status: number): boolean => status === 429 || status >= 500

const sleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()

/**
 * Convert an ISO timestamp to OTLP `timeUnixNano` while clamping extreme clock
 * skew (older than PostHog Logs' 14-day retention or >5 min in the future) to
 * the server receive time so skewed clients never lose diagnostic records.
 */
export const toOtlpTimeUnixNano = (
  timestampIso: string | undefined,
  nowMs: number = Date.now()
): string => {
  if (!timestampIso) return `${nowMs}000000`
  const parsedMs = Date.parse(timestampIso)
  if (!Number.isFinite(parsedMs)) return `${nowMs}000000`
  if (parsedMs < nowMs - MAX_PAST_SKEW_MS || parsedMs > nowMs + MAX_FUTURE_SKEW_MS) {
    return `${nowMs}000000`
  }
  return `${Math.trunc(parsedMs)}000000`
}

export const pushPostHogLogs = async (
  env: PostHogEnv,
  records: LogRecord[],
  options: { retryDelayMs?: number } = {}
): Promise<void> => {
  if (records.length === 0) return
  if (!env.POSTHOG_KEY) {
    if (env.ENVIRONMENT && env.ENVIRONMENT !== 'development' && !warnedMissingKey) {
      warnedMissingKey = true
      logger.warn('PostHog key missing; dropping log records', {
        metric: 'telemetry_health',
        sink: 'posthog_logs',
        outcome: 'missing_key',
        environment: env.ENVIRONMENT,
        recordCount: records.length
      })
    }
    return
  }

  const host = env.POSTHOG_HOST ?? DEFAULT_HOST
  const environment = env.ENVIRONMENT ?? 'unknown'
  const nowMs = Date.now()

  let payload: string
  try {
    // One resourceLogs entry per app so service.name stays a resource attribute
    // rather than being duplicated onto every record.
    const byApp = new Map<LogRecord['app'], LogRecord[]>()
    for (const record of records) {
      const bucket = byApp.get(record.app) ?? []
      bucket.push(record)
      byApp.set(record.app, bucket)
    }

    const resourceLogs = [...byApp.entries()].map(([app, appRecords]) => ({
      resource: {
        attributes: [
          attribute('service.name', app),
          attribute('deployment.environment', environment)
        ]
      },
      scopeLogs: [
        {
          logRecords: appRecords.map((record) => ({
            timeUnixNano: toOtlpTimeUnixNano(record.timestampIso, nowMs),
            severityText: record.level,
            body: { stringValue: JSON.stringify(record.line) },
            attributes: [
              attribute('kind', record.kind ?? 'error'),
              ...(record.distinctId ? [attribute('posthogDistinctId', record.distinctId)] : [])
            ]
          }))
        }
      ]
    }))

    payload = JSON.stringify({ resourceLogs })
  } catch (error) {
    logger.warn('PostHog log push failed', {
      metric: 'telemetry_health',
      sink: 'posthog_logs',
      outcome: 'serialize_failed',
      error: error instanceof Error ? error.message : String(error),
      recordCount: records.length
    })
    return
  }

  const retryDelayMs = options.retryDelayMs ?? POSTHOG_LOGS_RETRY_DELAY_MS
  const maxAttempts = 2
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(`${host}${LOGS_PATH}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${env.POSTHOG_KEY}`
        },
        body: payload,
        signal: AbortSignal.timeout(POSTHOG_LOGS_TIMEOUT_MS)
      })
      if (response.ok) return

      if (attempt < maxAttempts && isRetryableStatus(response.status)) {
        await sleep(retryDelayMs)
        continue
      }

      logger.warn('PostHog log push failed', {
        metric: 'telemetry_health',
        sink: 'posthog_logs',
        outcome: 'forward_failed',
        status: response.status,
        recordCount: records.length,
        attempts: attempt
      })
      return
    } catch (error) {
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs)
        continue
      }
      logger.warn('PostHog log push failed', {
        metric: 'telemetry_health',
        sink: 'posthog_logs',
        outcome: 'forward_failed',
        error: error instanceof Error ? error.message : String(error),
        recordCount: records.length,
        attempts: attempt
      })
    }
  }
}

const deriveDesktopErrorLevel = (event: TelemetryEvent): LogRecord['level'] => {
  if (event.name !== 'app_log_recorded') return 'error'
  if (event.action === 'warn') return 'warn'
  if (event.action === 'info') return 'info'
  return 'error'
}

// Desktop error events may carry a redacted message alongside stack frames —
// TelemetryErrorDetailSchema.message is optional, permitted only after the
// client has run it through redactText; the server re-runs redaction across
// message, stack, and componentStack as a backstop.
export const desktopErrorRecord = (
  batch: TelemetryBatch,
  event: TelemetryEvent,
  distinctId: string,
  installHash: string = distinctId
): LogRecord => ({
  level: deriveDesktopErrorLevel(event),
  app: 'desktop',
  kind: 'error',
  distinctId,
  timestampIso: event.occurredAt,
  line: {
    name: event.name,
    event_id: event.id,
    occurred_at: event.occurredAt,
    session_id: batch.sessionId,
    error_code: event.errorCode ?? '',
    surface: event.surface,
    action: event.action,
    source: event.source ?? '',
    app_version: batch.appVersion,
    build_channel: batch.buildChannel,
    platform: batch.platform,
    ...(batch.runtime ? { runtime: batch.runtime } : {}),
    message: event.error?.message ? redactText(event.error.message, {}) : '',
    stack: event.error?.stack ? redactText(event.error.stack, {}) : '',
    component_stack: event.error?.componentStack ? redactText(event.error.componentStack, {}) : '',
    install_hash: installHash,
    // The queryable half of a failed request (#1584). Empty string when absent,
    // same convention as exit_code — and for `retryable` that matters, because
    // `false` is a real answer ("this will never succeed") that must not read
    // as "not reported".
    http_status: event.failure?.httpStatus ?? '',
    server_code: event.failure?.serverCode ?? '',
    retryable: event.failure?.retryable ?? '',
    // Log-type error events (app_log_recorded) have no stack; log_action is
    // what makes them identifiable in PostHog Logs (e.g. child_process_gone).
    log_action: event.dimensions?.log_action ?? '',
    // child_process_gone carries the platform exit status here (POSIX signal:
    // 11 SIGSEGV, 6 SIGABRT). Kept out of error_code so crashes still group by
    // worker. Empty string (not 0) when absent — exit code 0 is meaningful.
    exit_code: event.metrics?.value ?? ''
  }
})

interface DesktopMeta {
  appVersion: string
  buildChannel: string
  platform: string
  arch: string
  sessionId?: string
  runtime?: TelemetryRuntime
}

export const desktopLogRecord = (
  line: DiagnosticLogLine,
  meta: DesktopMeta,
  distinctId: string,
  installHash: string = distinctId
): LogRecord => {
  // Defense-in-depth: client already redacted; re-run mask-mode (no hasher) to scrub
  // anything that slipped through. Never throws.
  const safe = redactLogLine({ message: line.message, fields: line.fields }, {})
  return {
    level: line.level,
    app: 'desktop',
    kind: 'log',
    distinctId,
    timestampIso: line.ts,
    line: {
      ts: line.ts,
      ...(meta.sessionId ? { session_id: meta.sessionId } : {}),
      scope: line.scope,
      action: line.action ?? '',
      message: safe.message,
      error_code: line.errorCode ?? '',
      origin: line.origin,
      worker_name: line.workerName ?? '',
      fields: safe.fields,
      app_version: meta.appVersion,
      build_channel: meta.buildChannel,
      platform: meta.platform,
      ...(meta.runtime ? { runtime: meta.runtime } : {}),
      install_hash: installHash
    }
  }
}

export const desktopReportRecords = (
  report: DiagnosticReport,
  distinctId: string,
  installHash: string = distinctId
): LogRecord[] => {
  const triggerStack = report.trigger.stack
    ? redactText(report.trigger.stack, {}).slice(0, TRIGGER_STACK_CAP)
    : ''
  const summary: LogRecord = {
    level: 'error',
    app: 'desktop',
    kind: 'report',
    distinctId,
    line: {
      incident_id: report.incidentId,
      session_id: report.sessionId,
      kind: 'summary',
      trigger_source: report.trigger.source,
      trigger_error_code: report.trigger.errorCode ?? '',
      trigger_stack: triggerStack,
      snapshot: report.snapshot,
      app_version: report.appVersion,
      build_channel: report.buildChannel,
      platform: report.platform,
      ...(report.runtime ? { runtime: report.runtime } : {}),
      install_hash: installHash
    }
  }
  const lines = report.lines.map((l) => {
    const r = desktopLogRecord(
      l,
      {
        appVersion: report.appVersion,
        buildChannel: report.buildChannel,
        platform: report.platform,
        arch: report.arch,
        sessionId: report.sessionId,
        runtime: report.runtime
      },
      distinctId,
      installHash
    )
    r.kind = 'report'
    r.line.incident_id = report.incidentId
    return r
  })
  return [summary, ...lines]
}
