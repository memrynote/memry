//! The inbox commands and events.

macro_rules! inbox {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::inbox::inbox_capture_text::<Wry>,
            crate::commands::inbox_batch::inbox_bulk_archive::<Wry>,
            crate::commands::inbox_batch::inbox_bulk_snooze::<Wry>,
            crate::commands::inbox_batch::inbox_bulk_tag::<Wry>,
            crate::commands::inbox_capture::inbox_capture_clip,
            crate::commands::inbox_capture::inbox_capture_link::<Wry>,
            crate::commands::inbox_capture::inbox_capture_pdf,
            crate::commands::inbox_capture::inbox_preview_link::<Wry>,
            crate::commands::inbox_capture::inbox_retry_metadata::<Wry>,
            crate::commands::inbox_convert::inbox_convert_to_event::<Wry>,
            crate::commands::inbox_convert::inbox_convert_to_note::<Wry>,
            crate::commands::inbox_convert::inbox_convert_to_reminder::<Wry>,
            crate::commands::inbox_convert::inbox_convert_to_task::<Wry>,
            crate::commands::inbox_crud::inbox_add_tag::<Wry>,
            crate::commands::inbox_crud::inbox_archive::<Wry>,
            crate::commands::inbox_crud::inbox_delete_permanent::<Wry>,
            crate::commands::inbox_crud::inbox_mark_viewed::<Wry>,
            crate::commands::inbox_crud::inbox_remove_tag::<Wry>,
            crate::commands::inbox_crud::inbox_unarchive::<Wry>,
            crate::commands::inbox_crud::inbox_undo_archive::<Wry>,
            crate::commands::inbox_crud::inbox_undo_file::<Wry>,
            crate::commands::inbox_crud::inbox_update::<Wry>,
            crate::commands::inbox_file::inbox_bulk_file::<Wry>,
            crate::commands::inbox_file::inbox_file::<Wry>,
            crate::commands::inbox_file::inbox_file_all_stale::<Wry>,
            crate::commands::inbox::inbox_get::<Wry>,
            crate::commands::inbox_query::inbox_get_filing_history::<Wry>,
            crate::commands::inbox_query::inbox_get_jobs::<Wry>,
            crate::commands::inbox_query::inbox_get_patterns::<Wry>,
            crate::commands::inbox_query::inbox_get_stale_threshold::<Wry>,
            crate::commands::inbox_query::inbox_get_stats::<Wry>,
            crate::commands::inbox_query::inbox_get_tags::<Wry>,
            crate::commands::inbox_query::inbox_list_archived::<Wry>,
            crate::commands::inbox_query::inbox_set_stale_threshold::<Wry>,
            crate::commands::inbox::inbox_list::<Wry>,
            crate::commands::inbox_snooze::inbox_get_snoozed::<Wry>,
            crate::commands::inbox_snooze::inbox_snooze::<Wry>,
            crate::commands::inbox_snooze::inbox_unsnooze::<Wry>,
            crate::commands::inbox_suggest::inbox_get_suggestions::<Wry>,
            crate::commands::inbox_suggest::inbox_track_suggestion::<Wry>,
            crate::commands::settings::settings_send_test_inbox_review_notification,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::InboxArchivedEvent,
            crate::events::InboxCapturedEvent,
            crate::events::InboxFiledEvent,
            crate::events::InboxMetadataCompleteEvent,
            crate::events::InboxOpenItemEvent,
            crate::events::InboxProcessingErrorEvent,
            crate::events::InboxReviewDueEvent,
            crate::events::InboxReviewOpenEvent,
            crate::events::InboxSnoozeDueEvent,
            crate::events::InboxSnoozedEvent,
            crate::events::InboxUpdatedEvent,
        ] $($chain)*)
    };
}
