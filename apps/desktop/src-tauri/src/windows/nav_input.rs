//! Back and forward from the trackpad. On Windows the page hands its mouse buttons 3 and 4 and
//! browser keys to `window_request_navigation`, because WebView2 keeps them from the window, and a
//! `WM_APPCOMMAND` that does reach it arrives in `win32_caption`. Linux relies on the renderer's
//! mouse buttons 3 and 4 (WebKitGTK reports buttons 8 and 9 as those).

use memry_desktop::shell::nav_input::swipe_direction;
use tauri::{AppHandle, Runtime, Wry};

use super::MAIN_LABEL;
use crate::events::{AppNavigationRequestedEvent, send_to};

/// One trackpad swipe. Electron listens for `swipe` on the main window only
/// (`electron-final:src/main/index.ts:979`), so a swipe in a sticky note or quick capture window
/// navigates nothing.
pub fn on_swipe<R: Runtime>(app: &AppHandle<R>, in_main_window: bool, delta_x: f64) {
    if !in_main_window {
        return;
    }
    if let Some(direction) = swipe_direction(delta_x) {
        send_to(
            app,
            MAIN_LABEL,
            AppNavigationRequestedEvent {
                direction: direction.name().to_owned(),
            },
        );
    }
}

/// Adds the app-wide swipe monitor once per process. `create_main` runs again on every Dock
/// reopen, and a second monitor would send every swipe a second time.
#[cfg(target_os = "macos")]
pub fn install(app: &AppHandle<Wry>) {
    static MONITOR: std::sync::Once = std::sync::Once::new();
    MONITOR.call_once(|| add_monitor(app.clone()));
}

#[cfg(not(target_os = "macos"))]
pub fn install(_app: &AppHandle<Wry>) {}

#[cfg(target_os = "macos")]
fn add_monitor(app: AppHandle<Wry>) {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask};

    let handler = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit passes a live event for the duration of the block.
        let swipe = unsafe { event.as_ref() };
        on_swipe(&app, in_main_window(&app, swipe), swipe.deltaX());
        event.as_ptr()
    });
    // SAFETY: the block returns the event it was given, a valid pointer. The monitor lives for
    // the process, so the returned token is not kept.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::Swipe, &handler)
    };
    if monitor.is_none() {
        tracing::warn!(scope = "Window", "the swipe monitor was not installed");
    }
    std::mem::forget(handler);
}

/// Whether `event` happened in the current main window, which a Dock reopen may have rebuilt
/// since the monitor was added.
#[cfg(target_os = "macos")]
fn in_main_window(app: &AppHandle<Wry>, event: &objc2_app_kit::NSEvent) -> bool {
    use objc2_app_kit::NSWindow;
    use tauri::Manager;

    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return false;
    };
    let Ok(pointer) = main.ns_window() else {
        return false;
    };
    // SAFETY: tao's NSWindow, alive while `main` is; the monitor runs on the main thread.
    unsafe { pointer.cast::<NSWindow>().as_ref() }
        .is_some_and(|window| window.windowNumber() == event.windowNumber())
}
