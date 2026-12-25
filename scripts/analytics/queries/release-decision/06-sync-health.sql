-- report: release-decision
-- query: sync-health
-- unit: installations (coalesce(properties.install_hash, distinct_id)) and sync run/error events
-- denominator: syncing desktop installations on target_version and platform
-- comparability: fresh Tauri baseline (sync_run_completed was absent prior to Wave 2). Separates
--   retryable vs non-retryable sync errors, tracks recovery after retry, and suppresses sparse
--   sync_queue_age_ms percentiles below {{min_n_p50}} / {{min_n_p95}}.
--
-- Parameters:
--   {{target_version}}  e.g. 2026.1225.1
--   {{window_hours}}    e.g. 24
--   {{min_n_p50}}       default 10
--   {{min_n_p95}}       default 30
WITH
  scoped AS (
    SELECT
      coalesce(properties.install_hash, distinct_id) AS install_key,
      properties.$session_id AS session_id,
      coalesce(properties.runtime, 'electron') AS runtime,
      properties.platform AS platform,
      event,
      properties.result AS result,
      properties.retryable AS retryable,
      event = 'sync_run_completed' AND properties.source = 'full' AND properties.result = 'success' AS successful_pass,
      event = 'sync_error' OR properties.result = 'failed' AS failed_pass,
      toFloatOrNull(toString(properties.sync_queue_age_ms)) AS queue_age_ms,
      timestamp
    FROM events
    WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND properties.app_version = '{{target_version}}'
      AND event IN ('sync_run_completed', 'sync_error')
  ),
  per_install AS (
    SELECT
      runtime,
      platform,
      install_key,
      countIf(successful_pass) > 0 AS had_success,
      countIf(failed_pass) > 0 AS had_error,
      countIf(event = 'sync_error' AND retryable = false) > 0 AS had_non_retryable_error,
      maxIf(timestamp, successful_pass) AS last_success_at,
      maxIf(timestamp, failed_pass) AS last_error_at,
      uniqIf(session_id, failed_pass) AS error_sessions
    FROM scoped
    GROUP BY runtime, platform, install_key
  ),
  queue_age AS (
    SELECT
      runtime,
      platform,
      countIf(queue_age_ms IS NOT NULL) AS queue_age_samples,
      if(countIf(queue_age_ms IS NOT NULL) >= {{min_n_p50}}, round(quantileIf(0.50)(queue_age_ms, queue_age_ms IS NOT NULL)), NULL) AS queue_age_p50_ms,
      if(countIf(queue_age_ms IS NOT NULL) >= {{min_n_p95}}, round(quantileIf(0.95)(queue_age_ms, queue_age_ms IS NOT NULL)), NULL) AS queue_age_p95_ms
    FROM scoped
    GROUP BY runtime, platform
  )
SELECT
  i.runtime AS runtime,
  i.platform AS platform,
  count() AS syncing_installations,
  countIf(i.had_success) AS succeeded_installations,
  countIf(i.had_error) AS errored_installations,
  countIf(i.had_non_retryable_error) AS non_retryable_error_installations,
  countIf(i.had_error AND i.had_success AND i.last_success_at > i.last_error_at) AS recovered_installations,
  countIf(i.had_error AND (NOT i.had_success OR i.last_error_at >= i.last_success_at)) AS unresolved_sync_error_installations,
  sum(i.error_sessions) AS error_sessions,
  q.queue_age_samples AS queue_age_samples,
  q.queue_age_p50_ms AS queue_age_p50_ms,
  q.queue_age_p95_ms AS queue_age_p95_ms
FROM per_install i
LEFT JOIN queue_age q ON q.runtime = i.runtime AND q.platform = i.platform
GROUP BY i.runtime, i.platform, q.queue_age_samples, q.queue_age_p50_ms, q.queue_age_p95_ms
ORDER BY i.platform, i.runtime
