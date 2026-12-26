-- report: release-decision
-- query: time-to-usability
-- unit: launch phase events (n = sample_count) and distinct installations (properties.install_hash)
-- denominator: launch samples per (runtime, app_version, platform, launch_kind, phase)
-- comparability: first_migration and migration_retry require a same-session Tauri migration start.
--   upgrade means a version change with no observed startup migration. Migration status is unknown.
--   Suppresses p50 when n < {{min_n_p50}}, p95 when n < {{min_n_p95}},
--   and p99 when n < {{min_n_p99}} to avoid percentile claims on sparse data.
--
-- Parameters:
--   {{target_version}}  e.g. 2026.1225.1
--   {{window_hours}}    e.g. 24
--   {{min_n_p50}}       default 10
--   {{min_n_p95}}       default 30
--   {{min_n_p99}}       default 100
WITH launches AS (
  SELECT properties.install_hash AS installation, properties.$session_id AS session_key,
    CASE
      WHEN countIf(event = 'migration_started' AND properties.migration_mode = 'first') > 0 THEN 'first_migration'
      WHEN countIf(event = 'migration_started') > 0 THEN 'migration_retry'
      ELSE argMin(properties.launch_kind, timestamp)
    END AS kind
  FROM events
  WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
    AND properties.environment = 'production' AND properties.platform IN ('darwin', 'win32', 'linux')
    AND properties.app_version = '{{target_version}}' AND coalesce(properties.$session_id, '') != ''
    AND (event = 'app_started' OR (event = 'migration_started' AND properties.runtime = 'tauri'
      AND properties.migration_mode IN ('first', 'retry', 'sign_in_retry')))
  GROUP BY installation, session_key
)
SELECT
  coalesce(properties.runtime, 'electron') AS runtime,
  properties.platform AS platform,
  coalesce(nullIf(l.kind, ''), properties.launch_kind, 'unknown') AS launch_kind,
  properties.action AS phase,
  count() AS sample_count,
  uniq(properties.install_hash) AS installations,
  if(count() >= {{min_n_p50}}, round(quantile(0.50)(toFloat(properties.duration_ms))), NULL) AS p50_ms,
  if(count() >= {{min_n_p95}}, round(quantile(0.95)(toFloat(properties.duration_ms))), NULL) AS p95_ms,
  if(count() >= {{min_n_p99}}, round(quantile(0.99)(toFloat(properties.duration_ms))), NULL) AS p99_ms
FROM events e LEFT JOIN launches l ON e.properties.install_hash = l.installation AND e.properties.$session_id = l.session_key
WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
  AND properties.environment = 'production'
  AND coalesce(properties.install_hash, '') != ''
  AND properties.platform IN ('darwin', 'win32', 'linux')
  AND properties.app_version = '{{target_version}}'
  AND event = 'app_launch_phase_completed'
  AND properties.action IN ('vault_open_ready', 'window_did_finish_load', 'window_shown', 'renderer_ready', 'note_readable')
  AND isFinite(toFloatOrNull(toString(properties.duration_ms)))
  AND toFloatOrNull(toString(properties.duration_ms)) >= 0
GROUP BY runtime, platform, launch_kind, phase
ORDER BY platform, runtime, launch_kind, phase
