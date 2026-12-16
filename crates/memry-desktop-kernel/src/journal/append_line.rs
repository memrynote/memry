//! The command line's append to a day (`memrynote journal append`, #7733): its text on a line of
//! its own after the text the day's write turn reads, never after an earlier read, so a save
//! that lands between a caller's look at the day and its append stays in the day.

use memry_core::domain::journal::valid_date;

use super::update::{DayUpdate, DayUpdated};
use super::write::order_key;
use crate::notes::error::NotesError;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

/// How an update's text joins the text the day's turn reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Join {
    /// The text is the day's ([`Precondition::Save`]).
    ///
    /// [`Precondition::Save`]: crate::vault::app_edit::Precondition::Save
    Replace,
    /// After the day's text as its own paragraph, over a file the day's document holds
    /// ([`NotesService::append_to_day`], [`Precondition::Held`]).
    ///
    /// [`Precondition::Held`]: crate::vault::app_edit::Precondition::Held
    Paragraph,
    /// After the day's text on a line of its own, the whole trimmed, as a save
    /// ([`NotesService::append_line_to_day`]).
    Line,
}

impl NotesService {
    /// `memrynote journal append`: `text` on a line of its own after the text this call's write
    /// turn reads, the whole trimmed (`trim(body + "\n" + text)`, as `upsertJournal` joined it);
    /// a day with no file is made with `text`. A save, as the command line's `update_day` is: it
    /// runs beside the app or without it, so an outside edit is read and joined, and the file it
    /// replaces is kept as a version. The day's text is never taken from the caller.
    pub fn append_line_to_day(
        &self,
        open: &OpenVault,
        date: &str,
        text: &str,
    ) -> Result<DayUpdated, NotesError> {
        let date = valid_date(date)?.to_owned();
        let update = DayUpdate {
            date: date.clone(),
            content: Some(text.to_owned()),
            ..DayUpdate::default()
        };
        self.order.run(&order_key(&date), |_| {
            self.update_day_now(open, &date, update, Join::Line, None)
        })
    }
}
