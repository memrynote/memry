//! The import catalog and run commands, and the run's progress event.

macro_rules! import {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::import::import_cancel::<Wry>,
            crate::commands::import::import_list::<Wry>,
            crate::commands::import::import_pick_files,
            crate::commands::import::import_preview::<Wry>,
            crate::commands::import::import_start::<Wry>,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::ImportProgressEvent,
        ] $($chain)*)
    };
}
