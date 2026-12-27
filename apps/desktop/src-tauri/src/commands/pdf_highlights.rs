//! Tauri commands for canonical PDF highlights (`pdf_highlights_*`, #1726, #6322).
//!
//! Thin adapters only: parse arguments, call one `memry_desktop::pdf_highlights`
//! service method inside `spawn_blocking`, map errors, and broadcast
//! [`PdfHighlightChangedEvent`] after writes commit.

use std::sync::Arc;

use memry_desktop::pdf_highlights::{
    self, PdfHighlightCreateInput, PdfHighlightListInput, PdfHighlightRecolorInput,
    PdfHighlightReferenceView, PdfHighlightRelocateInput, PdfHighlightResolveSourceInput,
    PdfHighlightResolvedSourceView, PdfHighlightSearchHitView, PdfHighlightServiceError,
    PdfHighlightSetCommentInput, PdfHighlightSetLocalOnlyInput, PdfHighlightSidecarReportView,
    PdfHighlightSourceInput, PdfHighlightSourceKindView, PdfHighlightSourceLocalOnlyResultView,
    PdfHighlightSourcePrivacyView, PdfHighlightSyncScopeSummaryView, PdfHighlightUsageView,
    PdfHighlightView,
};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::{CommandError, ErrorKind};
use super::notes::open_vault;
use crate::events::{PdfHighlightChangeReason, PdfHighlightChangedEvent, broadcast};

fn store<R: Runtime>(app: &AppHandle<R>) -> Arc<DeviceIdentityStore> {
    app.state::<Arc<DeviceIdentityStore>>().inner().clone()
}

fn map_error(error: PdfHighlightServiceError) -> CommandError {
    match error {
        PdfHighlightServiceError::Auth(err) => CommandError::from_core(&err),
        PdfHighlightServiceError::Storage(err) => CommandError::from_core(&err),
        PdfHighlightServiceError::Invalid(message) => {
            CommandError::new(ErrorKind::Invalid, "invalid_pdf_highlight", message)
        }
    }
}

fn announce<R: Runtime>(
    app: &AppHandle<R>,
    reason: PdfHighlightChangeReason,
    highlight_id: Option<String>,
    source_kind: Option<PdfHighlightSourceKindView>,
    source_id: Option<String>,
) {
    broadcast(
        app,
        PdfHighlightChangedEvent {
            reason,
            highlight_id,
            source_kind,
            source_id,
        },
    );
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_resolve_source<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightResolveSourceInput,
) -> Result<PdfHighlightResolvedSourceView, CommandError> {
    blocking("pdf_highlights_resolve_source", move || {
        pdf_highlights::resolve_source(&open_vault(&app)?, store(&app), input).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_list<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightListInput,
) -> Result<Vec<PdfHighlightView>, CommandError> {
    blocking("pdf_highlights_list", move || {
        pdf_highlights::list(&open_vault(&app)?, store(&app), input).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_get<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<Option<PdfHighlightView>, CommandError> {
    blocking("pdf_highlights_get", move || {
        pdf_highlights::get(&open_vault(&app)?, store(&app), id).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_resolve_reference<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<PdfHighlightReferenceView, CommandError> {
    blocking("pdf_highlights_resolve_reference", move || {
        pdf_highlights::resolve_reference(&open_vault(&app)?, store(&app), id).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_create<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightCreateInput,
) -> Result<PdfHighlightView, CommandError> {
    blocking("pdf_highlights_create", move || {
        let created =
            pdf_highlights::create(&open_vault(&app)?, store(&app), input).map_err(map_error)?;
        announce(
            &app,
            PdfHighlightChangeReason::Created,
            Some(created.id.clone()),
            Some(created.source_kind),
            Some(created.source_id.clone()),
        );
        Ok(created)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_recolor<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightRecolorInput,
) -> Result<PdfHighlightView, CommandError> {
    blocking("pdf_highlights_recolor", move || {
        let updated =
            pdf_highlights::recolor(&open_vault(&app)?, store(&app), input).map_err(map_error)?;
        announce(
            &app,
            PdfHighlightChangeReason::Recolored,
            Some(updated.id.clone()),
            Some(updated.source_kind),
            Some(updated.source_id.clone()),
        );
        Ok(updated)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_set_comment<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightSetCommentInput,
) -> Result<PdfHighlightView, CommandError> {
    blocking("pdf_highlights_set_comment", move || {
        let updated = pdf_highlights::set_comment(&open_vault(&app)?, store(&app), input)
            .map_err(map_error)?;
        announce(
            &app,
            PdfHighlightChangeReason::CommentUpdated,
            Some(updated.id.clone()),
            Some(updated.source_kind),
            Some(updated.source_id.clone()),
        );
        Ok(updated)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_soft_delete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<PdfHighlightView, CommandError> {
    blocking("pdf_highlights_soft_delete", move || {
        let deleted =
            pdf_highlights::soft_delete(&open_vault(&app)?, store(&app), id).map_err(map_error)?;
        announce(
            &app,
            PdfHighlightChangeReason::Deleted,
            Some(deleted.id.clone()),
            Some(deleted.source_kind),
            Some(deleted.source_id.clone()),
        );
        Ok(deleted)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_undo_delete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<PdfHighlightView, CommandError> {
    blocking("pdf_highlights_undo_delete", move || {
        let restored =
            pdf_highlights::undo_delete(&open_vault(&app)?, store(&app), id).map_err(map_error)?;
        announce(
            &app,
            PdfHighlightChangeReason::Restored,
            Some(restored.id.clone()),
            Some(restored.source_kind),
            Some(restored.source_id.clone()),
        );
        Ok(restored)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_relocate<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightRelocateInput,
) -> Result<PdfHighlightView, CommandError> {
    blocking("pdf_highlights_relocate", move || {
        let updated =
            pdf_highlights::relocate(&open_vault(&app)?, store(&app), input).map_err(map_error)?;
        announce(
            &app,
            PdfHighlightChangeReason::Relocated,
            Some(updated.id.clone()),
            Some(updated.source_kind),
            Some(updated.source_id.clone()),
        );
        Ok(updated)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_source_privacy<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightSourceInput,
) -> Result<PdfHighlightSourcePrivacyView, CommandError> {
    blocking("pdf_highlights_source_privacy", move || {
        pdf_highlights::source_privacy(&open_vault(&app)?, store(&app), input).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_sync_enable_scope<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightSourceInput,
) -> Result<PdfHighlightSyncScopeSummaryView, CommandError> {
    blocking("pdf_highlights_sync_enable_scope", move || {
        pdf_highlights::sync_enable_scope(&open_vault(&app)?, store(&app), input).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_set_source_local_only<R: Runtime>(
    app: AppHandle<R>,
    input: PdfHighlightSetLocalOnlyInput,
) -> Result<PdfHighlightSourceLocalOnlyResultView, CommandError> {
    blocking("pdf_highlights_set_source_local_only", move || {
        let source_kind = input.source_kind;
        let source_id = input.source_id.clone();
        let result = pdf_highlights::set_source_local_only(&open_vault(&app)?, store(&app), input)
            .map_err(map_error)?;
        if result.changed {
            announce(
                &app,
                PdfHighlightChangeReason::PrivacyChanged,
                None,
                Some(source_kind),
                Some(source_id),
            );
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_search<R: Runtime>(
    app: AppHandle<R>,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<PdfHighlightSearchHitView>, CommandError> {
    blocking("pdf_highlights_search", move || {
        pdf_highlights::search(&open_vault(&app)?, store(&app), query, limit).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_used_in<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<PdfHighlightUsageView, CommandError> {
    blocking("pdf_highlights_used_in", move || {
        pdf_highlights::used_in(&open_vault(&app)?, store(&app), id).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pdf_highlights_reconcile_sidecars<R: Runtime>(
    app: AppHandle<R>,
) -> Result<PdfHighlightSidecarReportView, CommandError> {
    blocking("pdf_highlights_reconcile_sidecars", move || {
        let report = pdf_highlights::reconcile_sidecars(&open_vault(&app)?, store(&app))
            .map_err(map_error)?;
        if report.highlights_applied > 0 {
            announce(&app, PdfHighlightChangeReason::Reconciled, None, None, None);
        }
        Ok(report)
    })
    .await
}
