//! The file exports of `vault_desktop_write`: `notes.exportPdf` and `notes.exportHtml`, Electron's
//! `notes:export-pdf` and `notes:export-html` (`ipc/notes-handlers.ts`, reached through
//! `tools/handles-adapter.ts:668`). Export always asks the user where to write through the native
//! save dialog and refuses a caller-supplied `outputPath` (#7292). The write gate has already
//! shown the approval card, which an export always gets (`runtime::asks_every_time` reads
//! [`FILE_EXPORTS`], the list this host dispatches). The shell runs the export directly rather
//! than through `desktop_api` so the native save dialog and PDF print window are not subject to
//! the renderer RPC timeout.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use serde_json::Value;

use super::{DesktopToolHost, desktop_api, not_available};
use crate::agent::mcp::{ToolError, ToolErrorCode, ToolReply};

pub const TOOL: &str = "vault_desktop_write";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Pdf,
    Html,
}

/// The `vault_desktop_write` operations that export a note to a file, and the format each writes:
/// the one list the host dispatches ([`DesktopToolHost`]'s `desktop_write`) and the write gate
/// asks every time for.
pub const FILE_EXPORTS: [(&str, ExportFormat); 2] = [
    ("notes.exportPdf", ExportFormat::Pdf),
    ("notes.exportHtml", ExportFormat::Html),
];

/// The format a `vault_desktop_write` call exports, `None` for an operation that writes no file.
pub fn file_export(args: &Value) -> Option<ExportFormat> {
    let operation = args["operation"].as_str()?;
    FILE_EXPORTS
        .iter()
        .find(|(name, _)| *name == operation)
        .map(|(_, format)| *format)
}

/// What [`NoteExports::export`] answers.
pub type ExportReply<'a> = Pin<Box<dyn Future<Output = Result<Value, ToolError>> + Send + 'a>>;

/// The app's note export through the save dialog.
pub trait NoteExports: Send + Sync {
    /// Exports a note of the vault `vault_id` to a file the user picks in a save dialog.
    /// `input` is `ExportNoteSchema` (never carries `outputPath`). The reply is the export's
    /// result, `{ success: true, path }` or `{ success: false, code, error }`, as the export
    /// command resolves it.
    fn export(&self, vault_id: String, format: ExportFormat, input: Value) -> ExportReply<'_>;
}

impl DesktopToolHost {
    /// The note exports, over the app's save-dialog export. Without them the exports of
    /// `vault_desktop_write` are not available.
    pub fn with_note_exports(mut self, exports: Arc<dyn NoteExports>) -> Self {
        self.exports = Some(exports);
        self
    }

    pub(super) async fn desktop_write(
        &self,
        args: Value,
        window: Option<&str>,
    ) -> Result<ToolReply, ToolError> {
        let Some(format) = file_export(&args) else {
            return self.desktop_api_write(args, window).await;
        };
        let Some(exports) = self.exports.clone() else {
            return Err(not_available(TOOL));
        };
        let open = self.open_vault()?;
        let input = export_input(&args)?;
        let reply = exports.export(open.vault_id, format, input).await?;
        let mut reply = ToolReply::new(reply);
        reply.cap = Some(desktop_api::reply_cap(
            args["operation"].as_str().unwrap_or(TOOL),
        ));
        Ok(reply)
    }
}

/// The export's input object (`ExportNoteSchema`), refusing a caller-supplied `outputPath` (#7292)
/// even if a caller reaches the host or preview without passing through the MCP schema check.
pub fn export_input(args: &Value) -> Result<Value, ToolError> {
    let operation = args["operation"].as_str().unwrap_or(TOOL);
    let refuse = |what: &str| {
        ToolError::new(
            ToolErrorCode::Validation,
            format!("{operation} {what}. Nothing was run."),
        )
    };
    let Some(input) = args["args"].get(0).and_then(Value::as_object) else {
        return Err(refuse("takes one object argument"));
    };
    if input.contains_key("outputPath") {
        return Err(refuse("does not take input.outputPath"));
    }
    Ok(Value::Object(input.clone()))
}

#[cfg(test)]
#[path = "desktop_export_tests.rs"]
mod tests;
