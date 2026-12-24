//! "Re-import from this folder" on the open vault's `electronNotImported` notice (#6138): the
//! session closes the vault, `memry_desktop::electron_import::orchestrator::reimport` replaces
//! its empty core with an import of the folder's Electron data, and the vault opens again.

use std::path::PathBuf;
use std::sync::Arc;

use memry_desktop::electron_import::orchestrator::reimport::reimport_vault;
use memry_desktop::electron_import::orchestrator::wall_clock_ms;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::seams::secure_store::KeyringStore;
use memry_desktop::session::{Session, SessionError};
use tauri::{AppHandle, Manager, Wry};

use super::blocking;
use super::error::CommandError;
use crate::migration::electron::launch_profile;

/// Re-imports the open vault from its folder and opens it again. Refused when no vault is open
/// or its core is not the empty Electron one; a failed import leaves the vault as it was, open.
#[tauri::command]
#[specta::specta]
pub async fn vault_reimport_electron(app: AppHandle<Wry>) -> Result<(), CommandError> {
    let session = app.state::<Session>().inner().clone();
    let env = launch_profile(&app.state::<LaunchEnv>());
    let keychain = app
        .try_state::<Arc<KeyringStore>>()
        .map(|keychain| keychain.inner().clone());
    blocking("vault_reimport_electron", move || {
        let path = session
            .status()
            .path
            .map(PathBuf::from)
            .ok_or_else(|| SessionError::Invalid("No vault is open".into()))
            .map_err(|error| CommandError::from_core(&error))?;
        session
            .reimport(&path, |folder| {
                let keychain = keychain.as_deref().map(|keychain| keychain as _);
                reimport_vault(env.as_ref(), keychain, folder, wall_clock_ms())
                    .map_err(|e| e.to_string())
            })
            .map(drop)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}
