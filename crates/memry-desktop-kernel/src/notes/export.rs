//! A note written out as a self-contained HTML file: Electron's `renderNoteForExport` and the
//! write of `notes:export-html` (`apps/desktop/src/main/ipc/notes-handlers.ts:174-203`,
//! `:1096`). The document itself comes from [`crate::export`].

use std::fs::OpenOptions;
use std::io::Write as _;
use std::path::Path;

use chrono::{DateTime, Local, NaiveDate};

use super::service::NotesService;
use super::view::NoteView;
use crate::export::{
    CustomIcon, ImageSource, NoteExport, RenderOptions, inline_export_images, render_document,
};
use crate::session::OpenVault;

/// The `ExportNoteSchema` switches the HTML reads.
#[derive(Debug, Clone, Copy)]
pub struct HtmlExport {
    /// Icon, dates and tags in the header.
    pub include_metadata: bool,
    pub include_properties: bool,
    pub include_comments: bool,
    /// Keep each task's `{task:<id>}` suffix.
    pub include_task_markers: bool,
}

/// How an export lands at its target.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportWrite {
    /// Created or replaced, as `fs.writeFile` does: the save dialog asked before replacing.
    Replace,
    /// Created only. Tauri-only (#3551, #7292): the agent names its file with no dialog, so an
    /// existing file, or a symlink as the final component, is refused (`O_EXCL`), never
    /// replaced or followed.
    CreateNew,
}

impl ExportWrite {
    /// Writes `bytes` to `target`. A refused or failed create leaves no file of its own behind.
    pub fn write(self, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
        match self {
            Self::Replace => std::fs::write(target, bytes),
            Self::CreateNew => {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(target)?;
                let written = file.write_all(bytes);
                drop(file);
                if let Err(error) = &written
                    && let Err(removed) = std::fs::remove_file(target)
                {
                    tracing::warn!(
                        scope = "export",
                        %error,
                        %removed,
                        "could not remove the export it failed to write"
                    );
                }
                written
            }
        }
    }
}

/// The local calendar date of an epoch-millisecond time, as `toLocaleDateString` prints it.
fn local_date(ms: i64) -> NaiveDate {
    DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .with_timezone(&Local)
        .date_naive()
}

impl NotesService {
    /// The note as Electron's `renderNoteForExport` gives it: rendered, its images inlined from
    /// the vault or `app_data` (the app's data folder, `memry-file`'s other root).
    pub fn note_html(
        &self,
        open: &OpenVault,
        note: &NoteView,
        export: HtmlExport,
        app_data: &Path,
    ) -> String {
        // The header asks only for a `custom:` icon, as Electron's `getCustomIcon` reads the row
        // only then. An icon that cannot be read is left out, as Electron leaves out a missing one.
        let find_custom_icon = |id: &str| match open.vault.custom_icon_list() {
            Ok(list) => list
                .icons
                .into_iter()
                .find(|icon| icon.id == id)
                .map(|icon| CustomIcon {
                    ext: icon.ext,
                    data: icon.data,
                }),
            Err(error) => {
                tracing::warn!("note export renders without its custom icon: {error}");
                None
            }
        };
        let definitions = if export.include_properties && !note.properties.is_empty() {
            match crate::vault::properties_file::read(&open.path) {
                Ok(file) => file.definitions,
                Err(error) => {
                    tracing::warn!("exporting properties without option styles: {error}");
                    Default::default()
                }
            }
        } else {
            Default::default()
        };
        let html = render_document(
            &NoteExport {
                title: &note.title,
                content: &note.content,
                icon: note.emoji.as_deref(),
                icon_color: note.icon_color.as_deref(),
                tags: &note.tags,
                created: local_date(note.created),
                modified: local_date(note.modified),
            },
            &RenderOptions {
                include_metadata: export.include_metadata,
                include_task_markers: export.include_task_markers,
                find_custom_icon: &find_custom_icon,
            },
            export
                .include_properties
                .then_some((&note.properties, &definitions)),
            export.include_comments,
        );
        inline_export_images(
            &html,
            ImageSource {
                note_path: Some(&note.path),
                note_id: Some(&note.id),
                vault_path: Some(&open.path),
                app_data: Some(app_data),
            },
        )
    }

    /// Writes the note's HTML to `target` as `write` says.
    pub fn export_html(
        &self,
        open: &OpenVault,
        note: &NoteView,
        export: HtmlExport,
        app_data: &Path,
        target: &Path,
        write: ExportWrite,
    ) -> std::io::Result<()> {
        write.write(
            target,
            self.note_html(open, note, export, app_data).as_bytes(),
        )
    }
}
