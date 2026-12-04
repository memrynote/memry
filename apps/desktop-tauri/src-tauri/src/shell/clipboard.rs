//! The app's own clipboard access: the text read of quick capture's prefill and Edit > Paste and
//! Match Style, the image write of `clipboard_write_image`, and the recovery phrase's copy and clear
//! (`memry_desktop::shell::secret_clipboard`).

use std::sync::OnceLock;
use std::time::Duration;

use memry_desktop::shell::secret_clipboard::{Marker, Pasteboard, SecretClipboard, Timer};
use tauri::image::Image;
use tauri::{AppHandle, Runtime, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::commands::error::{CommandError, ErrorKind};

/// The clipboard text, or `""` when it holds none, as Electron's `clipboard.readText()` answered.
/// Never on the main thread: on Linux that thread answers the app's own selection requests, so a
/// read there of text the page copied waits on itself (the plugin's `read_text` warns of it).
pub async fn read_text(app: &AppHandle<Wry>) -> String {
    let app = app.clone();
    match tauri::async_runtime::spawn_blocking(move || app.clipboard().read_text()).await {
        Ok(Ok(text)) => text,
        // arboard reports an empty or a non-text clipboard as an error, and the plugin keeps only
        // its message; Electron answered "" for those as for every other failure.
        Ok(Err(error)) => {
            tracing::debug!(scope = "Clipboard", "no text was read: {error}");
            String::new()
        }
        Err(error) => {
            tracing::warn!(
                scope = "Clipboard",
                "the clipboard read did not run: {error}"
            );
            String::new()
        }
    }
}

/// Decodes `png` and puts it on the clipboard as an image. The caller has checked the header
/// (`memry_desktop::shell::clipboard_image`). Blocking work, never on the main thread (above).
pub fn write_png<R: Runtime>(app: &AppHandle<R>, png: &[u8]) -> Result<(), CommandError> {
    let image = Image::from_bytes(png).map_err(|error| {
        CommandError::new(
            ErrorKind::Invalid,
            "clipboard_image_decode",
            error.to_string(),
        )
    })?;
    app.clipboard().write_image(&image).map_err(|error| {
        CommandError::new(ErrorKind::Internal, "clipboard_write", error.to_string())
    })
}

/// The one owner of the recovery phrase's clipboard copy.
pub fn secret(app: &AppHandle<Wry>) -> &'static SecretClipboard {
    static SECRET: OnceLock<SecretClipboard> = OnceLock::new();
    SECRET.get_or_init(|| SecretClipboard::new(OsPasteboard(app.clone()), ThreadTimer))
}

/// The plugin writes and clears; the platform marker below tells whether the clipboard changed.
struct OsPasteboard(AppHandle<Wry>);

impl Pasteboard for OsPasteboard {
    fn write_text(&self, text: &str) -> Result<Marker, String> {
        self.0
            .clipboard()
            .write_text(text)
            .map_err(|error| error.to_string())?;
        written_marker(text)
    }

    fn marker(&self) -> Result<Marker, String> {
        current_marker()
    }

    fn clear(&self) -> Result<(), String> {
        self.0
            .clipboard()
            .clear()
            .map_err(|error| error.to_string())
    }
}

/// A thread that sleeps, so the clear runs with the app idle or in the background.
struct ThreadTimer;

impl Timer for ThreadTimer {
    fn after(&self, delay: Duration, task: Box<dyn FnOnce() + Send>) {
        let spawned = std::thread::Builder::new()
            .name("clipboard-clear".into())
            .spawn(move || {
                std::thread::sleep(delay);
                task();
            });
        if let Err(error) = spawned {
            tracing::warn!(
                scope = "Clipboard",
                "the recovery phrase clear was not scheduled: {error}"
            );
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn written_marker(_text: &str) -> Result<Marker, String> {
    current_marker()
}

/// `changeCount` only: reading the content would show macOS's paste privacy alert.
#[cfg(target_os = "macos")]
fn current_marker() -> Result<Marker, String> {
    let count = objc2_app_kit::NSPasteboard::generalPasteboard().changeCount();
    Ok(Marker(count as u64))
}

#[cfg(windows)]
fn current_marker() -> Result<Marker, String> {
    // SAFETY: takes no arguments and touches no memory of ours.
    let number = unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() };
    // 0: this window station has no clipboard access.
    if number == 0 {
        return Err("the clipboard sequence number is unavailable".into());
    }
    Ok(Marker(number.into()))
}

/// Linux has no change counter, so the marker is a digest of the text (no paste alert exists there).
#[cfg(target_os = "linux")]
fn written_marker(text: &str) -> Result<Marker, String> {
    Ok(digest(text))
}

#[cfg(target_os = "linux")]
fn current_marker() -> Result<Marker, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    match clipboard.get_text() {
        Ok(text) => Ok(digest(&text)),
        // Empty, or an image or file: the phrase was replaced.
        Err(arboard::Error::ContentNotAvailable) => Ok(digest("")),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(target_os = "linux")]
fn digest(text: &str) -> Marker {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    Marker(hasher.finish())
}
