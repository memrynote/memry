//! The Readwise page (`import:readwise:*` of `ipc/readwise-import-handlers.ts`): status,
//! connect, "Sync here instead", disconnect, Sync now, options, cancel and the error toast's
//! claim, the first-import preview (`import:preview` for `importerId: 'readwise'`) and the book
//! commands (Re-import, Refresh book info, the Deleted books list and Restore), over the open
//! vault's run service (`shell::readwise`). A failure reaches the user as Electron's
//! sentence (`describeReadwiseError`, `syncReadwiseNow`).

use std::sync::Arc;

use memry_desktop::i18n::{self, Arg, Args};
use memry_desktop::import::ImportPreview;
use memry_desktop::import::runner::ImportRunner;
use memry_desktop::locale::LocaleService;
use memry_desktop::readwise::book_commands::ReadwiseDeletedBook;
use memry_desktop::readwise::connection::{
    OptionsError, ReadwiseOptionsInput, ReadwiseStatus, Sentence, connect_sentence,
    sync_now_sentence,
};
use memry_desktop::readwise::preview::PreviewFailure;
use memry_desktop::readwise::scheduler::ReadwiseRuns;
use memry_desktop::readwise::slot::ReadwiseSlot;
use tauri::{AppHandle, Manager, Runtime, Wry};

use super::blocking;
use super::error::{CommandError, ErrorKind, log_failure};

fn locale<R: Runtime>(app: &AppHandle<R>) -> &'static str {
    app.try_state::<Arc<LocaleService>>()
        .map_or("en", |locale| locale.get())
}

fn sentence<R: Runtime>(app: &AppHandle<R>, sentence: Sentence) -> String {
    let locale = locale(app);
    match sentence {
        Sentence::Key(key) => i18n::t(locale, key, &Args::new()),
        Sentence::SyncsOnDevice(name) => {
            let device = name.unwrap_or_else(|| {
                i18n::t(
                    locale,
                    "errors:importer.readwiseAnotherDevice",
                    &Args::new(),
                )
            });
            let args = Args::from([("device".to_owned(), Arg::from(device.as_str()))]);
            i18n::t(locale, "errors:importer.readwiseSyncsOnDevice", &args)
        }
        Sentence::Raw(text) => text,
    }
}

fn failed(command: &'static str, code: &'static str, message: impl Into<String>) -> CommandError {
    let error = CommandError::new(ErrorKind::Internal, code, message);
    log_failure(command, &error);
    error
}

/// `requireVaultPath`: no open vault, no Readwise.
fn runs<R: Runtime>(
    app: &AppHandle<R>,
    command: &'static str,
) -> Result<Arc<ReadwiseRuns>, CommandError> {
    let current = app
        .try_state::<Arc<ReadwiseSlot>>()
        .and_then(|slot| slot.current());
    current.ok_or_else(|| {
        let message = i18n::t(locale(app), "errors:ipc.noVaultOpen", &Args::new());
        let error = CommandError::new(ErrorKind::NotFound, "no_vault_open", message);
        log_failure(command, &error);
        error
    })
}

async fn status_of(
    runs: Arc<ReadwiseRuns>,
    command: &'static str,
) -> Result<ReadwiseStatus, CommandError> {
    blocking(command, move || {
        runs.status_view()
            .map_err(|e| CommandError::new(ErrorKind::Internal, "readwise_status_failed", e))
    })
    .await
}

/// `import:readwise:status`.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_status<R: Runtime>(
    app: AppHandle<R>,
) -> Result<ReadwiseStatus, CommandError> {
    status_of(
        runs(&app, "import_readwise_status")?,
        "import_readwise_status",
    )
    .await
}

/// `import:readwise:connect`: checks the pasted token with Readwise, then stores it.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_connect(
    app: AppHandle<Wry>,
    token: String,
) -> Result<ReadwiseStatus, CommandError> {
    const COMMAND: &str = "import_readwise_connect";
    let runs = runs(&app, COMMAND)?;
    runs.connect(token).await.map_err(|error| {
        failed(
            COMMAND,
            "readwise_connect_failed",
            sentence(&app, connect_sentence(&error)),
        )
    })
}

/// `import:readwise:take-over`: "Sync here instead". Checks the pasted token, moves the claim
/// here and waits until the server has it, then stores the token; the first run adopts the notes.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_take_over<R: Runtime>(
    app: AppHandle<R>,
    token: String,
) -> Result<ReadwiseStatus, CommandError> {
    const COMMAND: &str = "import_readwise_take_over";
    let runs = runs(&app, COMMAND)?;
    runs.take_over(token).await.map_err(|error| {
        failed(
            COMMAND,
            "readwise_take_over_failed",
            sentence(&app, connect_sentence(&error)),
        )
    })
}

/// `import:preview` for Readwise (`readwiseImporter.preview`): what a first import would bring
/// per category, or an error group when Readwise is not connected or refuses. Writes nothing:
/// no claim, no note, no cursor. `import:cancel` with the same `importId` stops it.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_preview<R: Runtime>(
    app: AppHandle<R>,
    import_id: String,
) -> Result<ImportPreview, CommandError> {
    const COMMAND: &str = "import_readwise_preview";
    if import_id.is_empty() {
        return Err(CommandError::new(
            ErrorKind::Invalid,
            "invalid_input",
            "Invalid input: importId must not be empty",
        ));
    }
    let runs = runs(&app, COMMAND)?;
    let runner = app
        .try_state::<Arc<ImportRunner>>()
        .map(|runner| runner.inner().clone())
        .ok_or_else(|| failed(COMMAND, "import_runner_missing", "no runner"))?;
    let (_registered, cancel) = runner.register(&import_id).map_err(|error| {
        CommandError::new(ErrorKind::Invalid, "import_failed", error.to_string())
    })?;
    match runs.preview(&cancel).await {
        Ok(preview) => Ok(preview),
        Err(PreviewFailure::Cancelled) => Err(CommandError::new(
            ErrorKind::Internal,
            "readwise_preview_cancelled",
            PreviewFailure::Cancelled.to_string(),
        )),
        Err(PreviewFailure::Failed(error)) => {
            Err(failed(COMMAND, "readwise_preview_failed", error))
        }
    }
}

/// `import:readwise:disconnect`: the token and run state go, the notes stay.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_disconnect(app: AppHandle<Wry>) -> Result<(), CommandError> {
    const COMMAND: &str = "import_readwise_disconnect";
    let runs = runs(&app, COMMAND)?;
    blocking(COMMAND, move || {
        runs.disconnect()
            .map_err(|e| CommandError::new(ErrorKind::Internal, "readwise_disconnect_failed", e))
    })
    .await
}

/// `import:readwise:sync-now`: runs now, or joins the scheduled run, and returns when it ends.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_sync_now(app: AppHandle<Wry>) -> Result<(), CommandError> {
    const COMMAND: &str = "import_readwise_sync_now";
    let runs = runs(&app, COMMAND)?;
    match runs.sync_now_async().await {
        Ok(_) => Ok(()),
        Err(error) => Err(failed(
            COMMAND,
            "readwise_sync_failed",
            sentence(&app, sync_now_sentence(&error)),
        )),
    }
}

/// `import:readwise:set-options`: writes the given options, answers the status.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_set_options(
    app: AppHandle<Wry>,
    input: ReadwiseOptionsInput,
) -> Result<ReadwiseStatus, CommandError> {
    const COMMAND: &str = "import_readwise_set_options";
    let runs = runs(&app, COMMAND)?;
    let writer = Arc::clone(&runs);
    blocking(COMMAND, move || {
        writer.set_options(&input).map_err(|error| match error {
            OptionsError::InvalidRoot => {
                CommandError::new(ErrorKind::Invalid, "invalid_root_folder", error.to_string())
            }
            OptionsError::Failed(e) => {
                CommandError::new(ErrorKind::Internal, "readwise_options_failed", e)
            }
        })
    })
    .await?;
    status_of(runs, COMMAND).await
}

/// `import:readwise:cancel`: stops the run in progress at its next book.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_cancel(app: AppHandle<Wry>) -> Result<(), CommandError> {
    runs(&app, "import_readwise_cancel")?.cancel();
    Ok(())
}

/// `import:readwise:ack-error-toast`: `first` once per parked episode.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_ack_error_toast(app: AppHandle<Wry>) -> Result<bool, CommandError> {
    const COMMAND: &str = "import_readwise_ack_error_toast";
    let runs = runs(&app, COMMAND)?;
    blocking(COMMAND, move || {
        runs.ack_error_toast()
            .map_err(|e| CommandError::new(ErrorKind::Internal, "readwise_status_failed", e))
    })
    .await
}

/// A book command (`registerCommand(..., 'errors:importer.readwiseBookCommandFailed')`): the
/// thrown sentence, or the fallback when it has none.
async fn book_command<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    command: &'static str,
    run: impl FnOnce(&ReadwiseRuns) -> Result<T, Sentence> + Send + 'static,
) -> Result<T, CommandError> {
    let runs = runs(app, command)?;
    let outcome = blocking(command, move || Ok(run(&runs))).await?;
    outcome.map_err(|refused| {
        let message = match sentence(app, refused) {
            empty if empty.is_empty() => i18n::t(
                locale(app),
                "errors:importer.readwiseBookCommandFailed",
                &Args::new(),
            ),
            message => message,
        };
        failed(command, "readwise_book_command_failed", message)
    })
}

/// `ReadwiseBookCommandSchema`: `noteId` is a non-empty string.
fn note_id(note_id: &str) -> Result<(), CommandError> {
    match note_id.is_empty() {
        true => Err(CommandError::new(
            ErrorKind::Invalid,
            "invalid_input",
            "Invalid input: noteId must not be empty",
        )),
        false => Ok(()),
    }
}

/// `import:readwise:reimport-book`: the note's section is written again from the full book.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_reimport_book<R: Runtime>(
    app: AppHandle<R>,
    note_id: String,
) -> Result<(), CommandError> {
    self::note_id(&note_id)?;
    book_command(&app, "import_readwise_reimport_book", move |runs| {
        runs.reimport_book(&note_id)
    })
    .await
}

/// `import:readwise:refresh-book`: the book's Readwise fields, cover and missing tags.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_refresh_book<R: Runtime>(
    app: AppHandle<R>,
    note_id: String,
) -> Result<(), CommandError> {
    self::note_id(&note_id)?;
    book_command(&app, "import_readwise_refresh_book", move |runs| {
        runs.refresh_book(&note_id)
    })
    .await
}

/// `import:readwise:list-deleted`: the books whose note the user deleted. Writes nothing.
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_list_deleted<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<ReadwiseDeletedBook>, CommandError> {
    book_command(&app, "import_readwise_list_deleted", |runs| {
        runs.list_deleted_books()
    })
    .await
}

/// `import:readwise:restore-book`: a deleted book's note, by exactly one of a v2 book id or a
/// Reader document id (`ReadwiseRestoreBookSchema`).
#[tauri::command]
#[specta::specta]
pub async fn import_readwise_restore_book<R: Runtime>(
    app: AppHandle<R>,
    readwise_book_id: Option<i64>,
    reader_document_id: Option<String>,
) -> Result<(), CommandError> {
    const COMMAND: &str = "import_readwise_restore_book";
    match (readwise_book_id, reader_document_id) {
        (Some(id), None) if id > 0 => {
            book_command(&app, COMMAND, move |runs| runs.restore_book(id)).await
        }
        (None, Some(id)) if !id.is_empty() => {
            book_command(&app, COMMAND, move |runs| runs.restore_reader_document(&id)).await
        }
        _ => Err(CommandError::new(
            ErrorKind::Invalid,
            "invalid_input",
            "Invalid input: give exactly one of readwiseBookId or readerDocumentId",
        )),
    }
}
