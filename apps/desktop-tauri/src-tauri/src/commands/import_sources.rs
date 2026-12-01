//! The Apple Notes and OneNote commands of the import dialog's panels
//! (`AppleNotesImportChannels` of `ipc/import-handlers.ts:104,111`, `OneNoteImportChannels` of
//! `ipc/onenote-import-handlers.ts`), on a build that has neither importer.
//!
//! Electron leaves an importer out of `import:list` where it cannot run (`register-builtins.ts`:
//! Apple Notes only on macOS, OneNote only with an Azure client id), and this build registers
//! neither (`memry_desktop::import::Registry::builtin`). A panel that still opens answers as
//! Electron's commands answer there: OneNote reports itself not configured, and its sign-in and
//! notebook list refuse with Electron's sentence. Apple Notes refuses its folder scan and password
//! check with a sentence that says the import is not available. No command reads a file or
//! returns a result it did not compute.

use serde::{Deserialize, Serialize};

use super::error::{CommandError, ErrorKind};

/// `onenote-import-handlers.ts:63`, and `connectOneNote` (`onenote-auth.ts:382`) without a
/// client id.
pub const ONENOTE_NOT_CONFIGURED: &str =
    "OneNote import is not configured (missing ONENOTE_CLIENT_ID).";

/// What the Apple Notes panel shows when this build is asked to read a library.
pub const APPLE_NOTES_UNAVAILABLE: &str = "Apple Notes import is not available in this build.";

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

fn apple_notes_unavailable() -> CommandError {
    CommandError::new(
        ErrorKind::Invalid,
        "apple_notes_unavailable",
        APPLE_NOTES_UNAVAILABLE,
    )
}

fn onenote_not_configured() -> CommandError {
    CommandError::new(
        ErrorKind::Invalid,
        "onenote_not_configured",
        ONENOTE_NOT_CONFIGURED,
    )
}

/// `import:apple-notes:folders`: refused, since this build cannot read an Apple Notes library.
#[tauri::command]
#[specta::specta]
pub fn import_apple_notes_folders(input: AppleNotesFoldersInput) -> Result<Refused, CommandError> {
    if input.source_path.is_empty() {
        return Err(invalid("sourcePath"));
    }
    Err(apple_notes_unavailable())
}

/// `import:apple-notes:check-unlock`: refused as the folder scan is; the password is dropped.
#[tauri::command]
#[specta::specta]
pub fn import_apple_notes_check_unlock(
    input: AppleNotesCheckUnlockInput,
) -> Result<Refused, CommandError> {
    if input.source_path.is_empty() {
        return Err(invalid("sourcePath"));
    }
    if input.password.is_empty() {
        return Err(invalid("password"));
    }
    Err(apple_notes_unavailable())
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
