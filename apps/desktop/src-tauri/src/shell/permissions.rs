//! Deny-by-default web permissions on the engines that ask. The decision is
//! `memry_desktop::shell::permissions`; this file maps each engine's request to it.
//!
//! - Windows: `ICoreWebView2::add_PermissionRequested`. Every request is answered, allow or
//!   deny, so none reaches WebView2's own prompt. No answer is saved in the profile, which every
//!   window shares: a saved one would answer the origin's later requests in every window, this
//!   run and the next, without raising the event, so the policy decides each request as
//!   Electron's session handler does.
//! - Linux: WebKitGTK's `permission-request`. Audio-only user media for a trusted origin is
//!   allowed; the camera, screen capture, notifications and everything else are denied
//!   (`allowed_without_frame`). wry turns on Web Audio only, so `install` also turns on the
//!   media stream setting, without which `getUserMedia` does not exist.
//! - macOS: wry hands the handler the kind of permission only, so the camera is denied for every
//!   frame and the microphone keeps WKWebView's own prompt (the app's Info.plist names it).
//!
//! Linux and macOS cannot say which frame asked. Both engines refuse a cross-origin frame the
//! embedder did not delegate the device to (`allow=\"microphone\"`), the app delegates none, and
//! the loopback pages and `memry-html` embeds also send `Permissions-Policy` with the devices off.

#[cfg(any(windows, target_os = "linux"))]
use memry_desktop::shell::permissions::Permission;
#[cfg(windows)]
use memry_desktop::shell::permissions::allowed;
#[cfg(target_os = "linux")]
use memry_desktop::shell::permissions::allowed_without_frame;
use tauri::{WebviewWindow, Wry};

/// The dev server's origin in a `tauri dev` run, `None` in a packaged or plain debug build.
pub fn dev_origin(app: &tauri::AppHandle<Wry>) -> Option<String> {
    if !tauri::is_dev() {
        return None;
    }
    let url = app.config().build.dev_url.as_ref()?;
    Some(url.origin().ascii_serialization())
}

/// macOS: deny the camera for every frame, anything but the microphone too.
#[cfg(target_os = "macos")]
pub fn on_request(
    _webview: tauri::Webview<Wry>,
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        PermissionKind::Microphone => PermissionResponse::Default,
        _ => PermissionResponse::Deny,
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn log_denied(permission: Permission, origin: Option<&str>) {
    tracing::warn!(
        scope = "Permissions",
        ?permission,
        ?origin,
        "denied a web permission request"
    );
}

/// Installs the permission handler on `window`.
pub fn install(window: &WebviewWindow<Wry>, dev_origin: Option<String>) {
    #[cfg(windows)]
    windows_impl::install(window, dev_origin);
    #[cfg(target_os = "linux")]
    linux_impl::install(window, dev_origin);
    #[cfg(target_os = "macos")]
    {
        let _ = (window, dev_origin);
    }
}

#[cfg(windows)]
mod windows_impl {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PERMISSION_STATE_DENY, ICoreWebView2PermissionRequestedEventArgs3,
    };
    use webview2_com::{PermissionRequestedEventHandler, take_pwstr};
    use windows::core::{Interface, PWSTR};

    use super::{Permission, WebviewWindow, Wry, allowed, log_denied};

    fn permission_of(kind: COREWEBVIEW2_PERMISSION_KIND) -> Permission {
        match kind {
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => Permission::Media {
                audio: true,
                video: false,
            },
            COREWEBVIEW2_PERMISSION_KIND_CAMERA => Permission::Media {
                audio: false,
                video: true,
            },
            COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => Permission::ClipboardRead,
            COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => Permission::Notifications,
            _ => Permission::Other,
        }
    }

    pub fn install(window: &WebviewWindow<Wry>, dev_origin: Option<String>) {
        let result = window.with_webview(move |webview| {
            let handler = PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                // SAFETY: `args` is the live event argument of this callback, on the UI thread.
                unsafe {
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    let origin = take_pwstr(uri);
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    args.PermissionKind(&mut kind)?;
                    let permission = permission_of(kind);
                    let ok = allowed(permission, Some(&origin), dev_origin.as_deref());
                    if !ok {
                        log_denied(permission, Some(&origin));
                    }
                    // Saved by default (WebView2 1.0.1661), the answer would become the origin's
                    // answer in every window of the profile, and newer runtimes stop raising the
                    // event for it.
                    match args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                        Ok(args) => args.SetSavesInProfile(false)?,
                        Err(error) => tracing::warn!(
                            scope = "Permissions",
                            "this runtime saves the permission answer in the profile: {error}"
                        ),
                    }
                    args.SetState(if ok {
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW
                    } else {
                        COREWEBVIEW2_PERMISSION_STATE_DENY
                    })
                }
            }));
            let mut token = 0i64;
            // SAFETY: the controller is alive for this closure, which runs on the UI thread.
            let added = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.add_PermissionRequested(&handler, &mut token))
            };
            if let Err(error) = added {
                // Without the handler WebView2 shows its own prompt: say so.
                tracing::error!(
                    scope = "Permissions",
                    "the permission handler was not installed: {error}"
                );
            }
        });
        if let Err(error) = result {
            tracing::error!(
                scope = "Permissions",
                "the webview was not reached: {error}"
            );
        }
    }
}

#[cfg(target_os = "linux")]
mod linux_impl {
    use webkit2gtk::glib::prelude::Cast;
    use webkit2gtk::glib::translate::{ToGlibPtr, from_glib};
    use webkit2gtk::{
        NotificationPermissionRequest, PermissionRequestExt, SettingsExt,
        UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt,
    };

    use super::{Permission, WebviewWindow, Wry, allowed_without_frame, log_denied};

    pub fn install(window: &WebviewWindow<Wry>, dev_origin: Option<String>) {
        let result = window.with_webview(move |webview| {
            let view = webview.inner();
            view.connect_permission_request(move |view, request| {
                let origin = view.uri().map(|uri| uri.to_string());
                let permission =
                    if let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() {
                        // SAFETY: `media` is the live request of this signal, on the UI
                        // thread. WebKitGTK 2.34 added the call; the crate binds it in -sys only.
                        let display: bool = unsafe {
                            from_glib(
                                webkit2gtk::ffi::webkit_user_media_permission_is_for_display_device(
                                    media.to_glib_none().0,
                                ),
                            )
                        };
                        Permission::user_media(
                            media.is_for_audio_device(),
                            media.is_for_video_device(),
                            display,
                        )
                    } else if request
                        .downcast_ref::<NotificationPermissionRequest>()
                        .is_some()
                    {
                        Permission::Notifications
                    } else {
                        Permission::Other
                    };
                // The request names no frame, so `origin` is the top page whichever frame asked.
                if allowed_without_frame(permission, origin.as_deref(), dev_origin.as_deref()) {
                    request.allow();
                } else {
                    log_denied(permission, origin.as_deref());
                    request.deny();
                }
                true
            });
            // After the handler, so no microphone request reaches WebKitGTK unanswered.
            match view.settings() {
                Some(settings) => settings.set_enable_media_stream(true),
                None => tracing::error!(
                    scope = "Permissions",
                    "the webview has no settings: voice capture cannot open the microphone"
                ),
            }
        });
        if let Err(error) = result {
            tracing::error!(
                scope = "Permissions",
                "the webview was not reached: {error}"
            );
        }
    }
}
