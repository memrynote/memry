//! The shell commands.

macro_rules! shell {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::clipboard::clipboard_clear_sensitive,
            crate::commands::clipboard::clipboard_write_sensitive,
            crate::commands::shell::deep_link_take_pending_link,
            crate::commands::shell::deep_link_take_pending_section,
            crate::commands::shell::shell_clipboard_read_text,
            crate::commands::shell::shell_first_paint,
            crate::commands::shell::shell_heartbeat,
            crate::commands::shell::shell_show_context_menu,
            crate::commands::shell::shell_open_external,
            crate::commands::shell::shell_open_link,
            crate::commands::shell::shell_open_path,
            crate::commands::shell::shell_paste,
            crate::commands::shell::shell_reveal_path,
            crate::commands::shell::shell_take_crash_reload,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::DeepLinkOpenRequestedEvent,
        ] $($chain)*)
    };
}
