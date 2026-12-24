//! Native dialogs over `tauri-plugin-dialog`. Every function blocks until the user answers,
//! so call it from `spawn_blocking` or another worker thread, never from the main thread.
//!
//! In the e2e build with an open gate, each call asks the [`DialogQueue`] first. A spec never
//! opens a native dialog; an empty queue answers as a cancel and logs it, so a forgotten
//! `e2e_dialog_queue_push` fails the spec instead of hanging on a real dialog.

use std::path::{Path, PathBuf};

use memry_desktop::e2e::dialog_queue::DialogKind;
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::{
    DialogExt, FileDialogBuilder, MessageDialogBuilder, MessageDialogButtons, MessageDialogKind,
    MessageDialogResult,
};

use crate::windows::registry::WindowRegistry;

/// The e2e/test answer for `kind`, when a [`DialogQueue`] is managed on `app` (an open gate in
/// an e2e build, or a `memry-tauri` integration test under `test-dialogs`). Release builds
/// compile none of it.
#[cfg(any(feature = "e2e", feature = "test-dialogs"))]
fn queued<R: Runtime>(app: &AppHandle<R>, kind: DialogKind) -> Option<Vec<PathBuf>> {
    use tauri::Manager;
    let queue = app.try_state::<std::sync::Arc<memry_desktop::e2e::dialog_queue::DialogQueue>>()?;
    Some(queue.take(kind).unwrap_or_else(|| {
        tracing::warn!(
            ?kind,
            "the e2e dialog queue has no answer; treating it as cancel"
        );
        Vec::new()
    }))
}

#[cfg(not(any(feature = "e2e", feature = "test-dialogs")))]
fn queued<R: Runtime>(_app: &AppHandle<R>, _kind: DialogKind) -> Option<Vec<PathBuf>> {
    None
}

fn first(paths: Vec<PathBuf>) -> Option<PathBuf> {
    paths.into_iter().next()
}

fn into_path(path: tauri_plugin_dialog::FilePath) -> Option<PathBuf> {
    path.into_path()
        .inspect_err(|error| {
            tracing::warn!("the dialog returned a path this app cannot use: {error}")
        })
        .ok()
}

/// A folder, or `None` when the user cancelled.
pub fn pick_folder<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    start: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(answer) = queued(app, DialogKind::OpenFolder) {
        return first(answer);
    }
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(start) = start {
        dialog = dialog.set_directory(start);
    }
    dialog.blocking_pick_folder().and_then(into_path)
}

/// Files, or an empty list when the user cancelled.
pub fn pick_files<R: Runtime>(app: &AppHandle<R>, title: &str) -> Vec<PathBuf> {
    if let Some(answer) = queued(app, DialogKind::OpenFile) {
        return answer;
    }
    app.dialog()
        .file()
        .set_title(title)
        .blocking_pick_files()
        .map(|files| files.into_iter().filter_map(into_path).collect())
        .unwrap_or_default()
}

/// Files of the types `filters` name (each a label and its extensions, `*` for any), with no
/// title, or an empty list when the user cancelled.
pub fn pick_files_filtered<R: Runtime>(
    app: &AppHandle<R>,
    filters: &[(&str, &[&str])],
) -> Vec<PathBuf> {
    if let Some(answer) = queued(app, DialogKind::OpenFile) {
        return answer;
    }
    filters
        .iter()
        .fold(app.dialog().file(), |dialog, (name, extensions)| {
            dialog.add_filter(*name, extensions)
        })
        .blocking_pick_files()
        .map(|files| files.into_iter().filter_map(into_path).collect())
        .unwrap_or_default()
}

/// A folder for an import, with `message` on the panel (macOS only: the plugin's title is
/// `NSOpenPanel`'s message there), opened at `start`, or `None` when the user cancelled.
pub fn pick_import_folder<R: Runtime>(
    app: &AppHandle<R>,
    message: Option<&str>,
    start: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(answer) = queued(app, DialogKind::OpenFolder) {
        return first(answer);
    }
    import_panel(app, message, start)
        .blocking_pick_folder()
        .and_then(into_path)
}

/// Files of one type (`filter`, a label and its extensions; none means any), several when
/// `multiple`, with `message` and `start` as [`pick_import_folder`] takes them, or an empty list
/// when the user cancelled.
pub fn pick_typed<R: Runtime>(
    app: &AppHandle<R>,
    message: Option<&str>,
    filter: (&str, &[&str]),
    multiple: bool,
    start: Option<&Path>,
) -> Vec<PathBuf> {
    if let Some(answer) = queued(app, DialogKind::OpenFile) {
        return answer;
    }
    let mut dialog = import_panel(app, message, start);
    if !filter.1.is_empty() {
        dialog = dialog.add_filter(filter.0, filter.1);
    }
    if multiple {
        dialog
            .blocking_pick_files()
            .map(|files| files.into_iter().filter_map(into_path).collect())
    } else {
        dialog
            .blocking_pick_file()
            .and_then(into_path)
            .map(|path| vec![path])
    }
    .unwrap_or_default()
}

fn import_panel<R: Runtime>(
    app: &AppHandle<R>,
    message: Option<&str>,
    start: Option<&Path>,
) -> FileDialogBuilder<R> {
    let mut dialog = app.dialog().file();
    if let Some(message) = message {
        dialog = dialog.set_title(message);
    }
    if let Some(start) = start {
        dialog = dialog.set_directory(start);
    }
    dialog
}

/// A file to write, offered as `default_name` with one filter `(name, extensions)`, or `None`
/// when the user cancelled.
pub fn save_file<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    default_name: &str,
    filter: (&str, &[&str]),
) -> Option<PathBuf> {
    if let Some(answer) = queued(app, DialogKind::SaveFile) {
        return first(answer);
    }
    app.dialog()
        .file()
        .set_title(title)
        .set_file_name(default_name)
        .add_filter(filter.0, filter.1)
        .blocking_save_file()
        .and_then(into_path)
}

/// A warning owned by the main window while that window is visible, as Electron's pair prompt
/// is (consent-dialog.ts:16): Windows and Linux keep it above the window and block input to the
/// window, and macOS shows it as a sheet. Unparented, it is a box the user can bury behind the
/// window, and macOS attaches it to the app's first window, which can be hidden. A hidden owner
/// hides its dialog on Windows, so a hidden or missing main window leaves it unparented. File
/// pickers stay unparented, as Electron's `showOpenDialog` (vault/index.ts:214).
fn warning<R: Runtime>(app: &AppHandle<R>, title: &str, text: String) -> MessageDialogBuilder<R> {
    let dialog = app
        .dialog()
        .message(text)
        .title(title)
        .kind(MessageDialogKind::Warning);
    match WindowRegistry::main_window(app).filter(|main| main.is_visible().unwrap_or(false)) {
        Some(main) => dialog.parent(&main),
        None => dialog,
    }
}

/// A warning with two buttons. `true` when the user chose `confirm_label`.
pub fn confirm<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    message: &str,
    detail: &str,
    confirm_label: &str,
    cancel_label: &str,
) -> bool {
    if let Some(answer) = queued(app, DialogKind::Confirm) {
        return answer
            .first()
            .is_some_and(|word| word.as_os_str() == "confirm");
    }
    let text = if detail.is_empty() {
        message.to_owned()
    } else {
        format!("{message}\n\n{detail}")
    };
    warning(app, title, text)
        .buttons(MessageDialogButtons::OkCancelCustom(
            confirm_label.to_owned(),
            cancel_label.to_owned(),
        ))
        .blocking_show()
}

/// A warning with three buttons, the first the default and the last the cancel (Electron's
/// `showMessageBox` with `cancelId` 2): the index of the button chosen. Closing the dialog
/// chooses the last.
pub fn choose<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    message: &str,
    detail: &str,
    buttons: [&str; 3],
) -> usize {
    const CANCEL: usize = 2;
    if let Some(answer) = queued(app, DialogKind::Choose) {
        return answer
            .first()
            .and_then(|word| word.to_str()?.parse::<usize>().ok())
            .filter(|index| *index < buttons.len())
            .unwrap_or(CANCEL);
    }
    let [first, second, third] = buttons.map(str::to_owned);
    let chosen = warning(app, title, format!("{message}\n\n{detail}"))
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            first, second, third,
        ))
        .blocking_show_with_result();
    // The plugin answers a custom button with its label.
    match chosen {
        MessageDialogResult::Custom(label) => buttons
            .iter()
            .position(|button| *button == label)
            .unwrap_or(CANCEL),
        _ => CANCEL,
    }
}
