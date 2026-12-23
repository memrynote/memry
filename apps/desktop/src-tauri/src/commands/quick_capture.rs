//! The quick capture window's own commands (`quick-capture:resize` and
//! `quick-capture:open-settings` of `electron-final:src/main/index.ts`). Closing it is
//! `window_close`, and its clipboard prefill is `clipboard_read_image`, then
//! `shell_clipboard_read_text`.

use tauri::{AppHandle, Wry};

use super::error::{CommandError, ErrorKind, log_failure};
use crate::windows::quick_capture;

/// The card's measured height in logical pixels; the shell clamps it to 120 to 400 and keeps the
/// width. Does nothing while the window is closed.
#[tauri::command]
#[specta::specta]
pub fn quick_capture_resize(app: AppHandle<Wry>, height: f64) -> Result<(), CommandError> {
    if !height.is_finite() {
        let error = CommandError::new(
            ErrorKind::Invalid,
            "invalid",
            "quick capture height must be a number".to_owned(),
        );
        log_failure("quick_capture_resize", &error);
        return Err(error);
    }
    quick_capture::resize(&app, height).map_err(|error| {
        let error = CommandError::new(ErrorKind::Internal, "window", error.to_string());
        log_failure("quick_capture_resize", &error);
        error
    })
}

/// Brings the main window forward on the settings `section` (`general` when none) and closes
/// quick capture.
#[tauri::command]
#[specta::specta]
pub fn quick_capture_open_settings(app: AppHandle<Wry>, section: Option<String>) {
    quick_capture::open_settings(&app, section);
}
