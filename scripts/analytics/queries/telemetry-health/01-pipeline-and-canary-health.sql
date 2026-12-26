-- report: telemetry-health
-- query: pipeline-and-canary-health
-- unit: events, installations (coalesce(properties.install_hash, distinct_id)), and server error events
-- denominator: daily production desktop traffic per (day, runtime, platform, app_version) plus server telemetry route errors
-- comparability: independent broken-path detection — tracks heartbeat/startup canary volume against
--   core workflow ratios, ingest_delay_ms, client_queue_depth, suppressed_count, exception_message_missing,
--   and server_error_seen on /telemetry/batch, /telemetry/logs, /diagnostics/report.
--
-- Parameters:
--   {{lookback_days}}  default 14
--   {{min_n_p50}}      default 10
--   {{min_n_p95}}      default 30
WITH
  desktop_canary AS (
    SELECT
      toDate(timestamp) AS day,
      coalesce(properties.runtime, 'electron') AS runtime,
      properties.platform AS platform,
      properties.app_version AS app_version,
      count() AS total_events,
      uniq(coalesce(properties.install_hash, distinct_id)) AS active_installations,
      countIf(event = 'app_started') AS app_started_events,
      countIf(event = 'app_active_heartbeat') AS heartbeat_events,
      countIf(event = 'vault_opened') AS vault_opened_events,
      countIf(event = 'note_updated') AS note_updated_events,
      countIf(event = '$exception') AS exception_events,
      countIf(event = '$exception' AND properties.exception_message_missing = true) AS exception_message_missing_events,
      sumIf(toFloatOrZero(toString(properties.suppressed_count)), properties.suppressed_count IS NOT NULL) AS total_suppressed_events,
      countIf(properties.ingest_delay_ms IS NOT NULL) AS ingest_delay_samples,
      if(
        countIf(properties.ingest_delay_ms IS NOT NULL) >= {{min_n_p50}},
        round(quantileIf(0.50)(toFloat(properties.ingest_delay_ms), properties.ingest_delay_ms IS NOT NULL)),
        NULL
      ) AS ingest_delay_p50_ms,
      if(
        countIf(properties.ingest_delay_ms IS NOT NULL) >= {{min_n_p95}},
        round(quantileIf(0.95)(toFloat(properties.ingest_delay_ms), properties.ingest_delay_ms IS NOT NULL)),
        NULL
      ) AS ingest_delay_p95_ms,
      countIf(properties.client_queue_depth IS NOT NULL) AS queue_depth_samples,
      if(
        countIf(properties.client_queue_depth IS NOT NULL) >= {{min_n_p95}},
        round(quantileIf(0.95)(toFloat(properties.client_queue_depth), properties.client_queue_depth IS NOT NULL)),
        NULL
      ) AS client_queue_depth_p95,
      maxIf(toFloat(properties.client_queue_depth), properties.client_queue_depth IS NOT NULL) AS client_queue_depth_max
    FROM events
    WHERE timestamp >= now() - INTERVAL {{lookback_days}} DAY
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND match(coalesce(properties.app_version, ''), '^\\d{4}\\.\\d+\\.\\d+$')
    GROUP BY day, runtime, platform, app_version
  ),
  server_ingest_errors AS (
    SELECT
      toDate(timestamp) AS day,
      countIf(properties.path IN ('/telemetry/batch', '/telemetry/logs', '/diagnostics/report')) AS telemetry_route_errors,
      countIf(properties.path IN ('/telemetry/batch', '/telemetry/logs', '/diagnostics/report') AND properties.error_code = 'VALIDATION_ERROR') AS validation_400_errors,
      countIf(properties.path IN ('/telemetry/batch', '/telemetry/logs', '/diagnostics/report') AND properties.error_code = 'VALIDATION_BODY_TOO_LARGE') AS body_413_errors,
      countIf(properties.path IN ('/telemetry/batch', '/telemetry/logs', '/diagnostics/report') AND properties.status_code = 429) AS rate_limit_429_errors,
      countIf(properties.path IN ('/telemetry/batch', '/telemetry/logs', '/diagnostics/report') AND properties.status_code >= 500) AS server_5xx_errors
    FROM events
    WHERE timestamp >= now() - INTERVAL {{lookback_days}} DAY
      AND properties.environment = 'production'
      AND event = 'server_error_seen'
    GROUP BY day
  )
SELECT
  c.day AS day,
  c.runtime AS runtime,
  c.platform AS platform,
  c.app_version AS app_version,
  c.active_installations AS active_installations,
  c.total_events AS total_events,
  c.app_started_events AS app_started_events,
  c.heartbeat_events AS heartbeat_events,
  c.vault_opened_events AS vault_opened_events,
  c.note_updated_events AS note_updated_events,
  round(c.note_updated_events / greatest(c.heartbeat_events, 1), 3) AS note_updated_per_heartbeat,
  c.exception_events AS exception_events,
  c.exception_message_missing_events AS exception_message_missing_events,
  c.total_suppressed_events AS total_suppressed_events,
  c.ingest_delay_samples AS ingest_delay_samples,
  c.ingest_delay_p50_ms AS ingest_delay_p50_ms,
  c.ingest_delay_p95_ms AS ingest_delay_p95_ms,
  c.queue_depth_samples AS queue_depth_samples,
  c.client_queue_depth_p95 AS client_queue_depth_p95,
  c.client_queue_depth_max AS client_queue_depth_max,
  coalesce(s.telemetry_route_errors, 0) AS server_telemetry_route_errors,
  coalesce(s.validation_400_errors, 0) AS server_validation_400_errors,
  coalesce(s.body_413_errors, 0) AS server_body_413_errors,
  coalesce(s.rate_limit_429_errors, 0) AS server_rate_limit_429_errors,
  coalesce(s.server_5xx_errors, 0) AS server_5xx_errors
FROM desktop_canary c
LEFT JOIN server_ingest_errors s ON s.day = c.day
ORDER BY c.day DESC, c.platform, c.runtime, c.app_version DESC
