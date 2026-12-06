//! The file exports of `vault_desktop_write`: `notes.exportPdf` and `notes.exportHtml`, Electron's
//! `notes:export-pdf` and `notes:export-html` called with the agent's `outputPath`
//! (`ipc/notes-handlers.ts:997-1123`, reached through `tools/handles-adapter.ts:668`). The write
//! gate has already shown the card, which an export always gets (`runtime::asks_every_time`).
//! The shell runs the export, since the PDF prints through a webview. Every other desktop write
//! operation is not ported yet.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use serde_json::Value;

use super::{DesktopToolHost, not_available};
use crate::agent::mcp::{ToolError, ToolErrorCode, ToolReply};

pub const TOOL: &str = "vault_desktop_write";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Pdf,
    Html,
}

/// What [`NoteExports::export`] answers.
pub type ExportReply<'a> = Pin<Box<dyn Future<Output = Result<Value, ToolError>> + Send + 'a>>;

/// The app's note export with no save dialog.
pub trait NoteExports: Send + Sync {
    /// Exports a note of the vault `vault_id` to `target`. `input` is `ExportNoteSchema` without
    /// its `outputPath`. The reply is the export's result, `{ success: true, path }` or
    /// `{ success: false, code, error }`, as Electron's handler resolves it.
    fn export(
        &self,
        vault_id: String,
        format: ExportFormat,
        input: Value,
        target: PathBuf,
    ) -> ExportReply<'_>;
}

impl DesktopToolHost {
    /// The note exports, over the app's export; without them `vault_desktop_write` is not
    /// available.
    pub fn with_note_exports(mut self, exports: Arc<dyn NoteExports>) -> Self {
        self.exports = Some(exports);
        self
    }

    pub(super) async fn desktop_write(&self, args: Value) -> Result<ToolReply, ToolError> {
        let format = match args["operation"].as_str() {
            Some("notes.exportPdf") => ExportFormat::Pdf,
            Some("notes.exportHtml") => ExportFormat::Html,
            _ => return Err(not_available(TOOL)),
        };
        let Some(exports) = self.exports.clone() else {
            return Err(not_available(TOOL));
        };
        let open = self.open_vault()?;
        let (input, target) = request(&args)?;
        let reply = exports.export(open.vault_id, format, input, target).await?;
        Ok(ToolReply::new(reply))
    }
}

/// The export's input and the file it writes. Tauri-only (#3551): `outputPath` is required and
/// absolute. Electron opens a save dialog for an agent call without one, and resolves a relative
/// one against the app's working directory.
fn request(args: &Value) -> Result<(Value, PathBuf), ToolError> {
    let operation = args["operation"].as_str().unwrap_or(TOOL);
    let refuse = |what: &str| {
        ToolError::new(
            ToolErrorCode::Validation,
            format!("{operation} {what}. Nothing was run."),
        )
    };
    let Some(mut input) = args["args"].get(0).and_then(Value::as_object).cloned() else {
        return Err(refuse("takes one object argument"));
    };
    let target = input
        .remove("outputPath")
        .and_then(|path| path.as_str().map(PathBuf::from))
        .filter(|path| path.is_absolute())
        .ok_or_else(|| refuse("needs outputPath, the absolute path of the file to write"))?;
    Ok((Value::Object(input), target))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::request;

    #[test]
    fn the_input_is_the_schema_without_its_absolute_output_path() {
        let target = std::env::temp_dir().join("plan.pdf");
        let call = json!({
            "operation": "notes.exportPdf",
            "args": [{ "noteId": "n1", "pageSize": "A4", "outputPath": target }],
        });
        let (input, path) = request(&call).unwrap();
        assert_eq!(input, json!({ "noteId": "n1", "pageSize": "A4" }));
        assert_eq!(path, target);
    }

    #[test]
    fn a_missing_or_relative_output_path_runs_nothing() {
        for args in [
            json!([{ "noteId": "n1" }]),
            json!([{ "noteId": "n1", "outputPath": "plan.html" }]),
            json!([]),
        ] {
            let call = json!({ "operation": "notes.exportHtml", "args": args });
            let error = request(&call).unwrap_err();
            assert!(
                error.message.ends_with("Nothing was run."),
                "{}",
                error.message
            );
        }
    }
}
