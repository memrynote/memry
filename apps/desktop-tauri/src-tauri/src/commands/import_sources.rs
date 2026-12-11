//! The Apple Notes and OneNote commands of the import dialog's panels
//! (`AppleNotesImportChannels` of `ipc/import-handlers.ts:104,111`, `OneNoteImportChannels` of
//! `ipc/onenote-import-handlers.ts`).
//!
//! Apple Notes reads the library the import picker returned: its folder tree with note counts
//! (`scanAppleNotesFolders`) and how many locked notes a Notes password opens
//! (`checkNotesUnlock`), on every platform as Electron's handlers did. A path the picker did not
//! return is refused (`ImportGrants::admits_preview`), and the pick stays for the run. OneNote
//! signs in to Microsoft and lists the account's notebooks over
//! `memry_desktop::import::onenote::{auth, graph}`. A build without an Azure client id reports
//! itself not configured, and its sign-in and notebook list refuse with Electron's sentence.

use memry_desktop::config::RuntimeConfig;
use memry_desktop::import::apple_notes::locked::{AppleNotesUnlockCheck, check_notes_unlock};
use memry_desktop::import::apple_notes::store::{AppleNotesFolders, StoreError, scan_folders};
use memry_desktop::import::onenote::auth::{OneNoteAuth, OneNoteAuthStatus};
use memry_desktop::import::onenote::error::OneNoteError;
use memry_desktop::import::onenote::graph::{GraphClient, OneNoteNotebookDto};
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::paths::DEVICE_VAR;
use memry_desktop::seams::secure_store::KeyringStore;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::{CommandError, ErrorKind, log_failure};
use super::notes_import::grants;
use crate::shell::external;

/// `onenote-import-handlers.ts:63`, and `connectOneNote` (`onenote-auth.ts:382`) without a
/// client id.
pub const ONENOTE_NOT_CONFIGURED: &str =
    "OneNote import is not configured (missing ONENOTE_CLIENT_ID).";

/// `NOTEBOOK_SCAN_TIMEOUT_MS`: the picker answers or fails, never hangs behind minutes of
/// rate-limit backoff.
const NOTEBOOK_SCAN_TIMEOUT: Duration = Duration::from_secs(90);

/// `AppleNotesFoldersSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppleNotesFoldersInput {
    pub source_path: String,
}

/// `AppleNotesCheckUnlockSchema`. The password is never stored or logged.
#[derive(Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppleNotesCheckUnlockInput {
    pub source_path: String,
    pub password: String,
}

/// `OneNoteNotebooksResult`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct OneNoteNotebooksResult {
    pub notebooks: Vec<OneNoteNotebookDto>,
}

fn invalid(field: &str) -> CommandError {
    CommandError::new(
        ErrorKind::Invalid,
        "invalid_input",
        format!("Invalid input: {field} must not be empty"),
    )
}

/// A library that could not be read, with the sentence Electron's handler answered.
fn apple_notes_failed(error: StoreError) -> CommandError {
    CommandError::new(ErrorKind::Internal, "apple_notes_read_failed", error.0)
}

/// The picked library `source_path` names, read on a blocking thread by `read`.
async fn read_picked<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    command: &'static str,
    source_path: String,
    read: impl FnOnce(&str) -> Result<T, StoreError> + Send + 'static,
) -> Result<T, CommandError> {
    let grants = grants(app)?;
    blocking(command, move || {
        grants
            .admits_preview(std::slice::from_ref(&source_path))
            .map_err(|refused| {
                CommandError::new(
                    ErrorKind::Invalid,
                    "import_path_refused",
                    refused.to_string(),
                )
            })?;
        read(&source_path).map_err(apple_notes_failed)
    })
    .await
}

/// Set when a command's future is dropped, as when the runtime shuts down, so its blocking read
/// stops at the next note instead of running on.
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// A OneNote failure with its sentence, which the panel shows.
fn onenote_failed(command: &str, error: &OneNoteError) -> CommandError {
    let kind = match error {
        OneNoteError::NotConfigured => ErrorKind::Invalid,
        OneNoteError::NotConnected => ErrorKind::Auth,
        OneNoteError::Keychain(_) => ErrorKind::SecureStore,
        OneNoteError::Network(_) => ErrorKind::Transport,
        OneNoteError::Loopback | OneNoteError::Browser => ErrorKind::Internal,
        _ => ErrorKind::Api,
    };
    let error = CommandError::new(kind, error.code(), error.to_string());
    if kind != ErrorKind::Invalid {
        log_failure(command, &error);
    }
    error
}

/// The importer's Microsoft sign-in, built on first use from the build's client id, the keychain
/// and `MEMRY_DEVICE`; `None` when the build has no OneNote client id.
pub(crate) fn onenote_auth<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Option<Arc<OneNoteAuth>>, CommandError> {
    if let Some(auth) = app.try_state::<Arc<OneNoteAuth>>() {
        return Ok(Some(auth.inner().clone()));
    }
    let Some(config) = app.try_state::<RuntimeConfig>() else {
        return Ok(None);
    };
    if config
        .onenote_client_id
        .as_deref()
        .is_none_or(|id| id.trim().is_empty())
    {
        return Ok(None);
    }
    let keychain = app.try_state::<Arc<KeyringStore>>().ok_or_else(|| {
        CommandError::new(
            ErrorKind::Internal,
            "onenote_unavailable",
            "OneNote cannot run: no keychain",
        )
    })?;
    let device = app
        .try_state::<LaunchEnv>()
        .and_then(|env| env.get(DEVICE_VAR).map(str::to_owned));
    let Some(auth) = OneNoteAuth::for_app(&config, keychain.inner().clone(), device) else {
        return Ok(None);
    };
    app.manage(auth);
    // A concurrent first call may have managed its own first; both use the one that won.
    Ok(Some(app.state::<Arc<OneNoteAuth>>().inner().clone()))
}

fn configured<R: Runtime>(
    app: &AppHandle<R>,
    command: &str,
) -> Result<Arc<OneNoteAuth>, CommandError> {
    onenote_auth(app)?.ok_or_else(|| onenote_failed(command, &OneNoteError::NotConfigured))
}

/// `import:apple-notes:folders`: the account, folder and subfolder tree of the picked library,
/// with note counts (`scanAppleNotesFolders`).
#[tauri::command]
#[specta::specta]
pub async fn import_apple_notes_folders<R: Runtime>(
    app: AppHandle<R>,
    input: AppleNotesFoldersInput,
) -> Result<AppleNotesFolders, CommandError> {
    if input.source_path.is_empty() {
        return Err(invalid("sourcePath"));
    }
    read_picked(
        &app,
        "import_apple_notes_folders",
        input.source_path,
        scan_folders,
    )
    .await
}

/// `import:apple-notes:check-unlock`: how many locked notes the password opens
/// (`checkNotesUnlock`). The password is used for this check and dropped.
#[tauri::command]
#[specta::specta]
pub async fn import_apple_notes_check_unlock<R: Runtime>(
    app: AppHandle<R>,
    input: AppleNotesCheckUnlockInput,
) -> Result<AppleNotesUnlockCheck, CommandError> {
    if input.source_path.is_empty() {
        return Err(invalid("sourcePath"));
    }
    if input.password.is_empty() {
        return Err(invalid("password"));
    }
    let password = input.password;
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel = CancelOnDrop(Arc::clone(&cancelled));
    read_picked(
        &app,
        "import_apple_notes_check_unlock",
        input.source_path,
        move |path| check_notes_unlock(path, &password, &|| cancelled.load(Ordering::Relaxed)),
    )
    .await
}

/// `import:onenote:status`: `getOneNoteAuthStatus`.
#[tauri::command]
#[specta::specta]
pub async fn import_onenote_status<R: Runtime>(
    app: AppHandle<R>,
) -> Result<OneNoteAuthStatus, CommandError> {
    let Some(auth) = onenote_auth(&app)? else {
        return Ok(OneNoteAuthStatus::NOT_CONFIGURED);
    };
    auth.status()
        .await
        .map_err(|error| onenote_failed("import_onenote_status", &error))
}

/// `import:onenote:connect`: `connectOneNote`, the consent in the system browser.
#[tauri::command]
#[specta::specta]
pub async fn import_onenote_connect<R: Runtime>(
    app: AppHandle<R>,
) -> Result<OneNoteAuthStatus, CommandError> {
    const COMMAND: &str = "import_onenote_connect";
    let auth = configured(&app, COMMAND)?;
    let opener = app.clone();
    let browser = move |url: &str| {
        external::open_url_confirmed(&opener, url).map_err(|error| error.code.to_string())
    };
    let account = auth
        .connect(&browser)
        .await
        .map_err(|error| onenote_failed(COMMAND, &error))?;
    Ok(OneNoteAuthStatus {
        configured: true,
        connected: true,
        account: Some(account),
    })
}

/// `import:onenote:disconnect`: `disconnectOneNote`. A build without a client id holds no
/// token, so nothing is left to forget.
#[tauri::command]
#[specta::specta]
pub async fn import_onenote_disconnect<R: Runtime>(app: AppHandle<R>) -> Result<(), CommandError> {
    let Some(auth) = onenote_auth(&app)? else {
        return Ok(());
    };
    auth.disconnect()
        .await
        .map_err(|error| onenote_failed("import_onenote_disconnect", &error))
}

/// `import:onenote:notebooks`: the notebook tree for the section picker, or a refusal after 90
/// seconds (`NOTEBOOK_SCAN_TIMEOUT_MS`).
#[tauri::command]
#[specta::specta]
pub async fn import_onenote_notebooks<R: Runtime>(
    app: AppHandle<R>,
) -> Result<OneNoteNotebooksResult, CommandError> {
    const COMMAND: &str = "import_onenote_notebooks";
    let auth = configured(&app, COMMAND)?;
    let graph = GraphClient::new(auth, Default::default());
    let notebooks = tokio::time::timeout(NOTEBOOK_SCAN_TIMEOUT, graph.notebook_trees())
        .await
        .unwrap_or(Err(OneNoteError::NotebooksTimedOut))
        .map_err(|error| onenote_failed(COMMAND, &error))?;
    Ok(OneNoteNotebooksResult { notebooks })
}
