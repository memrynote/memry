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
//! kept in the device-local `calendar.google.pendingCreates` before the `POST`. A create whose
//! answer was lost finds its event by that id on the next pass and records it, and a `POST` Google
//! refuses as a duplicate (409) does the same. An update or delete replays harmlessly.
//!
//! **Conflicts.** An update sends the binding's ETag as `If-Match`. A 412 fetches Google's copy,
//! the core merges it into the item (each field Google changed takes Google's value) and the
//! update retries with the fresh ETag, at most [`CONFLICT_ATTEMPTS`] sends in all; after that the
//! item stays queued.

use std::collections::HashSet;
use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::{CalendarPushItem, CalendarPushPlan};
use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::providers::GOOGLE;
use serde_json::{Map, Value, json};

use super::caldav_push::DrainSummary;
use super::google::client::GoogleCalendarClient;
use super::google::errors::GoogleError;
use super::google_accounts::{GoogleAccountError, blocking};
use super::google_sync::GoogleSync;
use super::zones::named_zones;
use crate::session::OpenVault;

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
        };
        let reader = calendar.clone();
        // `pushEventsToGoogle` off is the one-way mode: nothing goes out to Google.
        let enabled = blocking(move || reader.setting("calendar.google.pushEventsToGoogle".into()))
            .await??
            .is_none_or(|v| v != "false");
        let reader = calendar.clone();
        let queue = blocking(move || reader.push_queue()).await??;
        let mut summary = DrainSummary::default();
        let mut halted = HashSet::new();
        for mut item in queue {
            match self.push_one(&pass, &mut item, &mut halted, enabled).await {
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
        enabled: bool,
    ) -> Result<Outcome, GoogleAccountError> {
        let plan = self.plan(pass, item).await?;
        if plan.action == "none" {
            return self.skip(pass, item).await;
        }
        if plan.provider != GOOGLE || plan.action == "wait" {
            return Ok(Outcome::Waiting);
        }
        if !enabled {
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
            ("upsert", true) => self.update(pass, item, plan, &client).await,
            ("delete", _) => self.delete(pass, item, &plan, &client).await,
            _ => Ok(Outcome::Waiting),
        };
        if let Err(GoogleAccountError::Google(error)) = &sent
            && holds_account(error)
        {
            halted.insert(account);
        }
        sent
    }

    async fn plan(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
    ) -> Result<CalendarPushPlan, GoogleAccountError> {
        let zones = self.zones(pass, item).await?;
        let (writer, t, id) = (
            pass.calendar.clone(),
            item.source_type.clone(),
            item.source_id.clone(),
        );
        Ok(
            blocking(move || writer.push_plan(t, id, vec![GOOGLE.to_owned()], zones, None))
                .await??,
        )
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

    /// The binding records Google's event; the item leaves the queue unless it changed since.
    async fn done(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
        calendar_id: &str,
        event: &Value,
    ) -> Result<Outcome, GoogleAccountError> {
        let zones = self.zones(pass, item).await?;
        let (writer, t, id, queued_at) = (
            pass.calendar.clone(),
            item.source_type.clone(),
            item.source_id.clone(),
            item.queued_at,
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

    async fn create(
        &self,
        pass: &Pass<'_>,
        item: &CalendarPushItem,
        plan: &CalendarPushPlan,
        client: &GoogleCalendarClient,
    ) -> Result<Outcome, GoogleAccountError> {
        let key = key(item);
        let mut pending = self.pending(pass.open).await?;
        let journaled = pending
            .get(&key)
            .filter(|entry| entry["calendarId"].as_str() == Some(plan.calendar_id.as_str()))
            .and_then(|entry| entry["eventId"].as_str())
            .map(str::to_owned);
        let event_id = match journaled {
            Some(event_id) => match client.get_event(&plan.calendar_id, &event_id).await {
                // The earlier create landed: record it, send nothing.
                Ok(event) => {
                    let outcome = self.done(pass, item, &plan.calendar_id, &event).await?;
                    pending.remove(&key);
                    self.set_pending(pass.open, pending).await?;
                    return Ok(outcome);
                }
                Err(error) if gone(&error) => event_id,
                Err(error) => return Err(error.into()),
            },
            None => {
                let event_id = uuid::Uuid::new_v4().simple().to_string();
                pending.insert(
                    key.clone(),
                    json!({ "calendarId": plan.calendar_id, "eventId": event_id }),
                );
                self.set_pending(pass.open, pending.clone()).await?;
                event_id
            }
        };
        let mut body = body(plan)?;
        body["id"] = json!(event_id);
        let event = match client
            .upsert_event(&plan.calendar_id, None, None, body)
            .await
        {
            Ok(event) => event,
            // Google already holds an event under the id this device minted: its own earlier
            // create, recorded as Google holds it.
            Err(error) if error.status() == Some(409) => {
                client.get_event(&plan.calendar_id, &event_id).await?
            }
            Err(error) => return Err(error.into()),
        };
        let outcome = self.done(pass, item, &plan.calendar_id, &event).await?;
        pending.remove(&key);
        self.set_pending(pass.open, pending).await?;
        Ok(outcome)
    }

    /// `pushEventWithConflictRetry`: a 412 merges Google's copy into the item and sends again
    /// with its ETag.
    async fn update(
        &self,
        pass: &Pass<'_>,
        item: &mut CalendarPushItem,
        mut plan: CalendarPushPlan,
        client: &GoogleCalendarClient,
    ) -> Result<Outcome, GoogleAccountError> {
        let event_id = plan.remote_event_id.clone().unwrap_or_default();
        let mut if_match = plan.if_match.clone();
        let mut last = None;
        for attempt in 0..CONFLICT_ATTEMPTS {
            let sent = client
                .upsert_event(
                    &plan.calendar_id,
                    Some(&event_id),
                    if_match.as_deref(),
                    body(&plan)?,
                )
                .await;
            let error = match sent {
                Ok(event) => return self.done(pass, item, &plan.calendar_id, &event).await,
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
            let (writer, t, id, text) = (
                pass.calendar.clone(),
                item.source_type.clone(),
                item.source_id.clone(),
                remote.to_string(),
            );
            let stamp = blocking(move || writer.google_merge_conflict(t, id, text)).await??;
            // Deleted in Google meanwhile: the item took the delete and left the queue.
            let Some(stamp) = stamp else {
                return Ok(Outcome::Skipped);
            };
            item.queued_at = stamp;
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

    async fn pending(&self, open: &OpenVault) -> Result<Map<String, Value>, GoogleAccountError> {
        let settings = open.vault.app_settings(self.accounts().store())?;
        Ok(
            match blocking(move || settings.get_local(PENDING_CREATES_KEY)).await?? {
                Some(Value::Object(map)) => map,
                _ => Map::new(),
            },
        )
    }

    async fn set_pending(
        &self,
        open: &OpenVault,
        map: Map<String, Value>,
    ) -> Result<(), GoogleAccountError> {
        let settings = open.vault.app_settings(self.accounts().store())?;
        blocking(move || settings.set_local(PENDING_CREATES_KEY, &Value::Object(map))).await??;
        Ok(())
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

/// A refused token, an unreachable or limited Google: every write of the account would fail
/// the same way this pass.
fn holds_account(error: &GoogleError) -> bool {
    match error {
        GoogleError::Network(_) | GoogleError::NotConnected | GoogleError::User(_) => true,
        GoogleError::Api { status, .. } => matches!(status, 401 | 429) || *status >= 500,
        _ => false,
    }
}
