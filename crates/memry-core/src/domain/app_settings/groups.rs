//! The group table: each group's defaults and the fields that sync.

use serde_json::Value;

use super::{defaults, syncable};

/// A synced object field that carries one clock per entry, so two devices
/// editing different entries both keep their edit. A `null` entry is the
/// delete marker (chapter 13 §13.4).
pub(super) struct MapField {
    pub name: &'static str,
    pub entry_ok: fn(&str) -> bool,
    /// Accepts a value for an entry. `null` (the delete marker) only where peer readers take it.
    pub value_ok: fn(&Value) -> bool,
    /// Whether `get_group` shows the field. `editor.calloutTypes` is read
    /// through its own path, as it is a separate setting on desktop.
    pub in_group: bool,
}

pub(super) struct Group {
    pub name: &'static str,
    pub defaults: fn() -> Value,
    /// Scalar (or whole-list) fields that sync, one clock each.
    pub syncable: &'static [&'static str],
    pub maps: &'static [MapField],
}

impl Group {
    pub fn is_syncable(&self, field: &str) -> bool {
        self.syncable.contains(&field)
    }

    pub fn map(&self, field: &str) -> Option<&MapField> {
        self.maps.iter().find(|map| map.name == field)
    }
}

const fn local(name: &'static str, defaults: fn() -> Value) -> Group {
    Group {
        name,
        defaults,
        syncable: &[],
        maps: &[],
    }
}

pub(super) const GROUPS: &[Group] = &[
    Group {
        name: "general",
        defaults: defaults::general,
        syncable: syncable::GENERAL,
        maps: &[],
    },
    Group {
        name: "editor",
        defaults: defaults::editor,
        syncable: syncable::EDITOR,
        maps: &[MapField {
            name: "calloutTypes",
            entry_ok: syncable::is_callout_name,
            value_ok: syncable::is_callout_value,
            in_group: false,
        }],
    },
    local("tasks", defaults::tasks),
    local("keyboard", defaults::keyboard),
    local("sync", defaults::sync),
    local("backup", defaults::backup),
    Group {
        name: "calendar",
        defaults: defaults::calendar,
        syncable: syncable::CALENDAR,
        maps: &[],
    },
    // One group per calendar provider (`calendar.<providerId>`), so a known
    // provider is one with a group. This Mac's events never leave the Mac, so
    // its group stays local.
    Group {
        name: "calendar.google",
        defaults: defaults::calendar_google,
        syncable: syncable::CALENDAR_GOOGLE,
        maps: &[],
    },
    Group {
        name: "calendar.caldav",
        defaults: defaults::calendar_writable_provider,
        syncable: syncable::CALENDAR_PROVIDER,
        maps: &[],
    },
    Group {
        name: "calendar.ics",
        defaults: defaults::calendar_provider,
        syncable: syncable::CALENDAR_PROVIDER,
        maps: &[],
    },
    local("calendar.apple-eventkit", defaults::calendar_provider),
    Group {
        name: "features",
        defaults: defaults::features,
        syncable: syncable::FEATURES,
        maps: &[],
    },
    Group {
        name: "inbox",
        defaults: defaults::inbox,
        syncable: syncable::INBOX,
        maps: &[],
    },
    Group {
        name: "reminders",
        defaults: defaults::reminders,
        syncable: syncable::REMINDERS,
        maps: &[],
    },
    local("sticky", defaults::sticky),
    local("graph", defaults::graph),
    local("voiceTranscription", defaults::voice_transcription),
    local("ai-inline", defaults::ai_inline),
    Group {
        name: "journal",
        defaults: defaults::journal,
        syncable: syncable::JOURNAL,
        maps: &[MapField {
            name: "weekdayTemplates",
            entry_ok: syncable::is_weekday_key,
            value_ok: syncable::is_template_id,
            in_group: true,
        }],
    },
    local("tabs", defaults::tabs),
    local("noteEditor", defaults::note_editor),
    Group {
        name: "sidebar",
        defaults: defaults::sidebar,
        syncable: syncable::SIDEBAR,
        maps: &[MapField {
            name: "sortModes",
            entry_ok: syncable::is_sort_surface,
            value_ok: syncable::is_sort_mode,
            in_group: true,
        }],
    },
];

pub(super) fn find(name: &str) -> Option<&'static Group> {
    GROUPS.iter().find(|group| group.name == name)
}

/// The calendar leaves' types, from desktop's `SyncedSettingsSchema` (`settings-sync.ts`).
/// Desktop parses a settings payload whole, so a leaf it refuses would hold back every synced
/// setting on that device. Pinned to the schema by the vector's `calendarLeaves`.
pub(super) fn shape(group: &str, field: &str) -> Option<fn(&Value) -> bool> {
    let provider = group.starts_with("calendar.");
    let check: fn(&Value) -> bool = match (group, field) {
        ("calendar", "weekStartDay") => |v| matches!(v.as_str(), Some("sunday" | "monday")),
        ("calendar", "showNotesOnCalendar") => Value::is_boolean,
        ("calendar", "defaultEventReminderMinutes") => |v| v.is_null() || v.is_number(),
        ("calendar", "notifyExternalEvents") => Value::is_boolean,
        ("reminders", "notificationsEnabled") => Value::is_boolean,
        ("reminders", "repeatIntervalMinutes") => {
            |v| v.is_null() || matches!(v.as_i64(), Some(5 | 10 | 15 | 30 | 60))
        }
        ("calendar", "defaultWriteTarget") => |v| {
            v.is_null()
                || v.as_object().is_some_and(|target| {
                    ["provider", "remoteCalendarId"]
                        .iter()
                        .all(|key| target.get(*key).is_some_and(Value::is_string))
                })
        },
        (_, "defaultTargetCalendarId") if provider => |v| v.is_null() || v.is_string(),
        (_, "agentReadEventsConsent") if provider => |v| v.is_null() || v.is_boolean(),
        (
            _,
            "onboardingCompleted"
            | "promoteConfirmDismissed"
            | "pushEventsToGoogle"
            | "pushEventsToProvider",
        ) if provider => Value::is_boolean,
        _ => return None,
    };
    Some(check)
}

/// `(min, max)` of a numeric field. Pinned to the TypeScript constants by the
/// vector (`FONT_SIZE_PX_*`, `ZOOM_FACTOR_*`).
pub(super) fn range(group: &str, field: &str) -> Option<(f64, f64)> {
    match (group, field) {
        ("general", "fontSizePx") => Some((12.0, 24.0)),
        ("general", "zoomFactor") => Some((0.5, 2.0)),
        _ => None,
    }
}
