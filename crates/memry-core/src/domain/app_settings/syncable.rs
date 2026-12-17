//! The fields of each group that sync, and the map fields that sync one clock
//! per entry. Pinned to desktop by `settings-groups.json`: the lists come from
//! `packages/contracts/src/settings-schemas.ts` (`*_SYNCABLE_FIELDS`), and the
//! wire path of a field is always `<group>.<field>` (map entry:
//! `<group>.<field>.<entry>`), which is what `syncSettingsFieldUpdate` sends.

use serde_json::Value;

/// Desktop's `GENERAL_SYNCABLE_FIELDS`. `startOnBoot` and `zoomFactor` are
/// deliberately absent: they describe this machine.
pub(super) const GENERAL: &[&str] = &[
    "theme",
    "fontSize",
    "fontSizePx",
    "fontFamily",
    "customFontFamily",
    "accentColor",
    "colorTheme",
    "useThemeAccent",
    "backgroundLight",
    "foregroundLight",
    "backgroundDark",
    "foregroundDark",
    "language",
    "createInSelectedFolder",
    "openPagesInNewTab",
    "minimizeToTray",
];

pub(super) const INBOX: &[&str] = &["reviewReminderEnabled", "reviewReminderTime"];

pub(super) const REMINDERS: &[&str] = &["notificationsEnabled", "repeatIntervalMinutes"];

pub(super) const EDITOR: &[&str] = &[
    "convertChecklistsToTasks",
    "convertAgentChecklistsToTasks",
    "pdfDisplayMode",
];

/// Every flag of the `features` group follows the user across devices.
pub(super) const FEATURES: &[&str] = &[
    "home",
    "inbox",
    "journal",
    "tasks",
    "calendar",
    "graph",
    "spatialCanvas",
];

pub(super) const JOURNAL: &[&str] = &["defaultTemplate"];

/// The calendar leaves desktop mirrors into settings sync
/// (`calendar-settings-sync.ts`: `CALENDAR_KEYS`, plus the whole-value
/// `calendar.defaultWriteTarget`). The two day-panel click fields stay local.
pub(super) const CALENDAR: &[&str] = &[
    "weekStartDay",
    "showNotesOnCalendar",
    "defaultWriteTarget",
    "defaultEventReminderMinutes",
    "notifyExternalEvents",
];

/// `calendar.google.<key>`: desktop's `GOOGLE_KEYS`.
pub(super) const CALENDAR_GOOGLE: &[&str] = &[
    "defaultTargetCalendarId",
    "onboardingCompleted",
    "promoteConfirmDismissed",
    "pushEventsToGoogle",
    "agentReadEventsConsent",
];

/// `calendar.<provider>.<key>` for every provider but Google and This Mac:
/// desktop's `PROVIDER_KEYS`, whatever the provider can write.
pub(super) const CALENDAR_PROVIDER: &[&str] = &["agentReadEventsConsent", "pushEventsToProvider"];

pub(super) const SIDEBAR: &[&str] = &[
    "sectionOrder",
    "railOrder",
    "navCollapsed",
    "notesFirst",
    "showFiles",
];

pub(super) const SIDEBAR_SORT_SURFACES: &[&str] =
    &["collections", "projects", "bookmarks", "canvases", "tags"];

/// `journal.weekdayTemplates.<day>`: JS `getDay()`, `"0"` to `"6"`.
pub(super) fn is_weekday_key(key: &str) -> bool {
    matches!(key.as_bytes(), [b'0'..=b'6'])
}

/// `editor.calloutTypes.<name>`: `CALLOUT_TYPE_NAME_REGEX`, `^[a-z][a-z0-9_-]{0,31}$`.
pub(super) fn is_callout_name(key: &str) -> bool {
    let bytes = key.as_bytes();
    bytes.len() <= 32
        && bytes.first().is_some_and(u8::is_ascii_lowercase)
        && bytes[1..]
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
}

pub(super) fn is_sort_surface(key: &str) -> bool {
    SIDEBAR_SORT_SURFACES.contains(&key)
}

/// A weekday template: a template id, or `null` for "use the default".
pub(super) fn is_template_id(value: &Value) -> bool {
    value.is_null() || value.is_string()
}

/// A callout type definition is an object (readers sanitize its fields).
pub(super) fn is_callout_value(value: &Value) -> bool {
    value.is_null() || value.is_object()
}

/// A sort mode is a string. Which modes a surface offers is the reader's rule
/// (`isModeAllowed` drops the rest), so a newer build's mode rides along.
pub(super) fn is_sort_mode(value: &Value) -> bool {
    value.is_string()
}
