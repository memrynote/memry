import { createLogger } from '../lib/logger'

// Product, business and exception events → PostHog capture API. Fire-and-forget:
// absent config or a failed post must never affect request handling. Same posture
// as the Loki pusher this replaces.

const logger = createLogger('PostHog')

const DEFAULT_HOST = 'https://us.i.posthog.com'
const POSTHOG_FETCH_TIMEOUT_MS = 5_000
const POSTHOG_RETRY_DELAY_MS = 100

let warnedMissingKey = false

export interface PostHogEnv {
  POSTHOG_KEY?: string
  POSTHOG_HOST?: string
  ENVIRONMENT?: string
}

export interface PostHogEvent {
  event: string
  distinct_id: string
  properties: Record<string, unknown>
  timestamp?: string
  uuid?: string
}

const isRetryableStatus = (status: number): boolean => status === 429 || status >= 500

const sleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()

export const capturePostHogEvents = async (
  env: PostHogEnv,
  events: PostHogEvent[],
  options: { retryDelayMs?: number } = {}
): Promise<void> => {
  if (events.length === 0) return
  if (!env.POSTHOG_KEY) {
    if (env.ENVIRONMENT && env.ENVIRONMENT !== 'development' && !warnedMissingKey) {
      warnedMissingKey = true
      logger.warn('PostHog key missing; dropping events', {
        metric: 'telemetry_health',
        sink: 'posthog_events',
        outcome: 'missing_key',
        environment: env.ENVIRONMENT,
        batchSize: events.length
      })
    }
    return
  }

  const host = env.POSTHOG_HOST ?? DEFAULT_HOST
  const payload = JSON.stringify({ api_key: env.POSTHOG_KEY, batch: events })
  const retryDelayMs = options.retryDelayMs ?? POSTHOG_RETRY_DELAY_MS
  const maxAttempts = 2

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(`${host}/batch/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        signal: AbortSignal.timeout(POSTHOG_FETCH_TIMEOUT_MS)
      })
      if (response.ok) return

      if (attempt < maxAttempts && isRetryableStatus(response.status)) {
        await sleep(retryDelayMs)
        continue
      }

      logger.warn('PostHog capture failed', {
        metric: 'telemetry_health',
        sink: 'posthog_events',
        outcome: 'forward_failed',
        status: response.status,
        batchSize: events.length,
        attempts: attempt
      })
      return
    } catch (error) {
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs)
        continue
      }
      logger.warn('PostHog capture failed', {
        metric: 'telemetry_health',
        sink: 'posthog_events',
        outcome: 'forward_failed',
        error: error instanceof Error ? error.message : String(error),
        batchSize: events.length,
        attempts: attempt
      })
    }
  }
}
