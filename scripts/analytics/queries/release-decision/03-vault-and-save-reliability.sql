-- report: release-decision
-- query: vault-and-save-reliability
-- unit: installations (coalesce(properties.install_hash, distinct_id)) and sessions (properties.$session_id)
-- denominator: installations attempting startup vault auto-open and installations attempting note/journal saves
-- comparability: fresh Tauri baseline for save failure/recovery (note_save_failed, note_save_recovered);
--   vault_opened source='auto' annotated at Tauri cutover to distinguish success vs picker vs failure.
--
-- Parameters:
--   {{target_version}}  e.g. 2026.1225.1
--   {{window_hours}}    e.g. 24
WITH
  scoped AS (
    SELECT
      coalesce(properties.install_hash, distinct_id) AS install_key,
      properties.$session_id AS session_id,
      coalesce(properties.runtime, 'electron') AS runtime,
      properties.platform AS platform,
      event,
      properties.source AS source,
      properties.result AS result,
      coalesce(properties.save_stage, 'unspecified') AS save_stage,
      coalesce(properties.recovery_state, 'unspecified') AS recovery_state
    FROM events
    WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND properties.app_version = '{{target_version}}'
      AND event IN ('vault_opened', 'note_updated', 'note_save_failed', 'note_save_recovered')
  ),
  per_install AS (
    SELECT
      runtime,
      platform,
      install_key,
      countIf(event = 'vault_opened' AND source = 'auto') > 0 AS auto_open_attempted,
      countIf(event = 'vault_opened' AND source = 'auto' AND result = 'success') > 0 AS auto_open_succeeded,
      countIf(event = 'vault_opened' AND source = 'auto' AND result = 'failed') > 0 AS auto_open_failed,
      countIf(event = 'vault_opened' AND source IN ('select', 'picker', 'create', 'switch')) > 0 AS picker_or_manual_open,
      countIf(event IN ('note_updated', 'note_save_failed', 'note_save_recovered')) > 0 AS save_attempted,
      countIf(event = 'note_updated') > 0 AS save_succeeded,
      countIf(event = 'note_save_failed') > 0 AS had_save_failure,
      countIf(event = 'note_save_failed' AND recovery_state = 'pending_local') > 0 AS had_pending_local,
      countIf(event = 'note_save_recovered' OR (event = 'note_save_failed' AND recovery_state = 'recovered_after_retry')) > 0 AS recovered_after_retry,
      countIf(event = 'note_save_failed' AND recovery_state = 'unresolved') > 0 AS had_unresolved_failure,
      uniqIf(session_id, event = 'note_save_failed') AS sessions_with_save_failure
    FROM scoped
    GROUP BY runtime, platform, install_key
  )
SELECT
  runtime,
  platform,
  countIf(auto_open_attempted) AS auto_open_sample_installations,
  countIf(auto_open_succeeded) AS auto_open_succeeded_installations,
  countIf(auto_open_failed) AS auto_open_failed_installations,
  countIf(picker_or_manual_open) AS manual_or_picker_open_installations,
  countIf(save_attempted) AS save_sample_installations,
  countIf(save_succeeded) AS save_succeeded_installations,
  countIf(had_save_failure) AS save_failed_installations,
  countIf(had_pending_local) AS pending_local_installations,
  countIf(had_save_failure AND recovered_after_retry) AS save_recovered_installations,
  countIf(had_unresolved_failure OR (had_save_failure AND NOT recovered_after_retry)) AS save_unresolved_installations,
  sum(sessions_with_save_failure) AS save_failed_sessions
FROM per_install
GROUP BY runtime, platform
ORDER BY platform, runtime
