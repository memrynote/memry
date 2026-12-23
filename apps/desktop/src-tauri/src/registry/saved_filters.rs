//! The saved-filter commands and events.

macro_rules! saved_filters {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::saved_filters::saved_filters_create::<Wry>,
            crate::commands::saved_filters::saved_filters_delete::<Wry>,
            crate::commands::saved_filters::saved_filters_list::<Wry>,
            crate::commands::saved_filters::saved_filters_reorder::<Wry>,
            crate::commands::saved_filters::saved_filters_update::<Wry>,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::SavedFilterCreatedEvent,
            crate::events::SavedFilterDeletedEvent,
            crate::events::SavedFilterUpdatedEvent,
        ] $($chain)*)
    };
}
