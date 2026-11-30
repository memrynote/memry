//! `inbox:get-suggestions` and `inbox:track-suggestion` (Step 27, #3544;
//! `ipc/inbox-handlers.ts:144-147`), each one call of `memry_desktop::services::inbox_items`.
//! Neither rejects, as Electron's do not: with no vault, local AI off or a failed read the
//! suggestions are none, and a feedback write that failed is logged and answers `success`.

use std::sync::Arc;

use memry_desktop::ai::features;
use memry_desktop::embedding::service::EmbeddingService;
use memry_desktop::services::inbox_items::{
    InboxSuccess, InboxSuggestionsResponse, TrackSuggestionInput,
};
use memry_desktop::session::Session;
use memry_desktop::settings::SettingsService;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::inbox::opened;

/// `inbox:get-suggestions`: up to three folders, then up to three notes to link.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_suggestions<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
) -> Result<InboxSuggestionsResponse, CommandError> {
    blocking("inbox_get_suggestions", move || {
        // `isAIEnabled`: off with no vault, as Electron's getter throws there.
        let Some(open) = app.state::<Session>().current() else {
            return Ok(InboxSuggestionsResponse::default());
        };
        let settings = app.state::<SettingsService>();
        if !features::read(&settings, Some(&open)).is_ok_and(|ai| ai.enabled) {
            return Ok(InboxSuggestionsResponse::default());
        }
        let items = match opened(&app) {
            Ok(items) => items,
            Err(error) => {
                tracing::error!(scope = "Inbox", ?error, "filing suggestions: no inbox");
                return Ok(InboxSuggestionsResponse::default());
            }
        };
        let model = app
            .try_state::<Arc<EmbeddingService>>()
            .map(|model| model.inner().clone());
        Ok(
            items.suggestions(&open.vault.note_files(), &item_id, |text| {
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
