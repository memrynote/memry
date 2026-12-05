//! Prints a loaded webview to a PDF file through the OS engine, with the page settings of
//! Electron's `printToPDF` call (`ipc/notes-handlers.ts:1022-1031`): the page size asked for,
//! 0.5 inch margins, backgrounds, portrait, scale 1, no header or footer. The platform files are
//! the only unsafe code of the export.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::webview::PlatformWebview;
use tokio::sync::oneshot;
use url::Url;

/// Each margin, as Electron's `margins: { top: 0.5, ... }` (inches).
pub const MARGIN_INCHES: f64 = 0.5;

/// The `pageSize` values Electron's export offers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Paper {
    A4,
    Letter,
    Legal,
}

impl Paper {
    /// Width and height in points (1/72 inch), portrait.
    pub fn points(self) -> (f64, f64) {
        match self {
            Self::A4 => (595.28, 841.89),
            Self::Letter => (612.0, 792.0),
            Self::Legal => (612.0, 1008.0),
        }
    }

    /// Width and height in inches, portrait.
    pub fn inches(self) -> (f64, f64) {
        let (width, height) = self.points();
        (width / 72.0, height / 72.0)
    }

    /// The PWG name GTK knows the size by.
    pub fn pwg_name(self) -> &'static str {
        match self {
            Self::A4 => "iso_a4",
            Self::Letter => "na_letter",
            Self::Legal => "na_legal",
        }
    }
}

/// Answered once, when the engine has written the file or failed (the engine's error text).
pub type Done = oneshot::Sender<Result<(), String>>;

/// Whether `url` is `page`: same scheme, host, port and path, and no user name or password.
pub fn is_page(url: &Url, page: &Url) -> bool {
    url.scheme() == page.scheme()
        && url.host_str() == page.host_str()
        && url.port_or_known_default() == page.port_or_known_default()
        && url.path() == page.path()
        && url.username().is_empty()
        && url.password().is_none()
}

/// Where the print window may go: its staged page, and the blank page it opens on until the page
/// is let through. A `<meta http-equiv="refresh">`, a link, a form or a frame in a note's raw HTML
/// goes nowhere, and a refresh to `about:blank` cannot empty the page before it prints. Every
/// engine's navigation handler and WebView2's request and frame guards ask [`Route::may_load`].
pub struct Route {
    page: Url,
    on_page: AtomicBool,
}

impl Route {
    pub fn new(page: Url) -> Self {
        Self {
            page,
            on_page: AtomicBool::new(false),
        }
    }

    pub fn page(&self) -> &Url {
        &self.page
    }

    /// Whether the print window may load `to`. Letting the page through ends the blank page's
    /// turn: the engines ask in the order navigations start, and the blank page starts first.
    pub fn may_load(&self, to: &Url) -> bool {
        if is_page(to, &self.page) {
            self.on_page.store(true, Ordering::SeqCst);
            return true;
        }
        to.as_str() == "about:blank" && !self.on_page.load(Ordering::SeqCst)
    }
}

/// Readies the hidden print window before its page loads. On macOS it is ordered in far off
/// screen, ignoring the mouse and never focused, because WKWebView lays out and prints nothing in
/// a window that is not on screen. On Windows every request and frame navigation the `route`
/// refuses is stopped, since WebView2's top-level navigation handler alone let a meta refresh
/// reach the network. An error leaves the window unguarded, so the export fails. Runs on the main
/// thread (`with_webview`).
pub fn prepare(webview: &PlatformWebview, route: &Arc<Route>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    macos::prepare(webview);
    #[cfg(windows)]
    windows::guard(webview, route)?;
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = webview;
    #[cfg(not(windows))]
    let _ = route;
    Ok(())
}

/// Starts printing `webview` to `target` and answers `done` when the engine is finished. Runs on
/// the main thread (`with_webview`).
pub fn start(webview: &PlatformWebview, paper: Paper, target: &Path, done: Done) {
    #[cfg(target_os = "macos")]
    macos::start(webview, paper, target, done);
    #[cfg(windows)]
    windows::start(webview, paper, target, done);
    #[cfg(target_os = "linux")]
    linux::start(webview, paper, target, done);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).expect("url")
    }

    fn may_load(to: &str, page: &str) -> bool {
        Route::new(url(page)).may_load(&url(to))
    }

    #[test]
    fn the_print_window_goes_only_to_its_page_or_blank() {
        let page = "memry-export://localhost/7f1c.html";
        let allowed = [page, "about:blank", "memry-export://localhost/7f1c.html?x"];
        for to in allowed {
            assert!(may_load(to, page), "{to}");
        }
        let denied = [
            "memry-export://localhost/8a2d.html",
            "https://memry-export.localhost/7f1c.html",
            "https://example.invalid/",
            "http://10.1.0.5:8080/refresh",
            "http://localhost/",
            "file:///etc/passwd",
            "data:text/html,<p>x</p>",
            "about:srcdoc",
            "about:blank#x",
            "memry-file://localhost/note.md",
            "memry-html://localhost/page.html",
            "memry-export://localhost:8443/7f1c.html",
            "memry-export://user@localhost/7f1c.html",
            "memry-export://user:secret@localhost/7f1c.html",
            "blob:memry-export://localhost/7f1c",
            "blob:https://memry-export.localhost/7f1c",
        ];
        for to in denied {
            assert!(!may_load(to, page), "{to}");
        }
    }

    #[test]
    fn the_https_page_matches_on_its_known_port_only() {
        let page = "https://memry-export.localhost/7f1c.html";
        assert!(may_load(
            "https://memry-export.localhost:443/7f1c.html",
            page
        ));
        assert!(!may_load(
            "https://memry-export.localhost:8443/7f1c.html",
            page
        ));
        assert!(!may_load(
            "https://a:b@memry-export.localhost/7f1c.html",
            page
        ));
    }

    #[test]
    fn a_refresh_to_blank_after_the_page_is_refused() {
        let page = url("memry-export://localhost/7f1c.html");
        let route = Route::new(page.clone());
        assert!(route.may_load(&url("about:blank")));
        assert!(route.may_load(&page));
        assert!(!route.may_load(&url("about:blank")));
        assert!(route.may_load(&page));
    }

    #[test]
    fn page_sizes_are_electrons_in_points_and_inches() {
        assert_eq!(Paper::Letter.inches(), (8.5, 11.0));
        assert_eq!(Paper::Legal.inches(), (8.5, 14.0));
        let (width, height) = Paper::A4.inches();
        assert!((width - 8.2678).abs() < 1e-3 && (height - 11.6929).abs() < 1e-3);
    }
}
