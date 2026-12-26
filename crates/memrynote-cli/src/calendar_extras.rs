//! The calendar subcommands of `runCalendarExtras` (`apps/cli/src/commands/calendar.ts:76-138`,
//! service `apps/cli/src/app-core/calendar-extras.ts`) and the source and Google-setting ones of
//! `runCalendar` (`apps/cli/src/cli-commands-misc.ts:26-86`). The ones that need a provider's
//! sign-in or the network refuse with the TypeScript's words (`needsDesktop`,
//! `calendar-extras.ts:106`).

use memry_desktop::calendar::service::{
    CalendarError, CalendarLinkedSourceType, CalendarListSourcesInput, CalendarSearchInput,
};
use memry_desktop::calendar::views::{CalendarSourceKind, CalendarSourceView};
use memry_desktop::calendar_providers::provider_calendars;
use serde_json::{Value, json};

use crate::CliError;
use crate::calendar::{Calendar, boolean_flag, calendar_error};
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};

const GOOGLE: &str = "google";

/// `KNOWN_PROVIDERS`: the providers the desktop build knows.
const KNOWN_PROVIDERS: [&str; 4] = [GOOGLE, "caldav", "apple-eventkit", "ics"];

/// `CalendarGoogleSettings` with its defaults, in its key order.
const GOOGLE_SETTINGS: [(&str, Value); 3] = [
    ("defaultTargetCalendarId", Value::Null),
    ("onboardingCompleted", Value::Bool(false)),
    ("promoteConfirmDismissed", Value::Bool(false)),
];

fn needs_desktop(what: &str) -> CliError {
    CliError(format!(
        "{what} needs the Memry desktop app: it runs the provider sign-in and network sync. Open Memry and use Settings > Calendar."
    ))
}

/// The answer of a subcommand handled here, `None` for one that is not.
pub(crate) fn run(parsed: &ParsedCli, calendar: &Calendar<'_>) -> Result<Option<Value>, CliError> {
    let positionals = &parsed.positionals;
    let value = match parsed.subcommand.as_deref() {
        Some("events") if positionals.first().map(String::as_str) == Some("search") => {
            search(parsed, calendar)?
        }
        Some("linked-notes") => {
            let source_type = if parsed.flags.has("external") {
                CalendarLinkedSourceType::ExternalEvent
            } else {
                CalendarLinkedSourceType::Event
            };
            let id = require_first(positionals, "calendar event id")?;
            let notes = calendar
                .service
                .linked_notes(calendar.open, source_type, id)
                .map_err(calendar_error)?;
            json!({ "notes": serde_json::to_value(notes).unwrap_or_default() })
        }
        Some("providers") => {
            let mut providers = Vec::new();
            for id in KNOWN_PROVIDERS {
                let (connected, count) = provider_status(calendar, id, None)?;
                providers.push(json!({ "id": id, "connected": connected, "sourceCount": count }));
            }
            json!({ "providers": providers })
        }
        Some("provider-calendars") => provider_calendars(parsed, calendar)?,
        Some("refresh") => {
            let provider = known(require_provider(parsed)?)?;
            return Err(needs_desktop(&format!("Refreshing {provider}")));
        }
        Some("set-default-calendar") => {
            let chosen = parsed
                .flags
                .get("calendar")
                .or(positionals.first().map(String::as_str));
            let calendar_id = match chosen {
                None | Some("" | "true") => {
                    return Err(r#"Missing --calendar (or "null" to clear)"#.into());
                }
                Some("null") => None,
                Some(id) => Some(id),
            };
            let provider = parsed.flags.get("provider").unwrap_or(GOOGLE);
            let mark = boolean_flag(parsed, "mark-onboarding")?.unwrap_or(true);
            if provider != GOOGLE {
                return Err(needs_desktop(&format!(
                    "Setting the default {provider} calendar"
                )));
            }
            set_default_google(calendar, calendar_id, mark)?
        }
        Some("retry-sync") => {
            let id = require_first(positionals, "calendar source id")?;
            let source = sources(calendar)?.into_iter().find(|s| s.id == id);
            match source {
                None => return Err(format!("Calendar source not found: {id}").into()),
                Some(s) if s.kind != CalendarSourceKind::Calendar => {
                    return Err("Only calendar sources can be retried, not accounts".into());
                }
                Some(_) => return Err(needs_desktop("Retrying a calendar sync")),
            }
        }
        Some("writer-compat") => {
            known(require_provider(parsed)?)?;
            return Err(needs_desktop("The writer compatibility check"));
        }
        Some("sources") => {
            let flag = |key| parsed.flags.get(key);
            let selected_only = parsed.flags.has("selected");
            let listed: Vec<Value> = sources(calendar)?
                .into_iter()
                .filter(|s| flag("provider").is_none_or(|p| s.provider == p))
                .filter(|s| flag("kind").is_none_or(|k| kind_name(s.kind) == k))
                .filter(|s| !selected_only || s.is_selected)
                .map(source_json)
                .collect();
            json!({ "sources": listed })
        }
        Some("select-source") => {
            let id = require_first(positionals, "calendar source id")?;
            let selected = boolean_flag(parsed, "selected")?.unwrap_or(true);
            let service = &calendar.service;
            match service.set_source_selected(calendar.open, id.to_owned(), selected) {
                Ok(source) => json!({ "success": true, "source": source_json(source) }),
                Err(CalendarError::NotFound(_)) => json!({ "success": false, "source": null }),
                Err(error) => return Err(calendar_error(error)),
            }
        }
        Some("provider-status") => {
            let provider = parsed
                .flags
                .get("provider")
                .or(positionals.first().map(String::as_str));
            let Some(provider) = provider.filter(|p| !p.is_empty()) else {
                return Err("Pass --provider to provider-status".into());
            };
            let account = parsed.flags.get("account").filter(|a| !a.is_empty());
            let (connected, count) = provider_status(calendar, provider, account)?;
            let mut status = json!({ "provider": provider });
            if let Some(account) = account {
                status["accountId"] = json!(account);
            }
            status["connected"] = json!(connected);
            status["sourceCount"] = json!(count);
            status
        }
        Some("google-settings") => google_settings(calendar)?,
        Some("set-default-google-calendar") => {
            // `parseNullableFlag(...) ?? ...`: `--calendar null` falls through to the positional.
            let calendar_id = match parsed.flags.get("calendar") {
                Some(id) if id != "null" => Some(id),
                _ if positionals.first().map(String::as_str) == Some("null") => None,
                _ => Some(require_first(positionals, "calendar id")?),
            };
            let mark = boolean_flag(parsed, "mark-onboarding")?.unwrap_or(true);
            set_default_google(calendar, calendar_id, mark)?
        }
        _ => return Ok(None),
    };
    Ok(Some(value))
}

/// `searchEvents`: titles containing the text, nearest to now first, at most `--limit` (1 to 100).
fn search(parsed: &ParsedCli, calendar: &Calendar<'_>) -> Result<Value, CliError> {
    let query = require_first(&parsed.positionals[1..], "search text")?.trim();
    let limit = parse_number(parsed.flags.get("limit"), 20.0)?;
    if query.is_empty() {
        return Ok(json!({ "events": [] }));
    }
    // `Math.max(1, Math.min(100, limit))`, which `slice` truncates.
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped to 1..=100 first"
    )]
    let limit = limit.clamp(1.0, 100.0).trunc() as u32;
    let input = CalendarSearchInput {
        query: query.to_owned(),
        limit: Some(limit),
        include_external: Some(parsed.flags.has("include-external")),
    };
    let events = calendar
        .service
        .search_events(calendar.open, input)
        .map_err(calendar_error)?;
    Ok(json!({ "events": serde_json::to_value(events).unwrap_or_default() }))
}

/// `--provider`, or the first positional.
fn require_provider(parsed: &ParsedCli) -> Result<&str, CliError> {
    match parsed
        .flags
        .get("provider")
        .or(parsed.positionals.first().map(String::as_str))
    {
        None | Some("" | "true") => Err("Missing --provider".into()),
        Some(provider) => Ok(provider),
    }
}

fn known(provider: &str) -> Result<&str, CliError> {
    if KNOWN_PROVIDERS.contains(&provider) {
        Ok(provider)
    } else {
        Err(format!("Unknown calendar provider: {provider}").into())
    }
}

/// The live sources ordered by title, as `sources.list` ordered them.
fn sources(calendar: &Calendar<'_>) -> Result<Vec<CalendarSourceView>, CliError> {
    let mut sources = calendar
        .service
        .sources(calendar.open, CalendarListSourcesInput::default())
        .map_err(calendar_error)?;
    sources.sort_by(|a, b| a.title.cmp(&b.title));
    Ok(sources)
}

fn kind_name(kind: CalendarSourceKind) -> &'static str {
    match kind {
        CalendarSourceKind::Account => "account",
        CalendarSourceKind::Calendar => "calendar",
    }
}

/// `providerStatus`: connected while an account source is live, and how many sources it has.
fn provider_status(
    calendar: &Calendar<'_>,
    provider: &str,
    account: Option<&str>,
) -> Result<(bool, usize), CliError> {
    let sources: Vec<_> = sources(calendar)?
        .into_iter()
        .filter(|s| s.provider == provider)
        .filter(|s| account.is_none_or(|a| s.account_id.as_deref() == Some(a)))
        .collect();
    let connected = sources
        .iter()
        .any(|s| s.kind == CalendarSourceKind::Account);
    Ok((connected, sources.len()))
}

/// `providerCalendars`: the calendars this vault mirrored. Desktop asks Google live, which needs
/// the account's sign-in.
fn provider_calendars(parsed: &ParsedCli, calendar: &Calendar<'_>) -> Result<Value, CliError> {
    let provider = known(require_provider(parsed)?)?;
    let calendars: Vec<Value> = sources(calendar)?
        .into_iter()
        .filter(|s| s.provider == provider && s.kind == CalendarSourceKind::Calendar)
        .map(|s| {
            json!({
                "id": printed_remote_id(&s),
                "title": s.title,
                "timezone": s.timezone,
                "color": s.color,
                "isPrimary": s.is_primary,
            })
        })
        .collect();
    let current_default_id = if provider == GOOGLE {
        google_settings(calendar)?["defaultTargetCalendarId"].clone()
    } else {
        Value::Null
    };
    Ok(json!({
        "provider": provider,
        "calendars": calendars,
        "primary": null,
        "currentDefaultId": current_default_id,
    }))
}

/// `calendar.google` with its defaults, the keys `CalendarGoogleSettings` names.
fn google_settings(calendar: &Calendar<'_>) -> Result<Value, CliError> {
    let read = calendar
        .settings
        .read_calendar_provider(Some(calendar.open), GOOGLE)
        .map_err(|error| CliError(error.to_string()))?;
    let stored = read.map(|read| read.value).unwrap_or_default();
    Ok(Value::Object(
        GOOGLE_SETTINGS
            .into_iter()
            .map(|(key, default)| {
                let value = stored.get(key).cloned().unwrap_or(default);
                (key.to_owned(), value)
            })
            .collect(),
    ))
}

/// `setDefaultGoogleCalendar`, through the app's own default-calendar write.
fn set_default_google(
    calendar: &Calendar<'_>,
    calendar_id: Option<&str>,
    mark_onboarding: bool,
) -> Result<Value, CliError> {
    let set = provider_calendars::set_default(
        &calendar.settings,
        calendar.open,
        GOOGLE,
        calendar_id,
        mark_onboarding,
    )
    .map_err(|error| CliError(error.to_string()))?;
    Ok(json!({ "success": set.success }))
}

/// An ICS source's `remoteId` is its feed link, and a private feed's link carries a token: print
/// only the link's host, as the app's settings do (`feedHost`, `ics-calendar-subscriptions.tsx`).
fn printed_remote_id(s: &CalendarSourceView) -> String {
    if s.provider == "ics" {
        feed_host(&s.remote_id)
    } else {
        s.remote_id.clone()
    }
}

/// `new URL(link).hostname`, or `""` for a link without `://`: no user info, port, path or query.
fn feed_host(link: &str) -> String {
    let Some((_, rest)) = link.split_once("://") else {
        return String::new();
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    match host.strip_prefix('[') {
        Some(v6) => format!("[{}]", v6.split(']').next().unwrap_or_default()),
        None => host.split(':').next().unwrap_or_default().to_owned(),
    }
}

/// `toSource` (`packages/app-core/src/calendar.ts:62-80`).
pub(crate) fn source_json(s: CalendarSourceView) -> Value {
    let remote_id = printed_remote_id(&s);
    json!({
        "id": s.id,
        "provider": s.provider,
        "kind": kind_name(s.kind),
        "accountId": s.account_id,
        "remoteId": remote_id,
        "title": s.title,
        "timezone": s.timezone,
        "color": s.color,
        "isPrimary": s.is_primary,
        "isSelected": s.is_selected,
        "isMemryManaged": s.is_memry_managed,
        "syncStatus": serde_json::to_value(s.sync_status).unwrap_or_default(),
        "lastSyncedAt": s.last_synced_at,
        "lastError": s.last_error,
        "archivedAt": s.archived_at,
    })
}
