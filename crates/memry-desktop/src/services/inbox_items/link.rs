//! Filing a capture as a link into notes (`linkToNotes`, `inbox/filing.ts:1456`), reached through
//! `inbox:file` with a `note` destination (`fileItem`, `domain-inbox/src/commands.ts:235`).
//!
//! The capture becomes its own note in `folder`, as a folder filing makes it (`filing.ts:1528`),
//! and every target note gains `- [[title]] - first line (date)` right under its
//! `## Inbox Captures` heading, or under a new one at the end of its body (`filing.ts:1541`).
//! Then the capture is marked filed as `linked` to the first target's path (`filing.ts:1567`).
//!
//! The line goes into each target through the notes service's app edit
//! ([`NotesService::edit_held`]), not a file write: an editor showing the target merges it and
//! the next write-back keeps it, and typing the write-back has not written yet refuses the
//! filing, which the user files again, rather than writing the line over that typing. Electron
//! wrote the whole body it read before the filing (`updateNoteCommand`).
//!
//! A crash can fall between any two steps. The capture's journal (`filing.rs`) holds the
//! capture's note, the line, the targets that took it and the target an edit began on with the
//! copies of the line it held then, each written before the next step. A retry takes the
//! journaled note and line and skips the targets that took it. The target an edit began on is
//! skipped only when it holds more copies than the journal says (the crash fell after its edit,
//! before the journal said so), so each target holds this capture's line once and the capture
//! is filed or not, never half. Counting, not finding the line, keeps an equal line apart: two
//! captures with the same title and first line filed the same day leave two lines, as Electron
//! adds one per filing, on a retry too. A journal from before the count skips a target that
//! holds the line. A retry
//! to another folder or with other tags, or of a capture edited since, makes a fresh note and
//! line, as Electron's retry did.
//!
//! A file capture is linked as a file instead ([`super::link_file`]), and an image capture filed
//! with `imageMode: embed` is embedded ([`super::embed`]), or linked as a file with
//! `fellBackToLink` when the attachment store refuses it.
//!
//! A target staged by title in the picker (`{ kind: 'new' }`) is made at filing, an empty note
//! of that title in the filing's folder (`resolveFilingTargets`, `filing.ts:1154`), once every
//! listed target is found, so a refused filing makes none. The journal keeps each staged note
//! as it is made, so a retry with the same title and folder takes it rather than making a
//! second one. Electron made the staged notes before it looked for the listed ones.

use std::cell::RefCell;

use chrono::{DateTime, Local};
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::markdown::frontmatter::{
    is_js_whitespace, js_trim, parse_markdown_note, serialize_parsed_markdown_note,
};
use serde::{Deserialize, Serialize};

use super::crud::{Written, Wrote, message};
use super::embed::NotEmbedded;
use super::filing::{FileResponse, one_filing};
use super::journal::{Journaled, Pending, Staged, drop_journal, read_journal, write_journal};
use super::{InboxItems, units};
use crate::locks::Locks;
use crate::notes::create::NewNoteFile;
use crate::notes::error::NotesError;
use crate::notes::folders::on_disk;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

/// `FilingTargetSchema`: a note, or one staged by title in the picker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FilingTarget {
    Note {
        #[serde(rename = "noteId")]
        note_id: String,
    },
    New {
        title: String,
    },
}

/// `imageMode`: how a filing into notes takes an image capture. Electron's `undefined` is
/// `link`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ImageMode {
    Embed,
    Link,
}

const HEADING: &str = "## Inbox Captures";

/// `generateInboxCaptureEntry` (`filing.ts:550`): `- [[title]]`, a link's host or the body's
/// first line, and the local date.
fn capture_entry(item: &InboxItemRecord, title: &str, now: &DateTime<Local>) -> String {
    let source = item.source_url.as_deref().filter(|url| !url.is_empty());
    let content = item
        .content
        .as_deref()
        .filter(|content| !content.is_empty());
    let description = match (item.item_type == "link", source, content) {
        (true, Some(url), _) => match url::Url::parse(url) {
            Ok(url) => format!(" - Link from {}", url.host_str().unwrap_or_default()),
            Err(_) => " - Link".to_owned(),
        },
        (_, _, Some(content)) => {
            // `split('\n')[0].trim().substring(0, 50)`: 50 UTF-16 units.
            let first = js_trim(content.split('\n').next().unwrap_or_default());
            let mut taken = 0;
            let first: String = first
                .chars()
                .take_while(|c| {
                    taken += c.len_utf16();
                    taken <= 50
                })
                .collect();
            let more = if units(content) > 50 { "..." } else { "" };
            match first.is_empty() {
                true => String::new(),
                false => format!(" - {first}{more}"),
            }
        }
        _ => String::new(),
    };
    format!("- [[{title}]]{description} *({})*", now.format("%Y-%m-%d"))
}

/// The end of the first `## Inbox Captures` line, as `/^## Inbox Captures$/m` finds it: its
/// `^` and `$` stop at JavaScript's line terminators.
fn heading_end(body: &str) -> Option<usize> {
    let terminator = |c: char| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}');
    body.match_indices(HEADING).find_map(|(at, _)| {
        let end = at + HEADING.len();
        let starts = body[..at].chars().next_back().is_none_or(terminator);
        let ends = body[end..].chars().next().is_none_or(terminator);
        (starts && ends).then_some(end)
    })
}

/// The note file `text` with `entry` under its `## Inbox Captures` heading (`filing.ts:1541`),
/// `gap` between them (an embed leaves a blank line, `filing.ts:1259`), and the copies of `entry` its body held before; `None` when its body holds more than `added`
/// copies (an earlier run of this filing added it). The frontmatter keeps its bytes. The entry
/// goes in as written: Electron's `String.replace` read `$&` and `$1` in it as patterns.
pub(super) fn with_entry(
    text: &str,
    entry: &str,
    gap: &str,
    added: Option<usize>,
) -> Result<Option<(String, usize)>, NotesError> {
    let parsed = parse_markdown_note(text)?;
    let body = parsed.content.as_str();
    let copies = body.matches(entry).count();
    if added.is_some_and(|held| copies > held) {
        return Ok(None);
    }
    let content = match heading_end(body) {
        Some(end) => format!("{}{gap}{entry}{}", &body[..end], &body[end..]),
        None => format!(
            "{}\n\n{HEADING}\n\n{entry}",
            body.trim_end_matches(is_js_whitespace)
        ),
    };
    let text = serialize_parsed_markdown_note(&parsed, &content, false)?;
    Ok(Some((text, copies)))
}

impl InboxItems {
    /// `fileItem`'s `note` destination: `linkToNotes` of the capture `id` into `targets`, its
    /// note made in `folder` (`""`: the default folder) with `tags`. `filedTo` and `noteId`
    /// answer the first target note, on a refusal too, as Electron's does.
    #[allow(clippy::too_many_arguments)]
    pub fn link(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        id: String,
        targets: Vec<FilingTarget>,
        folder: &str,
        tags: &[String],
        plain_checklists: bool,
        image_mode: Option<ImageMode>,
    ) -> Written<FileResponse> {
        let listed = match targets.first() {
            Some(FilingTarget::Note { note_id }) => Some(note_id.clone()),
            _ => None,
        };
        // The first target note, once the staged ones are made.
        let owner = RefCell::new(listed);
        let answer = |error: Option<String>| FileResponse {
            success: error.is_none(),
            filed_to: owner.borrow().clone(),
            note_id: owner.borrow().clone(),
            error,
            fell_back_to_link: None,
        };
        let refused = |error: String| Written {
            response: answer(Some(error)),
            wrote: None,
        };
        if targets.is_empty() {
            return Written {
                response: FileResponse::refused("At least one note ID required for linking"),
                wrote: None,
            };
        }
        let _filing = one_filing();
        let item = match self.unfiled(&id) {
            Ok(item) => item,
            Err(error) => return refused(error),
        };
        if let Err(error) = refuse_locked(open, &targets, folder) {
            return refused(error.to_string());
        }
        let (target_ids, mut paths) = match self.resolve_targets(notes, open, &id, targets, folder)
        {
            Ok(resolved) => resolved,
            Err(error) => return refused(error),
        };
        owner.replace(target_ids.first().cloned());
        if item.is_binary {
            let embeds = image_mode == Some(ImageMode::Embed) && item.item_type == "image";
            if embeds {
                match self.embed(notes, open, &item, &target_ids, &paths) {
                    Ok(wrote) => {
                        return Written {
                            response: answer(None),
                            wrote: Some(wrote),
                        };
                    }
                    Err(NotEmbedded::Failed(error)) => return refused(error),
                    // `fellBackToLink`: an embed asked and refused is linked as a file.
                    Err(NotEmbedded::Refused) => {}
                }
            }
            return match self.link_file(notes, open, &item, &target_ids, &paths, folder) {
                Ok(wrote) => Written {
                    response: FileResponse {
                        fell_back_to_link: embeds.then_some(true),
                        ..answer(None)
                    },
                    wrote: Some(wrote),
                },
                Err(error) => refused(error),
            };
        }
        let filed = self.filed_note(notes, open, &item, folder, tags, plain_checklists);
        let (mut journaled, title) = match filed {
            Ok((journaled, _, title)) => (journaled, title),
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "a capture's note was not made");
                return refused(error.to_string());
            }
        };
        // The journal of a new note, or of a crashed folder filing to the same folder, holds no
        // line: no target took this capture's line yet. It is journaled with the first edit.
        // A journal written before `pending`: any target holding the line took it.
        let uncounted = journaled.entry.is_some() && journaled.pending.is_none();
        let entry = journaled
            .entry
            .get_or_insert_with(|| capture_entry(&item, &title, &Local::now()))
            .clone();
        let lines = Lines {
            gap: "\n",
            uncounted,
            entry_of: &|_| entry.clone(),
        };
        if let Err(error) = self.add_to_targets(
            notes,
            open,
            &id,
            &mut journaled,
            &target_ids,
            &paths,
            &lines,
        ) {
            return refused(error);
        }
        let first = paths.remove(0);
        if let Err(error) = self
            .inbox
            .mark_filed(id.clone(), first.clone(), "linked".to_owned())
        {
            // The journal keeps the note and the linked targets, so filing again ends this one.
            tracing::warn!(scope = "Inbox", %error, "a capture was linked but it is not filed");
            return refused(message(&error));
        }
        drop_journal(&self.vault, &id);
        self.reindex(&id);
        Written {
            response: answer(None),
            wrote: Some(Wrote::Filed {
                id,
                filed_to: first,
                filed_action: "linked".to_owned(),
            }),
        }
    }
    /// `resolveFilingTargets`: each target's note id and path, in order. Every listed note is
    /// found before a staged one is made, in `folder` (`""`: the default folder).
    fn resolve_targets(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        id: &str,
        targets: Vec<FilingTarget>,
        folder: &str,
    ) -> Result<(Vec<String>, Vec<String>), String> {
        let mut found = Vec::new();
        for target in &targets {
            found.push(match target {
                FilingTarget::Note { note_id } => match read::get(open, note_id, None) {
                    Ok(Some(note)) => Some(note.path),
                    Ok(None) => return Err(format!("Target note not found: {note_id}")),
                    Err(error) => return Err(error.to_string()),
                },
                FilingTarget::New { .. } => None,
            });
        }
        let (mut ids, mut paths) = (Vec::new(), Vec::new());
        for (target, path) in targets.into_iter().zip(found) {
            let (note_id, path) = match (target, path) {
                (FilingTarget::Note { note_id }, Some(path)) => (note_id, path),
                (FilingTarget::New { title }, _) => {
                    self.staged_note(notes, open, id, &title, folder, &ids)?
                }
                (FilingTarget::Note { note_id }, None) => {
                    return Err(format!("Target note not found: {note_id}"));
                }
            };
            ids.push(note_id);
            paths.push(path);
        }
        Ok((ids, paths))
    }

    /// The note staged as `title` in `folder`: the one an earlier filing of capture `id` made,
    /// when it is still there and not `taken` by this filing, else a new empty one, journaled
    /// before its file is written.
    fn staged_note(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        id: &str,
        title: &str,
        folder: &str,
        taken: &[String],
    ) -> Result<(String, String), String> {
        let mut journaled = read_journal(&self.vault, id).unwrap_or_default();
        let made = journaled
            .staged
            .iter()
            .filter(|staged| staged.title == title && staged.folder == folder)
            .filter(|staged| !taken.contains(&staged.note_id))
            .find_map(|staged| match read::get(open, &staged.note_id, None) {
                Ok(Some(note)) if open.path.join(&note.path).is_file() => {
                    Some((staged.note_id.clone(), note.path))
                }
                _ => None,
            });
        if let Some(made) = made {
            return Ok(made);
        }
        // `ensureFolderExists`: `""` is the default folder.
        if !folder.is_empty() && !on_disk(open, folder).map_err(|e| e.to_string())?.is_dir() {
            notes
                .create_folder(open, folder)
                .map_err(|e| e.to_string())?;
        }
        let note = NewNoteFile {
            title: title.to_owned(),
            folder: (!folder.is_empty()).then(|| folder.to_owned()),
            ..NewNoteFile::default()
        };
        let created = notes.create_reserving(open, note, &mut |note_id| {
            journaled.staged.push(Staged {
                title: title.to_owned(),
                folder: folder.to_owned(),
                note_id: note_id.to_owned(),
            });
            write_journal(&self.vault, id, &journaled)
        });
        let created = created.map_err(|error| {
            tracing::warn!(scope = "Inbox", %error, "a staged filing target was not made");
            error.to_string()
        })?;
        Ok((created.id, created.path))
    }

    /// Adds each target's line under its `## Inbox Captures` heading, journaling each step in
    /// `journaled` so a retry skips the targets that took it.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn add_to_targets(
        &self,
        notes: &NotesService,
        open: &OpenVault,
        id: &str,
        journaled: &mut Journaled,
        target_ids: &[String],
        paths: &[String],
        lines: &Lines<'_>,
    ) -> Result<(), String> {
        let pending = journaled.pending.clone();
        for (note_id, path) in target_ids.iter().zip(paths) {
            if journaled.linked.contains(note_id) {
                continue;
            }
            // Only the target an edit began on may hold the line without being linked; the
            // targets after it were not edited.
            let added = match &pending {
                Some(began) if &began.note_id == note_id => Some(began.copies),
                _ if lines.uncounted => Some(0),
                _ => None,
            };
            let entry = (lines.entry_of)(path);
            let edited = notes.edit_held(open, note_id, path, |text| {
                let Some((text, copies)) = with_entry(text, &entry, lines.gap, added)? else {
                    return Ok(None);
                };
                journaled.pending = Some(Pending {
                    note_id: note_id.clone(),
                    copies,
                });
                write_journal(&self.vault, id, journaled)?;
                Ok(Some(text))
            });
            if let Err(error) = edited {
                tracing::warn!(scope = "Inbox", %error, "a capture was not linked into a note");
                return Err(error.to_string());
            }
            journaled.linked.push(note_id.clone());
            write_journal(&self.vault, id, journaled).map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

/// The lines a filing adds to its targets.
pub(super) struct Lines<'a> {
    /// Between the heading and the line.
    pub(super) gap: &'a str,
    /// A journal from before `pending`: a target holding the line took it.
    pub(super) uncounted: bool,
    /// A target's line, from its note path.
    pub(super) entry_of: &'a dyn Fn(&str) -> String,
}

/// `assertNoteWritable` for each target note and `assertFolderWritable` for the capture's
/// folder (`filing.ts:1488`), before anything is made or written.
fn refuse_locked(
    open: &OpenVault,
    targets: &[FilingTarget],
    folder: &str,
) -> Result<(), NotesError> {
    let locks = Locks::of(open);
    let files = open.vault.note_files();
    for target in targets {
        if let FilingTarget::Note { note_id } = target
            && let Some(listed) = files.listed_by_id(note_id)?
        {
            locks.refuse_note(note_id, &listed.path)?;
        }
    }
    if !folder.is_empty() {
        locks.refuse_folder(folder)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_entry_goes_under_the_heading_or_a_new_one_at_the_end() {
        let entry = "- [[Idea]] - first *(2025-01-02)*";
        let text = |added: Option<(String, usize)>| added.map(|(text, _)| text);
        let under =
            with_entry("Top\n\n## Inbox Captures\n\n- [[Old]]\n", entry, "\n", None).unwrap();
        assert_eq!(
            text(under.clone()).as_deref(),
            Some("Top\n\n## Inbox Captures\n- [[Idea]] - first *(2025-01-02)*\n\n- [[Old]]\n")
        );
        let appended = with_entry("---\nkeep: 1\n---\nTop\n\n\n", entry, "\n", None).unwrap();
        assert_eq!(
            text(appended).as_deref(),
            Some(
                "---\nkeep: 1\n---\nTop\n\n## Inbox Captures\n\n- [[Idea]] - first *(2025-01-02)*\n"
            )
        );
        let (held, before) = under.unwrap();
        assert_eq!(before, 0);
        // Done only when the body holds more copies than before the edit: an equal capture's
        // line counts toward `before`.
        assert_eq!(with_entry(&held, entry, "\n", Some(0)).unwrap(), None);
        let (twice, before) = with_entry(&held, entry, "\n", Some(1)).unwrap().unwrap();
        assert_eq!((twice.matches(entry).count(), before), (2, 1));
        assert_eq!(with_entry(&twice, entry, "\n", Some(1)).unwrap(), None);
        // A first filing adds its line next to an equal one (Electron adds one per filing).
        let (again, _) = with_entry(&held, entry, "\n", None).unwrap().unwrap();
        assert_eq!(again.matches(entry).count(), 2);
        // A heading inside a longer line is no heading; the file keeps its line ends.
        let crlf = with_entry(
            "## Inbox Captures Old\r\n## Inbox Captures\r\n",
            entry,
            "\n",
            None,
        )
        .unwrap();
        assert_eq!(
            text(crlf).as_deref(),
            Some(
                "## Inbox Captures Old\r\n## Inbox Captures\r\n- [[Idea]] - first *(2025-01-02)*\r\n"
            )
        );
    }
}
