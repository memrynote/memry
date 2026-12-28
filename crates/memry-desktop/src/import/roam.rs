//! The Roam Research importer: `apps/desktop/src/main/import/roam/roam-importer.ts`.
//!
//! Each picked `.json` file is a Roam graph export, an array of pages. Files stream one typed
//! page at a time via `serde_json::from_reader` (`BufReader<File>`), so neither the raw JSON
//! text nor an untyped DOM is buffered in memory. Pass 1 validates every file, page shape, and
//! base budget while collecting only referenced `((uid))` keys; Pass 2 (when references exist)
//! indexes only those referenced blocks and verifies expanded budget before any note is written;
//! Pass 3 streams each page directly into `sink.create_note`. Roam exports carry no attachments:
//! Firebase image URLs stay inline as links, as in Electron.

mod map;
mod seeds;
mod stream;
mod stream_map;

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

pub use map::{
    MapError, NotePlan, map_pages, parse_daily_note_title, quoted_bytes_scrubbed, scrub_markup,
    split_title_path, template_bytes_scanned,
};

use self::stream::{FileStreamOutcome, stream_roam_file};
use self::stream_map::{
    Budget, build_note_plan, collect_referenced_blocks, finalize_quoted, scan_page,
};
use super::messages::{importing_item, status};
use super::{
    FileSpec, ImportContext, ImportError, ImportInput, ImportPhase, ImportSink, ImportedNote,
    Importer, ImporterMeta, MAX_SOURCE_BYTES,
};

/// The most note body text one run maps. Electron had no bound: a block referenced from many
/// blocks, or a deep outline of empty blocks, grows far past the export that holds it.
pub const MAX_MAPPED_BYTES: usize = 256 * 1024 * 1024;
/// The most export text one run reads across every picked file. Electron had no bound.
pub const MAX_TOTAL_SOURCE_BYTES: usize = 128 * 1024 * 1024;

const NOT_ROAM: &str = "Not a Roam JSON export (expected an array of pages)";
/// Node's `JSON.parse` message names the token; this one does not.
const INVALID_JSON: &str = "Invalid JSON";
pub const UNSAFE_FOLDER: &str = "The page title names a folder outside the Roam folder";

/// A `.` or `..` folder segment, split on either separator, would place the note outside
/// `Roam`. Electron joined it into the path as written.
pub fn climbs_out(folder: &str) -> bool {
    folder
        .split(['/', '\\'])
        .any(|segment| segment == "." || segment == "..")
}

fn total_cap_error() -> ImportError {
    io::Error::other(format!(
        "The picked Roam files hold more than {} MB. Import fewer files at a time.",
        MAX_TOTAL_SOURCE_BYTES / (1024 * 1024)
    ))
    .into()
}

fn map_error_to_import(error: MapError) -> Option<ImportError> {
    match error {
        MapError::Cancelled => None,
        MapError::Shape(reason) => Some(io::Error::new(io::ErrorKind::InvalidData, reason).into()),
        MapError::TooLarge => Some(
            io::Error::other(format!(
                "The Roam export expands past {} MB of notes",
                MAX_MAPPED_BYTES / (1024 * 1024)
            ))
            .into(),
        ),
    }
}

pub struct RoamImporter;

impl Importer for RoamImporter {
    fn meta(&self) -> ImporterMeta {
        ImporterMeta {
            id: "roam".to_owned(),
            name: "Roam".to_owned(),
            description_key: "import.sources.roam".to_owned(),
            file_spec: FileSpec {
                label: "Roam JSON export".to_owned(),
                extensions: vec!["json".to_owned()],
                allow_multiple: true,
                ..FileSpec::default()
            },
            supports_preview: false,
            account_based: false,
        }
    }

    fn run(
        &self,
        input: &ImportInput,
        ctx: &mut ImportContext,
        sink: &dyn ImportSink,
    ) -> Result<(), ImportError> {
        ctx.set_phase(ImportPhase::Scanning);
        ctx.status(status("roamReading"));

        let cancel = ctx.cancel_token();
        let mut valid_files: Vec<PathBuf> = Vec::new();
        let mut total_pages = 0usize;
        let mut read_bytes = 0usize;
        let mut ref_counts: HashMap<String, usize> = HashMap::new();
        let mut budget = Budget(MAX_MAPPED_BYTES);
        let mut run_map_error: Option<MapError> = None;

        // Pass 1: validate each file, stream pages one at a time, collect referenced UIDs and
        // check block shapes + base outline budget before writing anything.
        for path in &input.source_paths {
            if ctx.is_cancelled() {
                return Ok(());
            }
            let total_left = MAX_TOTAL_SOURCE_BYTES.saturating_sub(read_bytes) as u64;
            let mut file_refs: HashMap<String, usize> = HashMap::new();
            let mut file_budget = Budget(budget.0);
            let mut file_error: Option<MapError> = None;
            let outcome = stream_roam_file(
                Path::new(path),
                MAX_SOURCE_BYTES,
                total_left,
                &cancel,
                |page| {
                    if file_error.is_none()
                        && run_map_error.is_none()
                        && let Err(err) =
                            scan_page(&page, &mut file_refs, &mut file_budget, &cancel)
                    {
                        file_error = Some(err);
                    }
                },
            );
            match outcome {
                FileStreamOutcome::Ok { pages, bytes_read } => {
                    read_bytes = read_bytes.saturating_add(bytes_read);
                    if run_map_error.is_none() {
                        if let Some(err) = file_error {
                            run_map_error = Some(err);
                        } else {
                            budget = file_budget;
                            for (uid, count) in file_refs {
                                *ref_counts.entry(uid).or_insert(0) += count;
                            }
                        }
                    }
                    valid_files.push(PathBuf::from(path));
                    total_pages += pages;
                    ctx.report_progress(total_pages, 0);
                }
                FileStreamOutcome::NotRoam { bytes_read } => {
                    read_bytes = read_bytes.saturating_add(bytes_read);
                    ctx.report_failed(path, NOT_ROAM);
                }
                FileStreamOutcome::InvalidJson { bytes_read } => {
                    read_bytes = read_bytes.saturating_add(bytes_read);
                    tracing::warn!(scope = "import", "roam file read/parse failed");
                    ctx.report_failed(path, INVALID_JSON);
                }
                FileStreamOutcome::FileError(error) => {
                    tracing::warn!(scope = "import", "roam file read/parse failed");
                    ctx.report_failed(path, &error.to_string());
                }
                FileStreamOutcome::TotalCapExceeded => return Err(total_cap_error()),
                FileStreamOutcome::Cancelled => return Ok(()),
            }
        }
        if ctx.is_cancelled() {
            return Ok(());
        }
        if let Some(err) = run_map_error {
            return match map_error_to_import(err) {
                Some(import_err) => Err(import_err),
                None => Ok(()),
            };
        }

        // Pass 2 (only when block references exist): index only referenced UIDs and verify the
        // expanded reference budget before creating any notes.
        let quoted = if ref_counts.is_empty() {
            HashMap::new()
        } else {
            let mut index: HashMap<String, (String, String)> =
                HashMap::with_capacity(ref_counts.len());
            for path in &valid_files {
                if ctx.is_cancelled() {
                    return Ok(());
                }
                match stream_roam_file(
                    path,
                    MAX_SOURCE_BYTES,
                    MAX_TOTAL_SOURCE_BYTES as u64,
                    &cancel,
                    |page| collect_referenced_blocks(&page, &ref_counts, &mut index),
                ) {
                    FileStreamOutcome::Ok { .. } => {}
                    FileStreamOutcome::Cancelled => return Ok(()),
                    FileStreamOutcome::FileError(err) => return Err(err.into()),
                    FileStreamOutcome::TotalCapExceeded => return Err(total_cap_error()),
                    FileStreamOutcome::NotRoam { .. } => {
                        return Err(io::Error::new(io::ErrorKind::InvalidData, NOT_ROAM).into());
                    }
                    FileStreamOutcome::InvalidJson { .. } => {
                        return Err(io::Error::new(io::ErrorKind::InvalidData, INVALID_JSON).into());
                    }
                }
            }
            match finalize_quoted(&ref_counts, index, &mut budget) {
                Ok(quoted) => quoted,
                Err(err) => {
                    return match map_error_to_import(err) {
                        Some(import_err) => Err(import_err),
                        None => Ok(()),
                    };
                }
            }
        };
        drop(ref_counts);

        // Pass 3: stream pages one at a time directly into `write_note`.
        ctx.set_phase(ImportPhase::Importing);
        let mut done = 0usize;
        for path in &valid_files {
            if ctx.is_cancelled() {
                return Ok(());
            }
            let mut pass_error: Option<MapError> = None;
            let outcome = stream_roam_file(
                path,
                MAX_SOURCE_BYTES,
                MAX_TOTAL_SOURCE_BYTES as u64,
                &cancel,
                |page| {
                    if ctx.is_cancelled() || pass_error.is_some() {
                        return;
                    }
                    match build_note_plan(&page, &quoted, &cancel) {
                        Ok(plan) => {
                            write_note(plan, ctx, sink);
                            done += 1;
                            ctx.report_progress(done, total_pages);
                        }
                        Err(err) => pass_error = Some(err),
                    }
                },
            );
            if let Some(err) = pass_error {
                return match map_error_to_import(err) {
                    Some(import_err) => Err(import_err),
                    None => Ok(()),
                };
            }
            match outcome {
                FileStreamOutcome::Ok { .. } => {}
                FileStreamOutcome::Cancelled => return Ok(()),
                FileStreamOutcome::FileError(err) => return Err(err.into()),
                FileStreamOutcome::TotalCapExceeded => return Err(total_cap_error()),
                FileStreamOutcome::NotRoam { .. } => {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, NOT_ROAM).into());
                }
                FileStreamOutcome::InvalidJson { .. } => {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, INVALID_JSON).into());
                }
            }
        }
        Ok(())
    }
}

/// `writeNote`: a refused note fails its item and the import goes on.
fn write_note(note: NotePlan, ctx: &mut ImportContext, sink: &dyn ImportSink) {
    ctx.status(importing_item(&note.title));
    // The page's title path, so two failed `Note` leaves stay apart.
    let title = match note
        .folder
        .strip_prefix(map::ROOT)
        .and_then(|f| f.strip_prefix('/'))
    {
        Some(parents) => format!("{parents}/{}", note.title),
        None => note.title.clone(),
    };
    let created = if climbs_out(&note.folder) {
        Err(UNSAFE_FOLDER.to_owned())
    } else {
        sink.create_note(ImportedNote {
            id: None,
            title: note.title,
            content: note.body,
            folder: Some(note.folder),
            tags: Vec::new(),
            properties: Default::default(),
            created: note.created,
            modified: note.modified,
        })
        .map_err(|error| error.0)
    };
    match created {
        Ok(()) => ctx.report_imported(),
        Err(error) => {
            tracing::warn!(scope = "import", "roam page import failed");
            ctx.report_failed(&title, &error);
        }
    }
}
