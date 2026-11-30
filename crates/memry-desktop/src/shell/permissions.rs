//! Deny-by-default web permissions: port of `isPermissionAllowed` and `isTrustedAppOrigin`
//! (`apps/desktop/src/main/session-permissions.ts`). The adapters map each engine's permission
//! kind to a [`Permission`] and ask [`allowed`]; one decision serves WebView2 and WebKitGTK.

use url::Url;

/// A permission the page can ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Permission {
    /// A microphone or camera. `video` is true when the request includes a camera.
    Media {
        audio: bool,
        video: bool,
    },
    ClipboardRead,
    /// Writing to the clipboard from a user gesture (`navigator.clipboard.writeText`).
    ClipboardWrite,
    Notifications,
    /// Geolocation, sensors, MIDI, screen capture, and everything else.
    Other,
}

impl Permission {
    /// A WebKitGTK user-media request. `getDisplayMedia` arrives as one too, flagged `display`
    /// and possibly with audio, so a screen capture is [`Permission::Other`] whatever else it
    /// asks for: it is never granted as the microphone.
    pub fn user_media(audio: bool, video: bool, display: bool) -> Self {
        if display {
            Self::Other
        } else {
            Self::Media { audio, video }
        }
    }
}

/// The origins of the app's own pages. `dev_origin` is the dev server (`http://localhost:5173`),
/// `None` in a packaged build. Only that exact origin is trusted, not every loopback address: the
/// loopback media server's embed frames live on `127.0.0.1` too.
pub fn is_trusted_origin(origin: Option<&str>, dev_origin: Option<&str>) -> bool {
    let Some(url) = origin.and_then(|o| Url::parse(o).ok()) else {
        return false;
    };
    let host = url.host_str().unwrap_or("");
    if let Some(dev) = dev_origin.and_then(|d| Url::parse(d).ok())
        && url.scheme() == dev.scheme()
        && url.host_str() == dev.host_str()
        && url.port_or_known_default() == dev.port_or_known_default()
    {
        return true;
    }
    match url.scheme() {
        "tauri" => host == "localhost",
        "https" => host == "tauri.localhost",
        "http" => host == "tauri.localhost",
        _ => false,
    }
}

/// The voice recorder captures audio only: any camera request is denied. A request that names no
/// device (an enumeration) is allowed for a trusted origin.
pub fn allowed(permission: Permission, origin: Option<&str>, dev_origin: Option<&str>) -> bool {
    if !is_trusted_origin(origin, dev_origin) {
        return false;
    }
    match permission {
        Permission::Media { video, .. } => !video,
        Permission::ClipboardRead | Permission::ClipboardWrite | Permission::Notifications => true,
        Permission::Other => false,
    }
}

/// [`allowed`] for an engine that names no frame (WebKitGTK): `origin` is the top page whichever
/// frame asked, so a permission no `Permissions-Policy` feature gates is refused. Notifications
/// are that case. The app's own page still raises banners with `new Notification` (the inbox
/// hook), but `tauri-plugin-notification` replaces `window.Notification` in the main frame, so
/// that call never reaches the engine's permission request. A request that does reach it comes
/// from a frame the app embeds, and would otherwise be granted as the app's. The microphone is gated by the `Permissions-Policy`
/// the app sends with every embed.
pub fn allowed_without_frame(
    permission: Permission,
    origin: Option<&str>,
    dev_origin: Option<&str>,
) -> bool {
    permission != Permission::Notifications && allowed(permission, origin, dev_origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: Option<&str> = Some("tauri://localhost");
    const DEV: Option<&str> = Some("http://localhost:5173");

    #[test]
    fn trusts_the_apps_own_origins() {
        for origin in [
            "tauri://localhost",
            "https://tauri.localhost",
            "http://tauri.localhost",
        ] {
            assert!(is_trusted_origin(Some(origin), None), "{origin}");
        }
    }

    #[test]
    fn trusts_the_dev_server_only_in_dev() {
        assert!(is_trusted_origin(Some("http://localhost:5173/x"), DEV));
        assert!(!is_trusted_origin(Some("http://localhost:5173"), None));
        // Not the dev port, not another loopback address.
        for origin in [
            "http://localhost:9999",
            "http://127.0.0.1:5173",
            "https://localhost:5173",
        ] {
            assert!(!is_trusted_origin(Some(origin), DEV), "{origin}");
        }
    }

    #[test]
    fn distrusts_web_embeds_and_the_embed_scheme() {
        for origin in [
            "https://www.youtube-nocookie.com",
            "https://example.com",
            "http://127.0.0.1:41234",
            "memry-html://local",
            "https://memry-html.localhost",
            // A served file is data. A document the engine renders from it is not the app.
            "memry-file://local",
            "https://memry-file.localhost",
            "https://evil.tauri.localhost.example.com",
            "tauri://evil",
            "not a url",
            "",
        ] {
            assert!(!is_trusted_origin(Some(origin), DEV), "{origin}");
        }
        assert!(!is_trusted_origin(None, DEV));
    }

    #[test]
    fn allows_microphone_clipboard_and_notifications_for_the_app() {
        assert!(allowed(
            Permission::Media {
                audio: true,
                video: false
            },
            APP,
            None
        ));
        assert!(allowed(
            Permission::Media {
                audio: false,
                video: false
            },
            APP,
            None
        ));
        assert!(allowed(Permission::ClipboardRead, APP, None));
        assert!(allowed(Permission::ClipboardWrite, APP, None));
        assert!(allowed(Permission::Notifications, APP, None));
    }

    #[test]
    fn denies_the_camera_even_with_audio_and_everything_else() {
        assert!(!allowed(
            Permission::Media {
                audio: true,
                video: true
            },
            APP,
            None
        ));
        assert!(!allowed(
            Permission::Media {
                audio: false,
                video: true
            },
            APP,
            None
        ));
        assert!(!allowed(Permission::Other, APP, None));
    }

    #[test]
    fn denies_every_permission_to_an_untrusted_origin() {
        let youtube = Some("https://www.youtube-nocookie.com");
        for permission in [
            Permission::Media {
                audio: true,
                video: false,
            },
            Permission::ClipboardRead,
            Permission::ClipboardWrite,
            Permission::Notifications,
        ] {
            assert!(!allowed(permission, youtube, DEV), "{permission:?}");
            assert!(!allowed(permission, None, DEV), "{permission:?}");
        }
    }

    #[test]
    fn an_engine_that_names_no_frame_never_grants_notifications() {
        assert!(allowed(Permission::Notifications, APP, None));
        assert!(!allowed_without_frame(Permission::Notifications, APP, None));
        assert!(allowed_without_frame(
            Permission::Media {
                audio: true,
                video: false
            },
            APP,
            None
        ));
        assert!(!allowed_without_frame(Permission::Other, APP, None));
    }

    #[test]
    fn a_user_media_request_is_granted_for_the_microphone_only() {
        let grant = |audio, video, display, origin| {
            allowed_without_frame(Permission::user_media(audio, video, display), origin, DEV)
        };
        assert!(grant(true, false, false, APP));
        assert!(grant(true, false, false, DEV));
        // The camera, alone or with the microphone.
        assert!(!grant(false, true, false, APP));
        assert!(!grant(true, true, false, APP));
        // A screen capture, with or without its audio.
        assert!(!grant(false, false, true, APP));
        assert!(!grant(true, false, true, APP));
        assert!(!grant(true, true, true, APP));
        // The microphone for a page that is not the app's.
        assert!(!grant(true, false, false, Some("https://example.com")));
        assert!(!grant(true, false, false, Some("http://127.0.0.1:41234")));
    }
}
