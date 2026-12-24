//! `inbox:get-suggestions` and `inbox:track-suggestion` (Step 27, #3544;
//! `ipc/inbox-handlers.ts:144-147`), each one call of `memry_desktop::services::inbox_items`,
//! and the Move to folder dialog's `folder-view:get-folder-suggestions`
//! (`ipc/folder-view-handlers.ts:533-547`), which ranks with them.
//! None rejects, as Electron's do not: with no vault, local AI off or a failed read the
//! suggestions are none, and a feedback write that failed is logged and answers `success`.

use std::sync::Arc;

use memry_desktop::ai::features;
use memry_desktop::embedding::service::EmbeddingService;
use memry_desktop::notes::read;
use memry_desktop::services::inbox_items::{
    FolderSuggestionsResponse, InboxItems, InboxSuccess, InboxSuggestionsResponse, NoteToMove,
    TrackSuggestionInput,
};
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::settings::SettingsService;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::inbox::opened;

/// The open vault with local AI on, its inbox and the text model, or `None` when a ranking
/// answers nothing: `isAIEnabled` is off with no vault, as Electron's getter throws there.
fn ranker<R: Runtime>(
    app: &AppHandle<R>,
) -> Option<(OpenVault, InboxItems, Option<Arc<EmbeddingService>>)> {
    let open = app.state::<Session>().current()?;
    let settings = app.state::<SettingsService>();
    if !features::read(&settings, Some(&open)).is_ok_and(|ai| ai.enabled) {
        return None;
    }
    let items = opened(app)
        .inspect_err(|error| {
            tracing::error!(scope = "Inbox", ?error, "suggestions: no inbox");
        })
        .ok()?;
    let model = app
        .try_state::<Arc<EmbeddingService>>()
        .map(|model| model.inner().clone());
    Some((open, items, model))
}

/// `inbox:get-suggestions`: up to three folders, then up to three notes to link.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_suggestions<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
) -> Result<InboxSuggestionsResponse, CommandError> {
    blocking("inbox_get_suggestions", move || {
        let Some((open, items, model)) = ranker(&app) else {
            return Ok(InboxSuggestionsResponse::default());
        };
        Ok(
            items.suggestions(&open.vault.note_files(), &item_id, |text| {
                model.and_then(|model| model.embed(text))
            }),
        )
    })
    .await
}

/// `folder-view:get-folder-suggestions`: up to three folders to move the note to, never its own.
#[tauri::command]
#[specta::specta]
pub async fn folder_view_get_folder_suggestions<R: Runtime>(
    app: AppHandle<R>,
    note_id: String,
) -> Result<FolderSuggestionsResponse, CommandError> {
    blocking("folder_view_get_folder_suggestions", move || {
        let Some((open, items, model)) = ranker(&app) else {
            return Ok(FolderSuggestionsResponse::default());
        };
        let note = match read::get(&open, &note_id, None) {
            Ok(Some(note)) => note,
            Ok(None) => return Ok(FolderSuggestionsResponse::default()),
            Err(error) => {
                tracing::error!(scope = "FolderView", ?error, "folder suggestions: no note");
                return Ok(FolderSuggestionsResponse::default());
            }
        };
        let moving = NoteToMove {
            path: &note.path,
            title: &note.title,
            content: &note.content,
            tags: &note.tags,
        };
        Ok(
            items.note_folder_suggestions(&open.vault.note_files(), moving, |text| {
                model.and_then(|model| model.embed(text))
            }),
        )
    })
    .await
}

/// `inbox:track-suggestion`: records whether the user filed where the top suggestion pointed.
#[tauri::command]
#[specta::specta]
pub async fn inbox_track_suggestion<R: Runtime>(
    app: AppHandle<R>,
    input: TrackSuggestionInput,
) -> Result<InboxSuccess, CommandError> {
    blocking("inbox_track_suggestion", move || {
        Ok(match opened(&app) {
            Ok(items) => items.track_suggestion(input),
            Err(error) => {
                tracing::error!(
                    scope = "Inbox",
                    ?error,
                    "failed to track suggestion feedback"
                );
                InboxSuccess { success: true }
            }
        })
    })
    .await
}
