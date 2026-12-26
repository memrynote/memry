-- report: performance
-- query: desktop-performance-summary
-- unit: measurement events (sample_count) and distinct installations (properties.install_hash)
-- denominator: valid numeric samples per (runtime, app_version, platform, launch_kind, metric_name)
-- comparability: first_migration and migration_retry require a same-session Tauri migration start.
--   upgrade means a version change with no observed startup migration. Migration status is unknown.
--   Reports sample_count. Suppresses p50 (< {{min_n_p50}}), p95 (< {{min_n_p95}}), and p99 (< {{min_n_p99}}) on sparse samples.
--
-- Parameters:
--   {{lookback_days}}  default 14
--   {{min_n_p50}}      default 10
--   {{min_n_p95}}      default 30
--   {{min_n_p99}}      default 100
WITH
  launches AS (
    SELECT properties.install_hash AS installation, properties.$session_id AS session_key,
      CASE
        WHEN countIf(event = 'migration_started' AND properties.migration_mode = 'first') > 0 THEN 'first_migration'
        WHEN countIf(event = 'migration_started') > 0 THEN 'migration_retry'
        ELSE argMin(properties.launch_kind, timestamp)
      END AS kind
    FROM events
    WHERE timestamp >= now() - INTERVAL {{lookback_days}} DAY
      AND properties.environment = 'production' AND properties.platform IN ('darwin', 'win32', 'linux')
      AND coalesce(properties.$session_id, '') != ''
      AND (event = 'app_started' OR (event = 'migration_started' AND properties.runtime = 'tauri'
        AND properties.migration_mode IN ('first', 'retry', 'sign_in_retry')))
    GROUP BY installation, session_key
  ),
  samples AS (
    SELECT
      coalesce(properties.runtime, 'electron') AS runtime,
      properties.app_version AS app_version,
      properties.platform AS platform,
      coalesce(nullIf(l.kind, ''), properties.launch_kind, 'unknown') AS launch_kind,
      properties.install_hash AS install_key,
      multiIf(
        event = 'app_launch_phase_completed', concat('launch_', coalesce(properties.action, 'phase'), '_ms'),
        event = 'note_opened' AND properties.action = 'opened' AND properties.result = 'success', 'note_read_ms',
        event IN ('note_save_outcome','note_save_recovered') AND properties.result = 'success', concat('save_', properties.save_stage, '_ms'),
        event = 'search_performed' AND properties.result = 'success', 'search_latency_ms',
        event = 'sync_run_completed' AND properties.sync_queue_age_ms IS NOT NULL, 'sync_queue_age_ms',
        event = 'app_hang_detected', concat('hang_', coalesce(properties.hang_kind, 'unknown'), '_ms'),
        event = 'app_memory_sampled' AND properties.runtime = 'tauri', 'main_process_rss_mib',
        'other'
      ) AS metric_name,
      multiIf(
        event = 'app_memory_sampled', toFloatOrNull(toString(properties.memory_rss_mb)),
        event = 'sync_run_completed' AND properties.sync_queue_age_ms IS NOT NULL, toFloatOrNull(toString(properties.sync_queue_age_ms)),
        toFloatOrNull(toString(properties.duration_ms))
      ) AS metric_value
    FROM events e LEFT JOIN launches l ON e.properties.install_hash = l.installation AND e.properties.$session_id = l.session_key
    WHERE timestamp >= now() - INTERVAL {{lookback_days}} DAY
      AND properties.environment = 'production'
      AND coalesce(properties.install_hash, '') != ''
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND match(coalesce(properties.app_version, ''), '^\\d{4}\\.\\d+\\.\\d+$')
      AND event IN (
        'app_launch_phase_completed', 'note_opened', 'note_save_outcome', 'note_save_recovered',
        'search_performed', 'sync_run_completed', 'app_hang_detected', 'app_memory_sampled'
      )
  )
SELECT
  runtime,
  app_version,
  platform,
  launch_kind,
  metric_name,
  count() AS sample_count,
  uniq(install_key) AS installations,
  if(count() >= {{min_n_p50}}, round(quantile(0.50)(metric_value), 1), NULL) AS p50,
  if(count() >= {{min_n_p95}}, round(quantile(0.95)(metric_value), 1), NULL) AS p95,
  if(count() >= {{min_n_p99}}, round(quantile(0.99)(metric_value), 1), NULL) AS p99
FROM samples
WHERE metric_name != 'other'
  AND metric_value IS NOT NULL
  AND isFinite(metric_value) AND metric_value >= 0
GROUP BY runtime, app_version, platform, launch_kind, metric_name
ORDER BY app_version DESC, platform, runtime, launch_kind, metric_name
