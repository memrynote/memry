//! The inbox commands and events.

macro_rules! inbox {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::inbox::inbox_capture_text::<Wry>,
            crate::commands::inbox::inbox_get::<Wry>,
            crate::commands::inbox::inbox_list::<Wry>,
            crate::commands::settings::settings_send_test_inbox_review_notification,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::InboxCapturedEvent,
            crate::events::InboxMetadataCompleteEvent,
            crate::events::InboxOpenItemEvent,
            crate::events::InboxProcessingErrorEvent,
            crate::events::InboxReviewDueEvent,
            crate::events::InboxReviewOpenEvent,
            crate::events::InboxSnoozeDueEvent,
            crate::events::InboxUpdatedEvent,
        ] $($chain)*)
    };
}
