//! The sandbox vault command (Electron `vault:prepare-sandbox`, `prepareSandboxVault` in
//! `electron-final:src/main/vault/index.ts:1346`). The decisions live in
//! `memry_desktop::sandbox::SandboxGenerator`; this parses, finds the bundled template and maps
//! the result.

use std::path::PathBuf;
use std::sync::Arc;

use memry_desktop::paths::AppPaths;
use memry_desktop::sandbox::{SandboxError, SandboxGenerator};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::Session;
use serde::Serialize;
use tauri::{AppHandle, Manager, Wry};

use super::blocking;
use super::error::{CommandError, ErrorKind};

/// `PrepareSandboxResponse` (`packages/contracts/src/vault-api.ts:172`).
#[derive(Debug, Serialize, specta::Type)]
pub struct PrepareSandboxResponse {
    pub path: String,
}

/// Generates the sandbox vault when it is missing, left over from another app version, or
/// `reset`, and resolves to its path. Switching into it stays `vault_switch`.
#[tauri::command]
#[specta::specta]
pub async fn vault_prepare_sandbox(
    app: AppHandle<Wry>,
    reset: Option<bool>,
) -> Result<PrepareSandboxResponse, CommandError> {
    let generator = generator(&app)?;
    let session = app.state::<Session>().inner().clone();
    blocking("vault_prepare_sandbox", move || {
        let path = generator
            .prepare(&session, reset.unwrap_or(false))
            .map_err(|error| refused(&error))?;
        Ok(PrepareSandboxResponse {
            path: path.to_string_lossy().into_owned(),
        })
    })
    .await
}

/// The app's one generator, made on first use: its lock keeps one generation at a time.
fn generator(app: &AppHandle<Wry>) -> Result<Arc<SandboxGenerator>, CommandError> {
    if let Some(generator) = app.try_state::<Arc<SandboxGenerator>>() {
        return Ok(generator.inner().clone());
    }
    let (template, assets) = template_dirs(app)?;
    app.manage(Arc::new(SandboxGenerator::new(
        app.state::<AppPaths>().data_dir.clone(),
        app.package_info().version.to_string(),
        template,
        assets,
        app.state::<Arc<DeviceIdentityStore>>().inner().clone(),
    )));
    Ok(app.state::<Arc<SandboxGenerator>>().inner().clone())
}

/// The template and assets `tauri.conf.json` bundles as `sandbox` and `sandbox-assets`. A
/// debug build reads them from the checkout, as Tauri's resource dir of an unbundled build
/// holds none.
fn template_dirs(app: &AppHandle<Wry>) -> Result<(PathBuf, PathBuf), CommandError> {
    if cfg!(debug_assertions) {
        let checkout = PathBuf::from(env!("MEMRY_CHECKOUT_DIR"));
        return Ok((
            checkout.join("../../crates/memry-desktop/resources/sandbox"),
            checkout.join("../../crates/memry-desktop/tests/fixtures/sandbox-assets"),
        ));
    }
    let resources = app.path().resource_dir().map_err(|error| {
        CommandError::new(ErrorKind::Internal, "resource_dir", error.to_string())
    })?;
    Ok((resources.join("sandbox"), resources.join("sandbox-assets")))
}

/// Electron throws a `VaultError` with `INVALID_PATH` while the sandbox is open.
fn refused(error: &SandboxError) -> CommandError {
    let kind = match error {
        SandboxError::SandboxOpen | SandboxError::TargetNotEmpty(_) => ErrorKind::Invalid,
        _ => ErrorKind::Internal,
    };
    CommandError::new(kind, "sandbox", error.to_string())
}
