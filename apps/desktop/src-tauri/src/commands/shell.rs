use memry_desktop::shell::menu_spec::Action;
use memry_desktop::shell::nav_input::NavDirection;
use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewWindow, Wry};

use super::error::{CommandError, ErrorKind, log_failure};
use crate::deep_link::DeepLinkRouter;
use crate::events::{AppNavigationRequestedEvent, send_to};
use crate::windows::reveal;

/// The renderer painted its first frame: reveals the main window once.
#[tauri::command]
#[specta::specta]
pub fn shell_first_paint(
    app: AppHandle<Wry>,
    window: WebviewWindow<Wry>,
) -> Result<(), CommandError> {
    reveal::first_paint(&app, &window);
    Ok(())
}

/// True once after the shell reloaded the calling page because its web process died, so the page
/// tells the user that recent edits may be lost.
#[tauri::command]
#[specta::specta]
pub fn shell_take_crash_reload(window: WebviewWindow<Wry>) -> Result<bool, CommandError> {
    Ok(crate::guards::process_gone::take_reloaded(window.label()))
}

/// The settings section a `memry://` link opened before the main page listened (a cold start
/// delivers it at first paint); `None` once taken. The page calls it when its listener goes live.
#[tauri::command]
#[specta::specta]
pub fn deep_link_take_pending_section(app: AppHandle<Wry>) -> Option<String> {
    app.try_state::<DeepLinkRouter>()
        .and_then(|router| router.take_pending_section())
}

/// The note, task, canvas, journal or calendar link that arrived from outside before the main
/// page listened (a cold start delivers it at first paint); `None` once taken. The page calls it
/// when its listener goes live.
#[tauri::command]
#[specta::specta]
pub fn deep_link_take_pending_link(app: AppHandle<Wry>) -> Option<String> {
    app.try_state::<DeepLinkRouter>()
        .and_then(|router| router.take_pending_link())
}

/// A liveness beat from the page, every 2 s.
#[tauri::command]
#[specta::specta]
pub fn shell_heartbeat(
    app: AppHandle<Wry>,
    window: WebviewWindow<Wry>,
) -> Result<(), CommandError> {
    reveal::heartbeat(&app, &window);
    Ok(())
}

/// Minimizes the calling window.
#[tauri::command]
#[specta::specta]
pub fn window_minimize(window: WebviewWindow<Wry>) -> Result<(), CommandError> {
    window.minimize().map_err(window_error)
}

/// Maximizes the calling window, or restores it when it is maximized.
#[tauri::command]
#[specta::specta]
pub fn window_toggle_maximize(window: WebviewWindow<Wry>) -> Result<(), CommandError> {
    if window.is_maximized().map_err(window_error)? {
        window.unmaximize()
    } else {
        window.maximize()
    }
    .map_err(window_error)
}

/// Closes the calling window. The `CloseRequested` handlers (flush, tray) decide what follows.
#[tauri::command]
#[specta::specta]
pub fn window_close(window: WebviewWindow<Wry>) -> Result<(), CommandError> {
    window.close().map_err(window_error)
}

/// Back or forward, as the page asks for it.
#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NavigationDirection {
    Back,
    Forward,
}

/// A mouse side button or browser key the calling page saw. Windows only routes them here:
/// WebView2 keeps them from the window, so its `WM_APPCOMMAND` handler (`win32_caption`) never
/// runs (#7358). Raises the event Electron's `app-command` sends
/// (`electron-final:src/main/index.ts:976`).
#[tauri::command]
#[specta::specta]
pub fn window_request_navigation(
    app: AppHandle<Wry>,
    window: WebviewWindow<Wry>,
    direction: NavigationDirection,
) -> Result<(), CommandError> {
    let direction = match direction {
        NavigationDirection::Back => NavDirection::Back,
        NavigationDirection::Forward => NavDirection::Forward,
    };
    send_to(
        &app,
        window.label(),
        AppNavigationRequestedEvent {
            direction: direction.name().to_owned(),
        },
    );
    Ok(())
}

/// A caption button's rectangle in client coordinates, physical pixels.
#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CaptionRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The renderer's measured caption buttons, for native hit testing (Windows; a no-op
/// elsewhere).
#[tauri::command]
#[specta::specta]
#[cfg_attr(not(windows), allow(unused_variables))]
pub fn window_set_caption_rects(
    app: AppHandle<Wry>,
    min: CaptionRect,
    max: CaptionRect,
    close: CaptionRect,
) -> Result<(), CommandError> {
    #[cfg(windows)]
    {
        use crate::windows::win32_caption::set_rects;
        use memry_desktop::shell::caption::physical_rect;
        let rect = |r: CaptionRect| Some(physical_rect(r.x, r.y, r.width, r.height));
        set_rects(
            &app,
            memry_desktop::shell::caption::CaptionRects {
                minimize: rect(min),
                maximize: rect(max),
                close: rect(close),
            },
        );
    }
    Ok(())
}

fn window_error(error: tauri::Error) -> CommandError {
    CommandError::new(ErrorKind::Internal, "window", error.to_string())
}

/// Shows a native context menu at the pointer and returns the clicked item id, or `None` when
/// the menu closed without a choice.
#[tauri::command]
#[specta::specta]
pub async fn shell_show_context_menu(
    app: AppHandle<Wry>,
    window: WebviewWindow<Wry>,
    items: Vec<crate::menu::popup::ContextMenuItem>,
) -> Result<Option<String>, CommandError> {
    crate::menu::popup::show(app, window, items).await
}

/// Alt pressed and released alone (the renderer tells a bare Alt from an Alt chord). Linux
/// shows or hides the menu bar, Windows pops the menu up. Returns whether a menu bar shows.
#[tauri::command]
#[specta::specta]
pub fn menu_toggle_alt(app: AppHandle<Wry>) -> Result<bool, CommandError> {
    Ok(crate::menu::toggle_alt(&app))
}

/// Escape pressed while the Linux menu bar shows.
#[tauri::command]
#[specta::specta]
pub fn menu_hide_alt(app: AppHandle<Wry>) -> Result<(), CommandError> {
    crate::menu::hide_bar(&app);
    Ok(())
}

/// A window key the Windows and Linux menus show but hold no accelerator for (Electron's role
/// accelerators: Ctrl+Q quits on Linux, F11 toggles full screen, Ctrl+M minimizes). The page
/// reports one on Windows and Linux only (`alt-menu.ts`): a keydown of that physical key with
/// exactly that modifier (bare F11, Ctrl+M, Ctrl+Q on Linux), not an auto-repeat, that no handler
/// default-prevented by the end of its dispatch. A key the page used without `preventDefault`,
/// such as Ctrl+M typed in a text field, is still reported. Electron ran these from the menu
/// accelerator after the page too, for a key the renderer returned unhandled
/// (`NativeWindowViews::HandleKeyboardEvent`), so `preventDefault` stopped them there as well.
/// The difference: Electron's accelerator ran again on each auto-repeat.
#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum MenuShortcut {
    Quit,
    ToggleFullscreen,
    Minimize,
}

/// Runs the menu item of a key the page reported, as a click on it would.
#[tauri::command]
#[specta::specta]
pub fn menu_shortcut(app: AppHandle<Wry>, shortcut: MenuShortcut) -> Result<(), CommandError> {
    let action = match shortcut {
        MenuShortcut::Quit => Action::Quit,
        MenuShortcut::ToggleFullscreen => Action::ToggleFullscreen,
        MenuShortcut::Minimize => Action::Minimize,
    };
    crate::menu::run_action(&app, &action);
    Ok(())
}

/// The clipboard text, `""` when it holds none. Quick capture (Step 27) prefills from it.
#[tauri::command]
#[specta::specta]
pub async fn shell_clipboard_read_text(app: AppHandle<Wry>) -> Result<String, CommandError> {
    Ok(crate::shell::clipboard::read_text(&app).await)
}

/// Pastes into the calling window's focused element as Cmd/Ctrl+V does: the note editor menu's
/// Paste (`shell::clipboard::paste`).
#[tauri::command]
#[specta::specta]
pub async fn shell_paste(window: WebviewWindow<Wry>) -> Result<(), CommandError> {
    crate::shell::clipboard::paste(&window)
        .await
        .inspect_err(|error| log_failure("shell_paste", error))
}

/// Opens an `https:`, `http:` or `mailto:` link in the OS.
#[tauri::command]
#[specta::specta]
pub fn shell_open_external(app: AppHandle<Wry>, url: String) -> Result<(), CommandError> {
    crate::shell::external::open_url(&app, &url)
}

/// Follows a link activation the renderer kept from navigating the window: what the main frame's
/// navigation would have done with it (`shell::navigation_guard::open_link`).
#[tauri::command]
#[specta::specta]
pub fn shell_open_link(app: AppHandle<Wry>, url: String) -> Result<(), CommandError> {
    crate::shell::navigation_guard::open_link(&app, &url)
}

/// Opens a file of the open vault or the app data directory in the OS.
#[tauri::command]
#[specta::specta]
pub fn shell_open_path(app: AppHandle<Wry>, path: String) -> Result<(), CommandError> {
    crate::shell::external::open_path(&app, &path)
}

/// Shows a file of the open vault or the app data directory in the file manager.
#[tauri::command]
#[specta::specta]
pub fn shell_reveal_path(app: AppHandle<Wry>, path: String) -> Result<(), CommandError> {
    crate::shell::external::reveal_path(&app, &path)
}
