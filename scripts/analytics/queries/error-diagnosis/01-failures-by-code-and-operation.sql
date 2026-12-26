-- report: error-diagnosis
-- query: failures-by-code-and-operation
-- unit: installations (coalesce(properties.install_hash, distinct_id)), sessions (properties.$session_id), and events
-- denominator: affected installations & sessions per (event, surface, operation, error_code, runtime, platform)
-- comparability: includes warn-level app_log_recorded (source = 'ipc') alongside app_error_seen,
--   sync_error, note_save_failed, migration_failed, device_pairing_failed, and $exception so
--   command-level failures excluded from Error Tracking stay visible with first/last versions,
--   repetition, and retry vs unresolved impact.
--
-- Parameters:
--   {{lookback_days}}  default 14
WITH
  raw_failures AS (
    SELECT
      coalesce(properties.install_hash, distinct_id) AS install_key,
      properties.$session_id AS session_id,
      coalesce(properties.runtime, 'electron') AS runtime,
      properties.platform AS platform,
      properties.app_version AS app_version,
      event,
      coalesce(properties.surface, 'unknown') AS surface,
      coalesce(properties.log_action, properties.action, 'unknown') AS operation,
      coalesce(properties.error_code, properties.$exception_fingerprint, 'UNSPECIFIED') AS error_code,
      coalesce(properties.recovery_state, 'unspecified') AS recovery_state,
      properties.retryable AS retryable,
      multiIf(event = 'note_save_failed' AND properties.value IS NOT NULL,
        concat('save:', properties.$session_id, ':', properties.save_stage, ':', toString(properties.value)),
        event = 'migration_failed' AND properties.migration_mode IN ('first','retry','sign_in_retry'), 'upgrade',
        event IN ('sync_error', 'sync_run_completed'), 'sync', NULL) AS recovery_key,
      timestamp
    FROM events
    WHERE timestamp >= now() - INTERVAL {{lookback_days}} DAY
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND match(coalesce(properties.app_version, ''), '^\\d{4}\\.\\d+\\.\\d+$')
      AND (
        event IN ('app_error_seen', 'sync_error', 'note_save_failed', 'migration_failed', 'device_pairing_failed', '$exception')
        OR (event = 'sync_run_completed' AND properties.result = 'failed')
        OR (event = 'app_log_recorded' AND (properties.action = 'error' OR properties.source = 'ipc'))
      )
  ),
  recoveries AS (
    SELECT
      coalesce(properties.install_hash, distinct_id) AS install_key,
      properties.platform AS platform, properties.app_version AS app_version,
      multiIf(event = 'note_save_recovered' AND properties.value IS NOT NULL,
        concat('save:', properties.$session_id, ':', properties.save_stage, ':', toString(properties.value)),
        event = 'migration_completed' AND properties.migration_mode IN ('first','retry','sign_in_retry'), 'upgrade',
        event = 'sync_run_completed' AND properties.source = 'full', 'sync', NULL) AS recovery_key,
      max(timestamp) AS last_recovery_ts
    FROM events
    WHERE timestamp >= now() - INTERVAL {{lookback_days}} DAY
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND event IN ('note_save_recovered', 'migration_completed', 'sync_run_completed')
      AND coalesce(properties.result, 'success') = 'success'
    GROUP BY install_key, platform, app_version, recovery_key
  )
SELECT
  f.runtime AS runtime,
  f.platform AS platform,
  f.event AS event_name,
  f.surface AS surface,
  f.operation AS operation,
  f.error_code AS error_code,
  argMin(f.app_version, f.timestamp) AS first_affected_version,
  argMax(f.app_version, f.timestamp) AS last_affected_version,
  uniq(f.install_key) AS affected_installations,
  uniq(f.session_id) AS affected_sessions,
  count() AS total_events,
  round(count() / greatest(uniq(f.install_key), 1), 2) AS events_per_installation,
  uniqIf(
    f.install_key,
    r.last_recovery_ts IS NOT NULL AND r.last_recovery_ts > f.timestamp
  ) AS retry_recovered_installations,
  uniqIf(
    f.install_key,
    f.recovery_key IS NOT NULL AND f.recovery_state != 'pending_local'
      AND (r.last_recovery_ts IS NULL OR r.last_recovery_ts <= f.timestamp)
  ) AS unresolved_installations,
  uniqIf(f.install_key, f.recovery_state = 'pending_local' AND (r.last_recovery_ts IS NULL OR r.last_recovery_ts <= f.timestamp)) AS pending_local_installations,
  uniqIf(f.install_key, f.recovery_key IS NULL) AS recovery_unknown_installations,
  countIf(f.retryable = false) AS non_retryable_events
FROM raw_failures f
LEFT JOIN recoveries r ON r.install_key = f.install_key AND r.platform = f.platform
  AND r.app_version = f.app_version AND r.recovery_key = f.recovery_key
GROUP BY runtime, f.platform, event_name, surface, operation, error_code
ORDER BY affected_installations DESC, total_events DESC
