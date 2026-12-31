//! The calendar commands and event. `calendar_sources` (EventKit, feeds and providers) sits
//! apart from `calendar` in the chain because its commands reach the bindings earlier.

macro_rules! calendar_sources {
    (commands $($chain:tt)*) => {
        chain!(commands [
            // calendar macOS (EventKit)
            crate::commands::calendar_eventkit::calendar_eventkit_request_access,
            crate::commands::calendar_eventkit::calendar_open_os_settings,
            // calendar feeds
            crate::commands::calendar_ics::calendar_refresh_ics,
            crate::commands::calendar_ics::calendar_subscribe_ics,
            crate::commands::calendar_ics::calendar_unsubscribe_ics,
            crate::commands::calendar_ics::calendar_update_ics,
            // calendar providers
            crate::commands::calendar_provider_lists::calendar_get_provider_status::<Wry>,
            crate::commands::calendar_provider_lists::calendar_list_provider_calendars::<Wry>,
            crate::commands::calendar_provider_lists::calendar_list_providers,
            crate::commands::calendar_provider_lists::calendar_set_default_provider_calendar::<Wry>,
            crate::commands::calendar_providers::calendar_check_provider_writer_compat,
            crate::commands::calendar_providers::calendar_connect_provider,
            crate::commands::calendar_providers::calendar_disconnect_provider,
            crate::commands::calendar_providers::calendar_discover_provider_calendars,
            crate::commands::calendar_providers::calendar_refresh_provider,
            crate::commands::calendar_providers::calendar_retry_source_sync,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [] $($chain)*)
    };
}

macro_rules! calendar {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::calendar::calendar_create_event::<Wry>,
            crate::commands::calendar::calendar_delete_event::<Wry>,
            crate::commands::calendar::calendar_delete_occurrence::<Wry>,
            crate::commands::calendar_alerts::calendar_dismiss_event_alert::<Wry>,
            crate::commands::calendar::calendar_get_event::<Wry>,
            crate::commands::calendar::calendar_get_external_event::<Wry>,
            crate::commands::calendar::calendar_get_range::<Wry>,
            crate::commands::calendar::calendar_list_events::<Wry>,
            crate::commands::calendar::calendar_list_linked_notes::<Wry>,
            crate::commands::calendar::calendar_list_sources::<Wry>,
            crate::commands::calendar::calendar_promote_external_event::<Wry>,
            crate::commands::calendar::calendar_search_events::<Wry>,
            crate::commands::calendar::calendar_set_event_tags::<Wry>,
            crate::commands::calendar_alerts::calendar_snooze_event_alert::<Wry>,
            crate::commands::calendar::calendar_update_event::<Wry>,
            crate::commands::calendar::calendar_update_occurrence::<Wry>,
            crate::commands::calendar::calendar_update_source_selection::<Wry>,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::CalendarChangedEvent,
            crate::events::CalendarEventAlertClickedEvent,
            crate::events::CalendarEventAlertDueEvent,
            crate::events::CalendarWriteFailedEvent,
        ] $($chain)*)
    };
}
