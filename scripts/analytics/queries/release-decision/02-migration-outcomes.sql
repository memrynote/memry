-- report: release-decision
-- query: migration-outcomes
-- unit: installations (coalesce(properties.install_hash, distinct_id))
-- denominator: distinct installations with migration_started per (app_version, platform, migration_mode)
-- comparability: Tauri-only baseline (runtime = 'tauri'). Stages before app-state transfers
--   telemetry.json (profile detection, preflight, app-state copy) and opted-out upgrades never
--   emit telemetry by design; treat any gap between updater handoff attempts and migration_started
--   as `unknown`, never as success.
--
-- Parameters:
--   {{target_version}}  e.g. 2026.1225.1
--   {{window_hours}}    e.g. 24
WITH
  migration_events AS (
    SELECT
      coalesce(properties.install_hash, distinct_id) AS install_key,
      properties.platform AS platform,
      coalesce(properties.migration_mode, 'unknown') AS migration_mode,
      event,
      properties.migration_validation AS migration_validation,
      properties.error_code AS error_code,
      timestamp
    FROM events
    WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND properties.runtime = 'tauri'
      AND properties.app_version = '{{target_version}}'
      AND event IN ('migration_started', 'migration_completed', 'migration_failed')
  ),
  per_install_mode AS (
    SELECT
      install_key,
      platform,
      migration_mode,
      minIf(timestamp, event = 'migration_started') AS first_started_at,
      countIf(event = 'migration_started') > 0 AS started,
      countIf(event = 'migration_completed') > 0 AS completed,
      countIf(event = 'migration_failed') > 0 AS failed,
      argMaxIf(migration_validation, timestamp, event = 'migration_completed') AS final_validation,
      argMaxIf(error_code, timestamp, event = 'migration_failed') AS last_error_code
    FROM migration_events
    GROUP BY install_key, platform, migration_mode
  ),
  post_migration AS (
    SELECT
      coalesce(e.properties.install_hash, e.distinct_id) AS install_key,
      countIf(e.event = 'vault_opened' AND e.properties.result = 'success') > 0 AS opened_vault,
      countIf(e.event = 'app_launch_phase_completed' AND e.properties.action IN ('renderer_ready', 'note_readable', 'window_shown')) > 0 AS editor_ready,
      countIf(e.event = 'note_updated') > 0 AS saved_note,
      countIf(e.event = 'note_save_failed' AND e.properties.recovery_state = 'unresolved') > 0 AS had_unresolved_save_failure,
      countIf(e.event IN ('sync_enabled', 'sync_run_completed', 'sync_error')) > 0 AS sync_attempted,
      countIf(e.event = 'sync_run_completed' AND e.properties.result = 'success') > 0 AS first_sync_succeeded
    FROM events e
    WHERE e.timestamp >= now() - INTERVAL {{window_hours}} HOUR
      AND e.properties.environment = 'production'
      AND e.properties.platform IN ('darwin', 'win32', 'linux')
      AND e.properties.runtime = 'tauri'
      AND e.properties.app_version = '{{target_version}}'
    GROUP BY install_key
  )
SELECT
  m.platform AS platform,
  m.migration_mode AS migration_mode,
  countIf(m.started) AS started_installations,
  countIf(m.completed) AS completed_installations,
  countIf(m.completed AND m.final_validation = 'clean') AS validated_clean_installations,
  countIf(m.completed AND m.final_validation IN ('partial', 'kept_vaults', 'dropped_rows', 'sign_in_again')) AS validated_partial_installations,
  countIf(m.failed AND NOT m.completed) AS unresolved_failed_installations,
  countIf(m.failed AND m.completed) AS recovered_after_retry_installations,
  countIf(m.started AND NOT m.completed AND NOT m.failed) AS started_without_outcome_unknown,
  countIf(m.completed AND p.opened_vault) AS post_migration_vault_opened,
  countIf(m.completed AND p.editor_ready) AS post_migration_editor_ready,
  countIf(m.completed AND p.saved_note) AS post_migration_saved_note,
  countIf(m.completed AND p.had_unresolved_save_failure) AS post_migration_unresolved_save_failure,
  countIf(m.completed AND p.sync_attempted) AS post_migration_sync_enabled_installations,
  countIf(m.completed AND p.first_sync_succeeded) AS post_migration_first_sync_succeeded
FROM per_install_mode m
LEFT JOIN post_migration p ON p.install_key = m.install_key
GROUP BY platform, migration_mode
ORDER BY platform, migration_mode
