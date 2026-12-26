use crate::commands::error::{CommandError, ErrorKind};

fn failure(error: arboard::Error) -> CommandError {
    CommandError::new(ErrorKind::Internal, "e2e_clipboard", error.to_string())
}

/// `None` when the clipboard holds no text.
#[tauri::command]
pub async fn e2e_clipboard_read() -> Result<Option<String>, CommandError> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut clipboard = arboard::Clipboard::new().map_err(failure)?;
        match clipboard.get_text() {
            Ok(text) => Ok(Some(text)),
            Err(arboard::Error::ContentNotAvailable) => Ok(None),
            Err(error) => Err(failure(error)),
        }
    })
    .await
    .map_err(|error| CommandError::new(ErrorKind::Internal, "e2e_clipboard", error.to_string()))?
}

/// Puts `text` on the clipboard as a copy in the page does. On Linux that makes the app's GTK main
/// loop the owner, so a read on the main thread waits on itself (`shell::clipboard`).
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn e2e_clipboard_write(
    app: tauri::AppHandle<tauri::Wry>,
    text: String,
) -> Result<(), CommandError> {
    let (done, written) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_text(&text);
        done.send(()).ok();
    })
    .map_err(|error| CommandError::new(ErrorKind::Internal, "e2e_clipboard", error.to_string()))?;
    written
        .await
        .map_err(|error| CommandError::new(ErrorKind::Internal, "e2e_clipboard", error.to_string()))
}

/// Puts `text` on the clipboard.
#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn e2e_clipboard_write(text: String) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        arboard::Clipboard::new()
            .and_then(|mut clipboard| clipboard.set_text(text))
            .map_err(failure)
    })
    .await
    .map_err(|error| CommandError::new(ErrorKind::Internal, "e2e_clipboard", error.to_string()))?
}

/// Kept for the run: X11 and Wayland serve a clipboard from its owner, so a dropped owner takes
/// the file list with it.
static FILE_LIST_OWNER: std::sync::Mutex<Option<arboard::Clipboard>> = std::sync::Mutex::new(None);

/// Puts `paths` on the clipboard as a file copy in Explorer or Finder does.
#[tauri::command]
pub async fn e2e_clipboard_write_files(paths: Vec<String>) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut clipboard = arboard::Clipboard::new().map_err(failure)?;
        clipboard.set().file_list(&paths).map_err(failure)?;
        *FILE_LIST_OWNER
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(clipboard);
        Ok(())
    })
    .await
    .map_err(|error| CommandError::new(ErrorKind::Internal, "e2e_clipboard", error.to_string()))?
}

/// The width and height of the image on the clipboard, `None` when it holds none. Reads through
/// the clipboard plugin, as `clipboard_write_image` writes, off the main thread (`shell::clipboard`).
#[tauri::command]
pub async fn e2e_clipboard_read_image(
    app: tauri::AppHandle<tauri::Wry>,
) -> Result<Option<(u32, u32)>, CommandError> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    tauri::async_runtime::spawn_blocking(move || {
        app.clipboard()
            .read_image()
            .ok()
            .map(|image| (image.width(), image.height()))
    })
    .await
    .map_err(|error| CommandError::new(ErrorKind::Internal, "e2e_clipboard", error.to_string()))
}

/// Pastes into the main window's focused element as Cmd/Ctrl+V does. WebDriver keys are synthetic
/// and paste nothing, so this runs the webview's own paste command (`shell::clipboard::paste`).
#[tauri::command]
pub async fn e2e_webview_paste(app: tauri::AppHandle<tauri::Wry>) -> Result<(), CommandError> {
    let window = crate::windows::registry::WindowRegistry::main_window(&app)
        .ok_or_else(|| CommandError::new(ErrorKind::Internal, "e2e_clipboard", "no main window"))?;
    crate::shell::clipboard::paste(&window).await
}

/// The WebKitGTK the app runs on, as `2.52.6`; `None` on macOS and Windows.
#[tauri::command]
pub fn e2e_webkitgtk_version() -> Result<Option<String>, CommandError> {
    #[cfg(target_os = "linux")]
    {
        // SAFETY: argument-less getters of the linked library's version.
        let (major, minor, micro) = unsafe {
            (
                webkit2gtk::ffi::webkit_get_major_version(),
                webkit2gtk::ffi::webkit_get_minor_version(),
                webkit2gtk::ffi::webkit_get_micro_version(),
            )
        };
        Ok(Some(format!("{major}.{minor}.{micro}")))
    }
    #[cfg(not(target_os = "linux"))]
    Ok(None)
}
