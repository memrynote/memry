//! The filing commands of `ipc/inbox-handlers.ts` and `ipc/inbox-batch-handlers.ts` (Step 27,
//! #3544): `inbox:file`, `inbox:bulkFile` and `inbox:fileAllStale`, each over
//! `memry_desktop::services::inbox_items`' filing. A filed capture's note is made through the
//! notes service, whose row facts send the note events; after the commit the shell asks for one
//! push and sends `inbox:filed` and the tag lists' refresh.

use std::sync::Arc;

use memry_desktop::notes::import_files::PlainChecklistsOption;
use memry_desktop::services::inbox_items::{
    self, BulkFileInput, BulkResponse, DestinationKind, FileResponse, FileTarget, FilingTarget,
    ImageMode,
};
use memry_desktop::telemetry::Service;
use serde::{Deserialize, Serialize};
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
    /// The notes a `note` destination links into, in order; `noteIds` and `noteId` are the
    /// shapes before it, still accepted.
    #[serde(default)]
    #[specta(optional)]
    pub targets: Option<Vec<FilingTarget>>,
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
    let targets = destination.targets.as_deref().unwrap_or_default();
    if targets.len() > 20 {
        return Err(invalid("targets must hold at most 20 notes".to_owned()));
    }
    // `FilingTargetSchema`'s `title: z.string().min(1).max(200)`.
    let titled = |title: &str| (1..=200).contains(&title.encode_utf16().count());
    if targets
        .iter()
        .any(|target| matches!(target, FilingTarget::New { title } if !titled(title)))
    {
        return Err(invalid(
            "a staged note's title must hold 1 to 200 characters".to_owned(),
        ));
    }
    Ok(())
}

/// `trackInboxFiled`.
pub(super) fn track<R: Runtime>(app: &AppHandle<R>, filed_action: &str, success: bool) {
    let Some(telemetry) = app.try_state::<Arc<Service>>() else {
        return;
    };
    let mut event = Service::event("inbox_filed", "inbox", "filed");
    event.result = Some(if success { "success" } else { "failed" }.to_owned());
    event.dimensions = Some([("filed_action".to_owned(), filed_action.to_owned())].into());
    telemetry.track_main_event(event);
}

/// `fileItem`'s `note` targets (`domain-inbox/src/commands.ts:238`): `targets` when it holds
/// any, else `noteIds`, else `noteId`.
fn link_targets(
    targets: Option<Vec<FilingTarget>>,
    note_ids: Option<Vec<String>>,
    note_id: Option<String>,
) -> Vec<FilingTarget> {
    if let Some(targets) = targets.filter(|targets| !targets.is_empty()) {
        return targets;
    }
    let ids = match note_ids.filter(|ids| !ids.is_empty()) {
        Some(ids) => ids,
        None => note_id.filter(|id| !id.is_empty()).into_iter().collect(),
    };
    ids.into_iter()
        .map(|note_id| FilingTarget::Note { note_id })
        .collect()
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
            image_mode,
            plain_checklists,
        } = input;
        let plain = plain_checklists.unwrap_or(false);
        let open = open_vault(&app)?;
        let notes = service(&app)?;
        let items = opened(&app)?;
        let written = match destination.kind {
            DestinationKind::Folder => {
                let target = FileTarget::Folder {
                    path: destination.path.unwrap_or_default(),
                    tags: tags.unwrap_or_default(),
                };
                items.file(&notes, &open, item_id, target, plain)
            }
            DestinationKind::NewNote => {
                items.file(&notes, &open, item_id, FileTarget::NewNote, plain)
            }
            DestinationKind::Note => {
                let targets = link_targets(
                    destination.targets,
                    destination.note_ids,
                    destination.note_id,
                );
                let folder = destination.path.unwrap_or_default();
                let tags = tags.unwrap_or_default();
                items.link(
                    &notes, &open, item_id, targets, &folder, &tags, plain, image_mode,
                )
            }
        };
        let response = written.response;
        publish(&app, written.wrote);
        track(&app, "folder", response.success);
        Ok(response)
    })
    .await
}

/// `inbox:link-to-note` (`inbox-handlers.ts:169`): `linkToNote`, which is `linkToNotes` with the
/// one note, no folder and no image mode (`inbox/filing.ts:1135`), the filing `inbox:file` makes
/// for a `note` destination. A tag refusal rejects; a refused filing answers `success: false`.
/// Tracked as `filed_action: linked`, as desktop's handler does.
#[tauri::command]
#[specta::specta]
pub async fn inbox_link_to_note<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
    note_id: String,
    tags: Option<Vec<String>>,
    options: Option<PlainChecklistsOption>,
) -> Result<FileResponse, CommandError> {
    blocking("inbox_link_to_note", move || {
        let tags = tags.unwrap_or_default();
        inbox_items::check_tags(&tags).map_err(invalid)?;
        let plain = options.and_then(|o| o.plain_checklists).unwrap_or(false);
        let open = open_vault(&app)?;
        let notes = service(&app)?;
        let targets = vec![FilingTarget::Note { note_id }];
        let written = opened(&app)?.link(&notes, &open, item_id, targets, "", &tags, plain, None);
        let response = written.response;
        publish(&app, written.wrote);
        track(&app, "linked", response.success);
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
