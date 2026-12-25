-- report: release-decision
-- query: crashes-hangs-and-webview2
-- unit: installations (coalesce(properties.install_hash, distinct_id)) and sessions (properties.$session_id)
-- denominator: active desktop installations with app_started on target_version and platform
-- comparability: fresh Tauri baseline separating confirmed_dump vs unclean_shutdown vs
--   shutdown_timeout vs shutdown_cleanup_failed and app_hang_detected (main_thread_stall vs
--   renderer_unresponsive). Note: WEBVIEW2_INSTALL_FAILED/WEBVIEW2_MISSING only flush if the
--   installation later launches successfully; never-relaunching Windows installs remain unknown.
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
      properties.action AS action,
      properties.crash_kind AS crash_kind,
      properties.hang_kind AS hang_kind,
      properties.error_code AS error_code
    FROM events
    WHERE timestamp >= now() - INTERVAL {{window_hours}} HOUR
      AND properties.environment = 'production'
      AND properties.platform IN ('darwin', 'win32', 'linux')
      AND properties.app_version = '{{target_version}}'
      AND event IN ('app_started', 'app_crashed', 'app_hang_detected', 'app_error_seen', 'app_log_recorded')
  )
SELECT
  runtime,
  platform,
  uniqIf(install_key, event = 'app_started') AS active_installations,
  uniqIf(session_id, event = 'app_started') AS active_sessions,
  uniqIf(install_key, event = 'app_crashed' AND crash_kind = 'confirmed_dump') AS confirmed_crash_installations,
  countIf(event = 'app_crashed' AND crash_kind = 'confirmed_dump') AS confirmed_crash_events,
  uniqIf(install_key, event = 'app_crashed' AND coalesce(crash_kind, 'unclean_shutdown') = 'unclean_shutdown') AS unclean_shutdown_installations,
  uniqIf(install_key, event = 'app_crashed' AND crash_kind IN ('shutdown_timeout', 'shutdown_cleanup_failed')) AS shutdown_failure_installations,
  uniqIf(install_key, event = 'app_hang_detected' AND hang_kind = 'main_thread_stall') AS main_thread_stall_installations,
  uniqIf(install_key, event = 'app_hang_detected' AND hang_kind = 'renderer_unresponsive' AND action != 'recovered') AS renderer_unresponsive_installations,
  uniqIf(install_key, event = 'app_hang_detected' AND action = 'recovered') AS hang_recovered_installations,
  uniqIf(install_key, event = 'app_error_seen' AND error_code IN ('WEBVIEW2_INSTALL_FAILED', 'WEBVIEW2_MISSING')) AS webview2_failed_installations,
  uniqIf(install_key, event IN ('app_log_recorded', 'app_error_seen') AND error_code IN ('WEBVIEW2_PRESENT', 'WEBVIEW2_INSTALLED')) AS webview2_ok_installations
FROM scoped
GROUP BY runtime, platform
ORDER BY platform, runtime
