//! The main window's page failed to load. Electron reveals the window on `did-fail-load` at once,
//! with the reason logged and counted, instead of leaving it hidden until the 10 s fallback
//! (`apps/desktop/src/main/index.ts:938-953`). Each engine reports a failed main-frame load in its
//! own terms (`windows::load_failure` in `memry-tauri`); this decides which ones count and what is
//! logged and sent.

use crate::telemetry::diagnostics::Failure;

/// The domain the WebView2 adapter gives its `COREWEBVIEW2_WEB_ERROR_STATUS` codes: WebView2 has
/// no error domain of its own.
pub const WEBVIEW2_DOMAIN: &str = "WebView2";

/// A main-frame load that the engine ended without a document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadFailure {
    /// `NSError.domain` (WKWebView), the `GError` domain (WebKitGTK) or [`WEBVIEW2_DOMAIN`].
    pub domain: String,
    pub code: i64,
    pub description: String,
    /// The URL the frame was loading. It goes to the log on this device only, never to telemetry.
    pub url: String,
}

impl LoadFailure {
    /// A load given up for a newer one, or refused by the navigation guard: Electron's
    /// `ERR_ABORTED` (-3), which reveals nothing (`index.ts:941`).
    pub fn is_abort(&self) -> bool {
        matches!(
            (self.domain.as_str(), self.code),
            // NSURLErrorCancelled.
            ("NSURLErrorDomain", -999)
                // WebKitErrorFrameLoadInterruptedByPolicyChange: the navigation guard's `Cancel`.
                | ("WebKitErrorDomain", 102)
                // WEBKIT_NETWORK_ERROR_CANCELLED.
                | ("WebKitNetworkError", 302)
                // WEBKIT_POLICY_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE: the navigation
                // guard's refused response.
                | ("WebKitPolicyError", 102)
                // COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED: a cancelled
                // `NavigationStarting`, or a newer navigation.
                | (WEBVIEW2_DOMAIN, 14)
        )
    }

    /// A WebView2 `NavigationCompleted` whose `IsSuccess` is false, or `None` when it is not a
    /// failed load. WebView2 also reports false when the server answered with an HTTP error
    /// (4xx/5xx) and shows that response; Electron's `did-fail-load` does not fire then (Chromium
    /// commits the error body), and neither WKWebView nor WebKitGTK reports one. So only a
    /// navigation that got no HTTP response (`HttpStatusCode` 0) failed to load.
    pub fn webview2(web_error_status: i32, http_status_code: i32, url: String) -> Option<Self> {
        (http_status_code == 0).then(|| Self {
            domain: WEBVIEW2_DOMAIN.to_owned(),
            code: i64::from(web_error_status),
            description: format!("COREWEBVIEW2_WEB_ERROR_STATUS {web_error_status}"),
            url,
        })
    }

    /// The error line, in Electron's words (`index.ts:942-944`).
    pub fn log_line(&self) -> String {
        format!(
            "main window failed to load ({} {}) {}; revealing anyway",
            self.code, self.description, self.url
        )
    }

    /// What telemetry gets: Electron's error name `DidFailLoad:<code>` as the typed code, and no
    /// message, so the URL never leaves the device (`index.ts:945-950`).
    pub fn telemetry(&self) -> Failure {
        Failure::new(Some(&format!("DidFailLoad:{}", self.code)), "")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::diagnostics::error_code;

    fn failure(domain: &str, code: i64) -> LoadFailure {
        LoadFailure {
            domain: domain.to_owned(),
            code,
            description: "Could not connect to the server.".to_owned(),
            url: "http://localhost:5173/".to_owned(),
        }
    }

    #[test]
    fn a_superseded_or_refused_load_is_an_abort_on_every_engine() {
        for (domain, code) in [
            ("NSURLErrorDomain", -999),
            ("WebKitErrorDomain", 102),
            ("WebKitNetworkError", 302),
            ("WebKitPolicyError", 102),
            (WEBVIEW2_DOMAIN, 14),
        ] {
            assert!(failure(domain, code).is_abort(), "{domain} {code}");
        }
    }

    #[test]
    fn a_load_that_could_not_reach_the_page_is_a_failure() {
        for (domain, code) in [
            // NSURLErrorCannotConnectToHost.
            ("NSURLErrorDomain", -1004),
            // WEBKIT_NETWORK_ERROR_FAILED, and a refused connection from GIO.
            ("WebKitNetworkError", 399),
            ("g-io-error-quark", 39),
            // CANNOT_CONNECT, and UNKNOWN with no HTTP response.
            (WEBVIEW2_DOMAIN, 12),
            (WEBVIEW2_DOMAIN, 0),
            // A code of the cancel's value in another domain.
            ("WKErrorDomain", 102),
        ] {
            assert!(!failure(domain, code).is_abort(), "{domain} {code}");
        }
    }

    #[test]
    fn a_webview2_navigation_without_an_http_response_failed_to_load() {
        for status in [12, 0] {
            let failure = LoadFailure::webview2(status, 0, "http://tauri.localhost/".to_owned())
                .expect("no HTTP response is a failed load");
            assert_eq!(failure.domain, WEBVIEW2_DOMAIN);
            assert_eq!(failure.code, i64::from(status));
            assert!(!failure.is_abort());
        }
    }

    #[test]
    fn a_webview2_http_error_page_is_not_a_failed_load() {
        for http_status in [404, 500, 503] {
            assert_eq!(
                LoadFailure::webview2(0, http_status, "http://tauri.localhost/".to_owned()),
                None,
                "HTTP {http_status}"
            );
        }
    }

    #[test]
    fn the_log_names_code_reason_and_url_and_telemetry_only_the_code() {
        let failure = failure("NSURLErrorDomain", -1004);
        assert_eq!(
            failure.log_line(),
            "main window failed to load (-1004 Could not connect to the server.) \
             http://localhost:5173/; revealing anyway"
        );
        let sent = failure.telemetry();
        assert_eq!(error_code(&sent), "DidFailLoad:-1004");
        assert!(sent.message.is_empty());
        assert!(!sent.is_expected_warning());
    }
}
