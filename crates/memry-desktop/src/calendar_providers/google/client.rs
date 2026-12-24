//! The Google Calendar API v3 client of one account (`calendar/google/client.ts`). Every call
//! carries the account's access token; a 401 refreshes it once ([`GoogleAuth::refresh`], one
//! refresh at a time per account) and retries.
//!
//! Event resources come back raw (after the `GoogleEventSchema` check, [`super::shape`]): the
//! core maps them (`google_apply_pull`) and builds what is written (`push_plan`'s body).

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::Method;
use serde_json::{Value, json};

use super::auth::GoogleAuth;
use super::errors::{GoogleError, GoogleMessage};
use super::oauth::{optional_bool, optional_text};
use super::shape;
use crate::http::read_capped;

/// `GOOGLE_EVENTS_PAGE_SIZE`: `events.list`'s default, pinned.
pub const EVENTS_PAGE_SIZE: u32 = 250;
/// `GOOGLE_EVENTS_MAX_PAGES`: a remote that keeps handing back a page token stops here.
pub const EVENTS_MAX_PAGES: usize = 100;
/// One answer. A page of 250 events is well under 4 MiB; Electron read any size.
pub const MAX_BODY: usize = 32 * 1024 * 1024;
const SCOPE: &str = "calendar_google";

/// `encodeURIComponent`.
const COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

fn component(text: &str) -> String {
    utf8_percent_encode(text, COMPONENT).to_string()
}

/// `GoogleCalendarDescriptor`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarDescriptor {
    pub id: String,
    pub title: String,
    pub timezone: Option<String>,
    pub color: Option<String>,
    pub is_primary: bool,
    /// Google's `accessRole`: `reader` and `freeBusyReader` refuse every write.
    pub access_role: Option<String>,
}

impl CalendarDescriptor {
    fn from_json(item: &Value) -> Result<Self, GoogleError> {
        if !shape::is_calendar(item) {
            return Err(GoogleError::InvalidResponse);
        }
        let id = item["id"].as_str().unwrap_or_default().to_owned();
        Ok(Self {
            title: optional_text(item, "summary")?.unwrap_or_else(|| id.clone()),
            timezone: optional_text(item, "timeZone")?,
            color: optional_text(item, "backgroundColor")?,
            is_primary: optional_bool(item, "primary")?.unwrap_or(false),
            access_role: optional_text(item, "accessRole")?,
            id,
        })
    }
}

/// What `events.list` asks for: a sync token, else a window.
#[derive(Debug, Clone, Default)]
pub struct ListEvents {
    pub calendar_id: String,
    pub sync_cursor: Option<String>,
    pub time_min: Option<String>,
    pub time_max: Option<String>,
}

/// Every page of one `events.list`.
#[derive(Debug, Clone, PartialEq)]
pub struct EventPage {
    /// The raw event resources that passed the schema, in Google's order; a malformed
    /// cancelled one becomes `{id, status: "cancelled", start: {date: "1970-01-01"}}`.
    pub events: Vec<Value>,
    /// `nextSyncToken` of the last page; `None` when Google sent none or the page cap hit.
    pub next_sync_cursor: Option<String>,
    /// Google refused the sync token (410): drop the cursor and pull in full.
    pub cursor_gone: bool,
}

/// `events.watch`'s answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchedChannel {
    pub resource_id: String,
    /// Milliseconds since the epoch.
    pub expiration: i64,
}

struct Call<'a> {
    method: Method,
    path: String,
    query: Vec<(&'a str, String)>,
    body: Option<Value>,
    if_match: Option<&'a str>,
}

impl Call<'_> {
    fn get(path: String) -> Self {
        Self {
            method: Method::GET,
            path,
            query: Vec::new(),
            body: None,
            if_match: None,
        }
    }

    fn with(method: Method, path: String, body: Option<Value>) -> Self {
        Self {
            method,
            body,
            ..Self::get(path)
        }
    }
}

pub struct GoogleCalendarClient {
    auth: Arc<GoogleAuth>,
    account_id: String,
}

impl GoogleCalendarClient {
    /// `createGoogleCalendarClient`.
    pub fn new(auth: Arc<GoogleAuth>, account_id: &str) -> Result<Self, GoogleError> {
        if account_id.trim().is_empty() {
            return Err(GoogleError::Credential(
                crate::calendar_providers::credentials::CredentialError::EmptyAccount,
            ));
        }
        Ok(Self {
            auth,
            account_id: account_id.to_owned(),
        })
    }

    /// `withAuthorizedResponse`: the call with the stored token, refreshed first when there is
    /// none, and once more after a 401.
    async fn send(&self, call: &Call<'_>) -> Result<reqwest::Response, GoogleError> {
        let mut token = match self.auth.tokens(&self.account_id).await?.access {
            Some(token) => token,
            None => self.auth.refresh(&self.account_id, None).await?,
        };
        let mut retried = false;
        loop {
            let mut url = format!("{}{}", self.auth.endpoints.api, call.path);
            let query: Vec<&(&str, String)> =
                call.query.iter().filter(|(_, v)| !v.is_empty()).collect();
            if !query.is_empty() {
                url.push('?');
                url.push_str(
                    &url::form_urlencoded::Serializer::new(String::new())
                        .extend_pairs(query)
                        .finish(),
                );
            }
            let mut request = self
                .auth
                .http
                .request(call.method.clone(), url)
                .timeout(self.auth.timeout)
                .bearer_auth(token.as_str())
                .header(reqwest::header::CONTENT_TYPE, "application/json");
            if let Some(tag) = call.if_match {
                request = request.header(reqwest::header::IF_MATCH, tag);
            }
            if let Some(body) = &call.body {
                request = request.body(body.to_string());
            }
            let response = request
                .send()
                .await
                .map_err(|e| GoogleError::Network(e.without_url()))?;
            if response.status().as_u16() != 401 || retried {
                return Ok(response);
            }
            tracing::warn!(
                scope = SCOPE,
                "Google Calendar access token expired, refreshing"
            );
            retried = true;
            token = self
                .auth
                .refresh(&self.account_id, Some(token.as_str()))
                .await?;
        }
    }

    async fn json(&self, call: &Call<'_>, operation: &str) -> Result<Value, GoogleError> {
        read_api(self.send(call).await?, operation).await
    }

    fn events_path(calendar_id: &str) -> String {
        format!("/calendars/{}/events", component(calendar_id))
    }

    fn event_path(calendar_id: &str, event_id: &str) -> String {
        format!("{}/{}", Self::events_path(calendar_id), component(event_id))
    }

    pub async fn list_calendars(&self) -> Result<Vec<CalendarDescriptor>, GoogleError> {
        let call = Call::get("/users/me/calendarList".into());
        let list = self.json(&call, "list Google calendars").await?;
        match list.get("items") {
            None => Ok(Vec::new()),
            Some(Value::Array(items)) => items.iter().map(CalendarDescriptor::from_json).collect(),
            Some(_) => Err(GoogleError::InvalidResponse),
        }
    }

    pub async fn create_calendar(
        &self,
        title: &str,
        timezone: &str,
    ) -> Result<CalendarDescriptor, GoogleError> {
        let body = json!({ "summary": title, "timeZone": timezone });
        let call = Call::with(Method::POST, "/calendars".into(), Some(body));
        CalendarDescriptor::from_json(&self.json(&call, "create Google calendar").await?)
    }

    /// `listEvents`: every page, with deleted events and expanded recurrences.
    pub async fn list_events(&self, input: &ListEvents) -> Result<EventPage, GoogleError> {
        let mut base = vec![
            ("showDeleted", "true".to_owned()),
            ("singleEvents", "true".to_owned()),
        ];
        match &input.sync_cursor {
            Some(token) if !token.is_empty() => base.push(("syncToken", token.clone())),
            _ => {
                base.push(("timeMin", input.time_min.clone().unwrap_or_default()));
                base.push(("timeMax", input.time_max.clone().unwrap_or_default()));
            }
        }
        let mut events = Vec::new();
        let mut page_token: Option<String> = None;
        for page in 0..EVENTS_MAX_PAGES {
            let mut call = Call::get(Self::events_path(&input.calendar_id));
            call.query = base.clone();
            call.query
                .push(("maxResults", EVENTS_PAGE_SIZE.to_string()));
            call.query
                .push(("pageToken", page_token.take().unwrap_or_default()));
            let response = self.send(&call).await?;
            // A 410 anywhere drops what the expired token already gave.
            if response.status().as_u16() == 410 {
                tracing::info!(
                    scope = SCOPE,
                    page,
                    "Google refused the sync token (410 Gone)"
                );
                return Ok(EventPage {
                    events: Vec::new(),
                    next_sync_cursor: None,
                    cursor_gone: true,
                });
            }
            let body = read_api(response, "list Google calendar events").await?;
            let text = |key: &str| optional_text(&body, key);
            let (next_page, next_sync) = (text("nextPageToken")?, text("nextSyncToken")?);
            let items = match body.get("items") {
                None => Vec::new(),
                Some(Value::Array(items)) => items.clone(),
                Some(_) => return Err(GoogleError::InvalidResponse),
            };
            for item in items {
                events.extend(checked_event(item));
            }
            match next_page {
                None => {
                    if next_sync.is_none() {
                        tracing::info!(
                            scope = SCOPE,
                            incremental = input.sync_cursor.is_some(),
                            "Google returned no nextSyncToken on the last page"
                        );
                    }
                    return Ok(EventPage {
                        events,
                        next_sync_cursor: next_sync,
                        cursor_gone: false,
                    });
                }
                Some(token) => page_token = Some(token),
            }
        }
        tracing::error!(
            scope = SCOPE,
            max_pages = EVENTS_MAX_PAGES,
            event_count = events.len(),
            "Google calendar event pagination hit the page cap; results truncated"
        );
        Ok(EventPage {
            events,
            next_sync_cursor: None,
            cursor_gone: false,
        })
    }

    pub async fn get_event(&self, calendar_id: &str, event_id: &str) -> Result<Value, GoogleError> {
        let call = Call::get(Self::event_path(calendar_id, event_id));
        event(self.json(&call, "fetch Google calendar event").await?)
    }

    /// `upsertEvent`: `POST` a new event, or `PATCH` `event_id` (with `If-Match` when given).
    /// `body` is the core's event resource; on a `PATCH` a colour it does not carry is cleared,
    /// or the next pull would bring Google's back.
    pub async fn upsert_event(
        &self,
        calendar_id: &str,
        event_id: Option<&str>,
        if_match: Option<&str>,
        mut body: Value,
    ) -> Result<Value, GoogleError> {
        let event_id = event_id.filter(|id| !id.is_empty());
        let call = match event_id {
            Some(id) => {
                if let Some(fields) = body.as_object_mut() {
                    fields.entry("colorId").or_insert(Value::Null);
                }
                Call {
                    if_match,
                    ..Call::with(Method::PATCH, Self::event_path(calendar_id, id), Some(body))
                }
            }
            None => Call::with(Method::POST, Self::events_path(calendar_id), Some(body)),
        };
        event(self.json(&call, "upsert Google calendar event").await?)
    }

    /// A 404 is already deleted.
    pub async fn delete_event(&self, calendar_id: &str, event_id: &str) -> Result<(), GoogleError> {
        let call = Call::with(
            Method::DELETE,
            Self::event_path(calendar_id, event_id),
            None,
        );
        self.expect_ok_or_gone(&call, "delete Google calendar event")
            .await
    }

    /// `watchCalendar`: an `events.watch` web hook channel.
    pub async fn watch_calendar(
        &self,
        calendar_id: &str,
        channel_id: &str,
        token: &str,
        webhook_url: &str,
        ttl_seconds: i64,
    ) -> Result<WatchedChannel, GoogleError> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
        let expiration_ms = now.saturating_add(ttl_seconds.saturating_mul(1000));
        let body = json!({
            "id": channel_id, "token": token, "type": "web_hook",
            "address": webhook_url, "expiration": expiration_ms.to_string(),
        });
        let path = format!("{}/watch", Self::events_path(calendar_id));
        let answer = self
            .json(
                &Call::with(Method::POST, path, Some(body)),
                "watch Google calendar",
            )
            .await?;
        let text = |key: &str| answer[key].as_str().filter(|s| !s.is_empty());
        text("id").ok_or(GoogleError::InvalidResponse)?;
        let resource_id = text("resourceId").ok_or(GoogleError::InvalidResponse)?;
        let expiration = match answer.get("expiration") {
            None => Some(expiration_ms as f64),
            Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
            Some(Value::Number(n)) => n.as_f64(),
            Some(_) => return Err(GoogleError::InvalidResponse),
        };
        Ok(WatchedChannel {
            resource_id: resource_id.to_owned(),
            expiration: expiration
                .filter(|e| e.is_finite())
                .map_or(expiration_ms, |e| e as i64),
        })
    }

    /// A 404 is already stopped.
    pub async fn stop_channel(
        &self,
        channel_id: &str,
        resource_id: &str,
    ) -> Result<(), GoogleError> {
        let body = json!({ "id": channel_id, "resourceId": resource_id });
        let call = Call::with(Method::POST, "/channels/stop".into(), Some(body));
        self.expect_ok_or_gone(&call, "stop Google calendar channel")
            .await
    }

    async fn expect_ok_or_gone(&self, call: &Call<'_>, operation: &str) -> Result<(), GoogleError> {
        let response = self.send(call).await?;
        let status = response.status();
        // 404, or 410 for an event already cancelled (another device's delete): it is gone.
        if status.is_success() || matches!(status.as_u16(), 404 | 410) {
            return Ok(());
        }
        Err(api_failure(response, operation).await)
    }
}

/// `status` defaults to `confirmed`, as the schema's `.default` does.
fn with_default_status(mut item: Value) -> Value {
    if let Some(fields) = item.as_object_mut() {
        fields.entry("status").or_insert_with(|| json!("confirmed"));
    }
    item
}

/// An item of an events page: itself when the schema passes, its cancellation when only the
/// stub does, else nothing.
fn checked_event(item: Value) -> Option<Value> {
    if shape::is_event(&item) {
        return Some(with_default_status(item));
    }
    let stub = shape::cancelled_stub(&item);
    if stub.is_none() {
        tracing::warn!(scope = SCOPE, "Skipping malformed Google Calendar event");
    }
    stub
}

/// A single event answer, which must pass the schema whole.
fn event(value: Value) -> Result<Value, GoogleError> {
    if !shape::is_event(&value) {
        return Err(GoogleError::InvalidResponse);
    }
    Ok(with_default_status(value))
}

/// The JSON of a successful answer, or the API failure.
pub(super) async fn read_api(
    response: reqwest::Response,
    operation: &str,
) -> Result<Value, GoogleError> {
    if !response.status().is_success() {
        return Err(api_failure(response, operation).await);
    }
    let body = read_capped(response, MAX_BODY)
        .await
        .map_err(|_| GoogleError::InvalidResponse)?;
    serde_json::from_slice(&body).map_err(|_| GoogleError::InvalidResponse)
}

/// `throwCalendarApiFailure`: Google's `error.status`, `error.errors[0].reason` and the message
/// the user sees. The body is not logged: an error message can quote the event sent.
async fn api_failure(response: reqwest::Response, operation: &str) -> GoogleError {
    let status = response.status().as_u16();
    let body = read_capped(response, 64 * 1024).await.unwrap_or_default();
    let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let api_status = json["error"]["status"].as_str().map(str::to_owned);
    let api_reason = json["error"]["errors"][0]["reason"]
        .as_str()
        .map(str::to_owned);
    tracing::error!(
        scope = SCOPE,
        status,
        api_status = api_status.as_deref(),
        api_reason = api_reason.as_deref(),
        "Failed to {operation}"
    );
    GoogleError::Api {
        message: GoogleMessage::for_api(status, api_status.as_deref(), api_reason.as_deref()),
        status,
        api_status,
        api_reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_encoded_as_encode_uri_component() {
        assert_eq!(
            component("a b/c@d.e_f-g!~*'()#?%"),
            "a%20b%2Fc%40d.e_f-g!~*'()%23%3F%25"
        );
    }

    #[test]
    fn a_malformed_event_is_dropped_unless_it_is_a_cancellation() {
        assert_eq!(
            checked_event(json!({"id": "a", "start": {}})),
            Some(json!({"id": "a", "status": "confirmed", "start": {}}))
        );
        assert_eq!(checked_event(json!({"id": "b", "start": 1})), None);
        assert_eq!(
            checked_event(json!({"id": "c", "status": "cancelled", "start": 1})),
            Some(json!({"id": "c", "status": "cancelled", "start": {"date": "1970-01-01"}}))
        );
        let minimal = json!({"id": "s_1", "status": "cancelled", "recurringEventId": "s",
            "originalStartTime": {"date": "2026-03-10"}});
        let kept = checked_event(minimal).expect("a cancelled instance is kept");
        assert_eq!(kept["recurringEventId"], "s");
        assert_eq!(kept["originalStartTime"], json!({"date": "2026-03-10"}));
    }
}
