//! Canvas hooks registered on [`VaultTier`] from `memry-desktop::canvas`, keeping
//! `memry-desktop-kernel` free of feature-module imports (`kernel_boundary`).

use std::sync::{Arc, Mutex};

use super::{VaultTier, lock};
use crate::session::OpenVault;

/// What the open vault does with a canvas path the watcher saw removed outside the app.
pub type CanvasGone = Arc<dyn Fn(&OpenVault, &str) + Send + Sync>;
/// [`CanvasGone`] bound to one open.
pub(in crate::vault::consumer) type OpenCanvasGone = Arc<dyn Fn(&str) + Send + Sync>;

/// What the open vault does before a note is deleted (in the app, by a folder delete, or
/// removed outside the app): marks the note so a crash before its canvases follow is resumed.
pub type NoteDeleting = Arc<dyn Fn(&OpenVault, &str) + Send + Sync>;
/// [`NoteDeleting`] bound to one open.
pub(in crate::vault::consumer) type OpenNoteDeleting = Arc<dyn Fn(&str) + Send + Sync>;

/// What the open vault does after a note is deleted (in the app, by a folder delete, or
/// removed outside the app): stashes its owned canvases and announces their delete.
pub type NoteDeleted = Arc<dyn Fn(&OpenVault, &str) + Send + Sync>;
/// [`NoteDeleted`] bound to one open.
pub(in crate::vault::consumer) type OpenNoteDeleted = Arc<dyn Fn(&str) + Send + Sync>;

/// Brings back stashed whiteboards referenced by a newly-adopted note (put back from the Trash)
/// by rewriting the note file through `write`, returning the rewritten markdown if any changed.
pub type NotePutBack = Arc<
    dyn Fn(&OpenVault, &str, &str, &mut dyn FnMut(&str) -> Result<(), String>) -> Option<String>
        + Send
        + Sync,
>;
/// [`NotePutBack`] bound to one open.
pub(in crate::vault::consumer) type OpenNotePutBack = Arc<
    dyn Fn(&str, &str, &mut dyn FnMut(&str) -> Result<(), String>) -> Option<String> + Send + Sync,
>;

#[derive(Default)]
pub(super) struct CanvasHooks {
    gone: Mutex<Option<CanvasGone>>,
    note_deleting: Mutex<Option<NoteDeleting>>,
    note_deleted: Mutex<Option<NoteDeleted>>,
    note_put_back: Mutex<Option<NotePutBack>>,
}

#[derive(Default)]
pub(in crate::vault::consumer) struct OpenCanvasHooks {
    pub gone: Option<OpenCanvasGone>,
    pub note_deleting: Option<OpenNoteDeleting>,
    pub note_deleted: Option<OpenNoteDeleted>,
    pub note_put_back: Option<OpenNotePutBack>,
}

impl CanvasHooks {
    pub(super) fn bind(&self, vault: &OpenVault) -> OpenCanvasHooks {
        let gone = lock(&self.gone).clone().map(|hook| {
            let view = vault.clone();
            Arc::new(move |path: &str| hook(&view, path)) as OpenCanvasGone
        });
        let note_deleting = lock(&self.note_deleting).clone().map(|hook| {
            let view = vault.clone();
            Arc::new(move |note_id: &str| hook(&view, note_id)) as OpenNoteDeleting
        });
        let note_deleted = lock(&self.note_deleted).clone().map(|hook| {
            let view = vault.clone();
            Arc::new(move |note_id: &str| hook(&view, note_id)) as OpenNoteDeleted
        });
        let note_put_back = lock(&self.note_put_back).clone().map(|hook| {
            let view = vault.clone();
            Arc::new(
                move |note_id: &str,
                      raw: &str,
                      write: &mut dyn FnMut(&str) -> Result<(), String>| {
                    hook(&view, note_id, raw, write)
                },
            ) as OpenNotePutBack
        });
        OpenCanvasHooks {
            gone,
            note_deleting,
            note_deleted,
            note_put_back,
        }
    }
}

impl VaultTier {
    /// The canvas side of a removal outside the app (`crate::canvas::watch::gone_hook`), from
    /// the next open on. Without it a removed canvas document deletes nothing.
    pub fn set_canvas_gone(&self, hook: CanvasGone) {
        *lock(&self.canvas_hooks.gone) = Some(hook);
    }

    /// The pre-delete canvas hook (`crate::canvas::note_owned::deleting_hook`): records a pending
    /// note removal before the note goes, so vault open resumes a cascade cut short by a crash.
    pub fn set_note_deleting(&self, hook: NoteDeleting) {
        *lock(&self.canvas_hooks.note_deleting) = Some(hook);
    }

    /// The canvas side of a note delete (`crate::canvas::note_owned::deleted_hook`): stashes the
    /// note's owned canvases and announces their delete.
    pub fn set_note_deleted(&self, hook: NoteDeleted) {
        *lock(&self.canvas_hooks.note_deleted) = Some(hook);
    }

    /// The canvas side of a note put back from the Trash (`crate::canvas::note_owned::put_back_hook`):
    /// restores any stashed whiteboards it embeds and rewrites the file before seeding its body.
    pub fn set_note_put_back(&self, hook: NotePutBack) {
        *lock(&self.canvas_hooks.note_put_back) = Some(hook);
    }

    /// Runs the pre-delete canvas hook synchronously before a note delete starts.
    pub(crate) fn on_note_deleting(&self, open: &OpenVault, note_id: &str) {
        let hook = lock(&self.canvas_hooks.note_deleting).clone();
        if let Some(hook) = hook {
            hook(open, note_id);
        }
    }

    /// Runs the note-deleted canvas hook synchronously after a note delete commits.
    pub(crate) fn on_note_deleted(&self, open: &OpenVault, note_id: &str) {
        let hook = lock(&self.canvas_hooks.note_deleted).clone();
        if let Some(hook) = hook {
            hook(open, note_id);
        }
    }
}
