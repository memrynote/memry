//! The command line's append to a day (`memrynote journal append`, #7733): its text on a line of
//! its own after the text the day's write turn reads, never after an earlier read, so a save
//! that lands between a caller's look at the day and its append stays in the day.
//!
//! A save ([`Precondition::Save`]), as the command line's `update_day` is: it runs beside the app
//! or without it, so an outside edit is read and joined, and the file it replaces is kept as a
//! version, where the app's paragraph append ([`NotesService::append_to_day`],
//! [`Precondition::Held`]) refuses it.

use std::cell::RefCell;

use memry_core::api::journal::Journal;
use memry_core::domain::journal::valid_date;
use memry_core::markdown::frontmatter::{js_trim, parse_markdown_note};
use memry_core::markdown::shared::markdown_class::MarkdownClassThresholds;

use super::JournalEntryView;
use super::update::{DayUpdate, DayUpdated, FileChange, kept_reason};
use super::write::order_key;
use crate::notes::error::NotesError;
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::vault::app_edit::{Edited, Kept, Precondition};
use crate::vault::consumer::ChangeSource;

/// How an update's text joins the text the day's turn reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Join {
    /// The text is the day's.
    Replace,
    /// After the day's text as its own paragraph ([`NotesService::append_to_day`]).
    Paragraph,
    /// After the day's text on a line of its own ([`NotesService::append_line_to_day`]).
    Line,
}

impl NotesService {
    /// `memrynote journal append`: `text` on a line of its own after the text this call's write
    /// turn reads, the whole trimmed (`trim(body + "\n" + text)`, as `upsertJournal` joined it);
    /// a day with no file is made with `text`. The day's text is never taken from the caller,
    /// so a save that lands before the turn is kept.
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

    /// The line append over a day whose file is there.
    pub(super) fn save_line(
        &self,
        open: &OpenVault,
        journal: &Journal,
        date: &str,
        text: &str,
    ) -> Result<JournalEntryView, NotesError> {
        let unheld = || NotesError::DayTextUnwritable("the file is not the day's yet".to_owned());
        let stamp = journal.stamp(date)?.ok_or_else(unheld)?;
        if stamp.path.is_none() {
            return Err(unheld());
        }
        let edit = self.save_edit(open)?;
        let edited = self.order.run(&stamp.id, |turn| {
            let save = Precondition::Save(&self.own_files, None);
            let joined = |read: &str| line_appended(read, date, text);
            edit.run_then(
                turn,
                save,
                ChangeSource::App,
                joined,
                || Ok(false),
                &mut || {},
            )
        })?;
        if let Edited::Kept(kept) = edited {
            return Err(match kept {
                Kept::Locked | Kept::Excluded => NotesError::EditKept(kept),
                kept => NotesError::DayTextUnwritable(kept_reason(&kept).to_owned()),
            });
        }
        self.answer(open, journal, date)
    }
}

/// The day file `read` with `text` on a line of its own after its body, the whole trimmed, then
/// written as an update's text is ([`FileChange::text`]); `None` when the file already says it.
fn line_appended(read: &str, date: &str, text: &str) -> Result<Option<String>, NotesError> {
    let ceiling = MarkdownClassThresholds::default().max_file_bytes;
    if read.len() > ceiling {
        return Err(NotesError::TooLarge(ceiling));
    }
    let body = parse_markdown_note(read)?.content;
    let joined = js_trim(&format!("{body}\n{text}")).to_owned();
    let change = FileChange {
        date,
        content: Some(&joined),
        append: false,
        properties: None,
        tags: None,
        mirrored: RefCell::new(None),
    };
    change.text(read)
}
