//! The window commands and events, and the quick capture window's own commands.

macro_rules! window {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::quick_capture::quick_capture_open_settings,
            crate::commands::quick_capture::quick_capture_resize,
            crate::commands::shell::window_close,
            crate::commands::shell::window_minimize,
            crate::commands::shell::window_request_navigation,
            crate::commands::shell::window_set_caption_rects,
            crate::commands::shell::window_toggle_maximize,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::WindowCaptionHoverChangedEvent,
            crate::events::WindowCaptionPressedChangedEvent,
            crate::events::WindowChromeStateChangedEvent,
        ] $($chain)*)
    };
}
