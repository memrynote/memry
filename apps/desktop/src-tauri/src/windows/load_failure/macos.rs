//! wry's navigation delegate answers neither `webView:didFailProvisionalNavigation:withError:` nor
//! `webView:didFailNavigation:withError:` (`wry/src/wkwebview/class/wry_navigation_delegate.rs`),
//! so a failed load reaches no handler. Both are added to the delegate's class, once per process.
//! WebKit reads which methods a navigation delegate answers when the delegate is set, so the main
//! window's view is given its delegate again afterwards. Being per class, the methods hear the
//! loads of every webview wry builds; only a view [`install`] marked counts.

use std::ffi::c_void;
use std::sync::{Once, OnceLock};

use memry_desktop::shell::load_failure::LoadFailure;
use objc2::ffi::{
    OBJC_ASSOCIATION_RETAIN_NONATOMIC, class_addMethod, objc_getAssociatedObject,
    objc_setAssociatedObject,
};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, NSObject, Sel};
use objc2::sel;
use objc2_foundation::{NSError, NSString, NSURL, ns_string};
use objc2_web_kit::WKWebView;
use tauri::{AppHandle, WebviewWindow, Wry};

static APP: OnceLock<AppHandle<Wry>> = OnceLock::new();
static ADD_METHODS: Once = Once::new();

/// Its address keys the marker the main window's WKWebView carries; the marker lives and dies
/// with the view.
static MAIN_KEY: u8 = 0;

fn main_key() -> *const c_void {
    (&raw const MAIN_KEY).cast()
}

type DidFail =
    extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject, *mut NSError);

/// The URL the frame was loading: `NSURLErrorFailingURLStringErrorKey`, else
/// `NSURLErrorFailingURLErrorKey`.
fn failing_url(error: &NSError) -> String {
    let info = error.userInfo();
    if let Some(url) = info
        .objectForKey(ns_string!("NSErrorFailingURLStringKey"))
        .and_then(|value| value.downcast::<NSString>().ok())
    {
        return url.to_string();
    }
    info.objectForKey(ns_string!("NSErrorFailingURLKey"))
        .and_then(|value| value.downcast::<NSURL>().ok())
        .and_then(|url| url.absoluteString())
        .map(|url| url.to_string())
        .unwrap_or_default()
}

extern "C-unwind" fn did_fail(
    _this: *mut AnyObject,
    _cmd: Sel,
    webview: *mut AnyObject,
    _navigation: *mut AnyObject,
    error: *mut NSError,
) {
    // SAFETY: WebKit calls the method with the live webview the delegate serves.
    let main = unsafe { !objc_getAssociatedObject(webview, main_key()).is_null() };
    // SAFETY: WebKit calls the method with a live error.
    let Some(error) = (unsafe { error.as_ref() }) else {
        return;
    };
    let (true, Some(app)) = (main, APP.get()) else {
        return;
    };
    super::load_failed(
        app,
        &LoadFailure {
            domain: error.domain().to_string(),
            code: i64::try_from(error.code()).unwrap_or_default(),
            description: error.localizedDescription().to_string(),
            url: failing_url(error),
        },
    );
}

/// Adds `did_fail` as `selector`, unless the class already answers it.
fn add(class: &AnyClass, selector: Sel) {
    // SAFETY: `did_fail` has the signature of both selectors (`v@:@@@`: the webview, the
    // navigation and the error), and the class outlives the process.
    let added = unsafe {
        class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            selector,
            std::mem::transmute::<DidFail, Imp>(did_fail),
            c"v@:@@@".as_ptr(),
        )
    };
    if !added.as_bool() {
        tracing::warn!(
            scope = "Window",
            "the navigation delegate already answers {selector:?}; its failed loads are not heard"
        );
    }
}

pub fn install(app: &AppHandle<Wry>, window: &WebviewWindow<Wry>) {
    let _ = APP.set(app.clone());
    let result = window.with_webview(|webview| {
        // SAFETY: `inner()` is the window's live WKWebView, used on the main thread that
        // `with_webview` runs on.
        let view: &WKWebView = unsafe { &*webview.inner().cast() };
        // SAFETY: as above.
        let Some(delegate) = (unsafe { view.navigationDelegate() }) else {
            tracing::warn!(
                scope = "Window",
                "the webview has no navigation delegate; a failed page load waits for the reveal fallback"
            );
            return;
        };
        let object: &AnyObject = delegate.as_ref();
        ADD_METHODS.call_once(|| {
            add(object.class(), sel!(webView:didFailProvisionalNavigation:withError:));
            add(object.class(), sel!(webView:didFailNavigation:withError:));
        });
        let marker = NSObject::new();
        // SAFETY: the view is live; the association retains the marker and releases it with the
        // view. Setting the same delegate again makes WebKit read the methods it now answers.
        unsafe {
            objc_setAssociatedObject(
                webview.inner().cast(),
                main_key(),
                Retained::as_ptr(&marker).cast_mut().cast(),
                OBJC_ASSOCIATION_RETAIN_NONATOMIC,
            );
            view.setNavigationDelegate(Some(&delegate));
        }
    });
    if let Err(error) = result {
        tracing::warn!(scope = "Window", "could not reach the webview: {error}");
    }
}
