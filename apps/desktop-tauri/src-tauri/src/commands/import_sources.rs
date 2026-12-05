//! The Apple Notes and OneNote commands of the import dialog's panels
//! (`AppleNotesImportChannels` of `ipc/import-handlers.ts:104,111`, `OneNoteImportChannels` of
//! `ipc/onenote-import-handlers.ts`).
//!
//! Apple Notes reads the library the import picker returned: its folder tree with note counts
//! (`scanAppleNotesFolders`) and how many locked notes a Notes password opens
//! (`checkNotesUnlock`), on every platform as Electron's handlers did. A path the picker did not
//! return is refused (`ImportGrants::admits_preview`), and the pick stays for the run. OneNote
//! has no importer in this build: Electron leaves it out of `import:list` without an Azure
//! client id, so it reports itself not configured and its sign-in and notebook list refuse
//! with Electron's sentence.

use memry_desktop::import::apple_notes::locked::{AppleNotesUnlockCheck, check_notes_unlock};
use memry_desktop::import::apple_notes::store::{AppleNotesFolders, StoreError, scan_folders};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use super::blocking;
use super::error::{CommandError, ErrorKind};
use super::notes_import::grants;

/// `onenote-import-handlers.ts:63`, and `connectOneNote` (`onenote-auth.ts:382`) without a
/// client id.
pub const ONENOTE_NOT_CONFIGURED: &str =
    "OneNote import is not configured (missing ONENOTE_CLIENT_ID).";

/// What a command of an importer this build lacks answers besides its refusal: nothing, so the
/// binding's answer is `never`.
#[derive(Debug, Serialize, specta::Type)]
pub enum Refused {}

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

/// `OneNoteAccountInfo`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct OneNoteAccountInfo {
    pub name: String,
    pub email: String,
}

/// `OneNoteAuthStatusResult`: `account` is `null` when no account is signed in.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct OneNoteAuthStatus {
    pub configured: bool,
    pub connected: bool,
    pub account: Option<OneNoteAccountInfo>,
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

fn onenote_not_configured() -> CommandError {
    CommandError::new(
        ErrorKind::Invalid,
        "onenote_not_configured",
        ONENOTE_NOT_CONFIGURED,
    )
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

/// `import:onenote:status`: `getOneNoteAuthStatus` without a client id.
#[tauri::command]
#[specta::specta]
pub fn import_onenote_status() -> OneNoteAuthStatus {
    OneNoteAuthStatus {
        configured: false,
        connected: false,
        account: None,
    }
}

/// `import:onenote:connect`: `connectOneNote` without a client id refuses before any sign-in.
#[tauri::command]
#[specta::specta]
pub fn import_onenote_connect() -> Result<Refused, CommandError> {
    Err(onenote_not_configured())
}

/// `import:onenote:disconnect`: this build never signed in to Microsoft, so no token is held
/// and nothing is left to forget.
#[tauri::command]
#[specta::specta]
pub fn import_onenote_disconnect() {}

/// `import:onenote:notebooks`: refused without a client id, before any request.
#[tauri::command]
#[specta::specta]
pub fn import_onenote_notebooks() -> Result<Refused, CommandError> {
    Err(onenote_not_configured())
}
