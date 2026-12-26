//! What a provider pass changed, for the shell to tell the renderer (`emitCalendarChanged`).

use std::sync::Arc;

use super::google::errors::GoogleMessage;

/// What a pass changed (`emitCalendarChanged`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CalendarChange {
    /// A calendar row whose answer listed events, that a failure was written to, or that the
    /// calendar list added or changed (`entityType: 'calendar_source'`). Listed events need not have changed: Electron sends one
    /// after every successful pass.
    Source(String),
    /// A Memry event a Google edit was written onto (`entityType: 'calendar_event'`,
    /// `write-engine.ts` `applyGoogleCalendarWriteback`), or that a provider's remote delete
    /// removed (`applyProviderDelete`).
    Event(String),
    /// A write the provider refused for good (#7367), such as one to a calendar the account can
    /// only read: the change never reaches the calendar, so the user is told
    /// (`CalendarChannels.events.WRITE_FAILED`).
    WriteRefused {
        source_type: String,
        source_id: String,
        message: GoogleMessage,
    },
}

pub type OnCalendarChanged = Arc<dyn Fn(CalendarChange) + Send + Sync>;
