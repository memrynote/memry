-- report: release-decision
-- query: migration-outcomes
-- unit: installations
-- denominator: installations observed starting a first upgrade; retries are not new installations
-- comparability: Tauri only. Pre-consent, opted-out, deferred and pre-window starts are outside this cohort.
WITH scoped AS (
  SELECT properties.install_hash AS install_key, properties.platform AS platform,
    properties.migration_mode AS mode, properties.migration_validation AS validation,
    properties.source AS origin, properties.action AS action, properties.result AS result,
    properties.sync_state AS sync_state, event, timestamp
  FROM events
  WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
    AND properties.environment = 'production'
    AND properties.platform IN ('darwin', 'win32', 'linux')
    AND properties.runtime = 'tauri' AND properties.app_version = '{{target_version}}'
), starts AS (
  SELECT install_key, platform, min(timestamp) AS started_at FROM scoped
  WHERE event = 'migration_started' AND mode = 'first'
  GROUP BY install_key, platform
), attempts AS (
  SELECT s.install_key AS install_key, s.platform AS platform,
    countIf(s.mode = 'retry' AND s.event = 'migration_started') AS retries,
    countIf(s.mode = 'sign_in_retry' AND s.event = 'migration_started') AS sign_in_retries,
    maxIf(s.timestamp, s.event = 'migration_completed') AS completed_at,
    maxIf(s.timestamp, s.event = 'migration_failed') AS failed_at,
    argMaxIf(s.validation, s.timestamp, s.event = 'migration_completed') AS final_validation
  FROM scoped s INNER JOIN starts u ON s.install_key = u.install_key AND s.platform = u.platform
  WHERE s.timestamp >= u.started_at AND s.mode IN ('first','retry','sign_in_retry')
  GROUP BY s.install_key, s.platform
), stages AS (
  SELECT a.install_key AS install_key, a.platform AS platform,
    a.completed_at > a.failed_at AS completed, a.failed_at > 0 AS failed,
    a.final_validation AS validation, a.retries AS retries, a.sign_in_retries AS sign_in_retries,
    countIf(s.timestamp > a.completed_at AND s.event = 'vault_opened' AND s.origin = 'auto' AND s.result = 'success') > 0 AS opened,
    countIf(s.timestamp > a.completed_at AND s.event = 'app_launch_phase_completed' AND s.action = 'note_readable') > 0 AS ready,
    countIf(s.timestamp > a.completed_at AND s.event IN ('note_save_failed','note_save_recovered','note_save_outcome') AND s.result != 'skipped') > 0 AS attempted,
    countIf(s.timestamp > a.completed_at AND s.event IN ('note_save_outcome','note_save_recovered') AND s.result = 'success') > 0 AS saved,
    countIf(s.timestamp > a.completed_at AND s.sync_state = 'enabled') > 0 AS syncing,
    argMinIf(s.result = 'success', s.timestamp,
      s.timestamp > a.completed_at AND s.sync_state = 'enabled' AND s.event = 'sync_run_completed' AND s.origin = 'full') AS first_sync_ok
  FROM attempts a INNER JOIN scoped s ON s.install_key = a.install_key AND s.platform = a.platform
  GROUP BY a.install_key, a.platform, a.completed_at, a.failed_at, a.final_validation, a.retries, a.sign_in_retries
)
SELECT platform, 'first' AS migration_mode, count() AS started_installations,
  countIf(retries > 0) AS retry_installations, countIf(sign_in_retries > 0) AS sign_in_retry_installations,
  countIf(completed) AS completed_installations,
  countIf(completed AND validation = 'clean') AS validated_clean_installations,
  countIf(completed AND validation IN ('partial','kept_vaults','dropped_rows','sign_in_again')) AS validated_partial_installations,
  countIf(failed AND NOT completed) AS unresolved_failed_installations,
  countIf(failed AND completed) AS recovered_after_retry_installations,
  countIf(NOT completed AND NOT failed) AS started_without_outcome_unknown,
  countIf(completed AND opened) AS post_migration_vault_opened,
  countIf(completed AND ready) AS post_migration_editor_ready,
  countIf(completed AND attempted) AS post_migration_save_attempted,
  countIf(completed AND saved) AS post_migration_saved_note,
  countIf(completed AND syncing) AS post_migration_sync_enabled_installations,
  countIf(completed AND syncing AND first_sync_ok) AS post_migration_first_sync_succeeded
FROM stages GROUP BY platform ORDER BY platform
