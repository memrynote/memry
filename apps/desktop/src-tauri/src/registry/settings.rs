//! The settings commands and events.

macro_rules! settings {
    (commands $($chain:tt)*) => {
        chain!(commands [
            crate::commands::settings::app_set_zoom_factor,
            crate::commands::settings::settings_get::<Wry>,
            crate::commands::settings::settings_get_ai,
            crate::commands::settings::settings_get_calendar_provider,
            crate::commands::settings::settings_get_group,
            crate::commands::settings::settings_get_local,
            crate::commands::settings::settings_get_path,
            crate::commands::settings_reminders::settings_get_reminder_settings,
            crate::commands::settings::settings_reset_keyboard,
            crate::commands::settings_reminders::settings_send_test_reminder_notification,
            crate::commands::settings::settings_set::<Wry>,
            crate::commands::settings::settings_set_ai::<Wry>,
            crate::commands::settings::settings_set_calendar_provider,
            crate::commands::settings::settings_set_group,
            crate::commands::settings::settings_set_local,
            crate::commands::settings_reminders::settings_set_reminder_settings,
        ] $($chain)*)
    };
    (events $($chain:tt)*) => {
        chain!(events [
            crate::events::SettingsChangedEvent,
            crate::events::SettingsOpenSectionEvent,
        ] $($chain)*)
    };
}
