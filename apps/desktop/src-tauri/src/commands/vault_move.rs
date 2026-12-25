//! "Move this vault now" on a folder the open refused as holding the previous app's data that
//! its first-launch run never listed (Kaan, 20 Nov, #5140): the session imports it through the
//! shell's deferred import and opens it.

use std::path::PathBuf;

use memry_desktop::electron_import::orchestrator::DeferredImports;
use memry_desktop::session::Session;
use memry_desktop::session::response::{SelectVaultResponse, open_response};
use tauri::{AppHandle, Manager, Wry};

use super::blocking;
use super::error::{CommandError, ErrorKind, log_soft_failure};

/// Moves the folder at `path` from the previous app and opens it. Refused, with nothing run,
/// unless the last open refused that folder as not moved and no vault is open; a failed move
/// answers the import's error and leaves the folder closed.
#[tauri::command]
#[specta::specta]
pub async fn vault_move_electron(
    app: AppHandle<Wry>,
    path: String,
) -> Result<SelectVaultResponse, CommandError> {
    let session = app.state::<Session>().inner().clone();
    // Managed with the open hook, so present whenever an open can refuse a folder as not moved.
    let imports = app
        .try_state::<DeferredImports>()
        .map(|imports| imports.inner().clone());
    blocking("vault_move_electron", move || {
        let _move_mode = crate::migration::electron::deferred_move_guard();
        let response =
            open_response(
                session.move_electron(&PathBuf::from(path), |folder| match &imports {
                    Some(imports) => imports.move_vault(folder),
                    None => Err("No previous MemryNote app data was found on this device".into()),
                }),
            );
        if !response.success {
            log_soft_failure(
                "vault_move_electron",
                ErrorKind::Storage,
                "vault_move_failed",
                response.error.as_deref().unwrap_or("vault move failed"),
            );
        }
        Ok(response)
    })
    .await
}
