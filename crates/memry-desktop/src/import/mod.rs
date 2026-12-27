//! Imports from other apps (Step 32, #3549): Electron's framework
//! (`apps/desktop/src/main/import/{types,registry,runner,import-context}.ts`) and the importers
//! with their mappers (`packages/importers/src/<source>/`).
//!
//! An [`Importer`] reads the files a person picked, reports what it does through the
//! [`ImportContext`] and hands every write to an [`ImportSink`]. The [`runner`] runs one import
//! at a time per vault on a blocking thread, throttles its progress and writes the activity log
//! line. The importers agree with Electron's through the vectors in
//! `packages/contracts/test-vectors/importers/`, which
//! `apps/desktop/src/main/import/__vectors__/importer-vectors.test.ts` records from the
//! TypeScript importers and `tests/importer_vectors.rs` replays here.

pub mod apple_journal;
pub mod apple_notes;
pub mod assets;
pub mod bear;
pub mod checklist;
pub mod context;
pub mod core_sink;
pub mod csv;
pub mod csv_lex;
pub mod enex;
pub mod evernote;
pub mod google_keep;
pub mod html;
pub mod html_md;
pub mod imported_note;
pub mod markdown;
pub mod messages;
pub mod noteplan;
pub mod notion;
pub mod obsidian_tasks;
pub mod onenote;
pub mod raindrop;
pub mod registry;
pub mod remote;
pub mod roam;
pub mod runner;
pub mod sink;
pub use crate::shell::source_paths;
pub mod task_writes;
pub(crate) mod text_stream;
pub mod ticktick;
pub mod todoist;
pub mod zip;

use std::fs::{File, OpenOptions};
use std::io::{self, Read};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio_util::sync::CancellationToken;

pub use context::{
    FailedItem, ImportContext, ImportPhase, ImportProgress, ImportSummary, SkippedGroup,
};
pub use messages::{ImportMessage, ImportText};
pub use registry::Registry;
pub use sink::{
    BookmarkMetadata, ImportSink, ImportedBookmark, ImportedJournalEntry, ImportedNote,
    ImportedProjectTask, ImportedRepeat, ImportedStatus, ImportedTask, ImportedTickTickTask,
    JournalEntry, MonthlyRepeat, ProjectStatus, RepeatEnd, RepeatFrequency, SinkError, StatusKind,
};

/// The largest source file an importer reads into memory. Electron read any size; a larger file
/// fails its item before it is read.
pub const MAX_SOURCE_BYTES: u64 = 100 * 1024 * 1024;

/// Bytes of note files one zip scan reads and holds until the import ends. Google Keep caps a
/// note at 20,000 characters (at most about 80 KB of JSON), so this holds over 6,500 notes of
/// maximal length and far more of the usual few KB; Electron held any amount.
pub const MAX_NOTE_JSON_BYTES: u64 = 512 * 1024 * 1024;

/// The memory one run's plans may take, summed over every picked file, for an importer that
/// plans every file before its first write (Raindrop, Todoist, TickTick). It holds about 300,000 items of a
/// typical size; Electron had no bound.
pub const MAX_PLANNED_BYTES: usize = 512 * 1024 * 1024;

/// What a warning costs a plan besides its text.
pub(crate) const WARNING_COST: usize = 256;

/// The titles a preview group samples.
pub(crate) const SAMPLE_MAX: usize = 5;

/// The bytes one run's plans may still take, and the text a file fails with when its plan does not
/// fit. Raindrop, Todoist and TickTick plan every picked file before the first write, so one
/// budget spans the run.
#[derive(Clone, Copy)]
pub(crate) struct Budget {
    left: usize,
    too_many: &'static str,
}

impl Budget {
    pub(crate) fn new(left: usize, too_many: &'static str) -> Self {
        Self { left, too_many }
    }

    /// Takes `cost`; past what is left it takes nothing and returns the failure text.
    pub(crate) fn charge(&mut self, cost: usize) -> Result<(), &'static str> {
        self.left = self.left.checked_sub(cost).ok_or(self.too_many)?;
        Ok(())
    }
}

/// A message with neither a code nor params.
pub(crate) fn message(text: String) -> ImportMessage {
    ImportMessage {
        code: None,
        message: text,
        params: None,
    }
}

/// One count of a preview group.
pub(crate) fn count(label_key: &str, value: usize) -> PreviewCount {
    PreviewCount {
        label_key: label_key.to_owned(),
        value,
    }
}

/// `ImportInput`: the picked paths and the importer's own options.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportInput {
    pub source_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Map<String, Value>>,
}

/// `ImporterMeta.fileSpec`: what the picker offers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileSpec {
    pub label: String,
    pub extensions: Vec<String>,
    pub allow_multiple: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_directory: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choose_label_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_hint_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// `ImporterMeta`: one row of the Settings import catalog.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImporterMeta {
    pub id: String,
    pub name: String,
    pub description_key: String,
    pub file_spec: FileSpec,
    pub supports_preview: bool,
    pub account_based: bool,
}

/// `ImportPreviewGroup.counts[]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCount {
    pub label_key: String,
    pub value: usize,
}

/// `ImportPreviewGroup`: what one file or project would import.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewGroup {
    pub label: String,
    pub counts: Vec<PreviewCount>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_titles: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<ImportText>>,
    /// Set when the group could not be read; the other groups still preview.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<ImportText>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct ImportPreview {
    pub groups: Vec<PreviewGroup>,
}

#[derive(Debug, thiserror::Error)]
pub enum ImportError {
    #[error("Unknown importer: {0}")]
    UnknownImporter(String),
    #[error("Importer \"{0}\" has no preview")]
    NoPreview(String),
    #[error("Importer \"{0}\" already registered")]
    AlreadyRegistered(String),
    /// A run or preview with this `importId` is still in flight; the new one is refused, so a
    /// cancel keeps reaching the first.
    #[error("Import \"{0}\" is already running")]
    DuplicateImport(String),
    /// The whole run failed: a folder of the selection could not be listed, say.
    #[error(transparent)]
    Io(#[from] io::Error),
    /// The run was refused or failed with a sentence for the user (Readwise's).
    #[error("{0}")]
    Refused(String),
    /// The importer's thread panicked; nothing after the panic was imported.
    #[error("the import stopped unexpectedly")]
    Crashed,
}

/// One source of imports (`Importer` of `types.ts`).
pub trait Importer: Send + Sync {
    fn meta(&self) -> ImporterMeta;

    /// Reads the input and reports what a run would import, writing nothing. Only an importer
    /// whose meta says `supports_preview` overrides it.
    fn preview(
        &self,
        _input: &ImportInput,
        _cancel: &CancellationToken,
    ) -> Result<ImportPreview, ImportError> {
        Err(ImportError::NoPreview(self.meta().id))
    }

    /// Imports. A failed item goes to `ctx.report_failed` and the run goes on; `Err` is a run
    /// that could not go on. Returns early, with what it did so far, once `ctx` is cancelled.
    fn run(
        &self,
        input: &ImportInput,
        ctx: &mut ImportContext,
        sink: &dyn ImportSink,
    ) -> Result<(), ImportError>;
}

/// Opens a regular file for reading, with its size. Anything else (a FIFO, a device, a
/// directory) is refused from the open handle before a read: a FIFO blocks the read until a
/// writer comes, holding the run and its vault, and `/dev/zero` never ends. The open itself
/// does not block on a FIFO (`O_NONBLOCK`, which a regular file ignores).
pub(crate) fn open_regular(path: &Path) -> io::Result<(File, u64)> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Not a regular file",
        ));
    }
    Ok((file, meta.len()))
}

/// Reads a source file as text the way Node's `readFile(path, 'utf8')` does (malformed UTF-8
/// becomes U+FFFD), refusing one over [`MAX_SOURCE_BYTES`] before it is read, and one that is
/// not a regular file ([`open_regular`]).
pub fn read_source_text(path: &Path) -> io::Result<String> {
    read_text_capped(path, MAX_SOURCE_BYTES)
}

/// [`read_source_text`] with its own cap, for a source whose files are larger by nature.
pub(crate) fn read_text_capped(path: &Path, cap: u64) -> io::Result<String> {
    let too_large = || io::Error::other(format!("File is larger than {} MB", cap / (1024 * 1024)));
    let (file, size) = open_regular(path)?;
    if size > cap {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    // A file that grew since the open is still cut off at the cap.
    file.take(cap + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > cap {
        return Err(too_large());
    }
    Ok(match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => String::from_utf8_lossy(error.as_bytes()).into_owned(),
    })
}

/// `path.basename` of a picked path, for item labels.
pub(crate) fn base_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}
