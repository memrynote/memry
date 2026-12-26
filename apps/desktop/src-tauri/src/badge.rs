//! The app badge: the Dock icon on macOS and the launcher on Linux; Windows has none through this
//! call, as in Electron.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Wry};

#[cfg(not(target_os = "macos"))]
use crate::windows::registry::WindowRegistry;

/// Callers tick every minute: an equal count is written again at most this often, so a badge the
/// OS dropped comes back.
const REASSERT: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct BadgeService {
    last: Mutex<Option<(u32, Instant)>>,
}

impl BadgeService {
    pub fn set(&self, app: &AppHandle<Wry>, count: u32) {
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((previous, at)) = *last
            && previous == count
            && at.elapsed() < REASSERT
        {
            return;
        }
        #[cfg(target_os = "macos")]
        let written = dock::set_label(app, dock::label(count));
        #[cfg(not(target_os = "macos"))]
        let written = match WindowRegistry::main_window(app) {
            Some(window) => window.set_badge_count((count > 0).then_some(i64::from(count))),
            // Off macOS the app lives only while its main window does: it is quitting.
            None => return,
        };
        match written {
            Ok(()) => *last = Some((count, Instant::now())),
            Err(error) => tracing::warn!(scope = "Badge", "could not set the badge: {error}"),
        }
    }
}

/// The Dock tile is app-wide, as Electron's `app.setBadgeCount` is
/// (electron-final:src/main/lib/reminders.ts:424-433): with the main window closed the app stays in
/// the Dock and its badge still follows the reminders. Tauri's badge API needs a window, so this
/// sends what tao's window call sends (tao platform_impl/macos/badge.rs) without one.
#[cfg(target_os = "macos")]
mod dock {
    use objc2::MainThreadMarker;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::NSString;
    use tauri::{AppHandle, Wry};

    /// No label at 0 clears the badge, as Electron's `setBadgeCount(0)` does.
    pub(super) fn label(count: u32) -> Option<String> {
        (count > 0).then(|| count.to_string())
    }

    pub(super) fn set_label(app: &AppHandle<Wry>, label: Option<String>) -> tauri::Result<()> {
        app.run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                tracing::warn!(scope = "Badge", "Dock badge not set: off the main thread");
                return;
            };
            let label = label.map(|label| NSString::from_str(&label));
            let app = NSApplication::sharedApplication(mtm);
            // SAFETY: on the main thread; `dockTile` returns the app's NSDockTile and
            // `setBadgeLabel:` takes a nullable NSString, as tao sends them.
            unsafe {
                let dock_tile: Retained<AnyObject> = msg_send![&app, dockTile];
                let _: () = msg_send![&dock_tile, setBadgeLabel: label.as_deref()];
            }
        })
    }

    #[cfg(test)]
    mod tests {
        use super::label;

        #[test]
        fn zero_clears_the_badge_and_a_count_shows_in_decimal() {
            assert_eq!(label(0), None);
            assert_eq!(label(1).as_deref(), Some("1"));
            assert_eq!(label(42).as_deref(), Some("42"));
            assert_eq!(label(u32::MAX).as_deref(), Some("4294967295"));
        }
    }
}
