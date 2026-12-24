//! The note a filed text capture becomes (`generateNoteTitle`, `generateNoteContent` and
//! `extractItemProperties` of `inbox/filing.ts`): its title, its markdown body and the
//! properties its frontmatter carries. Dates are the device's local time, as desktop's.

use std::path::Path;
use std::sync::LazyLock;

use chrono::{DateTime, Local};
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::domain::inbox::urls;
use memry_core::markdown::frontmatter::{is_js_whitespace, js_trim};
use memry_core::markdown::shared::youtube::extract_youtube_video_id;
use regex::{Captures, Regex};
use serde_json::{Map, Value};

use super::file_url;

/// `formatDateTime`: `YYYY-MM-DD HH:mm`.
fn date_time(now: &DateTime<Local>) -> String {
    now.format("%Y-%m-%d %H:%M").to_string()
}

/// `formatDateDisplay`: `toLocaleDateString('en-US', { month: 'short', day, year })`.
fn date_display(now: &DateTime<Local>) -> String {
    now.format("%b %-d, %Y").to_string()
}

/// JavaScript's `a || b` over optional strings: an empty string is falsy.
fn truthy(text: Option<&str>) -> Option<&str> {
    text.filter(|text| !text.is_empty())
}

fn metadata(item: &InboxItemRecord) -> Option<Map<String, Value>> {
    match serde_json::from_str(item.metadata_json.as_deref()?) {
        Ok(Value::Object(map)) => Some(map),
        _ => None,
    }
}

/// `extractItemProperties`: `metadata.properties` when it is an object.
pub(super) fn properties(item: &InboxItemRecord) -> Map<String, Value> {
    match metadata(item).and_then(|mut map| map.remove("properties")) {
        Some(Value::Object(properties)) => properties,
        _ => Map::new(),
    }
}

/// `generateNoteTitle`: the capture's title, else a link's host, else the body's first line.
pub(super) fn title(item: &InboxItemRecord, now: &DateTime<Local>) -> String {
    let trimmed = js_trim(&item.title);
    let bare_link =
        item.item_type == "link" && item.source_url.as_deref() == Some(item.title.as_str());
    if !trimmed.is_empty() && !bare_link {
        return trimmed.to_owned();
    }
    let fallback = || format!("Inbox Note - {}", date_time(now));
    if item.item_type == "link" {
        return url::Url::parse(item.source_url.as_deref().unwrap_or_default())
            .ok()
            .and_then(|url| url.host_str().map(str::to_owned))
            .map_or_else(fallback, |host| format!("Link from {host}"));
    }
    if let Some(content) = &item.content {
        let first = js_trim(content.split('\n').next().unwrap_or_default());
        if !first.is_empty() && first.encode_utf16().count() <= 100 {
            return first
                .trim_start_matches('#')
                .trim_start_matches(is_js_whitespace)
                .to_owned();
        }
    }
    fallback()
}

static INLINE_ATTACHMENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!\[([^\]]*)\]\((attachments/[^)\s]+)\)").expect("a valid pattern")
});

/// `resolveInlineAttachmentPaths`: an image embedded by its vault path gets its file URL.
fn resolve_inline_attachments(vault: &Path, markdown: &str) -> String {
    INLINE_ATTACHMENT
        .replace_all(markdown, |captures: &Captures<'_>| {
            match file_url(vault, &captures[2]) {
                Some(url) => format!("![{}]({url})", &captures[1]),
                None => captures[0].to_owned(),
            }
        })
        .into_owned()
}

fn text_field<'a>(metadata: Option<&'a Map<String, Value>>, key: &str) -> Option<&'a str> {
    truthy(metadata?.get(key)?.as_str())
}

/// `generateNoteContent`.
pub(super) fn content(vault: &Path, item: &InboxItemRecord, now: &DateTime<Local>) -> String {
    let filed = date_display(now);
    let metadata = metadata(item);
    let metadata = metadata.as_ref();
    match item.item_type.as_str() {
        "link" => {
            let url = item.source_url.as_deref().unwrap_or_default();
            let description =
                resolve_inline_attachments(vault, item.content.as_deref().unwrap_or_default());
            let domain = if url.is_empty() {
                String::new()
            } else {
                urls::domain(url).unwrap_or_else(|| url.to_owned())
            };
            let extraction = metadata
                .and_then(|m| m.get("extractionStatus"))
                .and_then(Value::as_str);
            let has_article = matches!(extraction, Some("full" | "partial"));
            let mut content = String::new();
            if extract_youtube_video_id(url).is_some() {
                content.push_str(&format!("![embed]({url})\n\n"));
            } else {
                let title = item.title.as_str();
                let mention = if !title.is_empty() && title != url {
                    format!("{domain} \u{00B7} {title}")
                } else {
                    domain
                };
                content.push_str(&format!("[{mention}]({url} \"mention\")\n\n"));
            }
            if has_article && !description.is_empty() {
                content.push_str(&format!("{description}\n\n"));
            } else {
                if !description.is_empty() {
                    content.push_str(&format!("> {description}\n\n"));
                }
                let lines: Vec<String> = [
                    ("author", "Author"),
                    ("siteName", "Site"),
                    ("publishedDate", "Published"),
                ]
                .into_iter()
                .filter_map(|(key, label)| {
                    text_field(metadata, key).map(|value| format!("**{label}:** {value}"))
                })
                .collect();
                if !lines.is_empty() {
                    content.push_str(&lines.join("  \n"));
                    content.push('\n');
                }
            }
            content.push_str(&format!("\n---\n*Filed from Inbox on {filed}*"));
            content
        }
        "social" => {
            let url = item.source_url.as_deref().unwrap_or_default();
            let post = text_field(metadata, "postContent")
                .or(truthy(item.content.as_deref()))
                .unwrap_or_default();
            let mut content = format!("[Open Original]({url})\n\n");
            if let Some(handle) = text_field(metadata, "authorHandle") {
                content.push_str(&format!("**{handle}**"));
                if let Some(name) = text_field(metadata, "authorName") {
                    content.push_str(&format!(" ({name})"));
                }
                content.push_str("\n\n");
            }
            if !post.is_empty() {
                content.push_str(&format!("> {}\n\n", post.replace('\n', "\n> ")));
            }
            content.push_str(&format!("---\n*Filed from Inbox on {filed}*"));
            content
        }
        _ => {
            let mut content = item.content.clone().unwrap_or_default();
            if item.item_type == "clip"
                && let Some(url) = truthy(item.source_url.as_deref())
            {
                let label = truthy(item.source_title.as_deref()).unwrap_or(url);
                content.push_str(&format!("\n\n**Source:** [{label}]({url})"));
            }
            if let Some(url) = item
                .thumbnail_path
                .as_deref()
                .and_then(|path| file_url(vault, path))
            {
                content.push_str(&format!("\n\n![Thumbnail]({url})"));
            }
            content.push_str(&format!("\n\n---\n*Filed from Inbox on {filed}*"));
            content
        }
    }
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    fn note(title: &str, content: &str) -> InboxItemRecord {
        InboxItemRecord {
            id: "a1".to_owned(),
            item_type: "note".to_owned(),
            title: title.to_owned(),
            content: Some(content.to_owned()),
            metadata_json: None,
            filed_at_ms: None,
            filed_to: None,
            filed_action: None,
            snoozed_until_ms: None,
            snooze_reason: None,
            archived_at_ms: None,
            viewed_at_ms: None,
            source_url: None,
            source_title: None,
            capture_source: None,
            processing_status: None,
            transcription: None,
            transcription_status: None,
            processing_error: None,
            attachment_path: None,
            thumbnail_path: None,
            attachment_id: None,
            created_at_ms: 0,
            modified_at_ms: None,
            tags: Vec::new(),
            is_note_only: false,
            is_binary: false,
        }
    }

    #[test]
    fn a_title_trims_the_way_javascript_trims() {
        let now = Local.with_ymd_and_hms(2026, 5, 4, 9, 30, 0).unwrap();
        let fallback = "Inbox Note - 2026-05-04 09:30";
        assert_eq!(title(&note("\u{feff}", ""), &now), fallback);
        assert_eq!(title(&note("\u{feff} Plan\u{feff}", ""), &now), "Plan");
        assert_eq!(title(&note("", "\u{feff}# Heading"), &now), "Heading");
        assert_eq!(title(&note("", "##\u{feff}Heading"), &now), "Heading");
        assert_eq!(title(&note("", "\u{feff}\u{3000}"), &now), fallback);
        let padded = format!("{}{}", "\u{feff}".repeat(10), "a".repeat(95));
        assert_eq!(title(&note("", &padded), &now), "a".repeat(95));
    }
}
