//! The link, pdf and clip capture commands of `ipc/inbox-handlers.ts` (Step 27, #3544):
//! `inbox:capture-link` (`:118-122`), `inbox:preview-link` (`:203-226`), `inbox:retry-metadata`
//! (`:196-198`), and `inbox:capture-pdf` / `inbox:capture-clip` (`:30-36`, `:133-134`), which
//! Electron answers with its `Not implemented yet` stub.
//!
//! A link capture is committed `pending` before anything is fetched. Its metadata job is queued
//! after the commit; a quit in between, or a runner that is not running, leaves a pending link
//! with no job, which the next open queues (`inbox_jobs::run::queue_unfetched_links`). A fetch
//! that fails, or a quit mid-fetch, never touches the capture's row beyond its status.

use std::sync::Arc;

use memry_desktop::services::inbox_items::{
    self, CaptureLinkInput, CaptureResponse, InboxActionResponse, InboxItems, LinkPreviewView,
};
use memry_desktop::services::inbox_jobs::{InboxJobType, InboxJobs, InboxJobsError};
use memry_desktop::session::{OpenVault, Session};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::inbox::{announce_and_sync, opened, track};
use super::notes::open_vault;
use crate::events::{
    InboxItemChanges, InboxLinkPreview, InboxMetadataCompleteEvent, InboxUpdatedEvent, broadcast,
};

/// The answer of Electron's `stubCaptureClip` and `stubCapturePdf`.
const NOT_IMPLEMENTED: &str = "Not implemented yet";

fn jobs_error(error: &InboxJobsError) -> CommandError {
    match error {
        InboxJobsError::Auth(error) => CommandError::from_core(error),
        InboxJobsError::Storage(error) => CommandError::from_core(error),
    }
}

/// `queueMetadataJob`. A job not queued is logged: the capture stays pending and the next open
/// queues it.
fn queue_metadata<R: Runtime>(app: &AppHandle<R>, open: &OpenVault, id: &str) {
    let Some(jobs) = app.try_state::<Arc<InboxJobs>>() else {
        tracing::warn!(
            scope = "Inbox",
            "no job runner: the link is fetched at the next open"
        );
        return;
    };
    if let Err(error) = jobs.enqueue(open, id, InboxJobType::MetadataScrape) {
        tracing::warn!(scope = "Inbox", %error, "a link's metadata job was not queued");
    }
}

/// `storeSocialMetadata`'s `inbox:metadata-complete`: the core wrote the post's metadata with
/// the capture, so only its title is sent.
fn social_complete<R: Runtime>(app: &AppHandle<R>, items: &InboxItems, id: &str) {
    match items.get(id.to_owned()) {
        Ok(Some(item)) => broadcast(
            app,
            InboxMetadataCompleteEvent {
                id: item.id,
                metadata: InboxLinkPreview {
                    title: Some(item.title),
                    description: None,
                    image: None,
                    thumbnail_path: None,
                },
            },
        ),
        Ok(None) => {}
        Err(error) => tracing::warn!(scope = "Inbox", %error, "a post's event was not sent"),
    }
}

/// `inbox:capture-link`: a schema refusal rejects; a write the core refuses (not a web address)
/// answers `success: false`; a duplicate of a live capture answers it unless `force`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_capture_link<R: Runtime>(
    app: AppHandle<R>,
    input: CaptureLinkInput,
) -> Result<CaptureResponse, CommandError> {
    blocking("inbox_capture_link", move || {
        inbox_items::check_capture_link(&input).map_err(|e| CommandError::from_core(&e))?;
        let open = open_vault(&app)?;
        let items = opened(&app)?;
        let response = items.capture_link(input);
        track(&app, "link", response.success);
        if let Some(item) = &response.item {
            announce_and_sync(&app, &items, &item.id);
            match item.item_type.as_str() {
                "link" => queue_metadata(&app, &open, &item.id),
                "social" => social_complete(&app, &items, &item.id),
                _ => {}
            }
        }
        Ok(response)
    })
    .await
}

/// `inbox:preview-link`: the page's preview, or the title and domain the URL gives when the
/// fetch fails. Writes nothing.
#[tauri::command]
#[specta::specta]
pub async fn inbox_preview_link<R: Runtime>(
    app: AppHandle<R>,
    url: String,
) -> Result<LinkPreviewView, CommandError> {
    let jobs = app
        .try_state::<Arc<InboxJobs>>()
        .map(|jobs| jobs.inner().clone());
    let metadata = match jobs {
        Some(jobs) => jobs.url_metadata(&url).await.ok(),
        None => None,
    };
    Ok(inbox_items::link_preview(&url, metadata))
}

/// `inbox:retry-metadata`: a capture that is gone, not a link, or has no URL answers Electron's
/// refusal; else the link is `pending` again and its job queued with attempts reset.
#[tauri::command]
#[specta::specta]
pub async fn inbox_retry_metadata<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
) -> Result<InboxActionResponse, CommandError> {
    blocking("inbox_retry_metadata", move || {
        let items = opened(&app)?;
        let refusal = items
            .retry_metadata_refusal(item_id.clone())
            .map_err(|e| CommandError::from_core(&e))?;
        if let Some(error) = refusal {
            return Ok(InboxActionResponse {
                success: false,
                error: Some(error.to_owned()),
            });
        }
        let Some(jobs) = app.try_state::<Arc<InboxJobs>>() else {
            return Ok(InboxActionResponse {
                success: false,
                error: Some("Links are not fetched: the job runner did not start".to_owned()),
            });
        };
        let open = open_vault(&app)?;
        jobs.requeue_link(&open, &item_id)
            .map_err(|e| jobs_error(&e))?;
        if let Some(supervisor) = app.state::<Session>().sync_supervisor() {
            supervisor.request_push();
        }
        broadcast(
            &app,
            InboxUpdatedEvent {
                id: item_id,
                changes: InboxItemChanges {
                    processing_status: Some("pending".to_owned()),
                    ..InboxItemChanges::default()
                },
            },
        );
        Ok(InboxActionResponse {
            success: true,
            error: None,
        })
    })
    .await
}

/// `inbox:capture-pdf`: Electron's stub; nothing is written.
#[tauri::command]
#[specta::specta]
pub async fn inbox_capture_pdf(_input: Value) -> Result<CaptureResponse, CommandError> {
    Ok(CaptureResponse::refused(NOT_IMPLEMENTED.to_owned()))
}

/// `inbox:capture-clip`: Electron's stub; nothing is written.
#[tauri::command]
#[specta::specta]
pub async fn inbox_capture_clip(_input: Value) -> Result<CaptureResponse, CommandError> {
    Ok(CaptureResponse::refused(NOT_IMPLEMENTED.to_owned()))
}
