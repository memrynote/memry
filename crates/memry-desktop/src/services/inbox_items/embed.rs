//! Embedding an image capture into notes (`embedImageInNotes`, `inbox/filing.ts:1214`), reached
//! through `inbox:file` with a `note` destination and `imageMode: embed` (#6142).
//!
//! The image becomes an attachment of the first target note, saved under
//! `attachments/<ownerId>/` ([`attachments::save`]), which the vault walk and the index leave
//! out, so it never shows in the sidebar or in search. Every target gains `![alt](ref)` and the
//! date under its `## Inbox Captures` heading, or under a new one at the end of its body, through
//! the notes service's app edit as a link filing's line ([`super::link`]); `ref` is relative to
//! the target's folder. Then the capture is marked filed as `linked` to the attachment and its
//! inbox files go. The upload is the attachment backfill's, which queues a file a note owns on
//! its next re-drive, as for an attachment the editor saves.
//!
//! A crash can fall between any two steps. The saved copy, with the line's alt and date, is
//! journaled right after the save, so a retry into the same first note embeds that copy rather
//! than saving another, and skips the targets that took the line as a link filing does. A crash
//! between the save and the journal leaves an unreferenced copy in the owner's folder, as
//! Electron does.
//!
//! An image the attachment store refuses (type, size, or an empty file, #5606) is filed as a
//! linked file instead ([`super::link_file`]), which answers `fellBackToLink`, as Electron does.
//!
//! One difference from Electron: a capture whose blob is already on the server is uploaded
//! again as the note's attachment (`reuseInboxAttachmentForNote` is not ported).

use std::path::{Component, Path};

use chrono::{DateTime, Local};
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::markdown::frontmatter::{is_js_whitespace, js_trim};
use serde::{Deserialize, Serialize};

use super::crud::{Wrote, message, remove_files};
use super::journal::{Journaled, drop_journal, fresh_journal, read_journal, write_journal};
use super::link::Lines;
use super::{InboxItems, filed_note};
use crate::attachments::{self, AttachmentError, MAX_FILE_SIZE, extension, relative_ref};
use crate::import::assets::encode_attachment_url;
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::shell::file_open::is_reserved_device_name;

/// An embed filing's saved image and the line its targets take.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Embedded {
    /// Vault-relative: `attachments/<ownerId>/<stored name>`.
    pub(super) path: String,
    pub(super) alt: String,
    /// The local date, `YYYY-MM-DD`.
    pub(super) date: String,
}

/// Why an embed did not file its capture.
pub(super) enum NotEmbedded {
    /// The attachment store refused the image: it is linked as a file instead.
    Refused,
    /// The error to answer.
    Failed(String),
}

impl InboxItems {
    /// `embedImageInNotes` of the image capture `item` into `target_ids` (at `paths`), the first
    /// owning the image. Answers the filing to publish.
    pub(super) fn embed(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        item: &InboxItemRecord,
        target_ids: &[String],
        paths: &[String],
    ) -> Result<Wrote, NotEmbedded> {
        let owner = &target_ids[0];
        let kept = read_journal(&self.vault, &item.id)
            .filter(|journaled| &journaled.note_id == owner)
            .and_then(|journaled| {
                let embedded = journaled.embedded.clone()?;
                self.vault
                    .join(&embedded.path)
                    .is_file()
                    .then_some((journaled, embedded))
            });
        let (mut journaled, embedded) = match kept {
            Some(kept) => kept,
            None => {
                let embedded = self.save_image(open, item, owner)?;
                // No `folder`: no filing takes this journal for a note it made.
                let journaled = Journaled {
                    note_id: owner.clone(),
                    embedded: Some(embedded.clone()),
                    ..fresh_journal(&self.vault, &item.id)
                };
                write_journal(&self.vault, &item.id, &journaled)
                    .map_err(|error| NotEmbedded::Failed(error.to_string()))?;
                (journaled, embedded)
            }
        };
        let entry_of = |note_path: &str| {
            let reference = encode_attachment_url(&relative_ref(note_path, &embedded.path));
            format!("![{}]({reference})\n*({})*", embedded.alt, embedded.date)
        };
        let lines = Lines {
            gap: "\n\n",
            uncounted: false,
            entry_of: &entry_of,
        };
        self.add_to_targets(
            notes,
            open,
            &item.id,
            &mut journaled,
            target_ids,
            paths,
            &lines,
        )
        .map_err(NotEmbedded::Failed)?;
        let filed =
            self.inbox
                .mark_filed(item.id.clone(), embedded.path.clone(), "linked".to_owned());
        if let Err(error) = filed {
            // The journal keeps the saved copy and the targets that took it.
            tracing::warn!(scope = "Inbox", %error, "an image was embedded but it is not filed");
            return Err(NotEmbedded::Failed(message(&error)));
        }
        drop_journal(&self.vault, &item.id);
        remove_files(&self.vault, &item.id);
        self.reindex(&item.id);
        tracing::info!(
            scope = "Inbox",
            targets = target_ids.len(),
            "embedded an image capture into notes"
        );
        Ok(Wrote::Filed {
            id: item.id.clone(),
            filed_to: embedded.path,
            filed_action: "linked".to_owned(),
        })
    }

    /// Saves the capture's image as an attachment of `owner`. Every refusal of the store, an
    /// empty file's included (`saveAttachment`), is [`NotEmbedded::Refused`].
    fn save_image(
        &self,
        open: &OpenVault,
        item: &InboxItemRecord,
        owner: &str,
    ) -> Result<Embedded, NotEmbedded> {
        let failed = |error: std::io::Error| NotEmbedded::Failed(error.to_string());
        let refused = |error: &dyn std::fmt::Display| {
            tracing::info!(scope = "Inbox", %error, "the attachment store refused an embed");
            NotEmbedded::Refused
        };
        let source = inbox_file(&item.id, item.attachment_path.as_deref())
            .ok_or_else(|| NotEmbedded::Failed("No attachment found for this item".to_owned()))?;
        let source = self.vault.join(source);
        // The store's size refusal, before the file is read into memory.
        let size = std::fs::metadata(&source).map_err(failed)?.len();
        if size > MAX_FILE_SIZE as u64 {
            let size = usize::try_from(size).unwrap_or(usize::MAX);
            let limit = MAX_FILE_SIZE;
            return Err(refused(&AttachmentError::TooLarge { size, limit }));
        }
        if size == 0 {
            return Err(refused(&"an empty file"));
        }
        let bytes = std::fs::read(source).map_err(failed)?;
        let now = Local::now();
        let filename = filed_binary_filename(item, &now);
        let note_path = attachments::writable_note(open, owner).map_err(|error| refused(&error))?;
        let saved = attachments::save(&self.vault, owner, note_path.as_deref(), &filename, &bytes)
            .map_err(|error| refused(&error))?;
        let stored = saved
            .disk_path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| NotEmbedded::Failed("the saved attachment has no name".to_owned()))?;
        let alt = match js_trim(&item.title) {
            "" => stem(&filename),
            title => title,
        };
        Ok(Embedded {
            path: format!("attachments/{owner}/{stored}"),
            alt: alt.to_owned(),
            date: now.format("%Y-%m-%d").to_string(),
        })
    }
}

/// The capture's file, `attachments/inbox/<id>/<name>`. The row is synced from peers, so a path
/// anywhere else, or one that climbs, is no file of this capture.
pub(super) fn inbox_file<'a>(id: &str, path: Option<&'a str>) -> Option<&'a str> {
    let path = path?;
    let plain = Path::new(path)
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    (plain && path.starts_with(&format!("attachments/inbox/{id}/"))).then_some(path)
}

/// `path.basename(name, path.extname(name))`.
pub(super) fn stem(name: &str) -> &str {
    match extension(name) {
        "" => name,
        ext => &name[..name.len() - ext.len() - 1],
    }
}

/// Bytes a filed name may take with its extension, before the ` (N)` a clash adds: APFS and
/// ext4 hold 255 UTF-8 bytes in one name, and 200 UTF-16 units of CJK text are 600 (as
/// `vault::paths::sanitize_new_filename` cuts a new note's name).
const MAX_FILED_NAME_BYTES: usize = 240;

/// `getFiledBinaryFilename`: the capture's note title, sanitized, with its file's extension;
/// its stored name when nothing of the title is left. Unlike Electron (`filing.ts:400`), a
/// device name (`CON`, `nul`, `COM1` ... [`is_reserved_device_name`]) gets a `_` after its base,
/// because `CON.pdf` opens the device on Windows, and the name is cut between characters to
/// [`MAX_FILED_NAME_BYTES`] with its extension kept.
pub(super) fn filed_binary_filename(item: &InboxItemRecord, now: &DateTime<Local>) -> String {
    let path = item.attachment_path.as_deref().unwrap_or_default();
    let stored = path.rsplit('/').next().unwrap_or_default();
    let ext = extension(stored);
    let budget = match ext {
        "" => MAX_FILED_NAME_BYTES,
        ext => MAX_FILED_NAME_BYTES.saturating_sub(ext.len() + 1),
    };
    let cut = |base: &str, max: usize| {
        base[..base.floor_char_boundary(max)]
            .trim_end_matches(|c: char| c == '.' || is_js_whitespace(c))
            .to_owned()
    };
    let mut base = cut(&sanitize_base(&filed_note::title(item, now)), budget);
    if is_reserved_device_name(&base) {
        base = cut(&base, budget.saturating_sub(1));
        let stem_end = base.find('.').unwrap_or(base.len());
        base.insert(stem_end, '_');
    }
    match (base.is_empty(), ext) {
        (true, _) => stored.to_owned(),
        (false, "") => base,
        (false, ext) => format!("{base}.{ext}"),
    }
}

/// `sanitizeFiledBinaryFilenameBase`: no `<>:"/\|?*`, one space for each run of whitespace, no
/// leading dots, no trailing dots or spaces, at most 200 UTF-16 units. Unlike Electron, no
/// control characters either: Windows refuses them in a name.
fn sanitize_base(title: &str) -> String {
    let mut spaced = String::new();
    for c in title.chars() {
        if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            || (c.is_control() && !is_js_whitespace(c))
        {
            continue;
        }
        if !is_js_whitespace(c) {
            spaced.push(c);
        } else if !spaced.ends_with(' ') {
            spaced.push(' ');
        }
    }
    let base = js_trim(js_trim(&spaced).trim_start_matches('.'));
    let base = base.trim_end_matches(|c: char| c == '.' || is_js_whitespace(c));
    let mut units = 0;
    base.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 200
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_filed_name_is_the_sanitized_title() {
        assert_eq!(sanitize_base("  ..a <b>:\t c?.  "), "a b c");
        assert_eq!(sanitize_base("..."), "");
        assert_eq!(sanitize_base(&"é".repeat(300)).chars().count(), 200);
        assert_eq!(stem("photo.png"), "photo");
        assert_eq!(stem(".png"), ".png");

        let now = Local::now();
        let filed = |title: &str, path: &str| {
            let mut item = capture(title);
            item.attachment_path = Some(path.to_owned());
            filed_binary_filename(&item, &now)
        };
        let pdf = "attachments/inbox/a1/doc.pdf";
        assert_eq!(filed("CON", pdf), "CON_.pdf");
        assert_eq!(filed("nul", "attachments/inbox/a1/x.png"), "nul_.png");
        assert_eq!(filed("COM1.v2", pdf), "COM1_.v2.pdf");
        assert_eq!(filed("CONSOLE", pdf), "CONSOLE.pdf");
        let long = filed(&"あ".repeat(300), pdf);
        assert!(long.len() <= MAX_FILED_NAME_BYTES, "{} bytes", long.len());
        assert_eq!(long, format!("{}.pdf", "あ".repeat(78)));
        assert_eq!(filed("a\u{1}b", pdf), "ab.pdf");
        assert_eq!(filed("a\tb", pdf), "a b.pdf");
        assert_eq!(filed("...", pdf), "doc.pdf");
    }

    fn capture(title: &str) -> InboxItemRecord {
        InboxItemRecord {
            id: "a1".to_owned(),
            item_type: "pdf".to_owned(),
            title: title.to_owned(),
            content: None,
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
            is_binary: true,
        }
    }

    #[test]
    fn only_a_file_of_the_captures_own_inbox_folder_is_read() {
        let file = |path| inbox_file("a1", Some(path));
        assert_eq!(
            file("attachments/inbox/a1/x.png"),
            Some("attachments/inbox/a1/x.png")
        );
        for path in [
            "attachments/inbox/a1/../b2/x.png",
            "attachments/inbox/b2/x.png",
            "attachments/inbox/a1x/x.png",
            "/attachments/inbox/a1/x.png",
            "Notes/x.png",
        ] {
            assert_eq!(file(path), None, "{path}");
        }
        assert_eq!(inbox_file("a1", None), None);
    }
}
