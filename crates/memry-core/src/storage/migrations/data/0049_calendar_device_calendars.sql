-- data.db, migration 0048: the calendars of a provider whose sources never leave the device
-- (`sourceScope: 'device'`: macOS Calendar, `apple-eventkit`), by remote id.
--
-- Desktop routes an event to the provider of the calendar its `target_calendar_id` names
-- (`write-routing.ts` `findCalendarByRemoteId`), and an id no source knows goes to Google. A This
-- Mac calendar has no synced `calendar_source` record, so without this table an event the user
-- put on it is pushed to Google. The Electron import fills it from the EventKit source rows it
-- drops; routing reads it beside `calendar_sources`.
--
-- Device-local and never synced. Additive: no existing table or row touched, no backfill. An
-- older build never reads the table. Re-runnable (§A.0 crash window).
CREATE TABLE IF NOT EXISTS calendar_device_calendars (
  provider  TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  PRIMARY KEY (provider, remote_id)
);
