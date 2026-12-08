-- The scanning device's name and platform, as POST /auth/linking/scan sends
-- them (protocol 03 section 3.1). GET /auth/linking/session/:id returns them,
-- so a device that learns of the scan by polling, not by the sync socket's
-- linking_request push, can still name the device it approves.
--
-- Backward compatibility:
--   * Nullable columns, no backfill. NULL is a session scanned before this
--     migration or by a Worker deployed before it, and clients show such a
--     device as unknown.
--   * A Worker deployed before this migration (or rolled back after it) never
--     reads or writes the columns.
ALTER TABLE linking_sessions ADD COLUMN new_device_name TEXT;
ALTER TABLE linking_sessions ADD COLUMN new_device_platform TEXT;
