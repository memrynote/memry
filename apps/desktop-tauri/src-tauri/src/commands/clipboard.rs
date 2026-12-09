//! `clipboard_write_image`: an image the page encoded, onto the OS clipboard. The mind map's
//! Copy as image writes its PNG through the webview's async clipboard first and comes here when the
//! webview refuses (`mind-map-export.ts`). The raw body is the PNG and nothing else: no path, no
//! URL, so the command reads no file. `memry_desktop::shell::clipboard_image` checks the header
//! before anything is decoded.
//!
//! `clipboard_read_image`: quick capture's clipboard image, as PNG bytes
//! (`shell::clipboard::read_png`).
//!
//! `clipboard_write_sensitive` and `clipboard_clear_sensitive`: the recovery phrase's copy, cleared 30 s
//! later or when the phrase screen closes, only while the clipboard still holds it
//! (`memry_desktop::shell::secret_clipboard`).

use memry_desktop::shell::clipboard_image::{self, ImageRefusal};
use tauri::ipc::{Request, Response};
use tauri::{AppHandle, Runtime, Wry};

use super::blocking;
use super::error::{CommandError, ErrorKind, log_failure};
use crate::binary;

fn clipboard_failed(message: String) -> CommandError {
    CommandError::new(ErrorKind::Internal, "clipboard_write", message)
}

fn refused(refusal: ImageRefusal) -> CommandError {
    let message = match refusal {
        ImageRefusal::NotPng => "The copied image is not a PNG.",
        ImageRefusal::TooLarge => "The image is too large to copy.",
    };
    CommandError::new(ErrorKind::Invalid, refusal.code(), message)
}

/// Puts the PNG in the raw request body (`invokeBinary`, meta `{}`) on the clipboard as an image.
/// Listed in `binary::COMMANDS`; not a specta command.
#[tauri::command]
pub async fn clipboard_write_image<R: Runtime>(
    app: AppHandle<R>,
    request: Request<'_>,
) -> Result<(), CommandError> {
    let body = binary::raw_body(&request)?;
    // Refused before the body is copied or decoded.
    if let Err(refusal) = clipboard_image::png_size(body) {
        let error = refused(refusal);
        log_failure("clipboard_write_image", &error);
        return Err(error);
    }
    let body = body.to_vec();
    blocking("clipboard_write_image", move || {
        crate::shell::clipboard::write_png(&app, &body)
    })
    .await
}

/// The clipboard image as PNG bytes, empty when the clipboard holds none. Listed in
/// `binary::COMMANDS`; not a specta command.
#[tauri::command]
pub async fn clipboard_read_image() -> Result<Response, CommandError> {
    blocking("clipboard_read_image", || {
        crate::shell::clipboard::read_png().map(|png| binary::response(png.unwrap_or_default()))
    })
    .await
}

/// Puts `text` (the recovery phrase) on the clipboard and clears it 30 s later unless the user
/// copied something else.
#[tauri::command]
#[specta::specta]
pub async fn clipboard_write_sensitive(
    app: AppHandle<Wry>,
    text: String,
) -> Result<(), CommandError> {
    blocking("clipboard_write_sensitive", move || {
        crate::shell::clipboard::secret(&app)
            .write(&text)
            .map_err(clipboard_failed)
    })
    .await
}

/// Clears the recovery phrase now if the clipboard still holds it.
#[tauri::command]
#[specta::specta]
pub async fn clipboard_clear_sensitive(app: AppHandle<Wry>) -> Result<(), CommandError> {
    blocking("clipboard_clear_sensitive", move || {
        crate::shell::clipboard::secret(&app)
            .clear()
            .map(|_| ())
            .map_err(clipboard_failed)
    })
    .await
}
