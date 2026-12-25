-- report: release-decision
-- query: vault-and-save-reliability
-- unit: installations and affected sessions
-- denominator: installations attempting automatic open or persistence; withheld alone is not an attempt
-- comparability: Tauri only. Edits and renames are not saves. value is a session-local failure ordinal.
WITH episodes AS (
  SELECT properties.install_hash AS install_key, properties.platform AS platform,
    properties.runtime AS runtime, properties.$session_id AS session_key,
    properties.surface AS surface, properties.source AS origin,
    properties.save_stage AS stage, properties.value AS episode,
    countIf(event = 'vault_opened' AND properties.source = 'auto') > 0 AS auto_open,
    countIf(event = 'vault_opened' AND properties.source = 'auto' AND properties.result = 'success') > 0 AS opened,
    countIf(event = 'vault_opened' AND properties.source = 'auto' AND properties.result = 'failed') > 0 AS open_failure,
    countIf(event = 'vault_opened' AND properties.source IN ('select','picker','create','switch')) > 0 AS manual,
    countIf(event = 'note_save_failed') > 0 AS failed,
    countIf(event = 'note_save_outcome' AND properties.result = 'skipped') > 0 AS withheld,
    countIf(event IN ('note_save_outcome','note_save_recovered') AND properties.result = 'success') > 0 AS persisted,
    maxIf(timestamp, event = 'note_save_failed') AS last_failure,
    maxIf(timestamp, event = 'note_save_recovered' AND properties.result = 'success') AS last_recovery,
    argMaxIf(properties.recovery_state, timestamp, event = 'note_save_failed') AS state
  FROM events
  WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
    AND properties.environment = 'production'
    AND properties.platform IN ('darwin', 'win32', 'linux')
    AND properties.runtime = 'tauri' AND properties.app_version = '{{target_version}}'
    AND event IN ('vault_opened','note_save_outcome','note_save_failed','note_save_recovered')
  GROUP BY install_key, platform, runtime, session_key, surface, origin, stage, episode
)
SELECT runtime, platform,
  uniqExactIf(install_key, auto_open) AS auto_open_sample_installations,
  uniqExactIf(install_key, opened) AS auto_open_succeeded_installations,
  uniqExactIf(install_key, open_failure) AS auto_open_failed_installations,
  uniqExactIf(install_key, manual) AS manual_or_picker_open_installations,
  uniqExactIf(install_key, failed OR persisted) AS save_sample_installations,
  uniqExactIf(install_key, persisted) AS save_succeeded_installations,
  uniqExactIf(install_key, withheld) AS save_withheld_installations,
  uniqExactIf(install_key, failed) AS save_failed_installations,
  uniqExactIf(install_key, failed AND last_recovery <= last_failure AND state = 'pending_local') AS pending_local_installations,
  uniqExactIf(install_key, failed AND last_recovery > last_failure) AS save_recovered_installations,
  uniqExactIf(install_key, failed AND last_recovery <= last_failure AND state = 'unresolved') AS save_unresolved_installations,
  uniqExactIf(session_key, failed) AS save_failed_sessions
FROM episodes
GROUP BY runtime, platform
ORDER BY platform, runtime
