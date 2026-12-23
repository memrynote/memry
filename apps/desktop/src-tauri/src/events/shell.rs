//! Window chrome, navigation, flush and menu events.

use serde::Serialize;

/// The main window's maximized or fullscreen state changed (emitted on resize). The renderer
/// sets `data-fullscreen` on `<html>` and the caption button glyph from it.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct WindowChromeStateChangedEvent {
    pub fullscreen: bool,
    pub maximized: bool,
}

/// The pointer is over a native caption button (`minimize`, `maximize`, `close`) or left them.
/// Windows only: the page receives no mouse events for those hit-test regions.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct WindowCaptionHoverChangedEvent {
    pub button: Option<String>,
}

/// A native caption button is held down, or released.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct WindowCaptionPressedChangedEvent {
    pub button: Option<String>,
}

/// Back or forward from a trackpad swipe, a browser key or a mouse side button (`back` or
/// `forward`).
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AppNavigationRequestedEvent {
    pub direction: String,
}

/// Main asks a window to write its unsaved edits (`flush-requested-event`); the window answers with
/// the `flush_done` command and the same id.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct FlushRequestedEvent {
    pub request_id: String,
}

/// A native menu item that the renderer runs as a command was clicked. `command` is the
/// command id (`tabs.closeTab`).
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct MenuCommandInvokedEvent {
    pub command: String,
}

/// A `memry://` link to a note, task, canvas, journal day or calendar event arrived from outside
/// the app while a vault is open (`deep_link::DeepLinkRouter`). The main page opens `url` as a
/// click on it does; it is untrusted input and only navigates.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct DeepLinkOpenRequestedEvent {
    pub url: String,
}

/// No browser opened for a page the user waits on (a sign-in, the checkout, the billing portal):
/// the main window shows `url` to copy and open by hand (`shell::external::open_url_or_offer`).
/// The sign-in loopback keeps waiting meanwhile.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct ExternalLinkOfferedEvent {
    pub url: String,
}
