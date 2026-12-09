//! The file exports of `vault_desktop_write`: `notes.exportPdf` and `notes.exportHtml`, Electron's
//! `notes:export-pdf` and `notes:export-html` called with the agent's `outputPath`
//! (`ipc/notes-handlers.ts:997-1123`, reached through `tools/handles-adapter.ts:668`). The write
//! gate has already shown the card, which an export always gets (`runtime::asks_every_time`
//! reads [`FILE_EXPORTS`], the list this host dispatches). The shell runs the export, since the
//! PDF prints through a webview. Every other desktop write operation runs in the turn's window
//! (`desktop_write`).

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use same_file::Handle;
use serde_json::Value;

use super::{DesktopToolHost, desktop_api, not_available};
use crate::agent::mcp::{ToolError, ToolErrorCode, ToolReply};
use crate::registry::VaultRegistry;

pub const TOOL: &str = "vault_desktop_write";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Pdf,
    Html,
}

impl ExportFormat {
    /// The extensions a file of this format may carry, lowercase.
    fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Pdf => &["pdf"],
            Self::Html => &["html", "htm"],
        }
    }
}

/// The `vault_desktop_write` operations that write a file, and the format each writes: the one
/// list the host dispatches ([`DesktopToolHost`]'s `desktop_write`) and the write gate asks every
/// time for.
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

/// The app's note export with no save dialog.
pub trait NoteExports: Send + Sync {
    /// Exports a note of the vault `vault_id` to `target`, a file it creates and never replaces.
    /// `input` is `ExportNoteSchema` without its `outputPath`. The reply is the export's result,
    /// `{ success: true, path }` or `{ success: false, code, error }`, as Electron's handler
    /// resolves it.
    fn export(
        &self,
        vault_id: String,
        format: ExportFormat,
        input: Value,
        target: PathBuf,
    ) -> ExportReply<'_>;
}

/// An export call the host runs: its input and the file it creates.
#[derive(Debug, Clone, PartialEq)]
pub struct ExportRequest {
    /// `ExportNoteSchema` without its `outputPath`.
    pub input: Value,
    /// The absolute path written: the canonical folder of `outputPath` and its file name.
    pub target: PathBuf,
}

impl DesktopToolHost {
    /// The note exports, over the app's export; `data_dir` is the app's data folder, which an
    /// export never writes into. Without them the exports of `vault_desktop_write` are not
    /// available.
    pub fn with_note_exports(mut self, exports: Arc<dyn NoteExports>, data_dir: PathBuf) -> Self {
        self.exports = Some((exports, data_dir));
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
        let Some((exports, data_dir)) = self.exports.clone() else {
            return Err(not_available(TOOL));
        };
        let open = self.open_vault()?;
        let roots = vault_roots(&open.path, self.session.registry());
        let request = export_request(&args, format, &roots, &data_dir)?;
        let reply = exports
            .export(open.vault_id, format, request.input, request.target)
            .await?;
        let mut reply = ToolReply::new(reply);
        reply.cap = Some(desktop_api::reply_cap(
            args["operation"].as_str().unwrap_or(TOOL),
        ));
        Ok(reply)
    }
}

/// The vault folders an export never writes into: the open vault and every registered one.
pub fn vault_roots(open: &Path, registry: &VaultRegistry) -> Vec<PathBuf> {
    std::iter::once(open.to_owned())
        .chain(registry.stored().into_iter().map(|vault| vault.path.into()))
        .collect()
}

/// The export's input and the file it creates. Tauri-only (#3551, #7292): Electron writes any
/// `outputPath` it is given, and opens a save dialog for a call without one. Here `outputPath` is
/// required, absolute, free of `.` and `..`, ends in the format's extension, and names a new file
/// whose folder exists and is not, nor lies under, any of `vault_roots` (the agent writes the vault
/// with its vault tools) or `data_dir` (the app's databases), compared by path and by identity.
/// The approval card shows the same target.
pub fn export_request(
    args: &Value,
    format: ExportFormat,
    vault_roots: &[PathBuf],
    data_dir: &Path,
) -> Result<ExportRequest, ToolError> {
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
    let Some(path) = input.remove("outputPath").and_then(|path| match path {
        Value::String(path) => Some(path),
        _ => None,
    }) else {
        return Err(refuse(
            "needs outputPath, the absolute path of the file to write",
        ));
    };
    let raw = Path::new(&path);
    if !raw.is_absolute() {
        return Err(refuse(
            "needs outputPath, the absolute path of the file to write",
        ));
    }
    // `Path::components` drops an inner `.`, so the segments are read as written.
    if path
        .split(['/', '\\'])
        .any(|part| part == "." || part == "..")
    {
        return Err(refuse("needs an outputPath with no . or .. in it"));
    }
    let extension = raw
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    let (Some(name), Some(parent)) = (raw.file_name(), raw.parent()) else {
        return Err(refuse("needs outputPath to name a file"));
    };
    if !extension.is_some_and(|extension| format.extensions().contains(&extension.as_str())) {
        let wanted = format.extensions().join(" or .");
        return Err(refuse(&format!("writes a .{wanted} file only")));
    }
    let Ok(folder) = std::fs::canonicalize(parent) else {
        return Err(refuse("needs outputPath in a folder that exists"));
    };
    let into_vault = "never writes into a vault; the vault tools write its notes";
    let roots: Vec<(&Path, &str)> = vault_roots
        .iter()
        .map(|root| (root.as_path(), into_vault))
        .chain([(data_dir, "never writes into the app's data folder")])
        .collect();
    let canonical = |root: &Path| std::fs::canonicalize(root).unwrap_or_else(|_| root.to_owned());
    if let Some((_, why)) = roots
        .iter()
        .find(|(root, _)| folder.starts_with(canonical(root)))
    {
        return Err(refuse(why));
    }
    // A second path to the same folder passes the prefix check: the `/System/Volumes/Data`
    // firmlink, `\\localhost\C$`, a mapped drive, a bind mount. So every folder above the target
    // is compared with each root by identity (device and inode, volume and file index).
    // A registered vault whose folder is gone holds nothing to protect; any other root that
    // cannot be opened cannot be compared, so the export is refused.
    let mut handles: Vec<(Handle, &str)> = Vec::with_capacity(roots.len());
    for (root, why) in &roots {
        match Handle::from_path(root) {
            Ok(handle) => handles.push((handle, why)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(
                    scope = "AgentExport",
                    root = %root.display(),
                    %error,
                    "cannot open a vault or the data folder to compare an export target with it"
                );
                return Err(refuse(
                    "needs every vault and the data folder to be readable",
                ));
            }
        }
    }
    for ancestor in folder.ancestors() {
        let Ok(handle) = Handle::from_path(ancestor) else {
            tracing::warn!(
                scope = "AgentExport",
                folder = %ancestor.display(),
                "cannot open a folder above an export target to compare it with the vaults"
            );
            return Err(refuse("needs outputPath in a folder it can check"));
        };
        if let Some((_, why)) = handles.iter().find(|(root, _)| *root == handle) {
            return Err(refuse(why));
        }
    }
    let target = folder.join(name);
    if std::fs::symlink_metadata(&target).is_ok() {
        return Err(refuse(
            "never replaces a file; outputPath names one that exists",
        ));
    }
    Ok(ExportRequest {
        input: Value::Object(input),
        target,
    })
}

#[cfg(test)]
#[path = "desktop_export_tests.rs"]
mod tests;
