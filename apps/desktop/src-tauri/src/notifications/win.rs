//! Windows toasts through WinRT (`memry_desktop::shell::notifications::toast`), with the same
//! functions as `plugin.rs`. The plugin cannot withdraw a toast it has shown, so a dismissed,
//! snoozed or deleted reminder kept its toast in Action Center, and a snoozed one that fired
//! again stacked a second toast next to it.

use memry_desktop::shell::notifications::toast::{self, GROUP, POWERSHELL_APP_ID, ToastTarget};
use tauri::{AppHandle, Wry};

use super::NotificationPermission;
use crate::commands::error::CommandError;

/// A click is routed by the toast itself (`post`), so nothing registers at boot.
pub fn init(_app: &AppHandle<Wry>) -> Result<(), CommandError> {
    Ok(())
}

/// Windows answers granted, as the plugin did.
pub fn permission(_app: &AppHandle<Wry>) -> Result<NotificationPermission, String> {
    Ok(NotificationPermission::Granted)
}

/// Shows the toast under `key`, which replaces the toast shown under it before, also one an
/// earlier launch left in Action Center. A click routes notification `id`.
pub fn post(
    app: &AppHandle<Wry>,
    id: i32,
    key: &str,
    title: String,
    body: String,
    silent: bool,
) -> Result<(), String> {
    let handle = app.clone();
    toast::show(&target(app), key, &title, &body, silent, move || {
        super::route_click(&handle, Some(id));
    })
    .map_err(|error| error.to_string())
}

/// Takes the toast shown under `key` (notifications `ids`) off the screen and out of Action
/// Center. A failure leaves the toast there, so it is a warning, as in Electron
/// (`reminders.ts:283-285`).
pub fn withdraw(app: &AppHandle<Wry>, key: &str, ids: Vec<i32>) {
    let target = target(app);
    if let Err(error) = toast::remove(&target, key) {
        tracing::warn!(
            scope = "Notifications",
            "could not withdraw the toast of {key} (ids {ids:?}, group {}): {error}",
            target.group
        );
    }
}

/// The plugin's rule for the app user model id: the installed app shows toasts under its
/// identifier, and a binary run from cargo's `target\debug` or `target\release` is not installed,
/// so it uses PowerShell's.
fn target(app: &AppHandle<Wry>) -> ToastTarget {
    let installed = tauri::utils::platform::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf))
        .is_some_and(|dir| !(dir.ends_with("target\\debug") || dir.ends_with("target\\release")));
    ToastTarget {
        app_id: if installed {
            app.config().identifier.clone()
        } else {
            POWERSHELL_APP_ID.to_owned()
        },
        group: GROUP.to_owned(),
    }
}
