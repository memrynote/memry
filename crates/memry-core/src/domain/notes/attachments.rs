//! Split from `notes.rs` along its existing seams; see `mod.rs`.

#[allow(unused_imports)]
use super::*;

use std::collections::HashSet;

use crate::domain::attachment_refs;
use crate::domain::{attachments, reads};
use crate::sync::day_picture_refs;

/// Adds an attachment id to a note's `attachmentReferences` (§14.7).
///
/// **A union, never a replace.** A note can embed several attachments and each
/// upload lands separately, so replacing the list drops every id but the last
/// — which is the bug desktop's own `recordUploadedAttachment` carries a
/// comment about. It is also what §13.4 asks for on a field whose absence
/// means "this sender does not know": a merge cannot lose what another device
/// knew and this one did not.
///
/// Returns without writing when the id is already there, so a retried upload
/// does not enqueue a second push of an unchanged note.
pub fn add_attachment_reference(
    conn: &Connection,
    note_id: &str,
    attachment_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    add_attachment_references(
        conn,
        note_id,
        &[attachment_id.to_owned()],
        device_id,
        now_ms,
    )
}

/// [`add_attachment_reference`] for several ids in one edit: one clock tick
/// and one queued push, or none when the list holds every id already.
pub(crate) fn add_attachment_references(
    conn: &Connection,
    note_id: &str,
    attachment_ids: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    let mut merged: Vec<String> = read_attachment_references(conn, note_id)?;
    let held = merged.len();
    for id in attachment_ids {
        if !merged.contains(id) {
            merged.push(id.clone());
        }
    }
    if merged.len() == held {
        return Ok(None);
    }
    edit_references(conn, note_id, merged, None, device_id, now_ms).map(Some)
}

/// A file note's upload of its own file (`recordOnNote`,
/// `note-attachment-metadata.ts:122-133`): the note names `attachment_id` as
/// its file and holds it among its references, in one edit with one queued
/// push, so a peer's download of the file lands its bytes and a later change
/// of the file is told apart from them. Returns without writing when the note
/// does both already, as a retried record does.
pub fn record_own_file(
    conn: &Connection,
    note_id: &str,
    attachment_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    let mut references = read_attachment_references(conn, note_id)?;
    let named = own_file(conn, note_id)?;
    let referenced = references.iter().any(|id| id == attachment_id);
    if referenced && named.as_deref() == Some(attachment_id) {
        return Ok(None);
    }
    if !referenced {
        references.push(attachment_id.to_owned());
    }
    edit_references(
        conn,
        note_id,
        references,
        Some(attachment_id),
        device_id,
        now_ms,
    )
    .map(Some)
}

/// The attachment the live note `note_id` names as its own file ([`record_own_file`]); `None`
/// when it names none or no live note has that id.
pub fn own_file(conn: &Connection, note_id: &str) -> Result<Option<String>, StorageError> {
    Ok(conn
        .query_row(
            "SELECT attachment_id FROM notes WHERE id = ?1 AND deleted_at IS NULL",
            params![note_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?
        .flatten())
}

/// Removes an attachment id from a note's `attachmentReferences`.
///
/// The one place a **positive** removal is correct: the user deleted the
/// picture, so this device has evidence of absence rather than silence. That
/// is what makes it different from an absent key, which must never prune.
pub fn remove_attachment_reference(
    conn: &Connection,
    note_id: &str,
    attachment_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    let existing = read_attachment_references(conn, note_id)?;
    if !existing.iter().any(|id| id == attachment_id) {
        return Ok(None);
    }
    let remaining = existing
        .into_iter()
        .filter(|id| id != attachment_id)
        .collect();
    edit_references(conn, note_id, remaining, None, device_id, now_ms).map(Some)
}

/// [`edit`] of `attachmentReferences`, and of `attachmentId` when `own` names
/// the note's file, with the attachment rows following the list in the same
/// transaction (#5675). The merge runs before the list is stored, because the
/// stored list bounds the rows to drop the note from.
fn edit_references(
    conn: &Connection,
    note_id: &str,
    references: Vec<String>,
    own: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    outbox::commit(
        conn,
        &outbox::Change::upsert(ITEM_TYPE, note_id),
        now_ms,
        |tx| {
            // A day with no `note` record, or a deleted one: its owner creates
            // it (#5800).
            if day_picture_refs::creates_day_note(tx, note_id)? {
                return day_picture_refs::create_day_note(
                    tx,
                    note_id,
                    &references,
                    device_id,
                    now_ms,
                );
            }
            let before = read_attachment_references(tx, note_id)?;
            attachment_refs::merge_note_references(tx, note_id, Some(&references))?;
            let mut changes = stamp(tx, ITEM_TYPE, note_id, device_id, now_ms)?;
            changes.extend(day_picture_refs::removals_after_edit(
                tx,
                note_id,
                &before,
                &references,
            )?);
            if let Some(own) = own {
                changes.push(("attachmentId", Change::set(own)));
            }
            changes.push((
                "attachmentReferences",
                Change::Set(Value::Array(
                    references.into_iter().map(Value::String).collect(),
                )),
            ));
            sync_items::apply_local_edit_in(tx, ITEM_TYPE, note_id, &changes, now_ms)
        },
    )
}

/// Parses a `notes.attachment_references` JSON column, returning empty on `None` or
/// malformed JSON.
pub(crate) fn parse_attachment_references(raw: Option<&str>) -> Vec<String> {
    let Some(json) = raw else {
        return Vec::new();
    };
    if json.is_empty() || json == "[]" {
        return Vec::new();
    }
    serde_json::from_str::<Vec<String>>(json).unwrap_or_default()
}

/// The note's current reference list, or empty when the column is null.
///
/// Empty here means "this row carries none", which is the local fact. It is
/// **not** the protocol's "the sender does not know" — that distinction lives
/// on the wire, and §14.7 keeps it there.
pub fn read_attachment_references(
    conn: &Connection,
    note_id: &str,
) -> Result<Vec<String>, StorageError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT attachment_references FROM notes WHERE id = ?1 AND deleted_at IS NULL",
            params![note_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?
        .flatten();
    Ok(parse_attachment_references(raw.as_deref()))
}

/// The two name sets desktop's `reconcileRenamedAttachments` keeps apart, for
/// the rename binding (#6671). Both hold percent-decoded file names.
#[derive(Debug, Default)]
pub struct BodyAttachmentNames {
    /// in_use = every url this device resolves for the note, by
    /// `attachments::url_file_name`. It decides which rows are gone. The urls
    /// iOS hands `attachmentForBlock`: a block's `url` prop
    /// (`NoteReadViewModel.attachmentUrls`), a table cell's `inlineImage` src
    /// (same), and a cover ref bound against this note (`NoteCoverSource`),
    /// this note's own or another note's naming `attachments/<noteId>/`; plus
    /// link targets and every `in_folder` name, which desktop's scan reads.
    pub in_use: HashSet<String>,
    /// in_folder = desktop's `extractAttachmentFilenames` only
    /// ([`extract_attachment_filenames`]) over every string the body holds
    /// and this note's own cover ref. Only these can arrive: a url into
    /// another folder, or another note's cover, names no file of this
    /// note's folder.
    pub in_folder: HashSet<String>,
}

/// This note's [`BodyAttachmentNames`], or `None` when this device holds no
/// body for it.
pub fn read_body_attachment_names(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<BodyAttachmentNames>, StorageError> {
    let Some(blocks) = reads::note_blocks(conn, note_id).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?
    else {
        return Ok(None);
    };
    let mut values: Vec<String> = Vec::new();
    for block in &blocks {
        values.extend(
            block
                .props
                .iter()
                .filter(|prop| prop.name == "url")
                .map(|prop| prop.value.clone()),
        );
        for run in &block.inline {
            let link = run.marks.iter().any(|m| m == "link" || m == "href");
            let image = run.marks.iter().any(|m| m == "inlineImage");
            if image && let Some(src) = run.mark_attrs.get("inlineImage.src") {
                values.push(src.clone());
            } else if (link || image)
                && let Some(target) = &run.target
            {
                values.push(target.clone());
            }
        }
    }
    let (cover_urls, own_cover) = cover_urls(conn, note_id)?;
    // The core has no body-to-markdown serializer, so every string the body
    // holds stands in for desktop's whole-markdown scan.
    let mut names = BodyAttachmentNames::default();
    for block in &blocks {
        // Desktop writes an image block as `![{name}]({url})`, and its regex
        // can run from a folder path in the name across `](` into the url.
        let image = block.kind == "image";
        let prop = |key: &str| {
            block
                .props
                .iter()
                .find(|prop| prop.name == key)
                .map_or("", |prop| prop.value.as_str())
        };
        if image {
            let markdown = format!("![{}]({})", prop("name"), prop("url"));
            extract_attachment_filenames(note_id, &markdown, &mut names.in_folder);
        }
        for prop in &block.props {
            if !(image && (prop.name == "name" || prop.name == "url")) {
                extract_attachment_filenames(note_id, &prop.value, &mut names.in_folder);
            }
        }
        for run in &block.inline {
            let strings = std::iter::once(&run.text)
                .chain(run.mark_attrs.values())
                .chain(&run.target);
            for text in strings {
                extract_attachment_filenames(note_id, text, &mut names.in_folder);
            }
        }
    }
    if let Some(cover) = &own_cover {
        extract_attachment_filenames(note_id, cover, &mut names.in_folder);
    }
    names.in_use = values
        .iter()
        .chain(&cover_urls)
        .filter_map(|value| attachments::url_file_name(value))
        .filter(|name| !name.is_empty())
        .chain(names.in_folder.iter().cloned())
        .collect();
    Ok(Some(names))
}

/// Desktop's `extractAttachmentFilenames`, verbatim in behaviour.
///
/// Spec: apps/desktop/src/main/vault/attachment-rename-reconcile.ts:48. The
/// regex `attachments[/\\]<id>[/\\]([^)\s"'<>\\]+)` with `matchAll`: each
/// match is consumed whole and the search resumes after it, and each capture
/// is decoded once by `decodeURIComponent`, keeping the literal when that
/// throws. Hand-written rather than a regex because memry-core does not
/// depend on the `regex` crate, and one fixed pattern does not justify adding
/// it.
fn extract_attachment_filenames(note_id: &str, text: &str, out: &mut HashSet<String>) {
    const MARKER: &str = "attachments";
    let separator = |c: Option<char>| matches!(c, Some('/' | '\\'));
    let mut from = 0;
    while let Some(found) = text[from..].find(MARKER) {
        let start = from + found;
        // `attachments` is ASCII, so the byte after its first one is a char
        // boundary: a failed match retries one position on, as a regex does.
        from = start + 1;
        let rest = &text[start + MARKER.len()..];
        if !separator(rest.chars().next()) {
            continue;
        }
        let Some(rest) = rest[1..].strip_prefix(note_id) else {
            continue;
        };
        if !separator(rest.chars().next()) {
            continue;
        }
        let capture = &rest[1..];
        let end = capture
            .find(|c: char| matches!(c, ')' | '"' | '\'' | '<' | '>' | '\\') || js_whitespace(c))
            .unwrap_or(capture.len());
        if end == 0 {
            continue;
        }
        let raw = &capture[..end];
        out.insert(decode_uri_component(raw).unwrap_or_else(|| raw.to_owned()));
        from = text.len() - capture.len() + end;
    }
}

/// JavaScript's `\s`: Unicode `White_Space` without U+0085, plus U+FEFF.
fn js_whitespace(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `decodeURIComponent`: every `%XX` decoded, or `None` (its `URIError`)
/// when an escape is malformed or the bytes are not UTF-8.
fn decode_uri_component(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = bytes.get(index + 1..index + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Every cover ref this device binds against `note_id`, with the url iOS's
/// `NoteCoverSource.of` hands `attachmentForBlock` for it: this note's own
/// cover, and any note's cover naming `attachments/<note_id>/`. Also this
/// note's own raw ref, which desktop's frontmatter scan reads.
fn cover_urls(
    conn: &Connection,
    note_id: &str,
) -> Result<(Vec<String>, Option<String>), StorageError> {
    let pattern = format!(
        "%{}%",
        note_id
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let mut payloads = conn
        .prepare(
            "SELECT item_id, payload FROM sync_items \
             WHERE item_type = ?1 AND item_id != ?2 AND payload LIKE ?3 ESCAPE '\\'",
        )
        .and_then(|mut statement| {
            statement
                .query_map(rusqlite::params![ITEM_TYPE, note_id, pattern], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?;
    if let Some(own) = crate::domain::note_meta::note_payload(conn, note_id)? {
        payloads.push((note_id.to_owned(), Value::Object(own).to_string()));
    }
    let mut urls = Vec::new();
    let mut own_ref = None;
    for (owner_note, payload) in payloads {
        let Ok(Value::Object(payload)) = serde_json::from_str::<Value>(&payload) else {
            continue;
        };
        let Some(reference) = crate::domain::note_meta::cover_of(&payload)
            .and_then(|cover| cover.get("ref").and_then(Value::as_str).map(str::to_owned))
        else {
            continue;
        };
        let lowered = reference.to_ascii_lowercase();
        if lowered.starts_with("http://")
            || lowered.starts_with("https://")
            || reference.starts_with("wash:")
        {
            continue;
        }
        let decoded = attachments::percent_decode(&reference).replace('\\', "/");
        let segments: Vec<&str> = decoded.split('/').filter(|it| !it.is_empty()).collect();
        let own = owner_note == note_id;
        // `attachments/<owner>/<file>` hands over `<file>`, tried against the
        // owner segment and then the cover's own note; any other ref binds
        // as written against its own note. Desktop's scan reads the raw ref.
        if let Some(index) = segments.iter().rposition(|it| *it == "attachments")
            && segments.len() - index >= 3
            && (own || segments[index + 1] == note_id)
        {
            urls.push(segments[segments.len() - 1].to_owned());
        }
        if own {
            urls.push(reference.clone());
            own_ref = Some(reference);
        }
    }
    Ok((urls, own_ref))
}
