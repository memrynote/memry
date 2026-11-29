//! The filing commands of `ipc/inbox-handlers.ts` and `ipc/inbox-batch-handlers.ts` (Step 27,
//! #3544): `inbox:file`, `inbox:bulkFile` and `inbox:fileAllStale`, each over
//! `memry_desktop::services::inbox_items`' filing. A filed capture's note is made through the
//! notes service, whose row facts send the note events; after the commit the shell asks for one
//! push and sends `inbox:filed` and the tag lists' refresh.

use std::sync::Arc;

use memry_desktop::services::inbox_items::{
    self, BulkFileInput, BulkResponse, DestinationKind, FileResponse, FileTarget,
};
use memry_desktop::telemetry::Service;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::{CommandError, ErrorKind};
use super::inbox::opened;
use super::inbox_batch::finish;
use super::inbox_crud::publish;
use super::notes::{open_vault, service};

/// `FileItemSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileItemInput {
    pub item_id: String,
    pub destination: FileDestination,
    #[serde(default)]
    #[specta(optional)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub image_mode: Option<ImageMode>,
    #[serde(default)]
    #[specta(optional)]
    pub plain_checklists: Option<bool>,
}

/// `FileItemSchema.destination`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileDestination {
    #[serde(rename = "type")]
    pub kind: DestinationKind,
    #[serde(default)]
    #[specta(optional)]
    pub path: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub note_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub note_ids: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub note_title: Option<String>,
    /// `FilingTargetSchema` items, read by the link-to-notes filing.
    #[serde(default)]
    #[specta(optional)]
    pub targets: Option<Vec<Value>>,
}

/// `imageMode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ImageMode {
    Embed,
    Link,
}

fn invalid(what: String) -> CommandError {
    CommandError::new(ErrorKind::Invalid, "invalid_input", what)
}

fn check_file_item(input: &FileItemInput) -> Result<(), CommandError> {
    inbox_items::check_tags(input.tags.as_deref().unwrap_or_default()).map_err(invalid)?;
    let destination = &input.destination;
    if destination
        .note_title
        .as_deref()
        .is_some_and(|title| title.encode_utf16().count() > 200)
    {
        return Err(invalid(
            "noteTitle must be at most 200 characters".to_owned(),
        ));
    }
    if destination.targets.as_ref().is_some_and(|t| t.len() > 20) {
        return Err(invalid("targets must hold at most 20 notes".to_owned()));
    }
    Ok(())
}

/// `trackInboxFiled`.
fn track<R: Runtime>(app: &AppHandle<R>, filed_action: &str, success: bool) {
    let Some(telemetry) = app.try_state::<Arc<Service>>() else {
        return;
    };
    let mut event = Service::event("inbox_filed", "inbox", "filed");
    event.result = Some(if success { "success" } else { "failed" }.to_owned());
    event.dimensions = Some([("filed_action".to_owned(), filed_action.to_owned())].into());
    telemetry.track_main_event(event);
}

/// `inbox:file`: a schema refusal rejects; a refused filing answers `success: false`.
/// Tracked as desktop's handler does, `filed_action: folder` for every destination.
#[tauri::command]
#[specta::specta]
pub async fn inbox_file<R: Runtime>(
    app: AppHandle<R>,
    input: FileItemInput,
) -> Result<FileResponse, CommandError> {
    blocking("inbox_file", move || {
        check_file_item(&input)?;
        let FileItemInput {
            item_id,
            destination,
            tags,
            plain_checklists,
            ..
        } = input;
        let target = match destination.kind {
            DestinationKind::Folder => FileTarget::Folder {
                path: destination.path.unwrap_or_default(),
                tags: tags.unwrap_or_default(),
            },
            DestinationKind::NewNote => FileTarget::NewNote,
            DestinationKind::Note => {
                let named = destination.targets.is_some_and(|t| !t.is_empty())
                    || destination.note_ids.is_some_and(|ids| !ids.is_empty())
                    || destination.note_id.is_some_and(|id| !id.is_empty());
                let response = FileResponse::refused(if named {
                    "Filing into a note is not available yet"
                } else {
                    "At least one note ID required for linking"
                });
                track(&app, "folder", false);
                return Ok(response);
            }
        };
        let open = open_vault(&app)?;
        let notes = service(&app)?;
        let written = opened(&app)?.file(
            &notes,
            &open,
            item_id,
            target,
            plain_checklists.unwrap_or(false),
        );
        let response = written.response;
        publish(&app, written.wrote);
        track(&app, "folder", response.success);
        Ok(response)
    })
    .await
}

/// `inbox:bulkFile`: a schema refusal rejects; a destination other than a folder answers
/// `success: false`; each id is filed on its own.
#[tauri::command]
#[specta::specta]
pub async fn inbox_bulk_file<R: Runtime>(
    app: AppHandle<R>,
    input: BulkFileInput,
) -> Result<BulkResponse, CommandError> {
    blocking("inbox_bulk_file", move || {
        inbox_items::check_bulk_file(&input).map_err(invalid)?;
        let open = open_vault(&app)?;
        let notes = service(&app)?;
        let written = opened(&app)?.bulk_file(&notes, &open, input);
        Ok(finish(
            &app,
            written,
            Some(("inbox_filed", "filed")),
            "bulk",
        ))
    })
    .await
}

/// `inbox:fileAllStale`: every stale capture into `Unsorted`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_file_all_stale<R: Runtime>(
    app: AppHandle<R>,
) -> Result<BulkResponse, CommandError> {
    blocking("inbox_file_all_stale", move || {
        let open = open_vault(&app)?;
        let notes = service(&app)?;
        let written = opened(&app)?.file_all_stale(&notes, &open);
        Ok(finish(
            &app,
            written,
            Some(("inbox_filed", "filed")),
            "stale_sweep",
        ))
    })
    .await
}
