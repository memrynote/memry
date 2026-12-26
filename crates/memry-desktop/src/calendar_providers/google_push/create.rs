//! A create sent exactly once: the device-minted event id is journaled before the `POST`, with
//! the queue stamp and the body it was sent with, and a create whose answer was lost is found by
//! that id on a later pass.

use memry_core::api::calendar_provider_sync::{CalendarPushItem, CalendarPushPlan};
use serde_json::{Map, Value, json};

use super::{Outcome, PENDING_CREATES_KEY, Pass, SCOPE, body, gone, holds_account, key};
use crate::calendar_providers::google::client::GoogleCalendarClient;
use crate::calendar_providers::google_accounts::{GoogleAccountError, blocking};
use crate::calendar_providers::google_sync::GoogleSync;
use crate::session::OpenVault;
use crate::settings::read_local;

impl GoogleSync {
    pub(super) async fn create(
        &self,
        pass: &Pass<'_>,
        item: &mut CalendarPushItem,
        plan: &CalendarPushPlan,
        client: &GoogleCalendarClient,
    ) -> Result<Outcome, GoogleAccountError> {
        let key = key(item);
        let mut pending = self.pending(pass.open).await?;
        let entry = pending.get(&key).cloned().unwrap_or(Value::Null);
        // The earlier create's id and the body it was sent with, when its answer was lost.
        let mut earlier_sent = None;
        if let (Some(calendar_id), Some(earlier)) =
            (entry["calendarId"].as_str(), entry["eventId"].as_str())
        {
            if calendar_id == plan.calendar_id {
                match client.get_event(calendar_id, earlier).await {
                    // The earlier create landed: record it, send nothing new.
                    Ok(event) => {
                        // An entry without its stamp is taken as sent before any edit; one
                        // without its body merges nothing into an edit made since.
                        let sent_at = entry["queuedAt"].as_i64().unwrap_or(i64::MIN);
                        let posted = entry.get("body").cloned();
                        let landed = (calendar_id, sent_at, posted);
                        return self
                            .created(pass, item, client, pending, landed, &event)
                            .await;
                    }
                    Err(error) if gone(&error) => {
                        earlier_sent = Some((earlier.to_owned(), entry.get("body").cloned()));
                    }
                    Err(error) => return Err(error.into()),
                }
            } else if let Err(error) = client.delete_event(calendar_id, earlier).await {
                // Routed to another calendar since: an earlier create there would be a
                // duplicate (a 404 is already gone). An unreachable Google keeps the item queued
                // to try again; a refused delete leaves that event there and the create goes on.
                if holds_account(&error) {
                    return Err(error.into());
                }
                tracing::warn!(
                    scope = SCOPE,
                    source_type = %item.source_type,
                    "an earlier Google Calendar create in another calendar stays there: {error}"
                );
            }
        }
        let (event_id, earlier_body) =
            earlier_sent.unwrap_or_else(|| (uuid::Uuid::new_v4().simple().to_string(), None));
        let mut body = body(plan)?;
        body["id"] = json!(event_id);
        pending.insert(
            key,
            json!({ "calendarId": plan.calendar_id, "eventId": event_id, "queuedAt": item.queued_at, "body": body }),
        );
        self.set_pending(pass.open, pending.clone()).await?;
        let (event, sent_at, posted) = match client
            .upsert_event(&plan.calendar_id, None, None, body.clone())
            .await
        {
            Ok(event) => (event, item.queued_at, Some(body)),
            // Google already holds an event under the id this device minted: its own earlier
            // create, sent with the earlier body, which may predate the item's last edit.
            Err(error) if error.status() == Some(409) => (
                client.get_event(&plan.calendar_id, &event_id).await?,
                i64::MIN,
                earlier_body,
            ),
            Err(error) => return Err(error.into()),
        };
        let landed = (plan.calendar_id.as_str(), sent_at, posted);
        self.created(pass, item, client, pending, landed, &event)
            .await
    }

    /// A create landed in `calendar_id` from the item as queued at `sent_at`, with the body
    /// `posted`. An edit queued since stays queued and goes out now as an update, after the
    /// changes Google holds against `posted` merged into the item, so neither the older body
    /// Google holds nor an edit made in Google meanwhile is lost.
    async fn created(
        &self,
        pass: &Pass<'_>,
        item: &mut CalendarPushItem,
        client: &GoogleCalendarClient,
        mut pending: Map<String, Value>,
        (calendar_id, sent_at, posted): (&str, i64, Option<Value>),
        event: &Value,
    ) -> Result<Outcome, GoogleAccountError> {
        let outcome = self.done(pass, item, sent_at, calendar_id, event).await?;
        pending.remove(&key(item));
        self.set_pending(pass.open, pending).await?;
        if sent_at == item.queued_at {
            return Ok(outcome);
        }
        let mut keep_remote = Map::new();
        if let Some(posted) = posted {
            let zones = self.zones(pass, item).await?;
            let (writer, t, id, text, posted) = (
                pass.calendar.clone(),
                item.source_type.clone(),
                item.source_id.clone(),
                event.to_string(),
                posted.to_string(),
            );
            let merged =
                blocking(move || writer.google_merge_conflict(t, id, text, Some(posted), zones))
                    .await??;
            self.event_changed(item);
            // Cancelled in Google meanwhile: the item took the delete and left the queue.
            let Some(stamp) = merged.queued_at else {
                return Ok(Outcome::Skipped);
            };
            item.queued_at = stamp;
            keep_remote = merged.keep_remote;
        }
        let plan = self.plan(pass, item).await?;
        if plan.action != "upsert" || plan.remote_event_id.is_none() {
            return Ok(outcome);
        }
        self.update(pass, item, plan, client, keep_remote).await
    }

    pub(super) async fn pending(
        &self,
        open: &OpenVault,
    ) -> Result<Map<String, Value>, GoogleAccountError> {
        let settings = open.vault.app_settings(self.accounts().store())?;
        Ok(
            match blocking(move || read_local(&settings, PENDING_CREATES_KEY)).await?? {
                Some(Value::Object(map)) => map,
                _ => Map::new(),
            },
        )
    }

    pub(super) async fn set_pending(
        &self,
        open: &OpenVault,
        map: Map<String, Value>,
    ) -> Result<(), GoogleAccountError> {
        let settings = open.vault.app_settings(self.accounts().store())?;
        blocking(move || settings.set_local(PENDING_CREATES_KEY, &Value::Object(map))).await??;
        Ok(())
    }
}
