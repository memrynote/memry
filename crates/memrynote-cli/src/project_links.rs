//! The link verbs of `runProjectLinks` (`apps/cli/src/commands/project-links.ts:74-157`; the
//! service is `apps/cli/src/app-core/project-links.ts`): `link`, `unlink`, `links`, `for-item`,
//! `contents`, `set-home-note`, `capture-url` and `import-files`, on the app's project owner
//! ([`TasksService`]). `pin` and `unpin` are in [`crate::projects`].
//!
//! A markdown note's membership is its file's `project` property, so `link`, `unlink`,
//! `capture-url` and `import-files` run on the headless writer: the link reaches the file through
//! the app's note writer ([`ProjectWrite::finish_waiting`]), whatever flag named the note, as
//! Electron's `linkProjectItem` decides by the note's type. The reads and `set-home-note` run on
//! the domain open.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use memry_desktop::import::source_paths::ImportGrants;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::import_files::import_folder;
use memry_desktop::services::web_fetch::WebFetch;
use memry_desktop::session::{HeadlessDomain, HeadlessWriter, OpenVault};
use memry_desktop::tasks::PROJECT_NOT_FOUND;
use memry_desktop::tasks::project_capture::{
    INDEX_ATTEMPTS, INDEX_INTERVAL, capture_note, page_title,
};
use memry_desktop::tasks::project_contract::{
    ProjectContentsView, ProjectLinkItemInput, ProjectListForItemInput, ProjectSetHomeNoteInput,
    ProjectSetLinkPinnedInput,
};
use memry_desktop::tasks::service::TasksService;
use serde_json::{Value, json};

use crate::agent::block_on;
use crate::context::{VaultContext, notes_error, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::projects::{read_back, service, succeeded};
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult};

/// The subcommands that write a linked note's file.
pub(crate) const WRITES: [&str; 4] = ["link", "unlink", "capture-url", "import-files"];
/// The subcommands that run on the domain open.
pub(crate) const DOMAIN: [&str; 4] = ["links", "for-item", "contents", "set-home-note"];

/// The process cannot tell whether the app is open, so a write always says this. The project
/// page reads its contents and home note each time it opens (`use-project-hub.ts`).
const APP_NOTICE: &str =
    "If MemryNote is open, its project page shows this change once you open the project again.";

/// `--note`, `--file` and `--event`, with the link `item_type` each names.
const ITEM_FLAGS: [(&str, &str); 3] = [
    ("note", "note"),
    ("file", "file"),
    ("event", "calendar_event"),
];

const CONTENT_TYPES: [&str; 3] = ["note", "file", "event"];

/// `importFiles`' message for a copied file the indexer has not given an id.
const NO_ID: &str = "File was imported but has no id yet. Open Memry so it indexes the file, then run `projects link <project> --file <id>`.";

pub(crate) fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let service = service(&domain.open.vault, &domain.local_device)?;
    let first = |label: &str| require_first(&parsed.positionals, label);
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "links" => {
            let id = first("project id")?;
            let store = domain.open.vault.task_store_for(&domain.local_device);
            let links = store.project_links(id).map_err(storage_error)?;
            Value::Array(
                links
                    .into_iter()
                    .map(|link| {
                        json!({
                            "id": link.id,
                            "projectId": link.project_id,
                            "itemType": link.item_type,
                            "itemId": link.item_id,
                            "position": link.position,
                            "pinned": i64::from(link.pinned),
                            "createdAt": link.created_at,
                        })
                    })
                    .collect(),
            )
        }
        "for-item" => {
            let (item_type, item_id) = item_from_flags(parsed)?;
            let input = ProjectListForItemInput {
                item_type: item_type.to_owned(),
                item_id: item_id.to_owned(),
            };
            let projects = service.projects_for_item(input).map_err(storage_error)?;
            Value::Array(
                projects
                    .into_iter()
                    .map(
                        |p| json!({ "id": p.id, "name": p.name, "color": p.color, "icon": p.icon }),
                    )
                    .collect(),
            )
        }
        "contents" => {
            let id = first("project id")?;
            require_project(&service, id)?;
            let contents = service
                .project_contents(id, &domain.open.vault, &domain.open.path)
                .map_err(storage_error)?;
            contents_json(contents, &content_types(parsed)?)
        }
        _ => {
            // `set-home-note` reads the note id before the project id.
            let note_id = require_first(
                parsed.positionals.get(1..).unwrap_or_default(),
                "note id (or null to clear)",
            )?;
            let id = first("project id")?;
            require_project(&service, id)?;
            let note_id = (note_id != "null").then(|| note_id.to_owned());
            if let Some(note_id) = &note_id
                && !is_markdown(&domain.open, note_id)?
            {
                return Err(format!("Note not found: {note_id}").into());
            }
            let input = ProjectSetHomeNoteInput {
                project_id: id.to_owned(),
                note_id,
            };
            succeeded(
                service
                    .set_project_home_note(input)
                    .map_err(storage_error)?
                    .mutation,
            )?;
            notice();
            read_back(&service, id)?
        }
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

pub(crate) fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let service = service(&writer.open.vault, &writer.local_device)?;
    let project_id = require_first(&parsed.positionals, "project id")?;
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        verb @ ("link" | "unlink") => {
            let (flag_type, item_id) = item_from_flags(parsed)?;
            require_project(&service, project_id)?;
            if verb == "link" {
                require_item(writer, flag_type, item_id)?;
            }
            let link = Link {
                writer,
                service: &service,
                project_id,
            };
            link.write(verb == "link", flag_type, item_id)?;
            if verb == "link" && parsed.flags.has("pin") {
                let input = ProjectSetLinkPinnedInput {
                    project_id: project_id.to_owned(),
                    item_id: item_id.to_owned(),
                    pinned: true,
                };
                let pinned = service
                    .set_project_link_pinned(input)
                    .map_err(storage_error)?;
                succeeded(pinned.mutation)?;
            }
            json!({ "success": true })
        }
        "capture-url" => {
            let url = require_first(parsed.positionals.get(1..).unwrap_or_default(), "url")?;
            require_project(&service, project_id)?;
            let title = match WebFetch::new() {
                Ok(web) => block_on(page_title(&web, url))?,
                Err(_) => None,
            };
            let (title, content) = capture_note(title.as_deref(), url);
            let note = NewNoteFile {
                title,
                content,
                ..NewNoteFile::default()
            };
            let note = writer
                .notes
                .create(&writer.open, note)
                .map_err(notes_error)?;
            let link = Link {
                writer,
                service: &service,
                project_id,
            };
            link.write(true, "note", &note.id)?;
            json!({ "success": true, "noteId": note.id })
        }
        _ => return import_files(parsed, io, writer, &service, project_id),
    };
    notice();
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `projects import-files`: the app's copy into `--folder` or the default note folder, then each
/// copied file linked once the indexer gave it an id. The app's indexer is its watcher, so with
/// the app closed no file gets one; the wait is the app's own ([`INDEX_ATTEMPTS`] looks
/// [`INDEX_INTERVAL`] apart), shared by every file of the command.
fn import_files(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    writer: &HeadlessWriter,
    service: &TasksService,
    project_id: &str,
) -> CliResult {
    let paths = &parsed.positionals[1..];
    if paths.is_empty() {
        return Err("Missing file paths".into());
    }
    let mut linked = Vec::new();
    let mut failed = Vec::new();
    if service
        .project(project_id)
        .map_err(storage_error)?
        .is_none()
    {
        failed.push(failure("", PROJECT_NOT_FOUND));
    } else {
        let open = &writer.open;
        let folder = import_folder(open, parsed.flags.get("folder")).map_err(notes_error)?;
        let mut copied = Vec::new();
        for path in paths {
            let grants = ImportGrants::default();
            grants.grant(&[PathBuf::from(path)]);
            let imported = match grants.admit(&no_staging(&open.path), std::slice::from_ref(path)) {
                Ok(sources) => writer.notes.import_files(open, &folder, sources, false),
                Err(error) => {
                    failed.push(failure(
                        "",
                        &format!("Failed to import {}: {error}", base(path)),
                    ));
                    continue;
                }
            };
            failed.extend(imported.errors.iter().map(|error| failure("", error)));
            copied.extend(
                imported
                    .imported_files
                    .into_iter()
                    .map(|file| file.dest_path),
            );
        }
        let link = Link {
            writer,
            service,
            project_id,
        };
        let deadline = Instant::now() + INDEX_INTERVAL * INDEX_ATTEMPTS;
        for dest in copied {
            let Some(id) = indexed_id(open, &dest, deadline)? else {
                failed.push(failure(&dest, NO_ID));
                continue;
            };
            match link.write(true, "file", &id) {
                Ok(()) => linked.push(id),
                Err(error) => failed.push(failure(&dest, &error.0)),
            }
        }
    }
    let value = json!({ "success": failed.is_empty(), "linked": linked, "failed": failed });
    if !linked.is_empty() {
        notice();
    }
    print(io, parsed.json, Some(&value));
    if !failed.is_empty() {
        return Err(format!("Failed to link {} file(s)", failed.len()).into());
    }
    Ok(())
}

/// One link or unlink of an item to a project, its note file written before it answers.
struct Link<'a> {
    writer: &'a HeadlessWriter,
    service: &'a TasksService,
    project_id: &'a str,
}

impl Link<'_> {
    /// A markdown note is linked as a note whatever `flag_type` says: its file is its
    /// membership (`linkProjectItem`).
    fn write(&self, link: bool, flag_type: &str, item_id: &str) -> Result<(), CliError> {
        let item_type = match is_markdown(&self.writer.open, item_id)? {
            true => "note",
            false => flag_type,
        };
        let input = ProjectLinkItemInput {
            project_id: self.project_id.to_owned(),
            item_type: item_type.to_owned(),
            item_id: item_id.to_owned(),
        };
        let written = match link {
            true => self.service.link_project_item(input),
            false => self.service.unlink_project_item(input),
        }
        .map_err(storage_error)?;
        let (mutation, _) = written.finish_waiting(&self.writer.notes, &self.writer.open);
        succeeded(mutation).map(drop)
    }
}

/// `itemFromFlags`: the one of `--note`, `--file` and `--event` given, and its id.
fn item_from_flags(parsed: &ParsedCli) -> Result<(&'static str, &str), CliError> {
    let given: Vec<_> = ITEM_FLAGS
        .iter()
        .filter(|(flag, _)| parsed.flags.has(flag))
        .collect();
    let [(flag, item_type)] = given.as_slice() else {
        return Err("Pass exactly one of --note <id>, --file <id> or --event <id>".into());
    };
    match parsed.flags.get(flag) {
        Some(id) if !id.is_empty() && id != "true" => Ok((item_type, id)),
        _ => Err(format!("Missing id for --{flag}").into()),
    }
}

/// `Project not found` for a project no vault holds.
fn require_project(service: &TasksService, id: &str) -> Result<(), CliError> {
    match service.project(id).map_err(storage_error)? {
        Some(_) => Ok(()),
        None => Err(PROJECT_NOT_FOUND.into()),
    }
}

/// `link`'s check that the item exists: a note or file row, or a calendar event.
fn require_item(writer: &HeadlessWriter, item_type: &str, id: &str) -> Result<(), CliError> {
    let found = match item_type {
        "calendar_event" => writer
            .open
            .vault
            .calendar_for(&writer.local_device)
            .event(id.to_owned())
            .map_err(storage_error)?
            .is_some(),
        _ => writer
            .open
            .vault
            .note_files()
            .listed_by_id(id)
            .map_err(storage_error)?
            .is_some(),
    };
    match (found, item_type) {
        (true, _) => Ok(()),
        (false, "calendar_event") => Err("Calendar event not found".into()),
        (false, "file") => Err("File not found".into()),
        (false, _) => Err("Note not found".into()),
    }
}

fn is_markdown(open: &OpenVault, id: &str) -> Result<bool, CliError> {
    let listed = open
        .vault
        .note_files()
        .listed_by_id(id)
        .map_err(storage_error)?;
    Ok(listed.is_some_and(|note| note.file_type == "markdown"))
}

/// `contentTypes`: the `--type` values, comma lists split; `None` keeps every kind.
fn content_types(parsed: &ParsedCli) -> Result<Option<Vec<&str>>, CliError> {
    let requested: Vec<&str> = parsed
        .flags
        .list("type")
        .iter()
        .flat_map(|value| value.split(','))
        .collect();
    if requested.is_empty() {
        return Ok(None);
    }
    requested
        .into_iter()
        .map(|raw| match raw.trim() {
            kind if CONTENT_TYPES.contains(&kind) => Ok(kind),
            kind => Err(format!("Invalid --type: {kind}. Use {}", CONTENT_TYPES.join(", ")).into()),
        })
        .collect::<Result<_, _>>()
        .map(Some)
}

/// `ProjectContents`, each kind `--type` left out emptied with a count of 0.
fn contents_json(contents: ProjectContentsView, types: &Option<Vec<&str>>) -> Value {
    let keeps = |kind: &str| types.as_ref().is_none_or(|types| types.contains(&kind));
    let (notes, files, events) = (keeps("note"), keeps("file"), keeps("event"));
    let count = |keep: bool, n: i64| if keep { n } else { 0 };
    let notes_json: Vec<Value> = match notes {
        true => contents
            .notes
            .into_iter()
            .map(|n| json!({ "id": n.id, "title": n.title, "emoji": n.emoji, "modifiedAt": n.modified_at, "pinned": n.pinned }))
            .collect(),
        false => Vec::new(),
    };
    let files_json: Vec<Value> = match files {
        true => contents
            .files
            .into_iter()
            .map(|f| json!({ "id": f.id, "title": f.title, "fileType": f.file_type, "mimeType": f.mime_type, "fileSize": f.file_size, "modifiedAt": f.modified_at }))
            .collect(),
        false => Vec::new(),
    };
    let events_json: Vec<Value> = match events {
        true => contents
            .events
            .into_iter()
            .map(|e| json!({ "id": e.id, "title": e.title, "startAt": e.start_at, "endAt": e.end_at, "isAllDay": e.is_all_day }))
            .collect(),
        false => Vec::new(),
    };
    json!({
        "notes": notes_json,
        "files": files_json,
        "events": events_json,
        "counts": {
            "notes": count(notes, contents.counts.notes),
            "files": count(files, contents.counts.files),
            "events": count(events, contents.counts.events),
        },
    })
}

/// The id the indexer gave the file at `dest`, looked for until `deadline`
/// (`getIndexedIdByImportedPath`).
fn indexed_id(open: &OpenVault, dest: &str, deadline: Instant) -> Result<Option<String>, CliError> {
    let rel = Path::new(dest)
        .strip_prefix(&open.path)
        .map(|rel| {
            rel.components()
                .map(|part| part.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default();
    loop {
        let file = open
            .vault
            .note_files()
            .by_path(&rel)
            .map_err(storage_error)?;
        if let Some(file) = file {
            return Ok(Some(file.note_id));
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        std::thread::sleep(INDEX_INTERVAL);
    }
}

fn failure(path: &str, error: &str) -> Value {
    json!({ "path": path, "error": error })
}

fn base(path: &str) -> String {
    Path::new(path).file_name().map_or_else(
        || path.to_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}

/// A drop staging folder that never exists, so no typed path is taken for a dropped file: the
/// command line copies only what it was given.
fn no_staging(vault: &Path) -> PathBuf {
    vault.join(".memry").join("cli-no-drop-staging")
}

/// Straight to the process's stderr, as `tasks` says its notice: stdout keeps the TypeScript's.
fn notice() {
    let _ = writeln!(std::io::stderr().lock(), "{APP_NOTICE}");
}
