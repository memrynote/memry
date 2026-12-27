//! The PDF highlight commands and events (#1726, #6322).

macro_rules! pdf_highlights {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::pdf_highlights::pdf_highlights_create::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_get::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_list::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_recolor::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_reconcile_sidecars::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_relocate::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_resolve_reference::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_resolve_source::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_search::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_set_comment::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_set_source_local_only::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_soft_delete::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_source_privacy::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_sync_enable_scope::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_undo_delete::<Wry>,
            crate::commands::pdf_highlights::pdf_highlights_used_in::<Wry>,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::PdfHighlightChangedEvent,
        ] $($chain)*)
    };
}
