//! `tasks:project-capture-url` and `tasks:project-import-files` of `ipc/tasks-handlers.ts`
//! (Step 21, #3538): a pasted link becomes a note linked to the project, and files picked in the
//! import dialog are copied into the vault and linked to it, as `tasks/capture-url.ts` and
//! `tasks/import-files-to-project.ts` do.
//!
//! - The page title comes through the Inbox's web client ([`WebFetch`]) with Electron's
//!   `fetchUrlMetadata` rules: Reddit's JSON first for a Reddit link, else the page scraped. A
//!   page that cannot be read leaves no title, and the note takes the URL's host and path.
//! - An import reads only paths [`ImportGrants::admit`] admits, as `notes_import_files` does: a
//!   path neither dropped nor picked refuses the call with `import_path_refused` before any file
//!   is read (Electron read any path).
//! - A note or file that landed but did not join the project is reported in the envelope, never
//!   as success. A storage failure rejects with the `CommandError`.

use std::path::Path;
use std::sync::Arc;

use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::import_files::import_folder;
use memry_desktop::notes::service::NotesService;
use memry_desktop::services::web_fetch::{WebFetch, is_reddit_url, metascrape};
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::project_capture::{
    CaptureUrlResult, INDEX_ATTEMPTS, INDEX_INTERVAL, ImportFilesToProjectResult, NOT_INDEXED,
    ProjectCaptureUrlInput, ProjectImportFailure, ProjectImportFilesInput, capture_note,
};
use memry_desktop::tasks::project_contract::ProjectLinkItemInput;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::events::Metrics;
use tauri::{AppHandle, Manager, Runtime, Wry};

use super::blocking;
use super::error::CommandError;
use super::notes::{failed, open_vault, service};
use super::notes_import::admit;
use super::tasks::{announce, tasks_service};
use crate::shell::services;
use crate::startup::{self, Stage};

pub fn register_stages() {
    startup::register(Stage::Handlers, "project capture web client", init);
}

/// Manages the web client the link capture reads page titles through.
pub fn init(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    match WebFetch::new() {
        Ok(web) => {
            app.manage(web);
        }
        Err(error) => tracing::error!(
            scope = "IPC:Tasks",
            %error,
            "no web client: captured links take their address as the title"
        ),
    }
    Ok(())
}

/// `tasks:project-capture-url`.
#[tauri::command]
#[specta::specta]
pub async fn tasks_project_capture_url<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectCaptureUrlInput,
) -> Result<CaptureUrlResult, CommandError> {
    // `withDb` refuses before `fetchUrlMetadata` runs: no vault, no request.
    let open = open_vault(&app)?;
    let page_title = page_title(&app, &input.url).await;
    blocking("tasks_project_capture_url", move || {
        let notes = service(&app)?;
        let tasks = tasks_service(&app)?;
        let (title, content) = capture_note(page_title.as_deref(), &input.url);
        let note = notes
            .create(
                &open,
                NewNoteFile {
                    title,
                    content,
                    ..NewNoteFile::default()
                },
            )
            .map_err(|error| failed(&error))?;
        let link = ProjectLinkItemInput {
            project_id: input.project_id,
            item_type: "note".to_owned(),
            item_id: note.id.clone(),
        };
        if let Err(error) = link_item(&app, &tasks, &notes, &open, link) {
            return Ok(CaptureUrlResult {
                success: false,
                note_id: Some(note.id),
                error: Some(error),
            });
        }
        track_linked(&app, "capture_url", "url", None);
        Ok(CaptureUrlResult {
            success: true,
            note_id: Some(note.id),
            error: None,
        })
    })
    .await
}

/// `tasks:project-import-files`.
#[tauri::command]
#[specta::specta]
pub async fn tasks_project_import_files<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectImportFilesInput,
) -> Result<ImportFilesToProjectResult, CommandError> {
    blocking("tasks_project_import_files", move || {
        let open = open_vault(&app)?;
        // Before the admit, so a refused folder takes no pick of the import dialog.
        let folder = import_folder(&open, None).map_err(|error| failed(&error))?;
        let sources = admit(&app, &input.source_paths)?;
        let notes = service(&app)?;
        let tasks = tasks_service(&app)?;
        let plain = input.plain_checklists.unwrap_or(false);
        let imported = notes.import_files(&open, &folder, sources, plain);
        let mut linked = Vec::new();
        let mut failures: Vec<ProjectImportFailure> = imported
            .errors
            .into_iter()
            .map(|error| ProjectImportFailure {
                path: String::new(),
                error,
            })
            .collect();
        for file in imported.imported_files {
            let Some(id) = indexed_id(&open, &file.dest_path)? else {
                failures.push(ProjectImportFailure {
                    path: file.dest_path,
                    error: NOT_INDEXED.to_owned(),
                });
                continue;
            };
            let link = ProjectLinkItemInput {
                project_id: input.project_id.clone(),
                item_type: "file".to_owned(),
                item_id: id.clone(),
            };
            match link_item(&app, &tasks, &notes, &open, link) {
                Ok(()) => linked.push(id),
                Err(error) => failures.push(ProjectImportFailure {
                    path: file.dest_path,
                    error,
                }),
            }
        }
        if !linked.is_empty() {
            track_linked(&app, "import_files", "file", Some(linked.len()));
        }
        Ok(ImportFilesToProjectResult {
            success: failures.is_empty(),
            linked,
            failed: failures,
        })
    })
    .await
}

/// `fetchUrlMetadata(url).title`, or none when the page cannot be read.
async fn page_title<R: Runtime>(app: &AppHandle<R>, url: &str) -> Option<String> {
    let web = app.try_state::<WebFetch>()?.inner().clone();
    if is_reddit_url(url)
        && let Some(metadata) = web.reddit_metadata(url).await
    {
        return metadata.title;
    }
    let html = match web.metadata_page(url).await {
        Ok(html) => html,
        Err(error) => {
            tracing::warn!(scope = "IPC:Tasks", %error, "a captured link's page was not read");
            return None;
        }
    };
    let page_url = url.to_owned();
    match tauri::async_runtime::spawn_blocking(move || metascrape(&html, &page_url)).await {
        Ok(Ok(metadata)) => metadata.title,
        Ok(Err(error)) => {
            tracing::warn!(scope = "IPC:Tasks", %error, "a captured link's page was not scraped");
            None
        }
        Err(error) => {
            tracing::error!(scope = "IPC:Tasks", %error, "the page scrape did not finish");
            None
        }
    }
}

/// `linkProjectItem`, its events sent once it landed; the message of why it did not.
fn link_item<R: Runtime>(
    app: &AppHandle<R>,
    tasks: &TasksService,
    notes: &Arc<NotesService>,
    open: &OpenVault,
    input: ProjectLinkItemInput,
) -> Result<(), String> {
    let write = tasks
        .link_project_item(input)
        .map_err(|error| error.to_string())?;
    let mutation = write.finish(notes, open, |written| announce(app, written));
    match mutation.success {
        true => Ok(()),
        false => Err(mutation
            .error
            .unwrap_or_else(|| "Failed to link item to project".to_owned())),
    }
}

/// `getIndexedIdByImportedPath`, waited for as Electron waits: the id the indexer gave the file
/// at `dest_path`, or none after [`INDEX_ATTEMPTS`] looks.
fn indexed_id(open: &OpenVault, dest_path: &str) -> Result<Option<String>, CommandError> {
    let rel = Path::new(dest_path)
        .strip_prefix(&open.path)
        .map(|rel| {
            rel.components()
                .map(|part| part.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default();
    for _ in 0..INDEX_ATTEMPTS {
        let file = open
            .vault
            .note_files()
            .by_path(&rel)
            .map_err(|error| CommandError::from_core(&error))?;
        if let Some(file) = file {
            return Ok(Some(file.note_id));
        }
        std::thread::sleep(INDEX_INTERVAL);
    }
    Ok(None)
}

/// `project_item_linked`, as the Electron handlers count it.
fn track_linked<R: Runtime>(app: &AppHandle<R>, action: &str, object: &str, count: Option<usize>) {
    if let Some(telemetry) = services::telemetry(app) {
        let mut event = Service::event("project_item_linked", "tasks", action);
        event.object_type = Some(object.to_owned());
        event.result = Some("success".to_owned());
        if let Some(count) = count {
            event.metrics = Some(Metrics {
                item_count: Some(count as f64),
                ..Metrics::default()
            });
        }
        telemetry.track_main_event(event);
    }
}
