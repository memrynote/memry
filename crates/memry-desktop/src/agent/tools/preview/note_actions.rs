//! The previews of the tag, bulk, copy, artifact and journal day writes: `tagBuilder`
//! (`preview/build-change-preview.ts:709`), `addHtmlArtifact` (`:141`), `createJournalEntry`
//! (`:539`) and `deleteJournalEntry` (`:571`), and `bulkTag`, `bulkMove` and `copyNotes` of
//! `preview/note-action-previews.ts:49-83`. Each reads the item through the owner its write
//! uses; a bulk card names a note that does not read by its id.

use std::collections::BTreeSet;

use memry_core::domain::tags::tag_key;
use serde_json::{Value, json};

use super::format::{count_words, excerpt, field};
use super::{
    ChangePreview, ChangePreviewField, ChangePreviewIntent as Intent, ChangePreviewItem,
    ChangePreviewItemType, PreviewError, StoredNote, body_preview, fields_preview, loss_preview,
    preview, read_note, text,
};
use crate::agent::runtime::PreviewKind;
use crate::agent::tools::arg;
use crate::agent::tools::read_notes::folder_of;
use crate::journal;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

/// The tools previewed here.
pub(super) const TOOLS: [&str; 8] = [
    "vault_add_html_artifact",
    "vault_add_tag",
    "vault_remove_tag",
    "vault_bulk_tag_notes",
    "vault_bulk_move_notes",
    "vault_copy_notes",
    "vault_create_journal_entry",
    "vault_delete_journal_entry",
];

/// `TITLES_SHOWN`: how many titles a bulk card's header names before it says `+N`.
const TITLES_SHOWN: usize = 3;

pub(super) fn preview_of(
    open: &OpenVault,
    notes: &NotesService,
    tool: &str,
    args: &Value,
) -> Result<ChangePreview, PreviewError> {
    let id = arg(args, "id").unwrap_or_default();
    Ok(match tool {
        // On a task these are task writes ([`super::is_task_write`]).
        "vault_add_tag" | "vault_remove_tag" => {
            tag(args, tool == "vault_add_tag", read_note(open, id)?)
        }
        "vault_add_html_artifact" => html_artifact(args, read_note(open, id)?)?,
        "vault_bulk_tag_notes" | "vault_bulk_move_notes" | "vault_copy_notes" => {
            batch(tool, args, |id| stored(open, id))
        }
        _ => {
            let date = arg(args, "date").unwrap_or_default();
            let day = notes.journal(open)?;
            let entry = journal::entry(open, &day, date)?.map(|entry| (entry.id, entry.content));
            match tool {
                // A live day with no file yet is one the create leaves: it draws as an update
                // that changes nothing, never as a create.
                "vault_create_journal_entry" => {
                    let held = || journal::existing_day(open, &day, date);
                    let entry = match entry {
                        Some(entry) => Some(entry),
                        None => held()?.map(|id| (id, String::new())),
                    };
                    create_journal_entry(args, entry)
                }
                _ => delete_journal_entry(args, entry),
            }
        }
    })
}

/// `tagBuilder` for a note: the tags row, the note's list against it with the tag added (even
/// when it holds it, as Electron's card shows) or every spelling the header tag edit removes
/// (`tag_key`; Electron's card removes the exact spelling only).
pub(super) fn tag(args: &Value, add: bool, note: Option<StoredNote>) -> ChangePreview {
    let id = text(args, "id");
    let tag = text(args, "tag");
    let (title, before) = note.map_or_else(|| (id.clone(), Vec::new()), |n| (n.title, n.tags));
    let after: Vec<String> = match add {
        true => before.iter().cloned().chain([tag]).collect(),
        false => before
            .iter()
            .filter(|entry| tag_key(entry) != tag_key(&tag))
            .cloned()
            .collect(),
    };
    let row = field("tags", Some(&json!(before)), Some(&json!(after)));
    fields_preview(note_item(Some(id), title, None), Intent::Update, row)
}

/// `addHtmlArtifact`: the artifact's file name and its size in whole KB, rounded up; a note
/// that is gone is refused.
pub(super) fn html_artifact(
    args: &Value,
    note: Option<StoredNote>,
) -> Result<ChangePreview, PreviewError> {
    let id = text(args, "id");
    let note = note.ok_or_else(|| PreviewError::NoteNotFound(id.clone()))?;
    let name = format!("{}.html", text(args, "title"));
    let size = format!("{} KB", text(args, "html").len().div_ceil(1024));
    Ok(ChangePreview {
        fields: [
            field("html artifact", None, Some(&json!(name))),
            field("size", None, Some(&json!(size))),
        ]
        .into_iter()
        .flatten()
        .collect(),
        ..preview(
            PreviewKind::Fields,
            note_item(Some(id), note.title, note.context),
            Intent::Update,
        )
    })
}

/// `bulkTag`, `bulkMove` and `copyNotes`: one card for the batch, its first titles and the
/// note count, then the tags added and removed or the folder the notes go to. `stored` names a
/// note by `(title, folder)`, `None` when it does not read. A move's "before" is the one folder
/// every note shares, unset when they are in several.
pub(super) fn batch(
    tool: &str,
    args: &Value,
    stored: impl Fn(&str) -> Option<(String, Option<String>)>,
) -> ChangePreview {
    let ids: Vec<&str> = args["ids"]
        .as_array()
        .map(|ids| ids.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let notes: Vec<Option<(String, Option<String>)>> = ids.iter().map(|id| stored(id)).collect();
    let titles: Vec<String> = ids
        .iter()
        .zip(&notes)
        .map(|(id, note)| {
            note.as_ref()
                .map_or_else(|| (*id).to_owned(), |n| n.0.clone())
        })
        .collect();
    let (intent, rows) = match tool {
        "vault_bulk_tag_notes" => (
            Intent::Update,
            vec![
                field("add", None, args.get("add")),
                field("remove", None, args.get("remove")),
            ],
        ),
        "vault_bulk_move_notes" => {
            let folders: BTreeSet<Option<String>> = notes
                .iter()
                .map(|note| note.as_ref().and_then(|n| n.1.clone()))
                .collect();
            let before = match folders.len() {
                1 => folders.into_iter().next().flatten().map(Value::String),
                _ => None,
            };
            let row = field("folder", before.as_ref(), args.get("folder_path"));
            (Intent::Move, vec![row])
        }
        _ => (
            Intent::Create,
            vec![field("folder", None, args.get("folder_path"))],
        ),
    };
    let shown = titles[..titles.len().min(TITLES_SHOWN)].join(", ");
    let title = match titles.len().checked_sub(TITLES_SHOWN) {
        Some(rest) if rest > 0 => format!("{shown} +{rest}"),
        _ => shown,
    };
    let count = field("notes", None, Some(&json!(titles.len())));
    let fields: Vec<ChangePreviewField> = [count].into_iter().chain(rows).flatten().collect();
    ChangePreview {
        fields,
        ..preview(PreviewKind::Fields, note_item(None, title, None), intent)
    }
}

/// `createJournalEntry`: a day with an entry keeps its body (the create leaves it), a missing
/// day gets the agent's. `entry` is the day's `(id, body)`, `None` for a day with no entry.
pub(super) fn create_journal_entry(args: &Value, entry: Option<(String, String)>) -> ChangePreview {
    let date = text(args, "date");
    let (id, intent, current, candidate) = match entry {
        Some((id, body)) => (Some(id), Intent::Update, body.clone(), body),
        None => (
            None,
            Intent::Create,
            String::new(),
            text(args, "content_markdown"),
        ),
    };
    body_preview(day_item(id, date), intent, Vec::new(), current, candidate)
}

/// `deleteJournalEntry`: what goes with the day, its word count and the start of its body.
pub(super) fn delete_journal_entry(args: &Value, entry: Option<(String, String)>) -> ChangePreview {
    let date = text(args, "date");
    let Some((id, body)) = entry else {
        return loss_preview(day_item(None, date), Vec::new());
    };
    let mut loss = vec![format!("words:{}", count_words(&body))];
    loss.extend(excerpt(&body).map(|body| format!("excerpt:{body}")));
    loss_preview(day_item(Some(id), date), loss)
}

/// `storedNote`: a markdown note's title and folder, `None` for a filed binary, a note that is
/// gone, or a failed read (a card still draws for a batch whose note vanished).
fn stored(open: &OpenVault, id: &str) -> Option<(String, Option<String>)> {
    let listed = open.vault.note_files().listed_by_id(id).ok()??;
    if listed.file_type != "markdown" {
        return None;
    }
    let note = read::get(open, id, None).ok()??;
    Some((note.title, folder_of(&note.path)))
}

fn note_item(id: Option<String>, title: String, context: Option<String>) -> ChangePreviewItem {
    ChangePreviewItem {
        item_type: ChangePreviewItemType::Note,
        id,
        title,
        context,
    }
}

fn day_item(id: Option<String>, date: String) -> ChangePreviewItem {
    ChangePreviewItem {
        item_type: ChangePreviewItemType::Journal,
        id,
        title: date,
        context: None,
    }
}
