//! `vault_read_note`: `notes.read` of Electron's `tools/handles-adapter.ts` and the refusal of
//! `tools/read-tools.ts`. A markdown note answers its body and fields, plus the text read from
//! its attachments; a filed PDF or image answers the text read from it, a page range at a time.

use memry_core::domain::file_text::{FileTextJobStatus, FileTextOwner, OWN_FILE, TextSource};
use serde_json::{Map, Value, json};

use super::read_notes::folder_of;
use super::{arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::notes::read;
use crate::session::OpenVault;

pub const TOOL: &str = "vault_read_note";

/// `EXTRACTED_TEXT_REPLY_CHARS`: the ceiling of an oversized desktop API reply (AF-013).
const EXTRACTED_TEXT_REPLY_CHARS: usize = 100_000;

/// `TEXT_BEARING_FILE_TYPES`: the filed types the index reads text out of.
const TEXT_BEARING: [&str; 2] = ["pdf", "image"];

/// The note, or `NOT_FOUND`; a filed file without extracted text is refused (#919).
pub fn call(args: &Value, open: &OpenVault) -> Result<Value, ToolError> {
    let id = arg(args, "id").unwrap_or_default();
    let from_page = page_arg(args, "from_page")
        .and_then(|page| u32::try_from(page).ok())
        .unwrap_or(1);
    let Some(note) = read_note(open, id, from_page)? else {
        let mut details = Map::new();
        details.insert("id".to_owned(), json!(id));
        return Err(
            ToolError::new(ToolErrorCode::NotFound, format!("Note {id} not found"))
                .with_details(details),
        );
    };
    let file_type = note["file_type"].as_str().unwrap_or("markdown").to_owned();
    if file_type != "markdown" && note.get("extracted_text").is_none() {
        let mut details = Map::new();
        details.insert("id".to_owned(), json!(id));
        details.insert("file_type".to_owned(), json!(file_type));
        return Err(ToolError::new(
            ToolErrorCode::Validation,
            format!(
                "Note {id} is a filed {file_type} file, not a markdown note. \
                 vault_read_note returns markdown notes and the text of filed PDFs and images."
            ),
        )
        .with_details(details));
    }
    Ok(note)
}

/// A page number: zod's `.int()` takes a whole number sent as a float, `2.0` as 2
/// (schemas.ts:119,141), which `as_u64` alone drops.
pub(super) fn page_arg(args: &Value, key: &str) -> Option<u64> {
    let number = args.get(key)?.as_number()?;
    number.as_u64().or_else(|| {
        number
            .as_f64()
            .filter(|page| page.fract() == 0.0 && *page >= 0.0)
            .map(|page| page as u64)
    })
}

fn read_note(open: &OpenVault, id: &str, from_page: u32) -> Result<Option<Value>, ToolError> {
    let Some(cached) = open.vault.note_files().listed_by_id(id).map_err(internal)? else {
        return Ok(None);
    };
    let file_type = Some(cached.file_type.as_str())
        .filter(|stored| !stored.is_empty())
        .unwrap_or("markdown");
    if file_type != "markdown" {
        // A filed binary: its bytes would only be mangled as markdown. A PDF or image carries
        // the text read from it; audio and video carry identity and file type alone.
        let mut reply = Map::new();
        reply.insert("id".to_owned(), json!(cached.id));
        reply.insert("title".to_owned(), json!(cached.title));
        reply.insert("content_markdown".to_owned(), json!(""));
        reply.insert("tags".to_owned(), json!([]));
        reply.insert("folder_path".to_owned(), json!(folder_of(&cached.path)));
        reply.insert("frontmatter".to_owned(), json!({}));
        reply.insert("file_type".to_owned(), json!(file_type));
        insert_icon(&mut reply, cached.emoji);
        if TEXT_BEARING.contains(&file_type) {
            reply.insert(
                "extracted_text".to_owned(),
                extracted_text(open, id, from_page)?,
            );
        }
        return Ok(Some(Value::Object(reply)));
    }
    let Some(note) = read::get(open, id, None).map_err(internal)? else {
        return Ok(None);
    };
    let icon = note.emoji.clone().or_else(|| {
        note.frontmatter
            .get("emoji")
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    let mut reply = Map::new();
    reply.insert("id".to_owned(), json!(note.id));
    reply.insert("title".to_owned(), json!(note.title));
    reply.insert("content_markdown".to_owned(), json!(note.content));
    reply.insert("tags".to_owned(), json!(note.tags));
    reply.insert("folder_path".to_owned(), json!(folder_of(&note.path)));
    reply.insert(
        "frontmatter".to_owned(),
        Value::Object(file_spelled(note.frontmatter)),
    );
    reply.insert("file_type".to_owned(), json!("markdown"));
    insert_icon(&mut reply, icon);
    let (files, truncated) = open
        .search
        .attachment_text(id, EXTRACTED_TEXT_REPLY_CHARS)
        .map_err(internal)?;
    if !files.is_empty() {
        let files: Vec<Value> = files
            .into_iter()
            .map(|file| json!({ "file": file.file, "text": file.text }))
            .collect();
        reply.insert("attachment_text".to_owned(), Value::Array(files));
        if truncated {
            reply.insert("attachment_text_truncated".to_owned(), json!(true));
        }
    }
    Ok(Some(Value::Object(reply)))
}

fn insert_icon(reply: &mut Map<String, Value>, icon: Option<String>) {
    if let Some(icon) = icon.filter(|icon| !icon.is_empty()) {
        reply.insert("icon".to_owned(), json!(icon));
    }
}

/// `extractedTextReply`: the job's state and the pages from `from_page` on.
fn extracted_text(open: &OpenVault, id: &str, from_page: u32) -> Result<Value, ToolError> {
    let own = TextSource::new(FileTextOwner::note(id), OWN_FILE);
    let job = open
        .search
        .file_text_job(own.owner.clone(), own.source.clone())
        .map_err(internal)?;
    let pages_read = open.search.extracted_part_count(own).map_err(internal)?;
    let (pages, next_page) = open
        .search
        .extracted_pages(id, from_page, EXTRACTED_TEXT_REPLY_CHARS)
        .map_err(internal)?;
    let status = match job.as_ref().map(|job| job.status) {
        Some(FileTextJobStatus::Done) => "done",
        Some(FileTextJobStatus::Failed) => "failed",
        _ => "extracting",
    };
    let mut reply = Map::new();
    reply.insert("status".to_owned(), json!(status));
    reply.insert(
        "page_count".to_owned(),
        json!(job.as_ref().and_then(|job| job.page_count)),
    );
    reply.insert("pages_read".to_owned(), json!(pages_read));
    let pages: Vec<Value> = pages
        .into_iter()
        .map(|page| json!({ "page": page.page, "text": page.text }))
        .collect();
    reply.insert("pages".to_owned(), Value::Array(pages));
    reply.insert("next_page".to_owned(), json!(next_page));
    if let Some(error) = job
        .and_then(|job| job.error)
        .filter(|error| !error.is_empty())
    {
        reply.insert("error".to_owned(), json!(error));
    }
    Ok(Value::Object(reply))
}

/// `fileSpelledProperties`: a top-level YAML date as the file spells it. The frontmatter holds
/// a date as js-yaml's `Date` serializes (`2026-10-07T00:00:00.000Z`), or as the index's JSON
/// text of one, quotes included; a date at UTC midnight reads `2026-10-07`.
pub(super) fn file_spelled(frontmatter: Map<String, Value>) -> Map<String, Value> {
    frontmatter
        .into_iter()
        .map(|(name, value)| {
            let spelled = value.as_str().and_then(spelled_date).map(Value::String);
            (name, spelled.unwrap_or(value))
        })
        .collect()
}

fn spelled_date(text: &str) -> Option<String> {
    let iso = text
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .unwrap_or(text);
    let bytes = iso.as_bytes();
    let shape = bytes.len() == 24
        && bytes.iter().enumerate().all(|(at, byte)| match at {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 => *byte == b':',
            19 => *byte == b'.',
            23 => *byte == b'Z',
            _ => byte.is_ascii_digit(),
        });
    if !shape {
        return None;
    }
    Some(iso.strip_suffix("T00:00:00.000Z").unwrap_or(iso).to_owned())
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::file_spelled;

    #[test]
    fn dates_read_as_the_file_spells_them() {
        let frontmatter: Map<String, Value> = json!({
            "due": "2026-10-07T00:00:00.000Z",
            "at": "2026-10-07T09:30:00.000Z",
            "indexed": "\"2026-10-08T00:00:00.000Z\"",
            "plain": "2026-10-07",
            "text": "hello",
            "n": 3
        })
        .as_object()
        .unwrap()
        .clone();
        assert_eq!(
            Value::Object(file_spelled(frontmatter)),
            json!({
                "due": "2026-10-07",
                "at": "2026-10-07T09:30:00.000Z",
                "indexed": "2026-10-08",
                "plain": "2026-10-07",
                "text": "hello",
                "n": 3
            })
        );
    }
}
