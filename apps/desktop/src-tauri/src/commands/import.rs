//! `import:start` and `import:cancel` of `ipc/import-handlers.ts` (Step 32, #3549): one import
//! run through `memry_desktop::import::runner::ImportRunner` into the open vault, its writes
//! made by the production sink (`memry_desktop::import::core_sink::CoreSink`), each announced as
//! the command that makes it alone announces it ([`announce_import_write`]). Progress goes to
//! every window as `ImportProgressEvent` (`import:progress`), the last one `done` with the
//! summary, which is also the answer. A cancel stops the importer between items; what it wrote
//! stays, and the answer is the summary so far. A run that wrote a note, task or project row
//! then asks sync for one push.
//!
//! `import:pick-files` returns what the user picked and grants it (`memry_desktop::import::source_paths::ImportGrants`, the owner
//! `notes_import` and `onboarding` share, which also grants the Obsidian vaults detection found);
//! `import_start` reads only those picks and what is below them (`ImportGrants::admit_run`), and
//! refuses any other path with `import_path_refused` before a file is read. Electron's
//! `import:start` read any path the renderer sent.

use std::path::Path;
use std::sync::Arc;

use memry_desktop::config::RuntimeConfig;
use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::onenote::importer::SignIn;
use memry_desktop::import::runner::{ImportRunner, RunRequest, RunTarget};
use memry_desktop::import::task_writes::{ImportTaskWrites, ImportWriteEvent, TaskEventBatch};
use memry_desktop::import::{
    ImportError, ImportInput, ImportProgress, ImportSummary, ImporterMeta, Registry,
};
use memry_desktop::locale::LocaleService;
use memry_desktop::readwise::importer::ReadwiseImporter;
use memry_desktop::readwise::slot::ReadwiseSlot;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::services::inbox_jobs::InboxJobs;
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::{TaskEvent, TasksService};
use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::events::{Metrics, to_safe_token};
use memry_desktop::vault::activity::ActivityLog;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, Runtime, Wry};

use super::calendar::{projection, source_changed};
use super::error::{CommandError, ErrorKind};
use super::import_sources::onenote_auth;
use super::inbox::{announce_and_sync, opened};
use super::journal::{Landed, announce};
use super::notes::service;
use super::notes_import::grants;
use super::tasks::{announce_event, announce_events};
use super::{VaultWrite, blocking};
use crate::events::{ImportProgressEvent, ReminderCreatedEvent, ReminderHint, broadcast};
use crate::shell::{dialogs, journal_events, services};
use crate::startup::{self, Stage};

/// `ImportStartSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportStartInput {
    pub import_id: String,
    pub importer_id: String,
    pub source_paths: Vec<String>,
    #[serde(default)]
    pub options: Option<Map<String, Value>>,
}

/// `ImportPickFilesSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportPickFilesInput {
    pub label: String,
    pub extensions: Vec<String>,
    #[serde(default)]
    pub allow_multiple: Option<bool>,
    /// A folder instead of files; the import reads what is below it.
    #[serde(default)]
    pub directory: Option<bool>,
    #[serde(default)]
    pub default_path: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
}

/// `ImportPickFilesResult`.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportPickFilesResult {
    pub canceled: bool,
    pub file_paths: Vec<String>,
}

/// `ImportCancelSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportCancelInput {
    pub import_id: String,
}

pub fn register_stages() {
    startup::register(Stage::Handlers, "import runner", init);
}

/// Manages the runner over the importers of this build (`registerBuiltinImporters`). OneNote's
/// runs look up the sign-in when they start, since the keychain may come later than this stage.
pub fn init(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let handle = app.clone();
    let sign_in: SignIn = Arc::new(move || match onenote_auth(&handle) {
        Ok(auth) => auth,
        Err(error) => {
            tracing::warn!(
                scope = "import",
                "OneNote sign-in unavailable: {}",
                error.message
            );
            None
        }
    });
    let registry = match app.try_state::<RuntimeConfig>() {
        Some(config) => Registry::builtin_for(&config, sign_in, readwise_importer(app)),
        None => {
            tracing::warn!(scope = "import", "no runtime config; OneNote is not listed");
            Registry::with_readwise(readwise_importer(app))
        }
    };
    app.manage(Arc::new(ImportRunner::new(Arc::new(registry))));
    Ok(())
}

/// Readwise over the open vault's runs (`shell::readwise`, managed at a later stage, so looked
/// up when a run starts): the dialog's import is the run Sync now and the scheduler take.
pub fn readwise_importer<R: Runtime>(app: &AppHandle<R>) -> ReadwiseImporter {
    let (runs, locale) = (app.clone(), app.clone());
    ReadwiseImporter::new(
        Arc::new(move || {
            runs.try_state::<Arc<ReadwiseSlot>>()
                .and_then(|slot| slot.current())
        }),
        Arc::new(move || {
            locale
                .try_state::<Arc<LocaleService>>()
                .map_or("en", |locale| locale.get())
        }),
    )
}

fn runner<R: Runtime>(app: &AppHandle<R>) -> Result<Arc<ImportRunner>, CommandError> {
    app.try_state::<Arc<ImportRunner>>()
        .map(|runner| runner.inner().clone())
        .ok_or_else(|| CommandError::new(ErrorKind::Internal, "import_runner_missing", "no runner"))
}

/// `import:list`: the importers of this build, sorted by name (`listImporterMeta`). It needs no
/// open vault: the first-run wizard lists them before it creates one.
#[tauri::command]
#[specta::specta]
pub async fn import_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<ImporterMeta>, CommandError> {
    Ok(runner(&app)?.registry().list_meta())
}

fn invalid(field: &str) -> CommandError {
    CommandError::new(
        ErrorKind::Invalid,
        "invalid_input",
        format!("Invalid input: {field} must not be empty"),
    )
}

/// Up to this many task mutations in a flushed batch are announced individually (preserving
/// exact per-task projections for small checklist notes); larger bulk chunks coalesce into one
/// representative event per kind plus one calendar projection refresh.
const SMALL_TASK_BATCH_ANNOUNCE_LIMIT: usize = 8;

/// A task write or reminder a note's checklist lines became, announced with its calendar
/// effects as the `tasks:*` and `reminder:*` commands announce theirs (Electron's imported note
/// uses `createTasksPublisher` and `createReminder`, `import/_shared/imported-note.ts:128,207`,
/// `lib/reminders.ts:486`). Each event is one committed write; the provider push coalesces. A
/// journal day is measured and announced as `journal:updateEntry` announces it, and an Inbox
/// link as `emitCapturedAndSync` (`inbox/domain.ts:218-226`).
pub(crate) fn announce_import_write<R: Runtime>(app: &AppHandle<R>, event: ImportWriteEvent) {
    match event {
        ImportWriteEvent::Task(event) => announce_events(app, std::slice::from_ref(&event)),
        ImportWriteEvent::TaskBatch(batch) => announce_task_batch(app, &batch),
        ImportWriteEvent::ReminderCreated { reminder, .. } => {
            broadcast(
                app,
                ReminderCreatedEvent {
                    reminder: ReminderHint::new(
                        &reminder.id,
                        &reminder.target_type,
                        &reminder.target_id,
                    ),
                },
            );
            source_changed(app, [projection(format!("reminder:{}", reminder.id))]);
        }
        ImportWriteEvent::JournalDay(updated) => {
            journal_events::measure(app, &updated.entry.id, &updated.entry.date);
            announce(app, Landed::Saved(&updated));
        }
        ImportWriteEvent::InboxCaptured { item_id } => match opened(app) {
            Ok(items) => announce_and_sync(app, &items, &item_id),
            Err(error) => {
                tracing::warn!(
                    scope = "import",
                    item_id,
                    ?error,
                    "an imported link was not announced"
                );
            }
        },
    }
}

/// Announces one committed import task batch. Small batches emit every task event verbatim;
/// bulk chunks emit at most one representative event per task-event kind (preferring the
/// earliest non-null `dueDate` so date-filtered views like `useDayContext` refresh for every
/// affected day), one `TaskReorderedEvent` (empty `task_ids`) so `useTaskWorkspaceData`
/// triggers a full workspace reload instead of incrementally patching only the representative
/// id, plus one calendar projection refresh.
fn announce_task_batch<R: Runtime>(app: &AppHandle<R>, batch: &TaskEventBatch) {
    if batch.events.is_empty() {
        return;
    }
    let task_mutations = batch
        .events
        .iter()
        .filter(|event| {
            matches!(
                event,
                TaskEvent::Created(_)
                    | TaskEvent::Updated(_)
                    | TaskEvent::Deleted(_)
                    | TaskEvent::Completed(_)
                    | TaskEvent::Moved(_)
                    | TaskEvent::Reordered(_)
            )
        })
        .count();
    if task_mutations <= SMALL_TASK_BATCH_ANNOUNCE_LIMIT {
        announce_events(app, &batch.events);
        return;
    }

    let mut coalesced = Vec::with_capacity(7);
    let mut created_fallback: Option<&String> = None;
    let mut completed_fallback: Option<&String> = None;
    let mut updated_fallback: Option<&String> = None;
    let mut moved_fallback: Option<&String> = None;
    let mut has_reordered = false;
    let mut tags_changed = false;

    for event in &batch.events {
        match event {
            TaskEvent::Created(id) => {
                created_fallback.get_or_insert(id);
            }
            TaskEvent::Completed(id) => {
                completed_fallback.get_or_insert(id);
            }
            TaskEvent::Updated(id) => {
                updated_fallback.get_or_insert(id);
            }
            TaskEvent::Moved(id) => {
                moved_fallback.get_or_insert(id);
            }
            TaskEvent::Reordered(_) => {
                has_reordered = true;
                coalesced.push(event.clone());
            }
            TaskEvent::TagsChanged => tags_changed = true,
            TaskEvent::Deleted(_)
            | TaskEvent::ProjectCreated(_)
            | TaskEvent::ProjectUpdated(_)
            | TaskEvent::ProjectDeleted(_) => coalesced.push(event.clone()),
        }
    }

    let created = batch
        .earliest_created_due
        .as_ref()
        .or(created_fallback)
        .cloned();
    let completed = batch
        .earliest_completed_due
        .as_ref()
        .or(completed_fallback)
        .cloned();
    let updated = batch
        .earliest_updated_due
        .as_ref()
        .or(updated_fallback)
        .cloned();
    let calendar_rep = created
        .as_ref()
        .or(completed.as_ref())
        .or(updated.as_ref())
        .or(moved_fallback)
        .cloned();

    if let Some(id) = created {
        coalesced.push(TaskEvent::Created(id));
    }
    if let Some(id) = completed {
        coalesced.push(TaskEvent::Completed(id));
    }
    if let Some(id) = updated {
        coalesced.push(TaskEvent::Updated(id));
    }
    if let Some(id) = moved_fallback {
        coalesced.push(TaskEvent::Moved(id.clone()));
    }
    // `useTaskWorkspaceData` incrementally patches `<= 10` individual task ids and falls back
    // to a full workspace reload on `reordered`. Emitting `Reordered(Vec::new())` ensures all
    // tasks in the coalesced bulk chunk appear without emitting 256 per-task events.
    if !has_reordered {
        coalesced.push(TaskEvent::Reordered(Vec::new()));
    }
    if tags_changed {
        coalesced.push(TaskEvent::TagsChanged);
    }

    for event in &coalesced {
        announce_event(app, event);
    }
    if let Some(id) = calendar_rep {
        source_changed(app, [projection(format!("task:{id}"))]);
    }
}

/// The open vault's sink and activity log. Every task write and reminder is announced as the
/// `tasks:*` and `reminder:*` commands announce theirs ([`announce_import_write`]).
fn target<R: Runtime>(app: &AppHandle<R>, open: OpenVault) -> Result<RunTarget, CommandError> {
    let notes = service(app)?;
    let store = app
        .try_state::<Arc<DeviceIdentityStore>>()
        .ok_or_else(|| {
            CommandError::new(
                ErrorKind::Internal,
                "device_store_missing",
                "no device store",
            )
        })?
        .inner()
        .clone();
    let tasks = TasksService::open(&open, store.clone())
        .map_err(|error| CommandError::from_core(&error))?;
    let inbox = ImportInbox {
        inbox: open
            .vault
            .inbox(store.clone())
            .map_err(|error| CommandError::from_core(&error))?,
        jobs: app
            .try_state::<Arc<InboxJobs>>()
            .map(|jobs| jobs.inner().clone()),
    };
    let reminders = ReminderService::open(&open, store);
    let announcer = app.clone();
    let writes = ImportTaskWrites::new(tasks, reminders, move |event| {
        announce_import_write(&announcer, event);
    });
    let vault_root = open.path.clone();
    let target = RunTarget {
        vault_root,
        activity: app
            .try_state::<Arc<ActivityLog>>()
            .map(|log| log.inner().clone()),
        sink: Arc::new(CoreSink::new(notes, open, writes, inbox)),
    };
    Ok(target)
}

/// `trackImportCompleted`.
fn track<R: Runtime>(
    app: &AppHandle<R>,
    importer_id: &str,
    summary: &ImportSummary,
    cancelled: bool,
) {
    let Some(telemetry) = services::telemetry(app) else {
        return;
    };
    let mut event = Service::event(
        "import_completed",
        "vault",
        &to_safe_token(importer_id, "importer"),
    );
    event.source = Some("import".to_owned());
    event.result = Some(
        if cancelled {
            "canceled"
        } else if summary.failed.is_empty() {
            "success"
        } else {
            "failed"
        }
        .to_owned(),
    );
    #[allow(clippy::cast_precision_loss)]
    let metrics = Metrics {
        item_count: Some(summary.imported as f64),
        value: Some(summary.failed.len() as f64),
        ..Metrics::default()
    };
    event.metrics = Some(metrics);
    telemetry.track_main_event(event);
}

fn failed(error: &ImportError) -> CommandError {
    let kind = match error {
        ImportError::UnknownImporter(_) | ImportError::DuplicateImport(_) => ErrorKind::Invalid,
        _ => ErrorKind::Internal,
    };
    CommandError::new(kind, "import_failed", error.to_string())
}

/// `import:pick-files`: a folder, or files of the importer's type, which `import_start` may read
/// next, with the picks before it not read yet. A cancel grants nothing. `message` is the
/// panel's message on macOS and shown nowhere else, as Electron's `showOpenDialog` does.
#[tauri::command]
#[specta::specta]
pub async fn import_pick_files(
    app: AppHandle<Wry>,
    input: ImportPickFilesInput,
) -> Result<ImportPickFilesResult, CommandError> {
    if input.label.is_empty() {
        return Err(invalid("label"));
    }
    blocking("import_pick_files", move || {
        let message = input
            .message
            .as_deref()
            .filter(|_| cfg!(target_os = "macos"));
        let start = input.default_path.as_deref().map(Path::new);
        let picked = if input.directory.unwrap_or(false) {
            dialogs::pick_import_folder(&app, message, start)
                .into_iter()
                .collect()
        } else {
            let extensions: Vec<&str> = input.extensions.iter().map(String::as_str).collect();
            let multiple = input.allow_multiple.unwrap_or(false);
            dialogs::pick_typed(&app, message, (&input.label, &extensions), multiple, start)
        };
        grants(&app)?.grant_run(&picked);
        let file_paths: Vec<String> = picked
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect();
        Ok(ImportPickFilesResult {
            canceled: file_paths.is_empty(),
            file_paths,
        })
    })
    .await
}

/// `import:start`: runs the import and answers its summary. A run that failed as a whole (an
/// unknown importer, a folder that could not be listed) rejects with its message, as
/// Electron's envelope carried it. A path the import picker did not return refuses the call with
/// `import_path_refused`, and nothing is read.
#[tauri::command]
#[specta::specta]
pub async fn import_start<R: Runtime>(
    app: AppHandle<R>,
    input: VaultWrite<ImportStartInput>,
) -> Result<ImportSummary, CommandError> {
    if input.payload.import_id.is_empty() {
        return Err(invalid("importId"));
    }
    if input.payload.importer_id.is_empty() {
        return Err(invalid("importerId"));
    }
    if input.payload.source_paths.iter().any(String::is_empty) {
        return Err(invalid("sourcePaths"));
    }
    let runner = runner(&app)?;
    let (target, input) = input
        .run(&app, "import_start", {
            let app = app.clone();
            move |open, input| Ok((target(&app, open)?, input))
        })
        .await?;
    // A call the runner would refuse before reading takes no pick: no open vault (above), an
    // unknown importer or a run of this id in flight.
    if runner.registry().get(&input.importer_id).is_none() {
        return Err(failed(&ImportError::UnknownImporter(input.importer_id)));
    }
    if runner.is_running(&input.import_id) {
        return Err(failed(&ImportError::DuplicateImport(input.import_id)));
    }
    let grants = grants(&app)?;
    let paths = input.source_paths.clone();
    blocking("import_start", move || {
        grants.admit_run(&paths).map_err(|refused| {
            CommandError::new(
                ErrorKind::Invalid,
                "import_path_refused",
                refused.to_string(),
            )
        })
    })
    .await?;
    let importer_id = input.importer_id.clone();
    let import_id = input.import_id.clone();
    let request = RunRequest {
        import_id: input.import_id.clone(),
        importer_id: input.importer_id,
        input: ImportInput {
            source_paths: input.source_paths,
            options: input.options,
        },
    };
    let emitter = app.clone();
    let progress = move |snapshot: ImportProgress| {
        broadcast(&emitter, ImportProgressEvent(snapshot));
    };
    let outcome = runner.run(request, target, progress).await;
    // A run refused before it registered owns no cancel: the flag is another run's of this id.
    let cancelled = !matches!(
        outcome,
        Err(ImportError::UnknownImporter(_) | ImportError::DuplicateImport(_))
    ) && runner.take_cancelled(&import_id);
    let summary = outcome.map_err(|error| failed(&error))?;
    track(&app, &importer_id, &summary, cancelled);
    Ok(summary)
}

/// `import:cancel`: the run of `importId` stops at its importer's next check. An id with no
/// run in flight is a no-op, as in Electron.
#[tauri::command]
#[specta::specta]
pub async fn import_cancel<R: Runtime>(
    app: AppHandle<R>,
    input: ImportCancelInput,
) -> Result<(), CommandError> {
    if input.import_id.is_empty() {
        return Err(invalid("importId"));
    }
    runner(&app)?.cancel(&input.import_id);
    Ok(())
}

/// `import:preview`: what a run of the picked paths would import, nothing written, with no
/// vault needed (`previewImport`; `ImportPreviewSchema` is `ImportStartSchema`). It reads only what `import_start` may read, and leaves the
/// picks for that run (`ImportGrants::admits_preview`); any other path refuses the call with
/// `import_path_refused`. An unknown importer, or one without a preview, rejects with
/// Electron's message. `import_cancel` with the same `importId` stops it.
#[tauri::command]
#[specta::specta]
pub async fn import_preview<R: Runtime>(
    app: AppHandle<R>,
    input: ImportStartInput,
) -> Result<memry_desktop::import::ImportPreview, CommandError> {
    if input.import_id.is_empty() {
        return Err(invalid("importId"));
    }
    if input.importer_id.is_empty() {
        return Err(invalid("importerId"));
    }
    if input.source_paths.iter().any(String::is_empty) {
        return Err(invalid("sourcePaths"));
    }
    let runner = runner(&app)?;
    let grants = grants(&app)?;
    let paths = input.source_paths.clone();
    blocking("import_preview", move || {
        grants.admits_preview(&paths).map_err(|refused| {
            CommandError::new(
                ErrorKind::Invalid,
                "import_path_refused",
                refused.to_string(),
            )
        })
    })
    .await?;
    let source = ImportInput {
        source_paths: input.source_paths,
        options: input.options,
    };
    runner
        .preview(&input.import_id, &input.importer_id, source)
        .await
        .map_err(|error| failed(&error))
}
