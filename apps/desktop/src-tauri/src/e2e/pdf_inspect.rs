//! `e2e_pdf_inspect`: a printed export read back through the app's own PDF worker, the
//! `memry-ml-worker` sidecar the app ships (#3551). The measurements are
//! `memry_desktop::e2e::pdf_inspect`.

mod fidelity;

use std::path::PathBuf;
use std::sync::Arc;

use memry_desktop::e2e::pdf_inspect::{self, PdfInspection};
use memry_desktop::services::file_text::WorkerHandle;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::error::{CommandError, ErrorKind};

#[derive(Serialize)]
pub struct Inspection {
    #[serde(flatten)]
    inspection: PdfInspection,
    mismatches: Option<Vec<String>>,
}

/// Every page of the PDF at `path`: size, text, ink margins and pixel ratios. With `render_dir`,
/// each page's 72 DPI render is written there as `page-<n>.png`.
#[tauri::command]
pub async fn e2e_pdf_inspect<R: Runtime>(
    app: AppHandle<R>,
    path: PathBuf,
    render_dir: Option<PathBuf>,
    baseline: Option<fidelity::Case>,
) -> Result<Inspection, CommandError> {
    let worker = app
        .try_state::<Arc<WorkerHandle>>()
        .ok_or_else(|| {
            CommandError::new(
                ErrorKind::Internal,
                "no_pdf_worker",
                "the app has no PDF worker",
            )
        })?
        .inner()
        .clone();
    let failed = |error: String| CommandError::new(ErrorKind::Internal, "pdf_inspect", error);
    tauri::async_runtime::spawn_blocking(move || {
        let doc = worker
            .open_pdf(&path)
            .map_err(|error| failed(error.to_string()))?;
        // Closed on every path, so a failed inspection leaves no document open in the shared
        // worker; the inspection's error wins over the close's.
        let inspection = pdf_inspect::inspect(&doc, render_dir.as_deref()).map_err(failed);
        let closed = doc.close().map_err(|error| failed(error.to_string()));
        let inspection = inspection?;
        closed?;
        let mismatches = baseline
            .map(|case| case.compare(&inspection.pages))
            .transpose()
            .map_err(failed)?;
        Ok(Inspection {
            inspection,
            mismatches,
        })
    })
    .await
    .map_err(|error| CommandError::new(ErrorKind::Internal, "task_failed", error.to_string()))?
}
