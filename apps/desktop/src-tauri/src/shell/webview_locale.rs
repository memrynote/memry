//! The default locale of the app's WebKitGTK pages under a `C` or `POSIX` session
//! (`memry_desktop::locale::webkit_language_override`). The preferred languages belong to the
//! window's web context, and WebKit hands them to every web process of the app, so the main
//! window sets them once, before its page can run a script.

use memry_desktop::locale::webkit_language_override;
use tauri::{WebviewWindow, Wry};
use webkit2gtk::{WebContextExt, WebViewExt};

pub fn install(window: &WebviewWindow<Wry>) {
    let var = |name: &str| std::env::var(name).ok();
    let Some(language) = webkit_language_override(
        var("LC_ALL").as_deref(),
        var("LC_CTYPE").as_deref(),
        var("LANG").as_deref(),
    ) else {
        return;
    };
    let result = window.with_webview(move |webview| match webview.inner().context() {
        Some(context) => context.set_preferred_languages(&[language]),
        None => tracing::warn!(
            scope = "Locale",
            "no web context; pages keep the C locale's code point collation"
        ),
    });
    if let Err(error) = result {
        tracing::warn!(
            scope = "Locale",
            "pages keep the C locale's code point collation: {error}"
        );
    }
}
