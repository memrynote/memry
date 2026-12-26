//! The app's own clipboard access: the text and image reads of quick capture's prefill and Edit >
//! Paste and Match Style, the image write of `clipboard_write_image`, the webview paste of the editor menu's
//! Paste, the file list of a Linux file manager's copy, and the recovery phrase's copy and clear
//! (`memry_desktop::shell::secret_clipboard`).

use std::sync::OnceLock;
use std::time::Duration;

use memry_desktop::shell::clipboard_image;
use memry_desktop::shell::secret_clipboard::{Marker, Pasteboard, SecretClipboard, Timer};
use tauri::image::Image;
use tauri::{AppHandle, Runtime, WebviewWindow, Wry};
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

/// The clipboard image as one PNG, `None` when the clipboard holds none, for quick capture's
/// attachment. WKWebView refuses the page's own `navigator.clipboard.read()` without a user
/// gesture (#7250), so every platform reads here, as the text prefill does. Blocking work, never on
/// the main thread (above).
pub fn read_png() -> Result<Option<Vec<u8>>, CommandError> {
    let failed =
        |message: String| CommandError::new(ErrorKind::Internal, "clipboard_read_image", message);
    let image = match arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get_image()) {
        Ok(image) => image,
        // Empty, or text or files only: nothing to attach.
        Err(arboard::Error::ContentNotAvailable) => return Ok(None),
        Err(error) => return Err(failed(error.to_string())),
    };
    let side = |length: usize| u32::try_from(length).unwrap_or(u32::MAX);
    clipboard_image::encode_png(side(image.width), side(image.height), &image.bytes)
        .map(Some)
        .map_err(failed)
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

/// Pastes into `window`'s focused element as Cmd/Ctrl+V does. It runs the webview's own paste
/// command, so the page's paste event carries every format the OS clipboard holds, files copied
/// in Explorer or Finder included, which the page's async clipboard API cannot read (#7199).
pub async fn paste(window: &WebviewWindow<Wry>) -> Result<(), CommandError> {
    let (done, pasted) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |webview| run_paste(webview, done))
        .map_err(paste_failed)?;
    // WebView2 answers through a completion handler; one that never runs would leave the menu's
    // Paste dead with no error.
    tokio::time::timeout(PASTE_TIMEOUT, pasted)
        .await
        .map_err(|_| paste_failed("the webview did not take the paste"))?
        .map_err(paste_failed)?
        .map_err(paste_failed)
}

const PASTE_TIMEOUT: Duration = Duration::from_secs(5);

/// The local files a file manager copied, as the paths of the clipboard's `text/uri-list`.
/// WebKitGTK names that flavour to a paste event but hands the page neither the files nor the
/// list: `DataTransfer::allowsFileAccess` is false on GTK (webkit.org/b/271957), and the list's
/// `file:` URLs are filtered out of `getData`. A list this app owns is ignored: a page can put
/// `text/uri-list` on the clipboard, and only another program may name the files the app reads.
/// GTK reads asynchronously on the main thread, which keeps answering selection requests.
#[cfg(target_os = "linux")]
pub async fn file_paths(app: &AppHandle<Wry>) -> Result<Vec<std::path::PathBuf>, CommandError> {
    let (done, read) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        use gtk::gdk::SELECTION_CLIPBOARD;
        if gtk::gdk::selection_owner_get(&SELECTION_CLIPBOARD).is_some() {
            done.send(Vec::new()).ok();
            return;
        }
        gtk::Clipboard::get(&SELECTION_CLIPBOARD).request_uris(move |_, uris| {
            let paths = uris
                .iter()
                .filter_map(|uri| gtk::glib::filename_from_uri(uri).ok())
                .map(|(path, _host)| path)
                .collect();
            done.send(paths).ok();
        });
    })
    .map_err(file_list_failed)?;
    tokio::time::timeout(PASTE_TIMEOUT, read)
        .await
        .map_err(|_| file_list_failed("the clipboard did not answer"))?
        .map_err(file_list_failed)
}

/// macOS and Windows hand the page a copied file, so the paste never asks.
#[cfg(not(target_os = "linux"))]
pub async fn file_paths(_app: &AppHandle<Wry>) -> Result<Vec<std::path::PathBuf>, CommandError> {
    Ok(Vec::new())
}

#[cfg(target_os = "linux")]
fn file_list_failed(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(ErrorKind::Internal, "clipboard_files", error.to_string())
}

fn paste_failed(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(ErrorKind::Internal, "clipboard_paste", error.to_string())
}

/// Runs the paste and resolves `done` once the webview has taken it.
type PasteDone = tokio::sync::oneshot::Sender<Result<(), String>>;

#[cfg(target_os = "macos")]
fn run_paste(webview: tauri::webview::PlatformWebview, done: PasteDone) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;

    // SAFETY: `inner` is the live WKWebView, used on the main thread that `with_webview` runs on;
    // `paste:` is the responder action the Edit menu's Paste sends.
    unsafe {
        let view = &*webview.inner().cast::<AnyObject>();
        let _: () = msg_send![view, paste: None::<&AnyObject>];
    }
    done.send(Ok(())).ok();
}

#[cfg(target_os = "linux")]
fn run_paste(webview: tauri::webview::PlatformWebview, done: PasteDone) {
    use webkit2gtk::WebViewExt;

    webview.inner().execute_editing_command("Paste");
    done.send(Ok(())).ok();
}

/// The key events of a Ctrl+V press whose `rawKeyDown` runs the `paste` editing command. The last
/// releases Ctrl, as a real press does: without it the page still sees Ctrl held and the sidebar
/// rail swaps its icons for the Ctrl+digit numbers.
#[cfg(windows)]
static PASTE_KEYS: [&str; 3] = [
    r#"{"type":"rawKeyDown","modifiers":2,"key":"v","code":"KeyV","windowsVirtualKeyCode":86,"commands":["paste"]}"#,
    r#"{"type":"keyUp","modifiers":2,"key":"v","code":"KeyV","windowsVirtualKeyCode":86}"#,
    r#"{"type":"keyUp","modifiers":0,"key":"Control","code":"ControlLeft","windowsVirtualKeyCode":17}"#,
];

/// `done` is shared by the completion handlers and the call sites, which all run on the main
/// thread; whichever finishes the run first takes it.
#[cfg(windows)]
type SharedDone = std::rc::Rc<std::cell::Cell<Option<PasteDone>>>;

#[cfg(windows)]
fn finish(done: &SharedDone, result: Result<(), String>) {
    if let Some(sender) = done.take() {
        sender.send(result).ok();
    }
}

/// Sends `keys` in order, each once WebView2 has completed the one before, and resolves `done`
/// after the last completes. A failed call, or a completion with a failed HRESULT, resolves it
/// with that error.
#[cfg(windows)]
fn send_keys(
    core: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    keys: &'static [&'static str],
    done: SharedDone,
) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    const METHOD: &str = "Input.dispatchKeyEvent";
    let Some((params, rest)) = keys.split_first() else {
        finish(&done, Ok(()));
        return;
    };
    let (next_core, next_done) = (core.clone(), done.clone());
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, reply| {
            match result {
                Ok(()) => send_keys(next_core, rest, next_done),
                Err(error) => finish(&next_done, Err(format!("{METHOD}: {error} {reply}"))),
            }
            Ok(())
        }));
    // SAFETY: `core` is a live COM object owned by the webview, used on the main thread that
    // `with_webview` and the completion handlers run on.
    let called = unsafe {
        core.CallDevToolsProtocolMethod(&HSTRING::from(METHOD), &HSTRING::from(*params), &handler)
    };
    if let Err(error) = called {
        finish(&done, Err(format!("{METHOD}: {error}")));
    }
}

/// WebView2 has no paste call; CDP's `commands` runs the editing command a key binding runs.
/// `done` resolves when the last key event completes.
#[cfg(windows)]
fn run_paste(webview: tauri::webview::PlatformWebview, done: PasteDone) {
    let done = SharedDone::new(std::cell::Cell::new(Some(done)));
    // SAFETY: the controller is a live COM object owned by the webview, used on the main thread
    // that `with_webview` runs on.
    match unsafe { webview.controller().CoreWebView2() } {
        Ok(core) => send_keys(core, &PASTE_KEYS, done),
        Err(error) => finish(&done, Err(error.to_string())),
    }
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
