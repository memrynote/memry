//! The notes of a renamed option follow it (`memry_desktop::notes::option_rename`, #3517): the
//! queue resumes at every open, and a rename cleared with notes still holding the old option
//! reaches the windows as [`PropertyOptionRenameUnfinishedEvent`], so the user is told, not
//! only the log.

use std::sync::Arc;

use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::option_rename::{self, Unfinished};
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::Session;
use tauri::{AppHandle, Runtime};

use crate::events::{PropertyOptionRenameUnfinishedEvent, broadcast};

/// Generic over the runtime so a test drives it on a mock app.
pub fn register<R: Runtime>(
    app: &AppHandle<R>,
    notes: &Arc<NotesService>,
    index: &Arc<NoteIndex>,
    session: &Session,
) {
    let app = app.clone();
    notes.on_option_rename_unfinished(Arc::new(move |unfinished: Unfinished| {
        broadcast(
            &app,
            PropertyOptionRenameUnfinishedEvent {
                property: unfinished.job.property,
                from: unfinished.job.from,
                to: unfinished.job.to,
                notes: unfinished.notes,
            },
        );
    }));
    option_rename::register_resume(notes, index, session);
}
