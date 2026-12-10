//! The Apple Notes and OneNote commands of the import dialog's panels.

macro_rules! import_sources {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::import_sources::import_apple_notes_check_unlock::<Wry>,
            crate::commands::import_sources::import_apple_notes_folders::<Wry>,
            crate::commands::import_sources::import_onenote_connect::<Wry>,
            crate::commands::import_sources::import_onenote_disconnect::<Wry>,
            crate::commands::import_sources::import_onenote_notebooks::<Wry>,
            crate::commands::import_sources::import_onenote_status::<Wry>,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [] $($chain)*)
    };
}
