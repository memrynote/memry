//! The `memrynote` terminal command under test (#3552). The shim goes into PATH directories of
//! the user's home and `/usr/local/bin` (`ShimOptions::current`), and the harness keeps the real
//! `HOME`, so with an open gate the settings commands use only the directories a spec gave
//! `e2e_terminal_command_dirs`, and fail until it has. An e2e run never refreshes the shims at
//! launch (`shell/terminal_shim.rs`), so `e2e_terminal_command_refresh` runs that refresh once
//! over the same directories.

use std::io;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use memrynote_cli::shim::{self, ShimOptions};
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::error::{CommandError, ErrorKind};

/// The candidate directories of this e2e run; none until a spec sets them.
#[derive(Default)]
pub struct TerminalCommandDirs(Mutex<Option<Vec<PathBuf>>>);

impl TerminalCommandDirs {
    pub fn set(&self, dirs: Vec<PathBuf>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(dirs);
    }

    /// `ShimOptions::current` over the set directories. Unset, it fails, so the run reads and
    /// writes none of the host's PATH directories.
    pub fn options(&self) -> io::Result<ShimOptions> {
        let dirs = self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .ok_or_else(|| {
                io::Error::other(
                    "an e2e run uses the terminal command only in the directories \
                     e2e_terminal_command_dirs set",
                )
            })?;
        Ok(ShimOptions {
            bin_dirs: dirs,
            ..ShimOptions::current()?
        })
    }
}

/// The options under an open gate; `None` when the gate is closed.
pub fn options<R: Runtime>(app: &AppHandle<R>) -> Option<io::Result<ShimOptions>> {
    app.try_state::<TerminalCommandDirs>()
        .map(|dirs| dirs.options())
}

/// Sets the candidate directories, in preference order, for the rest of the run.
#[tauri::command]
pub fn e2e_terminal_command_dirs<R: Runtime>(
    app: AppHandle<R>,
    bin_dirs: Vec<String>,
) -> Result<(), CommandError> {
    let state = app
        .try_state::<TerminalCommandDirs>()
        .ok_or_else(super::disabled)?;
    if bin_dirs.is_empty() {
        return Err(CommandError::new(
            ErrorKind::Invalid,
            "e2e_terminal_command_dirs",
            "binDirs is empty",
        ));
    }
    state.set(bin_dirs.into_iter().map(PathBuf::from).collect());
    Ok(())
}

/// Runs the launch refresh (`shim::refresh`) once over the set directories and returns the
/// paths it could not refresh, each as `<path>: <error>`.
#[tauri::command]
pub fn e2e_terminal_command_refresh<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<String>, CommandError> {
    let options = app
        .try_state::<TerminalCommandDirs>()
        .ok_or_else(super::disabled)?
        .options()
        .map_err(|error| {
            CommandError::new(
                ErrorKind::Invalid,
                "e2e_terminal_command_refresh",
                error.to_string(),
            )
        })?;
    Ok(shim::refresh(&options)
        .into_iter()
        .map(|(path, error)| format!("{}: {error}", path.display()))
        .collect())
}
