//! WebView2's `NavigationStarting` cancel (`on_navigation`) keeps a refused main-frame page from
//! committing, but Chromium's navigation loader can still send the HTTP GET before the cancel
//! takes effect (#3833). Answering refused main-frame document requests with an empty `204 No
//! Content` in `WebResourceRequested` stops the request before it leaves the machine while
//! `on_navigation` still owns handing the link to the OS once.
//!
//! `WebResourceRequested` fires for every frame, and `COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT`
//! covers both top-level documents and `<iframe>` embeds. To leave embeds untouched (YouTube,
//! `memry-html`, loopback `/e/` and anything an HTML attachment nests):
//! - On trustworthy origins (`https:`, loopback), Chromium sets the forbidden `Sec-Fetch-Dest`
//!   header (`"document"` for the main frame, `"iframe"` etc. for subframes).
//! - For plain `http:` (or if `Sec-Fetch-Dest` is absent), `FrameNavigationStarting` /
//!   `FrameNavigationCompleted` track active subframe navigation URIs so subframe document requests
//!   pass through and only main-frame document requests outside the app are refused.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use memry_desktop::shell::frame_nav::is_app_page;
use tauri::{AppHandle, WebviewWindow, Wry};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT, ICoreWebView2_22,
    ICoreWebView2WebResourceRequest,
};
use webview2_com::{
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    WebResourceRequestedEventHandler, take_pwstr,
};
use windows_core::{BOOL, HSTRING, Interface, PWSTR};

/// Status for a refused main-frame document request: `204 No Content` never commits a document
/// and prevents the request from reaching the network.
const REFUSED: i32 = 204;

/// Active subframe navigations (`NavigationId -> URI without #fragment`), populated by
/// `FrameNavigationStarting` and cleared by `FrameNavigationCompleted`.
#[derive(Default)]
struct SubframeNavs {
    active: Mutex<HashMap<u64, String>>,
}

impl SubframeNavs {
    fn insert(&self, nav_id: u64, uri: &str) {
        let mut active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        active.insert(nav_id, strip_fragment(uri).to_owned());
    }

    fn remove(&self, nav_id: u64) {
        let mut active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        active.remove(&nav_id);
    }

    fn contains_uri(&self, uri: &str) -> bool {
        let target = strip_fragment(uri);
        let active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        active.values().any(|pending| pending == target)
    }
}

fn strip_fragment(uri: &str) -> &str {
    uri.split_once('#').map_or(uri, |(base, _)| base)
}

/// Reads an HTTP request header if present.
///
/// # Safety
/// `request` must be a live COM pointer on the WebView2 UI thread.
unsafe fn header_value(request: &ICoreWebView2WebResourceRequest, name: &str) -> Option<String> {
    let headers = unsafe { request.Headers().ok()? };
    let header_name = HSTRING::from(name);
    let mut present = BOOL::default();
    unsafe { headers.Contains(&header_name, &mut present).ok()? };
    if !present.as_bool() {
        return None;
    }
    let mut value = PWSTR::null();
    unsafe { headers.GetHeader(&header_name, &mut value).ok()? };
    Some(take_pwstr(value))
}

/// True when a `DOCUMENT` request belongs to a subframe (`<iframe>`) rather than the main frame.
///
/// # Safety
/// `request` must be a live COM pointer on the WebView2 UI thread.
unsafe fn is_subframe_document(
    request: &ICoreWebView2WebResourceRequest,
    uri: &str,
    subframes: &SubframeNavs,
) -> bool {
    if let Some(dest) = unsafe { header_value(request, "Sec-Fetch-Dest") } {
        return dest != "document";
    }
    subframes.contains_uri(uri)
}

pub fn install(app: &AppHandle<Wry>, window: &WebviewWindow<Wry>) {
    let origins = super::app_origins(app);
    let result = window.with_webview(move |webview| {
        let env = webview.environment();
        let subframes = Arc::new(SubframeNavs::default());
        let on_frame_start = Arc::clone(&subframes);
        let on_frame_done = Arc::clone(&subframes);

        // SAFETY: the controller, its core and the environment are live COM objects owned by the
        // window's webview, used on the main thread that `with_webview` and WebView2 events run on.
        let installed = unsafe {
            (|| -> windows_core::Result<()> {
                let core = webview.controller().CoreWebView2()?;
                let filter = HSTRING::from("*");
                match core.cast::<ICoreWebView2_22>() {
                    Ok(core_22) => core_22.AddWebResourceRequestedFilterWithRequestSourceKinds(
                        &filter,
                        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
                        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT,
                    )?,
                    Err(_) => core.AddWebResourceRequestedFilter(
                        &filter,
                        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
                    )?,
                }

                let mut token = 0_i64;
                core.add_FrameNavigationStarting(
                    &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut nav_id = 0_u64;
                        args.NavigationId(&mut nav_id)?;
                        let mut uri = PWSTR::null();
                        args.Uri(&mut uri)?;
                        on_frame_start.insert(nav_id, &take_pwstr(uri));
                        Ok(())
                    })),
                    &mut token,
                )?;

                core.add_FrameNavigationCompleted(
                    &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut nav_id = 0_u64;
                        args.NavigationId(&mut nav_id)?;
                        on_frame_done.remove(nav_id);
                        Ok(())
                    })),
                    &mut token,
                )?;

                core.add_WebResourceRequested(
                    &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        // wry registers `ALL` filters for custom protocols, so this handler also
                        // receives non-document subresources for those origins.
                        let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                        args.ResourceContext(&mut context)?;
                        if context != COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT {
                            return Ok(());
                        }
                        let request = args.Request()?;
                        let mut uri = PWSTR::null();
                        request.Uri(&mut uri)?;
                        let uri = take_pwstr(uri);
                        if is_app_page(&uri, &origins)
                            || is_subframe_document(&request, &uri, &subframes)
                        {
                            return Ok(());
                        }
                        let refused = env.CreateWebResourceResponse(
                            None,
                            REFUSED,
                            &HSTRING::from("No Content"),
                            &HSTRING::new(),
                        )?;
                        args.SetResponse(&refused)
                    })),
                    &mut token,
                )
            })()
        };
        if let Err(error) = installed {
            tracing::error!(
                scope = "Navigation",
                "the Windows main frame request guard was not installed: {error}"
            );
        }
    });
    if let Err(error) = result {
        tracing::error!(
            scope = "Navigation",
            "the main frame guard was not installed: {error}"
        );
    }
}
