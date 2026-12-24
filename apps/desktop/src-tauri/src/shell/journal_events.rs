//! The journal events of a day file changed outside the app (Step 13m-5, #3530), from the vault
//! tier's row facts, as Electron's watcher and ingest send them (`vault/watcher.ts`,
//! `vault/ingest-backfill.ts`): a day file that appeared sends `journal:entryCreated`, an edit
//! `journal:entryUpdated`, both with the entry and `source: 'external'`, and a removal
//! `journal:entryDeleted`. A path is a day's when the vault's journal config names one for it
//! (`extractJournalDate`).
//!
//! Only the watcher's facts send, and the app's rewrite of a day's links to a renamed or moved
//! note (`ChangeSource::LinkRewrite`), an `entryUpdated` as Electron's `landSourceRewrite` sends
//! it, so the open day shows the new links. The app's own saves send their events from their
//! commands (`commands/journal.rs`), and an `external` update drops what an open editor has not
//! saved, so the app's writes must never look like one; nor do its other edits for the user
//! (a template, a property), for which Electron sends no journal event. What the open walk
//! found sends nothing, as for notes (`note_events`).
//!
//! A forwarder that fell behind sends one [`JournalEventsDroppedEvent`], on which the renderer
//! refetches what it shows of the journal.
//!
//! A found or edited day is measured by the note index before its event goes out, as Electron
//! syncs its cache first, so the calendar's refetch reads the file's counts. A day the index
//! leaves to a pass gets `journal:externalChange` once that pass writes its row ([`landed`]),
//! and a save whose measure timed out gets the same.
//!
//! The write-back's body write to a day's file (`ChangeSource::App`, and `Sync` when it gave the
//! file a pulled place or frontmatter) sends that `journal:externalChange` once measured
//! ([`wrote`]): the day editor saves through its document, not a command, so without it the
//! calendar keeps the day's old counts. Electron's `writebackJournal` sends nothing for it.

use std::sync::Arc;

use memry_desktop::journal::{self, JournalEntryView};
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::vault::config::settings::vault_settings;
use memry_desktop::vault::consumer::{Applied, ChangeSource};
use tauri::{AppHandle, Manager, Runtime};
use tokio::sync::broadcast::Receiver;
use tokio::sync::broadcast::error::RecvError;

use crate::events::{
    JournalEntryCreatedEvent, JournalEntryDeletedEvent, JournalEntryUpdatedEvent,
    JournalEventsDroppedEvent, JournalExternalChange, JournalExternalChangeEvent, NoteEventSource,
    NoteTagsChangedEvent, VaultConfigChangedEvent, broadcast,
};

const SCOPE: &str = "journal";

/// Generic over the runtime so a test drives it on a mock app.
pub fn forward<R: Runtime>(app: AppHandle<R>, mut facts: Receiver<Applied>) {
    std::thread::spawn(move || {
        loop {
            match facts.blocking_recv() {
                Ok(fact) => emit(&app, fact),
                Err(RecvError::Lagged(missed)) => {
                    tracing::warn!(scope = SCOPE, missed, "journal events were dropped");
                    broadcast(&app, JournalEventsDroppedEvent);
                }
                Err(RecvError::Closed) => return,
            }
        }
    });
}

/// What a watcher fact did to its file.
enum Change {
    Appeared,
    Edited,
    Removed,
}

fn emit<R: Runtime>(app: &AppHandle<R>, fact: Applied) {
    let (note_id, path, change) = match fact {
        // The journal setting followed a journal folder moved outside the app: every window
        // hears the new setting, as for a folder move in the app.
        Applied::JournalFollowed => {
            if let Some(open) = app.state::<Session>().current() {
                let settings = vault_settings(Some(&open.path));
                broadcast(app, VaultConfigChangedEvent(settings));
            }
            return;
        }
        Applied::Added {
            note_id,
            path,
            source: ChangeSource::Watcher | ChangeSource::OtherProcess,
            ..
        } => (note_id, path, Change::Appeared),
        Applied::Changed {
            note_id,
            path,
            source: ChangeSource::Watcher | ChangeSource::LinkRewrite,
            ..
        } => (note_id, path, Change::Edited),
        Applied::Removed {
            note_id,
            path,
            source: ChangeSource::Watcher | ChangeSource::OtherProcess,
        } => (note_id, path, Change::Removed),
        Applied::Changed {
            note_id,
            path,
            source: ChangeSource::App | ChangeSource::Sync,
            ..
        } => return wrote(app, &note_id, &path),
        _ => return,
    };
    let Some(open) = app.state::<Session>().current() else {
        return;
    };
    let Some(date) = journal::day_of_file(&open.path, &path) else {
        return;
    };
    let source = Some(NoteEventSource::External);
    // A path can name a day another note holds (a note moved into the day's path): no event of
    // that day's.
    if matches!(change, Change::Removed) {
        if read(app, &open, &date).is_some_and(|entry| entry.id != note_id) {
            return;
        }
        return broadcast(app, JournalEntryDeletedEvent { date, source });
    }
    measure(app, &note_id, &date);
    let Some(entry) = read(app, &open, &date) else {
        return;
    };
    if entry.id != note_id {
        return;
    }
    match change {
        Change::Appeared => broadcast(
            app,
            JournalEntryCreatedEvent {
                date,
                entry,
                source,
            },
        ),
        Change::Edited | Change::Removed => broadcast(
            app,
            JournalEntryUpdatedEvent {
                date,
                entry,
                source,
            },
        ),
    }
}

/// The app wrote the file: a day's reads are refetched once its counts are measured, now or by
/// the pass [`landed`] tells of. The app's commands send their own events too; a refetch more
/// reads the same rows.
fn wrote<R: Runtime>(app: &AppHandle<R>, note_id: &str, path: &str) {
    let Some(open) = app.state::<Session>().current() else {
        return;
    };
    let Some(date) = journal::day_of_file(&open.path, path) else {
        return;
    };
    if measure(app, note_id, &date) {
        broadcast(
            app,
            JournalExternalChangeEvent {
                date,
                kind: JournalExternalChange::Modified,
            },
        );
    }
}

/// The day's file measured into its index row before its event goes out; `false` when the index
/// left it to a pass, whose row sends [`landed`]'s event later. Shared with the app's saves.
pub fn measure<R: Runtime>(app: &AppHandle<R>, note_id: &str, date: &str) -> bool {
    let Some(index) = app.try_state::<Arc<NoteIndex>>() else {
        tracing::warn!(
            scope = SCOPE,
            date,
            "no note index: the day's counts lag its change"
        );
        return true;
    };
    match index.measure(note_id) {
        Ok(true) => true,
        Ok(false) => {
            tracing::debug!(scope = SCOPE, date, "measured by a later pass");
            false
        }
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                date,
                "the day's counts lag its change: {error}"
            );
            true
        }
    }
}

/// The day's entry as the event carries it; `None`, logged, when it does not read (gone again,
/// or another day holds the path).
fn read<R: Runtime>(app: &AppHandle<R>, open: &OpenVault, date: &str) -> Option<JournalEntryView> {
    let service = app.try_state::<Arc<NotesService>>()?;
    let read = service
        .journal(open)
        .and_then(|day| service.day_entry(open, &day, date));
    match read {
        Ok(entry) => entry,
        Err(error) => {
            tracing::warn!(scope = SCOPE, date, "a changed day was not read: {error}");
            None
        }
    }
}

/// A note [`NoteIndex::measure`] left to a pass has its row now: a day's reads are refetched
/// (`journal:externalChange`), its date the one the index stored with the row. Any other note
/// is one a tag rename wrote (`commands/tags.rs`), whose header the tag list counts now
/// ([`NoteTagsChangedEvent`]).
pub fn landed<R: Runtime>(app: &AppHandle<R>, note_id: &str) {
    let Some(open) = app.state::<Session>().current() else {
        return;
    };
    match open.search.note_stats(note_id) {
        Ok(Some(row)) => match row.date {
            Some(date) => broadcast(
                app,
                JournalExternalChangeEvent {
                    date,
                    kind: JournalExternalChange::Modified,
                },
            ),
            None => broadcast(app, NoteTagsChangedEvent),
        },
        Ok(None) => {}
        Err(error) => tracing::warn!(
            scope = SCOPE,
            note_id,
            "a measured row did not read: {error}"
        ),
    }
}
