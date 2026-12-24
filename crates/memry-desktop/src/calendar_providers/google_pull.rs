//! One Google calendar listed and applied (`syncGoogleCalendarSourceInner`), with the record of
//! what its sync token has proven (`incremental-sync-state.ts`, kept by the core's
//! `google_incremental`): a token Google refused before it ever worked suspends incremental
//! requests for a week, during which every pass lists the calendar in full and keeps no token.

use std::collections::HashSet;
use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_core::domain::calendar_items::providers::google::Pulled;
use memry_core::domain::calendar_items::providers::google_incremental::{self, Listing};
use serde_json::Value;

use super::calendar_change::CalendarChange;
use super::google::client::{GoogleCalendarClient, ListEvents};
use super::google_accounts::{GoogleAccountError, blocking};
use super::google_sync::{GoogleSync, SCOPE};
use super::zones::named_zones;
use crate::session::OpenVault;

const DAY_MS: i64 = 86_400_000;

impl GoogleSync {
    /// Retry now on one calendar (`retryGoogleSource`, `syncGoogleCalendarSource`): its pull
    /// alone, with no calendar list and no push, also for a calendar turned off. A failure is
    /// written to its row and returned. A calendar gone meanwhile fails as `Calendar source not
    /// found` (`syncGoogleCalendarSourceInner`).
    pub async fn retry_source(
        &self,
        open: &OpenVault,
        source_id: &str,
    ) -> Result<(), GoogleAccountError> {
        let _sending = self.sending.lock().await;
        let calendar = self.accounts().calendar(open).await?;
        let reader = calendar.clone();
        let sources = blocking(move || reader.sources()).await??;
        let Some(source) = sources.iter().find(|s| s.id == source_id) else {
            return Err(GoogleAccountError::SourceNotFound(source_id.to_owned()));
        };
        self.pull_one(&calendar, source, true)
            .await?
            .map_or(Ok(()), Err)
    }

    /// One calendar's pull in a pass or a Retry, with what it wrote reported. A failure is
    /// written to the row (`recordSyncError`) and answered as `Some`; only a failure to write it
    /// is an `Err`. A pass reports the calendar when the answer listed events; a Retry
    /// (`always`) reports it every time, since it clears the row's error.
    pub(super) async fn pull_one(
        &self,
        calendar: &Arc<VaultCalendar>,
        source: &CalendarSourceRecord,
        always: bool,
    ) -> Result<Option<GoogleAccountError>, GoogleAccountError> {
        match self.sync_source(calendar, source).await {
            Ok(pulled) => {
                for id in pulled.events {
                    self.changed(CalendarChange::Event(id));
                }
                if always || pulled.listed > 0 {
                    self.changed(CalendarChange::Source(source.id.clone()));
                }
                Ok(None)
            }
            Err(error) => {
                tracing::warn!(scope = SCOPE, source = %source.id, "Google calendar sync failed: {error}");
                let (writer, id, text) = (calendar.clone(), source.id.clone(), error.to_string());
                blocking(move || writer.provider_source_failed(id, &text)).await??;
                self.changed(CalendarChange::Source(source.id.clone()));
                Ok(Some(error))
            }
        }
    }

    /// `syncGoogleCalendarSourceInner`. What the core applied.
    pub(super) async fn sync_source(
        &self,
        calendar: &Arc<VaultCalendar>,
        source: &CalendarSourceRecord,
    ) -> Result<Pulled, GoogleAccountError> {
        let account = source.account_id.as_deref().unwrap_or_default();
        let client = GoogleCalendarClient::new(self.accounts().auth(), account)?;
        let metadata = source
            .metadata_json
            .as_deref()
            .and_then(|json| serde_json::from_str::<Value>(json).ok())
            .unwrap_or(Value::Null);
        // While suspended the stored token, if any, is not sent.
        let mut listing = if google_incremental::suspended(&metadata, now_ms()) {
            Listing::Suspended
        } else {
            Listing::Full
        };
        let cursor = source
            .sync_cursor
            .clone()
            .filter(|c| !c.is_empty() && listing != Listing::Suspended);
        if cursor.is_some() {
            listing = Listing::Incremental;
        }
        let mut page = client.list_events(&list(source, cursor)).await?;
        if listing == Listing::Incremental && page.next_sync_cursor.is_none() {
            // `restartAfterRefusedCursor`: the row goes through `pending` with no token, then the
            // calendar is listed in full in the same pass.
            let (writer, id) = (calendar.clone(), source.id.clone());
            let selected = source.is_selected;
            let Some(unsupported) =
                blocking(move || writer.google_cursor_refused(id, selected)).await??
            else {
                return Ok(Pulled::default());
            };
            if !page.cursor_gone {
                tracing::warn!(scope = SCOPE, source = %source.id, "Google returned no nextSyncToken for an incremental pass; re-syncing from scratch");
            } else if unsupported {
                tracing::info!(scope = SCOPE, source = %source.id, "Google refused a sync token it had just issued; this calendar cannot sync incrementally, pulling it in full for now");
            } else {
                tracing::info!(scope = SCOPE, source = %source.id, "Google expired the sync token; re-syncing from scratch");
            }
            listing = if unsupported {
                Listing::Suspended
            } else {
                Listing::Full
            };
            page = client.list_events(&list(source, None)).await?;
        }
        // The core drops the answer for a calendar disconnected, or turned off meanwhile when it
        // was on (`rereadSyncableSource`), on the write connection a disconnect takes too.
        let zones = named_zones(zone_ids(source, &page.events), now_ms());
        let events = serde_json::to_string(&page.events).unwrap_or_else(|_| "[]".to_owned());
        let (writer, id, remote) = (
            calendar.clone(),
            source.id.clone(),
            source.remote_id.clone(),
        );
        let (next, selected) = (page.next_sync_cursor, source.is_selected);
        let pulled = blocking(move || {
            writer.google_pull_listed(id, remote, events, next, listing, selected, zones)
        })
        .await??;
        for note in &pulled.notes {
            tracing::warn!(scope = SCOPE, source = %source.id, "{note}");
        }
        Ok(pulled)
    }
}

fn list(source: &CalendarSourceRecord, cursor: Option<String>) -> ListEvents {
    let window = |days: i64| {
        jiff::Timestamp::from_millisecond(now_ms() + days * DAY_MS)
            .map(|t| t.to_string())
            .ok()
    };
    let full = cursor.is_none();
    ListEvents {
        calendar_id: source.remote_id.clone(),
        sync_cursor: cursor,
        time_min: if full { window(-90) } else { None },
        time_max: if full { window(365) } else { None },
    }
}

/// The calendar's zone and each `start`/`end` `timeZone` the events name.
fn zone_ids(source: &CalendarSourceRecord, events: &[Value]) -> HashSet<String> {
    let mut ids: HashSet<String> = source.timezone.iter().cloned().collect();
    for event in events {
        // `originalStartTime`: a cancelled instance of a series has no start of its own.
        for edge in ["start", "end", "originalStartTime"] {
            if let Some(zone) = event[edge]["timeZone"].as_str() {
                ids.insert(zone.to_owned());
            }
        }
    }
    ids
}

fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}
