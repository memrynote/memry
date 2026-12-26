//! The app info command, the navigation event and the offered-link event.

macro_rules! app {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::app::app_info,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::AppNavigationRequestedEvent,
            crate::events::ExternalLinkOfferedEvent,
        ] $($chain)*)
    };
}
