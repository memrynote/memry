//! Source refs (`agent/source-refs.ts`, `extractAgentSourceRefs`): the memrynote items a tool
//! result names, kept on the assistant message as `sources` so the chat can show and link them.
//! The stored shape is `AgentSourceRefSchema` (`ipc-agent.ts:325-336`), a synced format that
//! Electron reads: `kind`, `id`, `title`, `href`, then `icon`, `itemType` and `visualType` when
//! present.
//!
//! A tool result is untrusted: it comes from a CLI's stream or an MCP reply. It reaches here as
//! a parsed [`Value`], and the JSON text parts of an MCP reply are parsed with serde_json, whose
//! recursion limit (128) refuses deeper nesting, so a part nested past it adds no refs. The walk
//! for embedded `source_ref` values is iterative and visits each value once.

use std::borrow::Cow;

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Serialize;
use serde_json::{Map, Value};

use super::title::is_js_space;

#[path = "sources_decorate.rs"]
mod decorate;
pub(crate) use decorate::decorate_tool_result;

type Record = Map<String, Value>;

/// What `encodeURIComponent` leaves as is: letters, digits and `-_.!~*'()`.
const URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

/// `AgentSourceKindSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Note,
    Task,
    Inbox,
    Journal,
    CalendarEvent,
    Project,
    Folder,
}

impl SourceKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Task => "task",
            Self::Inbox => "inbox",
            Self::Journal => "journal",
            Self::CalendarEvent => "calendar_event",
            Self::Project => "project",
            Self::Folder => "folder",
        }
    }

    fn parse(kind: &str) -> Option<Self> {
        Some(match kind {
            "note" => Self::Note,
            "task" => Self::Task,
            "inbox" => Self::Inbox,
            "journal" => Self::Journal,
            "calendar_event" => Self::CalendarEvent,
            "project" => Self::Project,
            "folder" => Self::Folder,
            _ => return None,
        })
    }
}

/// `AgentSourceRef`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub kind: SourceKind,
    pub id: String,
    pub title: String,
    pub href: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visual_type: Option<String>,
}

#[derive(Default)]
struct Meta<'a> {
    icon: Option<&'a str>,
    item_type: Option<&'a str>,
    visual_type: Option<&'a str>,
}

/// `extractAgentSourceRefs` (`source-refs.ts:10-108`): the refs a tool's result names, first
/// one per `href` kept. `tool` may carry the `mcp__<server>__` prefix a CLI gives it.
pub fn extract_source_refs(tool: &str, args: &Value, result: &Value) -> Vec<SourceRef> {
    let tool = tool
        .strip_prefix("mcp__")
        .map_or(tool, |rest| rest.rsplit("__").next().unwrap_or(rest));
    let payloads = payloads(result);
    let mut refs = Vec::new();
    for payload in &payloads {
        embedded_refs(payload, &mut refs);
    }
    let arrays = |refs: &mut Vec<SourceRef>, make: fn(&Record) -> Option<SourceRef>| {
        let items = payloads.iter().filter_map(|p| p.as_array()).flatten();
        refs.extend(items.filter_map(Value::as_object).filter_map(make));
    };
    let records = |refs: &mut Vec<SourceRef>, make: fn(&Record) -> Option<SourceRef>| {
        refs.extend(
            payloads
                .iter()
                .filter_map(|p| p.as_object())
                .filter_map(make),
        );
    };
    let with_args = |refs: &mut Vec<SourceRef>, kind: SourceKind| {
        refs.extend(
            payloads
                .iter()
                .filter_map(|p| from_result_and_args(p, args, kind)),
        );
    };
    match tool {
        "vault_search_notes" => arrays(&mut refs, note_ref),
        "vault_read_note" | "vault_view_file" | "vault_get_current_note" => {
            records(&mut refs, note_ref);
        }
        "vault_list_folder" => arrays(&mut refs, folder_entry_ref),
        "vault_create_note"
        | "vault_rename_note"
        | "vault_update_note"
        | "vault_add_html_artifact"
        | "vault_add_note_tag"
        | "vault_remove_note_tag"
        | "vault_move_to_folder" => with_args(&mut refs, SourceKind::Note),
        "vault_create_folder" | "vault_rename_folder" => with_args(&mut refs, SourceKind::Folder),
        "vault_list_tasks" => arrays(&mut refs, task_ref),
        "vault_get_task" => records(&mut refs, task_ref),
        "vault_create_task"
        | "vault_update_task"
        | "vault_complete_task"
        | "vault_uncomplete_task"
        | "vault_archive_task"
        | "vault_unarchive_task"
        | "vault_move_task"
        | "vault_duplicate_task"
        | "vault_convert_task_to_subtask"
        | "vault_convert_subtask_to_task"
        | "vault_add_task_tag"
        | "vault_remove_task_tag" => with_args(&mut refs, SourceKind::Task),
        "vault_list_projects" => arrays(&mut refs, project_ref),
        "vault_get_project" => records(&mut refs, project_ref),
        "vault_create_project" | "vault_update_project" | "vault_archive_project" => {
            with_args(&mut refs, SourceKind::Project);
        }
        "vault_get_journal_entry" => records(&mut refs, journal_ref),
        "vault_list_journal_entries" => arrays(&mut refs, journal_ref),
        "vault_create_journal_entry" | "vault_update_journal_entry" => {
            with_args(&mut refs, SourceKind::Journal);
        }
        "vault_list_inbox_items" => arrays(&mut refs, inbox_ref),
        "vault_get_inbox_item" => records(&mut refs, inbox_ref),
        "vault_add_to_inbox"
        | "vault_update_inbox_item"
        | "vault_archive_inbox_item"
        | "vault_unarchive_inbox_item"
        | "vault_snooze_inbox_item"
        | "vault_add_inbox_tag"
        | "vault_remove_inbox_tag" => with_args(&mut refs, SourceKind::Inbox),
        "vault_desktop_read" | "vault_desktop_write" => {
            for payload in &payloads {
                desktop_operation_refs(args, payload, &mut refs);
            }
        }
        _ => {}
    }
    let mut seen = std::collections::HashSet::new();
    refs.retain(|source| seen.insert(source.href.clone()));
    refs
}

/// `toolResultPayloads`: the result, its `structuredContent` and that one's `result`, and each
/// text part of `content` that parses as JSON.
fn payloads(result: &Value) -> Vec<Cow<'_, Value>> {
    let mut payloads = vec![Cow::Borrowed(result)];
    let Some(record) = result.as_object() else {
        return payloads;
    };
    if let Some(structured) = record.get("structuredContent") {
        payloads.push(Cow::Borrowed(structured));
        if let Some(inner) = structured.as_object().and_then(|s| s.get("result")) {
            payloads.push(Cow::Borrowed(inner));
        }
    }
    let parts = record.get("content").and_then(Value::as_array);
    for part in parts.into_iter().flatten() {
        let text = part.as_object().and_then(|p| p.get("text"));
        if let Some(text) = text.and_then(Value::as_str)
            && let Ok(parsed) = serde_json::from_str::<Value>(text)
        {
            payloads.push(Cow::Owned(parsed));
        }
    }
    payloads
}

/// `extractExistingRefs`: every valid `source_ref` object inside `value`, in document order.
fn embedded_refs(value: &Value, refs: &mut Vec<SourceRef>) {
    let mut stack = vec![value];
    while let Some(value) = stack.pop() {
        match value {
            Value::Array(items) => stack.extend(items.iter().rev()),
            Value::Object(record) => {
                if let Some(embedded) = record.get("source_ref").and_then(Value::as_object)
                    && let Some(source) = parse_source_ref(embedded)
                {
                    refs.push(source);
                }
                stack.extend(record.values().rev());
            }
            _ => {}
        }
    }
}

/// `parseSourceRef`.
fn parse_source_ref(value: &Record) -> Option<SourceRef> {
    let kind = SourceKind::parse(text(value, "kind")?)?;
    Some(SourceRef {
        kind,
        id: text(value, "id")?.to_owned(),
        title: text(value, "title")?.to_owned(),
        href: text(value, "href")?.to_owned(),
        icon: text(value, "icon").map(str::to_owned),
        item_type: text(value, "itemType").map(str::to_owned),
        visual_type: text(value, "visualType").map(str::to_owned),
    })
}

/// `maybeRefFromResultAndArgs`: a written item, named by the result or by the call's arguments.
fn from_result_and_args(result: &Value, args: &Value, kind: SourceKind) -> Option<SourceRef> {
    let (result, args) = (result.as_object(), args.as_object());
    let id = first(&[
        (result, "id"),
        (args, "id"),
        (args, "task_id"),
        (args, "path"),
    ]);
    let date = first(&[(result, "date"), (args, "date")]);
    let title = first(&[
        (result, "title"),
        (result, "name"),
        (args, "title"),
        (args, "name"),
        (args, "new_path"),
        (args, "path"),
    ])
    .or(date);
    match kind {
        SourceKind::Journal => {
            let date = date?;
            let title = title.map_or_else(|| format!("Journal {date}"), str::to_owned);
            Some(build(kind, date, &title, Meta::default()))
        }
        SourceKind::Folder => {
            let path = first(&[(result, "path"), (args, "new_path"), (args, "path")]).or(id)?;
            Some(build(kind, path, title.unwrap_or(path), Meta::default()))
        }
        _ => {
            let id = id?;
            // `fallbackTitle`: the kind with its first `_` as a space, then the id.
            let fallback = || format!("{} {id}", kind.as_str().replacen('_', " ", 1));
            let title = title.map_or_else(fallback, str::to_owned);
            Some(build(kind, id, &title, Meta::default()))
        }
    }
}

/// `noteRefFromRecord`.
fn note_ref(record: &Record) -> Option<SourceRef> {
    let title = first(&[(Some(record), "title"), (Some(record), "name")])?;
    note_titled(record, title)
}

fn note_titled(record: &Record, title: &str) -> Option<SourceRef> {
    let id = text(record, "id")?;
    // `noteIconFromRecord`.
    let metadata = record.get("metadata").and_then(Value::as_object);
    let frontmatter = record.get("frontmatter").and_then(Value::as_object);
    let icon = first(&[
        (Some(record), "icon"),
        (Some(record), "emoji"),
        (metadata, "emoji"),
        (frontmatter, "emoji"),
        (frontmatter, "icon"),
    ]);
    let meta = Meta {
        icon,
        ..Meta::default()
    };
    Some(build(SourceKind::Note, id, title, meta))
}

/// `taskRefFromRecord`.
fn task_ref(record: &Record) -> Option<SourceRef> {
    let r = Some(record);
    let id = first(&[(r, "id"), (r, "sourceId")])?;
    let title = first(&[(r, "title"), (r, "name")])?;
    let meta = Meta {
        visual_type: text(record, "visualType"),
        ..Meta::default()
    };
    Some(build(SourceKind::Task, id, title, meta))
}

/// `inboxRefFromRecord`.
fn inbox_ref(record: &Record) -> Option<SourceRef> {
    let r = Some(record);
    let id = first(&[(r, "id"), (r, "sourceId")])?;
    let title = first(&[(r, "title"), (r, "name")])?;
    let metadata = record.get("metadata").and_then(Value::as_object);
    let direct = first(&[(r, "itemType"), (r, "item_type"), (metadata, "itemType")]);
    let item_type = direct.or_else(|| text(record, "type").filter(|kind| *kind != "inbox"));
    let visual_type = first(&[
        (r, "visualType"),
        (r, "visual_type"),
        (metadata, "visualType"),
        (metadata, "visual_type"),
    ])
    .or_else(|| inbox_visual_type(record, metadata, item_type));
    let meta = Meta {
        item_type,
        visual_type,
        ..Meta::default()
    };
    Some(build(SourceKind::Inbox, id, title, meta))
}

/// `inboxVisualTypeFromRecord`.
fn inbox_visual_type(
    record: &Record,
    metadata: Option<&Record>,
    item_type: Option<&str>,
) -> Option<&'static str> {
    if item_type == Some("clip") {
        return Some("quote");
    }
    let social = item_type == Some("social");
    if social && first(&[(metadata, "platform")]) == Some("twitter") {
        return Some("twitter");
    }
    let r = Some(record);
    let source_url = first(&[
        (r, "sourceUrl"),
        (r, "source_url"),
        (r, "source"),
        (metadata, "postUrl"),
    ]);
    if (social || item_type == Some("link")) && source_url.is_some_and(is_twitter_url) {
        return Some("twitter");
    }
    social.then_some("social")
}

fn is_twitter_url(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    let host = url.host_str().unwrap_or_default().to_lowercase();
    host == "x.com"
        || host.ends_with(".x.com")
        || host == "twitter.com"
        || host.ends_with(".twitter.com")
}

/// `projectRefFromRecord`.
fn project_ref(record: &Record) -> Option<SourceRef> {
    let r = Some(record);
    let id = text(record, "id")?;
    let title = first(&[(r, "name"), (r, "title")])?;
    let meta = Meta {
        icon: text(record, "icon"),
        ..Meta::default()
    };
    Some(build(SourceKind::Project, id, title, meta))
}

/// `folderEntryRefFromRecord`: a `vault_list_folder` entry; a note or file entry is titled by
/// its `name`.
fn folder_entry_ref(record: &Record) -> Option<SourceRef> {
    let r = Some(record);
    match text(record, "kind")? {
        "note" | "file" => note_titled(record, text(record, "name")?),
        "folder" => {
            let path = first(&[(r, "path"), (r, "id")])?;
            let title = first(&[(r, "name"), (r, "path")])?;
            Some(build(SourceKind::Folder, path, title, Meta::default()))
        }
        _ => None,
    }
}

/// `journalRefFromRecord`.
fn journal_ref(record: &Record) -> Option<SourceRef> {
    let r = Some(record);
    let date = first(&[(r, "date"), (r, "id")])?;
    let title = text(record, "title").map_or_else(|| format!("Journal {date}"), str::to_owned);
    Some(build(SourceKind::Journal, date, &title, Meta::default()))
}

/// `desktopOperationRefs`: calendar items a `calendar.*` desktop operation read or wrote.
fn desktop_operation_refs(args: &Value, result: &Value, refs: &mut Vec<SourceRef>) {
    let args = args.as_object();
    let Some(operation) = first(&[(args, "operation")]) else {
        return;
    };
    if !operation.starts_with("calendar.") {
        return;
    }
    let first_arg = args
        .and_then(|a| a.get("args"))
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_object);
    let record = result.as_object();
    let list = |key: &str| record.and_then(|r| r.get(key)).and_then(Value::as_array);
    match operation {
        "calendar.getRange" => {
            let items = list("items")
                .into_iter()
                .flatten()
                .filter_map(Value::as_object);
            refs.extend(items.filter_map(|item| {
                match item.get("sourceType").and_then(Value::as_str)? {
                    "event" => calendar_projection_ref(item),
                    "task" => task_ref(item),
                    "inbox_snooze" => inbox_ref(item),
                    _ => None,
                }
            }));
        }
        "calendar.listEvents" => {
            let events = list("events")
                .into_iter()
                .flatten()
                .filter_map(Value::as_object);
            refs.extend(events.filter_map(calendar_event_ref));
        }
        "calendar.getEvent" => refs.extend(record.and_then(calendar_event_ref)),
        "calendar.createEvent" | "calendar.updateEvent" => {
            let Some(record) = record else {
                return;
            };
            if let Some(event) = record.get("event").and_then(Value::as_object) {
                refs.extend(calendar_event_ref(event));
                return;
            }
            let r = Some(record);
            let id = first(&[(r, "eventId"), (first_arg, "id")]);
            let title = first(&[(r, "title"), (first_arg, "title")]);
            let start = first(&[(r, "startAt"), (first_arg, "startAt")]);
            if let (Some(id), Some(title), Some(start)) = (id, title, start) {
                refs.push(calendar_ref(id, title, start, text(record, "visualType")));
            }
        }
        _ => {}
    }
}

/// `calendarEventRefFromRecord`.
fn calendar_event_ref(record: &Record) -> Option<SourceRef> {
    let r = Some(record);
    let id = first(&[(r, "id"), (r, "eventId")])?;
    let title = text(record, "title")?;
    let start = text(record, "startAt")?;
    Some(calendar_ref(id, title, start, text(record, "visualType")))
}

/// `calendarProjectionRefFromRecord`.
fn calendar_projection_ref(record: &Record) -> Option<SourceRef> {
    let r = Some(record);
    let id = first(&[(r, "sourceId"), (r, "id")])?;
    let title = text(record, "title")?;
    let start = text(record, "startAt")?;
    Some(calendar_ref(id, title, start, text(record, "visualType")))
}

/// `buildCalendarEventRef`: the href names the event's day, the `YYYY-MM-DD` its start begins
/// with (`dateFromIso`), or the whole start when it does not.
fn calendar_ref(id: &str, title: &str, start: &str, visual_type: Option<&str>) -> SourceRef {
    let day = start.as_bytes();
    let is_day = day.len() >= 10
        && day[..10].iter().enumerate().all(|(at, byte)| {
            if at == 4 || at == 7 {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        });
    let date = if is_day { &start[..10] } else { start };
    SourceRef {
        kind: SourceKind::CalendarEvent,
        id: id.to_owned(),
        title: title.to_owned(),
        href: format!(
            "memry://calendar/event/{}?date={}",
            encode(id),
            encode(date)
        ),
        icon: None,
        item_type: None,
        visual_type: visual_type.map(str::to_owned),
    }
}

/// `buildRef`.
fn build(kind: SourceKind, id: &str, title: &str, meta: Meta<'_>) -> SourceRef {
    let path = match kind {
        SourceKind::CalendarEvent => "calendar/event",
        other => other.as_str(),
    };
    SourceRef {
        kind,
        id: id.to_owned(),
        title: title.to_owned(),
        href: format!("memry://{path}/{}", encode(id)),
        icon: meta.icon.map(str::to_owned),
        item_type: meta.item_type.map(str::to_owned),
        visual_type: meta.visual_type.map(str::to_owned),
    }
}

/// `encodeURIComponent`.
fn encode(value: &str) -> String {
    utf8_percent_encode(value, URI_COMPONENT).to_string()
}

/// `firstString`: the first of `fields` that is a string with more than white space.
fn first<'a>(fields: &[(Option<&'a Record>, &str)]) -> Option<&'a str> {
    fields
        .iter()
        .find_map(|(record, key)| record.and_then(|record| text(record, key)))
}

fn text<'a>(record: &'a Record, key: &str) -> Option<&'a str> {
    let value = record.get(key)?.as_str()?;
    (!value.trim_matches(is_js_space).is_empty()).then_some(value)
}

#[cfg(test)]
#[path = "sources_tests.rs"]
mod tests;
