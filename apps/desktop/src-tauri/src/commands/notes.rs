//! The notes commands of Step 13f (`notes:*` of `ipc/notes-handlers.ts`), each one call of
//! `memry_desktop::notes`. The note events are not sent here: `shell::note_events` sends them
//! from the vault tier's row facts.
//! A note's links and the note a wiki link names (`notes:get-links`, `notes:resolve-by-title`,
//! `notes:resolve-titles`, `notes:resolve-wiki-target`, #3530 13i) go through
//! `memry_desktop::notes::links`; a note's unlinked mentions (`notes:get-unlinked-mentions`)
//! through `memry_desktop::notes::mentions`, linking one of them (`notes:link-mention`) through
//! `NotesService::link_mention`, and a wiki link's hover card
//! (`notes:preview-by-title`) through `memry_desktop::notes::link_preview`.
//! A note's rename and move (`notes:rename`, `notes:move`) and the sidebar's manual order
//! (`notes:reorder`, `notes:get-all-positions`, #3530 13g) go through
//! `memry_desktop::notes::{moves, positions}`; the `NoteRenamedEvent` and `NoteMovedEvent` come
//! from their row facts, as every note event does.
//! A note's edit (`notes:update`, #3530 13f-3c) goes through `memry_desktop::notes::update`, a
//! template applied to it (`notes:apply-template`, 13l-4) through
//! `memry_desktop::notes::apply_template`, its other names (`notes:edit-aliases`, 13q-1) through
//! `memry_desktop::notes::aliases`, and blocks moved into it from another note
//! (`notes:append-blocks`, #4181) through `memry_desktop::notes::append_blocks`.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Instant;

use memry_desktop::i18n::{self, Args};
use memry_desktop::locale::LocaleService;
use memry_desktop::notes::aliases::{NoteAliasEditInput, NoteAliasesView};
use memry_desktop::notes::append_blocks::{AppendBlocksInput, AppendedBlocks};
use memry_desktop::notes::apply_template::ApplyTemplateInput;
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::link_preview::{self, WikiLinkPreviewView};
use memry_desktop::notes::links::{
    LinkResolutionView, LinkTargetView, NoteLinks, NoteLinksView, TitleMatchView,
};
use memry_desktop::notes::mentions::{Mentions, UnlinkedMentionView};
use memry_desktop::notes::service::NotesService;
use memry_desktop::notes::tag_template::{TagTemplateOutcome, UndoStatus, UndoTagTemplateInput};
use memry_desktop::notes::update::NoteUpdateInput;
use memry_desktop::notes::view::{
    FileView, MovedNoteView, NoteCreateInput, NoteListItemView, NoteListOptions, NoteListPageView,
    NoteView,
};
use memry_desktop::notes::{local_only, positions, read};
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::telemetry::Service;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, Wry};

use super::blocking;
use super::error::{CommandError, ErrorKind};
use crate::events::{NoteTagsChangedEvent, broadcast};
use crate::shell::{external, services, telemetry_hooks};

/// The open vault, or the localized "no vault is open".
pub(crate) fn open_vault<R: Runtime>(app: &AppHandle<R>) -> Result<OpenVault, CommandError> {
    app.state::<Session>().current().ok_or_else(|| {
        let locale = app.state::<Arc<LocaleService>>().get();
        CommandError::new(
            ErrorKind::Invalid,
            "no_vault_open",
            i18n::t(locale, "errors:ipc.noVaultOpen", &Args::new()),
        )
    })
}

pub(super) fn failed(error: &NotesError) -> CommandError {
    CommandError::from_core(error)
}

/// The notes service `vault_boot` manages with the vault tier.
pub(crate) fn service<R: Runtime>(app: &AppHandle<R>) -> Result<Arc<NotesService>, CommandError> {
    let service = app.try_state::<Arc<NotesService>>();
    service
        .map(|service| service.inner().clone())
        .ok_or_else(|| failed(&NotesError::Closed))
}

/// `note_created` / `note_deleted`, as the Electron handlers count them.
pub(crate) fn track<R: Runtime>(app: &AppHandle<R>, name: &str, action: &str) {
    if let Some(telemetry) = services::telemetry(app) {
        let mut event = Service::event(name, "notes", action);
        event.object_type = Some("note".to_owned());
        event.result = Some("success".to_owned());
        telemetry.track_main_event(event);
    }
}

/// `notes:create`, from a template when one is named or a tag names one.
// Generic over the runtime so a test drives it on a mock app (`tests/notes_rename.rs`).
#[tauri::command]
#[specta::specta]
pub async fn notes_create<R: Runtime>(
    app: AppHandle<R>,
    input: NoteCreateInput,
) -> Result<NoteView, CommandError> {
    blocking("notes_create", move || {
        let open = open_vault(&app)?;
        let note = input.into_new_note().map_err(|error| failed(&error))?;
        let created = service(&app)?
            .create(&open, note)
            .map_err(|error| failed(&error))?;
        track(&app, "note_created", "created");
        // Electron's `createNote` refreshes the tag lists when the new note carries tags.
        if !created.tags.is_empty() {
            broadcast(&app, NoteTagsChangedEvent);
        }
        Ok(created)
    })
    .await
}

/// `notes:delete`. A file holding text the note never read goes to the OS trash; where the
/// trash refuses it the delete fails with `note_trash_unavailable`, and the renderer asks the
/// user before it deletes again with `permanent` (#3813).
#[tauri::command]
#[specta::specta]
pub async fn notes_delete(
    app: AppHandle<Wry>,
    id: String,
    permanent: Option<bool>,
) -> Result<(), CommandError> {
    blocking("notes_delete", move || {
        let open = open_vault(&app)?;
        service(&app)?
            .delete(&open, &id, permanent.unwrap_or(false))
            .map_err(|error| failed(&error))?;
        track(&app, "note_deleted", "deleted");
        Ok(())
    })
    .await
}

/// `notes:rename`: the note's new title, and its file the name that title makes in its folder.
/// Answers the note.
// This command, `notes_move`, `notes_reorder` and `notes_get_all_positions` are generic over the
// runtime so a test drives them on a mock app (`tests/notes_rename.rs`).
#[tauri::command]
#[specta::specta]
pub async fn notes_rename<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    new_title: String,
) -> Result<NoteView, CommandError> {
    blocking("notes_rename", move || {
        let started = Instant::now();
        let open = open_vault(&app)?;
        let note = service(&app)?
            .rename(&open, &id, &new_title)
            .map_err(|error| failed(&error))?;
        telemetry_hooks::note_action_since(&app, &id, "renamed", started);
        Ok(note)
    })
    .await
}

/// `notes:update`'s answer: the note, and what the first header tag the edit added did with its
/// template (filled the empty body, with an undo token, or offered it).
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteUpdatedView {
    pub note: NoteView,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub tag_template: Option<TagTemplateOutcome>,
    /// The save went over an outside edit the editor never had an event for, kept as a version.
    pub kept_outside_edit: bool,
    /// The content hash of the body of the file the save replaced, when that file is a version:
    /// the editor tells the user a text it replaced is in version history only when it is that
    /// text (#4110, #4137).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub kept_replaced_hash: Option<String>,
    /// The body the save left in the file; `note` is read after it and can hold a later edit.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub saved_content: Option<String>,
}

/// `notes:update`: an editor save of the note's body, an edit of its header tags, its icon.
/// Answers the note, and sends `notes:tags-changed` when its tags changed; its `notes:updated`
/// comes from its row fact.
// Generic over the runtime so a test drives it on a mock app (`tests/notes_rename.rs`).
#[tauri::command]
#[specta::specta]
pub async fn notes_update<R: Runtime>(
    app: AppHandle<R>,
    input: NoteUpdateInput,
) -> Result<NoteUpdatedView, CommandError> {
    blocking("notes_update", move || {
        let started = Instant::now();
        let note_id = input.id.clone();
        let body_save = input.content.is_some();
        let open = open_vault(&app)?;
        let updated = service(&app)?.update(&open, input).map_err(|error| {
            let err = failed(&error);
            telemetry_hooks::note_ipc_failed(&app, &note_id, &err.code);
            err
        })?;
        telemetry_hooks::note_ipc_updated(&app, &note_id, started);
        if body_save && let Some(service) = services::telemetry(&app) {
            service.note_saved(&open.vault_id, &note_id);
        }
        if updated.tags_changed {
            broadcast(&app, NoteTagsChangedEvent);
        }
        Ok(NoteUpdatedView {
            note: updated.note,
            tag_template: updated.tag_template,
            kept_outside_edit: updated.kept_outside_edit,
            kept_replaced_hash: updated.kept_replaced_hash,
            saved_content: updated.saved_content,
        })
    })
    .await
}

/// `notes:undo-tag-template`: empties the body a tag's template filled, only while it is still
/// what the template put there; `stale` otherwise.
#[tauri::command]
#[specta::specta]
pub async fn notes_undo_tag_template<R: Runtime>(
    app: AppHandle<R>,
    input: UndoTagTemplateInput,
) -> Result<UndoStatus, CommandError> {
    blocking("notes_undo_tag_template", move || {
        let open = open_vault(&app)?;
        service(&app)?
            .undo_tag_template(&open, &input)
            .map_err(|error| failed(&error))
    })
    .await
}

/// `notes:apply-template`: the note takes the template's body, and in `full` mode its tags,
/// the property values it lacks and its icon when it has none. Answers the note, and sends
/// `notes:tags-changed` when its tags changed; its `notes:updated` comes from its row fact.
// Generic over the runtime so a test drives it on a mock app (`tests/notes_rename.rs`).
#[tauri::command]
#[specta::specta]
pub async fn notes_apply_template<R: Runtime>(
    app: AppHandle<R>,
    input: ApplyTemplateInput,
) -> Result<NoteView, CommandError> {
    blocking("notes_apply_template", move || {
        let open = open_vault(&app)?;
        let applied = service(&app)?
            .apply_template(&open, input)
            .map_err(|error| failed(&error))?;
        if applied.tags_changed {
            broadcast(&app, NoteTagsChangedEvent);
        }
        track(&app, "note_updated", "template_applied");
        Ok(applied.note)
    })
    .await
}

/// `notes:append-blocks`: the block menu's "Move to" appends the blocks to the end of the
/// target's body. The renderer removes them from the source only once this answers; a refused
/// move rejects and leaves the target as it was. Its `notes:updated` comes from its row fact.
#[tauri::command]
#[specta::specta]
pub async fn notes_append_blocks<R: Runtime>(
    app: AppHandle<R>,
    input: AppendBlocksInput,
) -> Result<AppendedBlocks, CommandError> {
    blocking("notes_append_blocks", move || {
        let open = open_vault(&app)?;
        let appended = service(&app)?
            .append_blocks(&open, input)
            .map_err(|error| failed(&error))?;
        track(&app, "note_updated", "blocks_appended");
        Ok(appended)
    })
    .await
}

/// `notes:move`: the note's file, under its name (numbered when taken), in another folder of
/// the vault (`""` is the root). Answers the note, and why its relative refs still point from
/// its old folder when they could not follow it.
#[tauri::command]
#[specta::specta]
pub async fn notes_move<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    new_folder: String,
) -> Result<MovedNoteView, CommandError> {
    blocking("notes_move", move || {
        let started = Instant::now();
        let open = open_vault(&app)?;
        let moved = service(&app)?
            .move_to_folder(&open, &id, &new_folder)
            .map_err(|error| failed(&error))?;
        telemetry_hooks::note_action_since(&app, &id, "moved", started);
        Ok(moved)
    })
    .await
}

/// `notes:reorder`: the paths become the hand-made order of the folder (`""` is the root).
#[tauri::command]
#[specta::specta]
pub async fn notes_reorder<R: Runtime>(
    app: AppHandle<R>,
    folder_path: String,
    note_paths: Vec<String>,
) -> Result<(), CommandError> {
    blocking("notes_reorder", move || {
        positions::reorder(&open_vault(&app)?, &folder_path, note_paths)
            .map_err(|error| failed(&error))
    })
    .await
}

/// `notes:get-all-positions`: every hand-ordered item's slot, by path.
#[tauri::command]
#[specta::specta]
pub async fn notes_get_all_positions<R: Runtime>(
    app: AppHandle<R>,
) -> Result<BTreeMap<String, i64>, CommandError> {
    blocking("notes_get_all_positions", move || {
        positions::all(&open_vault(&app)?).map_err(|error| failed(&error))
    })
    .await
}

/// `notes:get-positions`: the hand-ordered items directly in the folder (`""` is the root).
#[tauri::command]
#[specta::specta]
pub async fn notes_get_positions<R: Runtime>(
    app: AppHandle<R>,
    folder_path: String,
) -> Result<Vec<positions::FolderPosition>, CommandError> {
    blocking("notes_get_positions", move || {
        positions::in_folder(&open_vault(&app)?, &folder_path).map_err(|error| failed(&error))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn notes_get(app: AppHandle<Wry>, id: String) -> Result<Option<NoteView>, CommandError> {
    blocking("notes_get", move || {
        let started = Instant::now();
        let telemetry = services::telemetry(&app);
        let note = read::get(&open_vault(&app)?, &id, telemetry.as_deref())
            .map_err(|error| failed(&error))?;
        if note.is_some() {
            telemetry_hooks::track_note_opened(&app, telemetry_hooks::elapsed_ms(started));
        }
        Ok(note)
    })
    .await
}

/// The note as the list shows it, `None` once it is gone: a read of its row that opens nothing,
/// so it counts no `note_opened`. The note page asks once its delete and rename listeners are
/// live, for the event it may have missed before then (S14-1).
#[tauri::command]
#[specta::specta]
pub async fn notes_get_list_item(
    app: AppHandle<Wry>,
    id: String,
) -> Result<Option<NoteListItemView>, CommandError> {
    blocking("notes_get_list_item", move || {
        read::list_item(&open_vault(&app)?, &id).map_err(|error| failed(&error))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn notes_get_by_path(
    app: AppHandle<Wry>,
    path: String,
) -> Result<Option<NoteView>, CommandError> {
    blocking("notes_get_by_path", move || {
        let telemetry = services::telemetry(&app);
        read::get_by_path(&open_vault(&app)?, &path, telemetry.as_deref())
            .map_err(|error| failed(&error))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn notes_get_file(
    app: AppHandle<Wry>,
    id: String,
) -> Result<Option<FileView>, CommandError> {
    blocking("notes_get_file", move || {
        read::get_file(&open_vault(&app)?, &id).map_err(|error| failed(&error))
    })
    .await
}

/// `notes:exists`: a `.md` path, or a title a link would resolve.
#[tauri::command]
#[specta::specta]
pub async fn notes_exists(
    app: AppHandle<Wry>,
    title_or_path: String,
) -> Result<bool, CommandError> {
    blocking("notes_exists", move || {
        read::exists(&open_vault(&app)?, &title_or_path).map_err(|error| failed(&error))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn notes_list<R: Runtime>(
    app: AppHandle<R>,
    options: NoteListOptions,
) -> Result<NoteListPageView, CommandError> {
    blocking("notes_list", move || {
        read::list(&open_vault(&app)?, &options).map_err(|error| failed(&error))
    })
    .await
}

/// `notes:open-external`: the note's file in the OS's default app.
#[tauri::command]
#[specta::specta]
pub async fn notes_open_external(app: AppHandle<Wry>, id: String) -> Result<(), CommandError> {
    blocking("notes_open_external", move || {
        let path = read::file_path(&open_vault(&app)?, &id).map_err(|error| failed(&error))?;
        external::open_path(&app, &path.to_string_lossy())
    })
    .await
}

/// `notes:reveal-in-finder`: the note's file in the OS file manager.
#[tauri::command]
#[specta::specta]
pub async fn notes_reveal_in_finder(app: AppHandle<Wry>, id: String) -> Result<(), CommandError> {
    blocking("notes_reveal_in_finder", move || {
        let path = read::file_path(&open_vault(&app)?, &id).map_err(|error| failed(&error))?;
        external::reveal_path(&app, &path.to_string_lossy())
    })
    .await
}

/// `notes:set-local-only`: the note's changes stop leaving this device, or sync again. Answers
/// the note.
#[tauri::command]
#[specta::specta]
pub async fn notes_set_local_only(
    app: AppHandle<Wry>,
    id: String,
    local_only: bool,
) -> Result<NoteView, CommandError> {
    blocking("notes_set_local_only", move || {
        let telemetry = services::telemetry(&app);
        local_only::set(&open_vault(&app)?, &id, local_only, telemetry.as_deref())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `notes:get-local-only-count`.
#[tauri::command]
#[specta::specta]
pub async fn notes_get_local_only_count(app: AppHandle<Wry>) -> Result<i64, CommandError> {
    blocking("notes_get_local_only_count", move || {
        local_only::count(&open_vault(&app)?).map_err(|error| failed(&error))
    })
    .await
}

/// The links of the open vault, or the localized "no vault is open".
fn links<R: Runtime>(app: &AppHandle<R>) -> Result<NoteLinks, CommandError> {
    open_vault(app).map(|open| NoteLinks::new(&open))
}

/// The links the note makes and the notes linking to it, with the text around each link.
#[tauri::command]
#[specta::specta]
pub async fn notes_get_links(
    app: AppHandle<Wry>,
    id: String,
) -> Result<NoteLinksView, CommandError> {
    blocking("notes_get_links", move || {
        links(&app)?
            .get(&id)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// The note `title` names as a whole (no heading split), or `null`.
#[tauri::command]
#[specta::specta]
pub async fn notes_resolve_by_title(
    app: AppHandle<Wry>,
    title: String,
) -> Result<Option<LinkResolutionView>, CommandError> {
    blocking("notes_resolve_by_title", move || {
        links(&app)?
            .resolve_by_title(&title)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// Each title mapped to the note it names, or `null`: one call per editor mount.
#[tauri::command]
#[specta::specta]
pub async fn notes_resolve_titles(
    app: AppHandle<Wry>,
    titles: Vec<String>,
) -> Result<BTreeMap<String, Option<TitleMatchView>>, CommandError> {
    blocking("notes_resolve_titles", move || {
        links(&app)?
            .resolve_titles(titles)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// The note a wiki-link target names, heading half and all (`Note#Heading`), or `null`.
#[tauri::command]
#[specta::specta]
pub async fn notes_resolve_wiki_target(
    app: AppHandle<Wry>,
    target: String,
) -> Result<Option<LinkTargetView>, CommandError> {
    blocking("notes_resolve_wiki_target", move || {
        links(&app)?
            .resolve_wiki_target(&target)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// The notes that spell this note's title or an alias as plain text, with the text around
/// each mention.
#[tauri::command]
#[specta::specta]
pub async fn notes_get_unlinked_mentions(
    app: AppHandle<Wry>,
    id: String,
) -> Result<Vec<UnlinkedMentionView>, CommandError> {
    blocking("notes_get_unlinked_mentions", move || {
        Mentions::new(&open_vault(&app)?)
            .get(&id)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `notes:link-mention`: the source's `ordinal`-th unlinked mention of the target becomes a wiki
/// link to it. `false` when that mention is gone (the source changed since it was listed).
#[tauri::command]
#[specta::specta]
pub async fn notes_link_mention<R: Runtime>(
    app: AppHandle<R>,
    source_id: String,
    target_id: String,
    ordinal: u32,
) -> Result<bool, CommandError> {
    blocking("notes_link_mention", move || {
        let open = open_vault(&app)?;
        service(&app)?
            .link_mention(&open, &source_id, &target_id, ordinal as usize)
            .map_err(|error| failed(&error))
    })
    .await
}

/// `notes:edit-aliases`: names removed, then names added, in the note's or journal day's file
/// and its record. Answers the names the file holds now; the `notes:updated` comes from the
/// file's row fact.
// Generic over the runtime so a test drives it through the IPC (`tests/note_frontmatter.rs`).
#[tauri::command]
#[specta::specta]
pub async fn notes_edit_aliases<R: Runtime>(
    app: AppHandle<R>,
    input: NoteAliasEditInput,
) -> Result<NoteAliasesView, CommandError> {
    blocking("notes_edit_aliases", move || {
        let open = open_vault(&app)?;
        service(&app)?
            .edit_aliases(&open, &input)
            .map_err(|error| failed(&error))
    })
    .await
}

/// The hover card of the note `title` names, or `null`.
#[tauri::command]
#[specta::specta]
pub async fn notes_preview_by_title(
    app: AppHandle<Wry>,
    title: String,
) -> Result<Option<WikiLinkPreviewView>, CommandError> {
    blocking("notes_preview_by_title", move || {
        link_preview::preview_by_title(&open_vault(&app)?, &title).map_err(|error| failed(&error))
    })
    .await
}
