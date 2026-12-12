//! `import` (`runImport`, `apps/cli/src/commands/import.ts:5-30`; `createImportService`,
//! `apps/cli/src/app-core/importers.ts`): `sources` lists the catalog, `preview` and `start` plan
//! Markdown, CSV and Roam files with the app's own parsers and mappers (`memry_desktop::import`),
//! and `start` writes each planned note through the app's note create on the headless writer.
//! As in the TypeScript CLI, only notes are written: attachments, tasks and file dates are the
//! desktop importers', and the other sources say they need the app.

use std::path::Path;

use memry_core::markdown::frontmatter::YamlMap;
use memry_desktop::import::core_sink::new_note_file;
use memry_desktop::import::markdown::{
    PlannedNote, collect, is_markdown_file, parse_frontmatter, plan_note,
};
use memry_desktop::import::roam::{
    MAX_MAPPED_BYTES, MAX_TOTAL_SOURCE_BYTES, MapError, UNSAFE_FOLDER, climbs_out, map_pages,
};
use memry_desktop::import::{ImportedNote, assets, csv, read_source_text};
use memry_desktop::session::HeadlessWriter;
use memry_desktop::web::extract::utils::json::{self, JsValue};
use regex::Regex;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::context::{VaultContext, notes_error};
use crate::folders::node_error;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::{CliError, CliIo, CliResult, Opener};

const DESKTOP_ONLY: &str = "Needs the desktop app";

/// The importers `planFor` runs.
#[derive(Clone, Copy)]
enum Source {
    Markdown,
    Csv,
    Roam,
}

impl Source {
    /// The importer's own root folder, which `--folder` replaces.
    fn root(self) -> &'static str {
        match self {
            Source::Markdown => "Markdown",
            Source::Csv => "CSV",
            Source::Roam => "Roam",
        }
    }
}

/// One row of `CATALOG`: id, name, extensions, directory, and why it needs the app (`None`: it
/// runs here). Sorted by name as `toSorted(localeCompare)` sorts them.
type Row = (
    &'static str,
    &'static str,
    &'static [&'static str],
    bool,
    Option<&'static str>,
);

const CATALOG: &[Row] = &[
    (
        "apple-journal",
        "Apple Journal",
        &["html", "htm"],
        false,
        Some("it imports entries through desktop's note and attachment writer."),
    ),
    (
        "apple-notes",
        "Apple Notes",
        &["sqlite"],
        true,
        Some(
            "it reads the macOS Notes container, which the OS grants through the file picker, and unlocks password-protected notes with a password the app asks for.",
        ),
    ),
    (
        "bear",
        "Bear",
        &["bear2bk", "zip"],
        false,
        Some("it imports attachments from the archive."),
    ),
    ("csv", "CSV", &["csv"], false, None),
    (
        "evernote",
        "Evernote",
        &["enex"],
        false,
        Some("it imports attachments from the export."),
    ),
    (
        "google-keep",
        "Google Keep",
        &["json", "zip"],
        false,
        Some("it imports attachments and checklists as tasks."),
    ),
    (
        "html",
        "HTML",
        &["html", "htm"],
        false,
        Some("it imports linked assets."),
    ),
    ("markdown", "Markdown", &["md", "markdown"], true, None),
    (
        "noteplan",
        "NotePlan",
        &[],
        true,
        Some("it imports journals, tasks and attachments."),
    ),
    (
        "notion",
        "Notion",
        &["zip"],
        false,
        Some("it imports attachments from the export."),
    ),
    (
        "onenote",
        "OneNote",
        &[],
        false,
        Some("it signs in to a Microsoft account in the browser."),
    ),
    (
        "raindrop",
        "Raindrop",
        &["csv"],
        false,
        Some("it files bookmarks into the inbox."),
    ),
    (
        "readwise",
        "Readwise",
        &[],
        false,
        Some("it pulls through the desktop app's Readwise connection. See `readwise status`."),
    ),
    ("roam", "Roam", &["json"], false, None),
    (
        "ticktick",
        "TickTick",
        &["csv"],
        false,
        Some("it creates tasks and projects through the tasks domain."),
    ),
    (
        "todoist",
        "Todoist",
        &["csv"],
        false,
        Some("it creates tasks and projects through the tasks domain."),
    ),
];

/// `start` writes notes, so it opens the headless writer; the rest only read.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref() {
        Some("start") => Opener::Writer(start),
        _ => Opener::Read(read),
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, _: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("sources") => Value::Array(CATALOG.iter().map(catalog_row).collect()),
        Some("preview") => {
            let (source, paths, _) = arguments(parsed)?;
            preview(source, paths)?
        }
        _ => return Err("Usage: memrynote import <sources|preview|start> [args]".into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn catalog_row(&(id, name, extensions, directory, reason): &Row) -> Value {
    let mut row = json!({ "id": id, "name": name, "extensions": extensions, "directory": directory, "cli": reason.is_none() });
    if let Some(reason) = reason {
        row["reason"] = Value::String(format!("{DESKTOP_ONLY}: {reason}"));
    }
    row
}

/// The source and paths of `preview` and `start`, then `planFor`'s checks in its order: the
/// importer, the `--folder`, at least one path.
fn arguments(parsed: &ParsedCli) -> Result<(Source, &[String], Option<String>), CliError> {
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    let id = match parsed.positionals.first() {
        Some(id) if !id.is_empty() => id.as_str(),
        _ => {
            return Err(CliError(format!(
                "Usage: memrynote import {subcommand} <source> <path...>"
            )));
        }
    };
    let source = match id {
        "markdown" => Source::Markdown,
        "csv" => Source::Csv,
        "roam" => Source::Roam,
        _ => {
            return Err(CliError(match CATALOG.iter().find(|row| row.0 == id) {
                Some((_, name, _, _, Some(reason))) => format!(
                    "The {name} importer is not available from the CLI. {DESKTOP_ONLY}: {reason}"
                ),
                _ => format!(
                    "Unknown import source: {id}. Run `memrynote import sources` to list them."
                ),
            }));
        }
    };
    let folder = parsed.flags.get("folder").map(clean_folder).transpose()?;
    let paths = &parsed.positionals[1..];
    if paths.is_empty() {
        return Err("Missing source path".into());
    }
    Ok((source, paths, folder))
}

/// `cleanFolderOverride`: outer `/` trimmed; empty, `.` or `..` segments refused.
fn clean_folder(folder: &str) -> Result<String, CliError> {
    let clean = folder.trim_matches('/');
    if clean.is_empty() || clean.split('/').any(|part| part == "." || part == "..") {
        return Err(CliError(format!("Invalid import folder: {folder}")));
    }
    Ok(clean.to_owned())
}

/// `reroot`: the importer's own root folder replaced by `--folder`.
fn reroot(folder: String, root: &str, over: Option<&str>) -> String {
    let Some(over) = over else { return folder };
    if folder == root {
        over.to_owned()
    } else if let Some(rest) = folder
        .strip_prefix(root)
        .filter(|rest| rest.starts_with('/'))
    {
        format!("{over}{rest}")
    } else {
        format!("{over}/{folder}")
    }
}

/// A planned note, with the index of the picked path it came from.
struct Note {
    source: usize,
    title: String,
    content: String,
    folder: String,
    tags: Vec<String>,
    properties: YamlMap,
}

/// What a plan reports besides its notes. `failed` holds `(item, error)`.
struct Plan {
    failed: Vec<(String, String)>,
    skipped: usize,
    warnings: Vec<String>,
}

/// `importer.plan`: hands each note to `each` as it is read, so a run holds one file's notes at a
/// time rather than every body of the import. Reads are capped at `MAX_SOURCE_BYTES` a file.
fn plan(source: Source, paths: &[String], each: &mut dyn FnMut(Note)) -> Result<Plan, CliError> {
    match source {
        Source::Markdown => Ok(plan_markdown(paths, each)),
        Source::Csv => Ok(plan_csv(paths, each)),
        Source::Roam => plan_roam(paths, each),
    }
}

/// The message of a failed source read: Node's for a missing or forbidden file, else the
/// reader's own (a file over the cap, one that is not a regular file).
fn read_error(error: &std::io::Error, path: &str) -> String {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::NotFound | ErrorKind::PermissionDenied | ErrorKind::IsADirectory => {
            node_error(error, "open", Path::new(path)).0
        }
        _ => error.to_string(),
    }
}

fn plan_markdown(paths: &[String], each: &mut dyn FnMut(Note)) -> Plan {
    let mut failed = Vec::new();
    let mut files: Vec<(usize, PlannedNote)> = Vec::new();
    for (at, source) in paths.iter().enumerate() {
        let path = Path::new(source);
        match std::fs::metadata(path) {
            Ok(meta) if meta.is_dir() => {
                let mut found = Vec::new();
                let listed = collect(path, &mut found);
                files.extend(found.into_iter().map(|note| (at, note)));
                if let Err(error) = listed {
                    failed.push((source.clone(), node_error(&error, "scandir", path).0));
                }
            }
            Ok(_) => match path.file_name().map(|name| name.to_string_lossy()) {
                Some(name) if is_markdown_file(&name) => {
                    let root = path.parent().unwrap_or(Path::new(""));
                    let note = plan_note(&name, path.to_path_buf(), root);
                    files.push((at, note));
                }
                _ => failed.push((source.clone(), "Not a markdown file or folder".to_owned())),
            },
            Err(error) => failed.push((source.clone(), node_error(&error, "stat", path).0)),
        }
    }
    let mut asset_refs = 0;
    for (at, file) in files {
        let item = file.path.to_string_lossy().into_owned();
        let parsed = read_source_text(&file.path)
            .map_err(|error| read_error(&error, &item))
            .and_then(|text| parse_frontmatter(&text).map_err(|error| error.to_string()));
        match parsed {
            Ok(parsed) => {
                asset_refs += assets::extract_asset_refs(&parsed.body).len();
                each(Note {
                    source: at,
                    title: parsed
                        .title
                        .filter(|title| !title.is_empty())
                        .unwrap_or(file.title),
                    content: parsed.body,
                    folder: file.folder,
                    tags: parsed.tags,
                    properties: parsed.properties,
                });
            }
            Err(error) => failed.push((item, error)),
        }
    }
    let warnings = if asset_refs > 0 {
        vec![format!(
            "{asset_refs} image/file reference(s) point at local files. The CLI does not copy them into the vault; import from the desktop app to bring attachments along."
        )]
    } else {
        Vec::new()
    };
    Plan {
        failed,
        skipped: 0,
        warnings,
    }
}

fn plan_csv(paths: &[String], each: &mut dyn FnMut(Note)) -> Plan {
    let mut plan = Plan {
        failed: Vec::new(),
        skipped: 0,
        warnings: Vec::new(),
    };
    for (at, source) in paths.iter().enumerate() {
        let rows = match read_source_text(Path::new(source)) {
            Ok(text) => csv::map_rows(&csv::parse_csv(&text)),
            Err(error) => {
                plan.failed
                    .push((source.clone(), read_error(&error, source)));
                continue;
            }
        };
        plan.skipped += rows.skipped;
        let name = Path::new(source)
            .file_name()
            .map(|name| name.to_string_lossy());
        for warning in rows.warnings {
            plan.warnings.push(format!(
                "{}: {}",
                name.as_deref().unwrap_or_default(),
                warning.message
            ));
        }
        for note in rows.notes {
            each(Note {
                source: at,
                title: note.title,
                content: String::new(),
                folder: "CSV".to_owned(),
                tags: Vec::new(),
                properties: note.properties,
            });
        }
    }
    plan
}

/// Every file is read and mapped before the first note, as block references resolve across
/// them; the text read is capped at `MAX_TOTAL_SOURCE_BYTES` over the run.
fn plan_roam(paths: &[String], each: &mut dyn FnMut(Note)) -> Result<Plan, CliError> {
    let mut failed = Vec::new();
    let mut pages: Vec<JsValue> = Vec::new();
    let mut owners: Vec<usize> = Vec::new();
    let mut read_bytes = 0usize;
    for (at, source) in paths.iter().enumerate() {
        let text = match read_source_text(Path::new(source)) {
            Ok(text) => text,
            Err(error) => {
                failed.push((source.clone(), read_error(&error, source)));
                continue;
            }
        };
        read_bytes = read_bytes.saturating_add(text.len());
        if read_bytes > MAX_TOTAL_SOURCE_BYTES {
            return Err(CliError(format!(
                "The picked Roam files hold more than {} MB. Import fewer files at a time.",
                MAX_TOTAL_SOURCE_BYTES / (1024 * 1024)
            )));
        }
        match json::parse(&text) {
            Ok(JsValue::Array(items)) if items.iter().all(is_page) => {
                owners.extend(std::iter::repeat_n(at, items.len()));
                pages.extend(items);
            }
            Ok(_) => failed.push((
                source.clone(),
                "Not a Roam JSON export (expected an array of pages)".to_owned(),
            )),
            // Node's `JSON.parse` message names the token; this one does not.
            Err(_) => failed.push((source.clone(), "Invalid JSON".to_owned())),
        }
    }
    let notes = map_pages(&pages, MAX_MAPPED_BYTES, &CancellationToken::new()).map_err(
        |error| match error {
            MapError::Shape(reason) => CliError(reason.to_owned()),
            MapError::TooLarge => CliError(format!(
                "The Roam export expands past {} MB of notes",
                MAX_MAPPED_BYTES / (1024 * 1024)
            )),
            MapError::Cancelled => unreachable!("the token is never cancelled"),
        },
    )?;
    let warnings = if notes.is_empty() {
        Vec::new()
    } else {
        vec!["Page created/edited times are not carried over by the CLI import.".to_owned()]
    };
    for (note, at) in notes.into_iter().zip(owners) {
        // A `.` or `..` title segment would place the note outside `Roam`, as the app's Roam
        // importer refuses; the TypeScript CLI wrote it where the path led.
        if climbs_out(&note.folder) {
            failed.push((note.title, UNSAFE_FOLDER.to_owned()));
            continue;
        }
        each(Note {
            source: at,
            title: note.title,
            content: note.body,
            folder: note.folder,
            tags: Vec::new(),
            properties: YamlMap::new(),
        });
    }
    Ok(Plan {
        failed,
        skipped: 0,
        warnings,
    })
}

/// `isRoamPageArray`'s test of one page.
fn is_page(value: &JsValue) -> bool {
    matches!(value, JsValue::Object(_)) && matches!(value.get("title"), Some(JsValue::String(_)))
}

/// `preview`: one group per picked path with its note count and first five titles, the plan's
/// error for that path, and the plan's warnings on the first group.
fn preview(source: Source, paths: &[String]) -> Result<Value, CliError> {
    let mut counts = vec![0usize; paths.len()];
    let mut samples: Vec<Vec<String>> = vec![Vec::new(); paths.len()];
    let plan = plan(source, paths, &mut |note| {
        counts[note.source] += 1;
        if samples[note.source].len() < 5 {
            samples[note.source].push(note.title);
        }
    })?;
    let mut groups: Vec<Value> = paths
        .iter()
        .zip(counts.into_iter().zip(samples))
        .map(|(path, (count, sample))| {
            let label = Path::new(path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
            let mut group = json!({
                "label": label.unwrap_or_default(),
                "counts": [{ "labelKey": "import.stats.notes", "value": count }],
                "sampleTitles": sample,
            });
            if let Some((_, error)) = plan.failed.iter().find(|(item, _)| item == path) {
                group["error"] = json!({ "code": "readFileFailed", "message": error });
            }
            group
        })
        .collect();
    if !plan.warnings.is_empty()
        && let Some(first) = groups.first_mut()
    {
        first["warnings"] = json!(plan.warnings);
    }
    Ok(json!({ "groups": groups }))
}

/// `start`: every planned note through the app's note create, a refused one failing its item;
/// then the run's summary. Checklists stay plain markdown, as the warning says.
fn start(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let (source, paths, folder) = arguments(parsed)?;
    let checklist = Regex::new(r"(?m)^\s*[-*+]\s+\[[ xX]\]").expect("checklist pattern");
    let mut created = Vec::new();
    let mut refused = Vec::new();
    let mut checklists = 0;
    let plan = plan(source, paths, &mut |note| {
        let has_checklist = checklist.is_match(&note.content);
        let title = note.title.clone();
        let file = new_note_file(ImportedNote {
            id: None,
            title: note.title,
            content: note.content,
            folder: Some(reroot(note.folder, source.root(), folder.as_deref())),
            tags: note.tags,
            properties: note.properties,
            created: None,
            modified: None,
        });
        match writer.notes.create(&writer.open, file) {
            Ok(view) => {
                checklists += usize::from(has_checklist);
                created.push(json!({ "id": view.id, "title": view.title, "path": view.path }));
            }
            Err(error) => refused.push((title, notes_error(error).0)),
        }
    })?;
    let mut warnings = plan.warnings;
    if checklists > 0 {
        warnings.push(format!(
            "{checklists} note(s) contain checklists. The CLI keeps them as plain markdown; the desktop import turns them into tasks."
        ));
    }
    let failed: Vec<Value> = plan
        .failed
        .into_iter()
        .chain(refused)
        .map(|(item, error)| json!({ "item": item, "error": error }))
        .collect();
    let summary = json!({
        "importer": parsed.positionals[0],
        "imported": created.len(),
        "attachments": 0,
        "skipped": plan.skipped,
        "failed": failed,
        "warnings": warnings,
        "notes": created,
    });
    print(io, parsed.json, Some(&summary));
    Ok(())
}
