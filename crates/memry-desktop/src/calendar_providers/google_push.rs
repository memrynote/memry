//! The Google push (`google/sync-service.ts` `pushSourceToGoogleCalendar`,
//! `deleteSourceFromGoogleCalendar`, `push-conflict-retry.ts`) through the shared push queue: a
//! local change waits in the core's `calendar_push_queue`, `push_plan` routes it (one writer per
//! item) and builds the event, this module sends it, and `push_done`, `push_deleted`, `push_skip`
//! or `push_failed` records the answer. An item leaves the queue only once its write is recorded,
//! and a failed one stays for the next pass.
//!
//! Only a calendar of an account whose token is on this device is written to: an account another
//! device connected waits there, a disconnected calendar takes nothing.
//!
//! **Exactly once.** A create names its event itself (Google takes a client `id`), and the id is
//! kept in the device-local `calendar.google.pendingCreates` before the `POST`, with the queue
//! stamp it was sent from. A create whose answer was lost finds its event by that id on the next
//! pass and records it, and a `POST` Google refuses as a duplicate (409) does the same; if the
//! item was edited since that create was sent, what Google changed against the body sent merges
//! into the item and the edit goes out at once as an update. A create routed to another calendar
//! since deletes the earlier one first; a refused delete leaves it there, never the create. An
//! update or delete replays harmlessly.
//!
//! **Conflicts.** An update sends the binding's ETag as `If-Match`. A 412 fetches Google's copy,
//! the core merges it into the item (each field Google changed takes Google's value) and the
//! update retries with the fresh ETag, at most [`CONFLICT_ATTEMPTS`] sends in all.
//!
//! **Refused for good.** Google refusing a write with a status no retry changes (any 4xx but
//! 401 and 429, and a 412 after the last conflict send) ends the local change as Electron's next
//! pull does: Google's copy is written over a bound item and the item leaves the queue. Only a
//! copy Google shows cancelled, or a 410, deletes the item; a 404 is also a calendar removed or no
//! longer shared, so the item, its edit and its binding stay and only the queued push is dropped
//! and logged, as Electron's failed push only logs (`local-sync-effects.ts:25-38`) and deletes on
//! a pull listing the event cancelled (`sync-service.ts`). A refused delete ends the binding with
//! the deleted item and Google keeps its event. Each refusal but a 404 or 410 (the event is out of
//! reach or deleted there) is reported ([`CalendarChange::WriteRefused`]), so the user learns the
//! change did not reach Google (#7367).
//! A refused token, a limit, a 5xx or no network keep the item queued for the next pass.

use std::collections::HashSet;
use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::{CalendarPushItem, CalendarPushPlan};
use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::providers::GOOGLE;
use serde_json::{Map, Value, json};

use super::caldav_push::DrainSummary;
use super::calendar_change::CalendarChange;
use super::google::client::GoogleCalendarClient;
use super::google::errors::GoogleError;
use super::google_accounts::{GoogleAccountError, blocking};
use super::google_sync::GoogleSync;
use super::zones::named_zones;
use crate::session::OpenVault;

mod create;

const SCOPE: &str = "calendar_google_push";
/// The creates whose `POST` may have landed without being recorded, by `<type>:<id>`.
pub const PENDING_CREATES_KEY: &str = "calendar.google.pendingCreates";
/// `MAX_PUSH_CONFLICT_RETRIES`.
pub const CONFLICT_ATTEMPTS: usize = 3;

/// What one item came to.
enum Outcome {
    Pushed,
    Skipped,
    Waiting,
}

/// One drain's view: the open vault's calendar and sources, and the accounts held here.
struct Pass<'a> {
    open: &'a OpenVault,
    calendar: &'a Arc<VaultCalendar>,
    sources: &'a [CalendarSourceRecord],
    local: &'a HashSet<String>,
    /// `pushEventsToGoogle`: off is the one-way mode.
    enabled: bool,
}

/// A live Google calendar an item may be written to.
fn calendar_source<'s>(
    sources: &'s [CalendarSourceRecord],
    remote: &str,
) -> Option<&'s CalendarSourceRecord> {
    sources.iter().find(|s| {
        s.provider == GOOGLE
            && s.kind == "calendar"
            && s.archived_at.is_none()
            && s.remote_id == remote
    })
}

/// Before a connect brings an account's calendars back: an item routed to a Google calendar that
/// is disconnected now leaves the queue, as a pass would have skipped it. Without this, an edit
/// made while the calendar was disconnected would go out once it came back.
pub(super) async fn drop_disconnected(
    calendar: &Arc<VaultCalendar>,
) -> Result<(), GoogleAccountError> {
    let calendar = calendar.clone();
    let zones = named_zones(None, jiff::Timestamp::now().as_millisecond());
    blocking(move || {
        let sources = calendar.sources()?;
        for item in calendar.push_queue()? {
            let (t, id) = (item.source_type, item.source_id);
            let held = vec![GOOGLE.to_owned()];
            let plan = calendar.push_plan(t.clone(), id.clone(), held, zones.clone(), None)?;
            let routed =
                plan.provider == GOOGLE && matches!(plan.action.as_str(), "upsert" | "delete");
            if routed && calendar_source(&sources, &plan.calendar_id).is_none() {
                calendar.push_skip(t, id)?;
            }
        }
        Ok::<_, StorageError>(())
    })
    .await??;
    Ok(())
}

/// `pushEventsToGoogle` off is the one-way mode: nothing goes out to Google.
pub(super) async fn push_enabled(
    calendar: &Arc<VaultCalendar>,
) -> Result<bool, GoogleAccountError> {
    let reader = calendar.clone();
    Ok(
        blocking(move || reader.setting("calendar.google.pushEventsToGoogle".into()))
            .await??
            .is_none_or(|v| v != "false"),
    )
}

impl GoogleSync {
    /// Writes out every queued item routed to Google. An account whose token was refused, or
    /// whose Google was unreachable or limited, holds its items for the rest of the pass.
    pub(super) async fn drain(
        &self,
        open: &OpenVault,
        calendar: &Arc<VaultCalendar>,
        sources: &[CalendarSourceRecord],
        local: &HashSet<String>,
    ) -> Result<DrainSummary, GoogleAccountError> {
        let pass = Pass {
            open,
            calendar,
            sources,
            local,
            enabled: push_enabled(calendar).await?,
        };
        let reader = calendar.clone();
        let queue = blocking(move || reader.push_queue()).await??;
        let mut summary = DrainSummary::default();
        let mut halted = HashSet::new();
        for mut item in queue {
            match self.push_one(&pass, &mut item, &mut halted).await {
                Ok(Outcome::Pushed) => summary.pushed += 1,
                Ok(Outcome::Skipped) => summary.skipped += 1,
                Ok(Outcome::Waiting) => summary.waiting += 1,
                Err(error) => {
                    summary.failed += 1;
                    tracing::warn!(
                        scope = SCOPE,
                        source_type = %item.source_type,
                        attempts = item.attempts,
                        "Google Calendar push failed: {error}"
                    );
                    let (writer, t, id, text) = (
                        calendar.clone(),
                        item.source_type.clone(),
                        item.source_id.clone(),
                        error.to_string(),
                    );
                    blocking(move || writer.push_failed(t, id, text)).await??;
                }
            }
        }
        // A journal entry outlives its item only if the item left the queue without its create
        // being recorded: nothing will replay it.
        let reader = calendar.clone();
        let left: Vec<String> = blocking(move || reader.push_queue())
            .await??
            .into_iter()
            .map(|q| key(&q))
            .collect();
        let mut pending = self.pending(open).await?;
        let before = pending.len();
        pending.retain(|key, _| left.contains(key));
        if pending.len() != before {
            self.set_pending(open, pending).await?;
        }
        Ok(summary)
    }

    async fn push_one(
        &self,
        pass: &Pass<'_>,
        item: &mut CalendarPushItem,
        halted: &mut HashSet<String>,
    ) -> Result<Outcome, GoogleAccountError> {
        let plan = self.plan(pass, item).await?;
        if plan.action == "none" {
            return self.skip(pass, item).await;
        }
        if plan.provider != GOOGLE || plan.action == "wait" {
            return Ok(Outcome::Waiting);
        }
        if !pass.enabled {
            return self.skip(pass, item).await;
        }
        let Some(source) = calendar_source(pass.sources, &plan.calendar_id) else {
            tracing::info!(
                scope = SCOPE,
                "skipping a Google Calendar write: the calendar is disconnected"
            );
            return self.skip(pass, item).await;
        };
        let account = source.account_id.clone().unwrap_or_default();
        // Another device's account, or one this pass held: the item waits for its token here.
        if !pass.local.contains(&account) || halted.contains(&account) {
            return Ok(Outcome::Waiting);
        }
        let client = GoogleCalendarClient::new(self.accounts().auth(), &account)?;
        let sent = match (plan.action.as_str(), plan.remote_event_id.is_some()) {
            ("upsert", false) => self.create(pass, item, &plan, &client).await,
            ("upsert", true) => self.update(pass, item, plan, &client, Map::new()).await,
            ("delete", _) => self.delete(pass, item, &plan, &client).await,
            _ => Ok(Outcome::Waiting),
        };
        match sent {
            Err(GoogleAccountError::Google(error)) if holds_account(&error) => {
                halted.insert(account);
                Err(error.into())
            }
            Err(GoogleAccountError::Google(error)) if refused(&error) => {
                self.give_up(pass, item, &client, &error).await
            }
            sent => sent,
        }
    }

    /// Google refused the write for good: a bound item takes Google's copy and leaves the queue
    /// (a copy Google shows cancelled, or a 410, deletes it), any other, or one Google answers
    /// 404 for, leaves it as it is.
    async fn give_up(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
        client: &GoogleCalendarClient,
        error: &GoogleError,
    ) -> Result<Outcome, GoogleAccountError> {
        tracing::warn!(
            scope = SCOPE,
            source_type = %item.source_type,
            status = ?error.status(),
            "Google Calendar refused a write for good; Google's copy wins: {error}"
        );
        // 404 and 410: the event is out of reach or deleted there, which the next pull applies.
        if let GoogleError::Api {
            message, status, ..
        } = error
            && !matches!(status, 404 | 410)
        {
            self.changed(CalendarChange::WriteRefused {
                source_type: item.source_type.clone(),
                source_id: item.source_id.clone(),
                message: *message,
            });
        }
        let plan = self.plan(pass, item).await?;
        // The item is deleted here and Google keeps its event: the binding ends with the item, or
        // every pull would write Google's copy onto a deleted item.
        if let (Some(binding), "delete") = (plan.binding_id.clone(), plan.action.as_str()) {
            let (writer, t, id) = (
                pass.calendar.clone(),
                item.source_type.clone(),
                item.source_id.clone(),
            );
            blocking(move || writer.push_deleted(t, id, binding)).await??;
            return Ok(Outcome::Skipped);
        }
        let (Some(event_id), "upsert") = (plan.remote_event_id, plan.action.as_str()) else {
            return self.skip(pass, item).await;
        };
        let raw = match client.get_event(&plan.calendar_id, &event_id).await {
            Ok(raw) => raw,
            Err(error) if error.status() == Some(410) => {
                json!({ "id": event_id, "status": "cancelled" })
            }
            Err(error) if holds_account(&error) => return Err(error.into()),
            // A 404 is also a calendar removed or no longer shared: the item keeps its edit and
            // its binding, so a pull after access returns matches the event again
            // (`local-sync-effects.ts:25-38` only logs).
            Err(error) => {
                tracing::warn!(scope = SCOPE, "Google's copy is out of reach: {error}");
                return self.skip(pass, item).await;
            }
        };
        let zones = self.zones(pass, item).await?;
        let (writer, t, id, text) = (
            pass.calendar.clone(),
            item.source_type.clone(),
            item.source_id.clone(),
            raw.to_string(),
        );
        blocking(move || writer.google_take_remote(t, id, text, zones)).await??;
        self.event_changed(item);
        Ok(Outcome::Skipped)
    }

    /// `emitCalendarChanged({ entityType: 'calendar_event' })` after Google's copy was written
    /// onto an event (a conflict merge, a remote delete, a refused write).
    fn event_changed(&self, item: &CalendarPushItem) {
        if item.source_type == "event" {
            self.changed(CalendarChange::Event(item.source_id.clone()));
        }
    }

    async fn plan(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
    ) -> Result<CalendarPushPlan, GoogleAccountError> {
        let zones = self.zones(pass, item).await?;
        let (writer, t, id, enabled) = (
            pass.calendar.clone(),
            item.source_type.clone(),
            item.source_id.clone(),
            pass.enabled,
        );
        Ok(blocking(move || writer.google_push_plan(t, id, zones, enabled)).await??)
    }

    /// The device's zone and the event's own.
    async fn zones(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
    ) -> Result<memry_core::api::calendar_providers::CalendarFeedZones, GoogleAccountError> {
        let event = if item.source_type == "event" {
            let (reader, id) = (pass.calendar.clone(), item.source_id.clone());
            blocking(move || reader.event(id)).await??
        } else {
            None
        };
        Ok(named_zones(
            event.map(|e| e.timezone),
            jiff::Timestamp::now().as_millisecond(),
        ))
    }

    async fn skip(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
    ) -> Result<Outcome, GoogleAccountError> {
        let (writer, t, id) = (
            pass.calendar.clone(),
            item.source_type.clone(),
            item.source_id.clone(),
        );
        blocking(move || writer.push_skip(t, id)).await??;
        Ok(Outcome::Skipped)
    }

    /// The binding records Google's event, sent from the item as queued at `queued_at`; the item
    /// leaves the queue unless it changed since.
    async fn done(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
        queued_at: i64,
        calendar_id: &str,
        event: &Value,
    ) -> Result<Outcome, GoogleAccountError> {
        let zones = self.zones(pass, item).await?;
        let (writer, t, id) = (
            pass.calendar.clone(),
            item.source_type.clone(),
            item.source_id.clone(),
        );
        let (calendar_id, remote, etag) = (
            calendar_id.to_owned(),
            event["id"].as_str().unwrap_or_default().to_owned(),
            event["etag"].as_str().map(str::to_owned),
        );
        blocking(move || {
            writer.push_done(
                t,
                id,
                queued_at,
                GOOGLE.to_owned(),
                calendar_id,
                remote,
                etag,
                None,
                zones,
            )
        })
        .await??;
        Ok(Outcome::Pushed)
    }

    /// `pushEventWithConflictRetry`: a 412 merges Google's copy into the item and sends again
    /// with its ETag. `keep_remote` holds body fields sent with Google's value.
    async fn update(
        &self,
        pass: &Pass<'_>,
        item: &mut CalendarPushItem,
        mut plan: CalendarPushPlan,
        client: &GoogleCalendarClient,
        mut keep_remote: Map<String, Value>,
    ) -> Result<Outcome, GoogleAccountError> {
        let event_id = plan.remote_event_id.clone().unwrap_or_default();
        let mut if_match = plan.if_match.clone();
        let mut last = None;
        for attempt in 0..CONFLICT_ATTEMPTS {
            let mut body = body(&plan)?;
            // The fields Google changed that the merge does not write into the item carry
            // Google's own value, so the retry keeps them.
            for (key, value) in &keep_remote {
                body[key] = value.clone();
            }
            let sent = client
                .upsert_event(
                    &plan.calendar_id,
                    Some(&event_id),
                    if_match.as_deref(),
                    body,
                )
                .await;
            let error = match sent {
                Ok(event) => {
                    let queued_at = item.queued_at;
                    return self
                        .done(pass, item, queued_at, &plan.calendar_id, &event)
                        .await;
                }
                Err(error) if error.status() == Some(412) => error,
                Err(error) => return Err(error.into()),
            };
            tracing::warn!(
                scope = SCOPE,
                source_type = %item.source_type,
                attempt = attempt + 1,
                "a Google Calendar update met a remote change; merging and retrying"
            );
            last = Some(error);
            let remote = match client.get_event(&plan.calendar_id, &event_id).await {
                Ok(remote) => remote,
                Err(error) if gone(&error) => json!({ "id": event_id, "status": "cancelled" }),
                Err(error) => return Err(error.into()),
            };
            let zones = self.zones(pass, item).await?;
            let (writer, t, id, text) = (
                pass.calendar.clone(),
                item.source_type.clone(),
                item.source_id.clone(),
                remote.to_string(),
            );
            let merged =
                blocking(move || writer.google_merge_conflict(t, id, text, None, zones)).await??;
            self.event_changed(item);
            // Deleted in Google meanwhile: the item took the delete and left the queue.
            let Some(stamp) = merged.queued_at else {
                return Ok(Outcome::Skipped);
            };
            item.queued_at = stamp;
            keep_remote.extend(merged.keep_remote);
            if_match = remote["etag"].as_str().map(str::to_owned);
            plan = self.plan(pass, item).await?;
            if plan.action != "upsert" || plan.remote_event_id.as_deref() != Some(&event_id) {
                return self.skip(pass, item).await;
            }
        }
        tracing::error!(
            scope = SCOPE,
            source_type = %item.source_type,
            attempts = CONFLICT_ATTEMPTS,
            "a Google Calendar update exhausted its conflict retries"
        );
        Err(last.unwrap_or(GoogleError::InvalidResponse).into())
    }

    /// `deleteSourceFromGoogleCalendar`: Google deletes without `If-Match`; a 404 is deleted.
    async fn delete(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
        plan: &CalendarPushPlan,
        client: &GoogleCalendarClient,
    ) -> Result<Outcome, GoogleAccountError> {
        let (Some(event_id), Some(binding)) = (&plan.remote_event_id, plan.binding_id.clone())
        else {
            return self.skip(pass, item).await;
        };
        client.delete_event(&plan.calendar_id, event_id).await?;
        let (writer, t, id) = (
            pass.calendar.clone(),
            item.source_type.clone(),
            item.source_id.clone(),
        );
        blocking(move || writer.push_deleted(t, id, binding)).await??;
        Ok(Outcome::Pushed)
    }
}

fn key(item: &CalendarPushItem) -> String {
    format!("{}:{}", item.source_type, item.source_id)
}

fn body(plan: &CalendarPushPlan) -> Result<Value, GoogleAccountError> {
    plan.body
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok())
        .ok_or(GoogleAccountError::Google(GoogleError::InvalidResponse))
}

fn gone(error: &GoogleError) -> bool {
    matches!(error.status(), Some(404 | 410))
}

/// A write Google refused with a status no retry changes. A 409 or 412 reaches here only after the
/// create or update handled it.
fn refused(error: &GoogleError) -> bool {
    matches!(error, GoogleError::Api { .. }) && !holds_account(error)
}

/// A refused token, an unreachable or limited Google: every write of the account would fail
/// the same way this pass.
fn holds_account(error: &GoogleError) -> bool {
    match error {
        GoogleError::Network(_) | GoogleError::NotConnected | GoogleError::User(_) => true,
        GoogleError::Api { status, .. } => matches!(status, 401 | 429) || *status >= 500,
        _ => false,
    }
}
