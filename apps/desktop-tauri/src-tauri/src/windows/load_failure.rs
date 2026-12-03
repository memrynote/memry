//! The main window's failed page loads, which Tauri does not report (`PageLoadEvent` is `Started`
//! or `Finished` only). Electron reveals the window on `did-fail-load` with the reason logged and
//! counted (`apps/desktop/src/main/index.ts:938-953`); without this a page that cannot load stays
//! hidden until the 10 s fallback of `reveal`. Main frame only, per engine:
//! - WebView2: `NavigationCompleted` with `IsSuccess` false (wry reports it as `Finished` too).
//! - WebKitGTK: `load-failed`. The navigation guard's handler runs first and claims the loads of
//!   pages outside the app (`shell/navigation_guard/linux.rs`), so this one hears the app page's.
//! - WKWebView: `webView:didFailProvisionalNavigation:withError:` and
//!   `webView:didFailNavigation:withError:`, which wry's delegate lacks ([`macos`]).

#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "macos")]
pub use macos::install;

use memry_desktop::shell::load_failure::LoadFailure;
#[cfg(not(target_os = "macos"))]
use tauri::WebviewWindow;
use tauri::{AppHandle, Wry};

use crate::shell::services::telemetry;

/// Logs and counts a failed load and shows the window now, as Electron's `did-fail-load` does. An
/// aborted load (a newer one replaced it, or the navigation guard refused it) does nothing.
fn load_failed(app: &AppHandle<Wry>, failure: &LoadFailure) {
    if failure.is_abort() {
        return;
    }
    tracing::error!(scope = "Window", "{}", failure.log_line());
    if let Some(service) = telemetry(app) {
        service.track_main_error("main_window", "did_fail_load", &failure.telemetry());
    }
    super::reveal::show(app, "did-fail-load");
}

#[cfg(windows)]
pub fn install(app: &AppHandle<Wry>, window: &WebviewWindow<Wry>) {
    use memry_desktop::shell::load_failure::WEBVIEW2_DOMAIN;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS;
    use webview2_com::{NavigationCompletedEventHandler, take_pwstr};
    use windows_core::{BOOL, PWSTR};

    let app = app.clone();
    let result = window.with_webview(move |webview| {
        // SAFETY: the controller, its core and the event's sender and arguments are live COM
        // objects owned by the webview, used on the main thread that `with_webview` and WebView2's
        // events run on.
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                tracing::warn!(
                    scope = "Window",
                    "no WebView2 core; a failed page load waits for the reveal fallback"
                );
                return;
            };
            let handler = NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut success = BOOL::default();
                args.IsSuccess(&mut success)?;
                if success.as_bool() {
                    return Ok(());
                }
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                args.WebErrorStatus(&mut status)?;
                let mut uri = PWSTR::null();
                let url = match sender {
                    Some(core) if core.Source(&mut uri).is_ok() => take_pwstr(uri),
                    _ => String::new(),
                };
                load_failed(
                    &app,
                    &LoadFailure {
                        domain: WEBVIEW2_DOMAIN.to_owned(),
                        code: i64::from(status.0),
                        description: format!("COREWEBVIEW2_WEB_ERROR_STATUS {}", status.0),
                        url,
                    },
                );
                Ok(())
            }));
            let mut token = 0_i64;
            if let Err(error) = core.add_NavigationCompleted(&handler, &mut token) {
                tracing::warn!(
                    scope = "Window",
                    "could not subscribe to failed page loads: {error}"
                );
            }
        }
    });
    if let Err(error) = result {
        tracing::warn!(scope = "Window", "could not reach the webview: {error}");
    }
}

#[cfg(target_os = "linux")]
pub fn install(app: &AppHandle<Wry>, window: &WebviewWindow<Wry>) {
    use webkit2gtk::WebViewExt;
    use webkit2gtk::glib::ffi::GError;
    use webkit2gtk::glib::translate::ToGlibPtr;

    let app = app.clone();
    let result = window.with_webview(move |webview| {
        webview
            .inner()
            .connect_load_failed(move |_, _, uri, error| {
                let raw: *const GError = error.to_glib_none().0;
                // SAFETY: `raw` is the live `GError` the signal passed, read during the emission.
                let code = unsafe { (*raw).code };
                load_failed(
                    &app,
                    &LoadFailure {
                        domain: error.domain().as_str().to_string(),
                        code: i64::from(code),
                        description: error.message().to_owned(),
                        url: uri.to_owned(),
                    },
                );
                // WebKitGTK's own handler still shows its error page.
                false
            });
    });
    if let Err(error) = result {
        tracing::warn!(scope = "Window", "could not reach the webview: {error}");
    }
}
