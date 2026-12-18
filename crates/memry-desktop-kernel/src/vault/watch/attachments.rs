//! Files in a note's attachments folder (`attachments/<noteId>/<file>`), which the index never
//! takes, reported so the lock owner can protect a locked note's files (Electron
//! `vault-locks/attachment-watch.ts`, #2815). A folder that appears is read for its files: one
//! moved in whole, or made before the OS watch reached it, reports only itself (#5910).

use std::fs;

use super::event::VaultEvent;
use super::reconcile::{Probe, Reconciler, probe};

impl Reconciler {
    /// Reports the file at `rel`, or each file of the folder at `rel` down to a note's folder.
    pub(super) fn attachments_touched(&self, rel: &str) {
        let depth = rel.split('/').count();
        match probe(&self.root.join(rel)) {
            Probe::File(_) if depth == 3 => self.emit(VaultEvent::AttachmentFound {
                path: rel.to_owned(),
            }),
            Probe::Dir if depth < 3 => {
                let Ok(entries) = fs::read_dir(self.root.join(rel)) else {
                    return;
                };
                for entry in entries.flatten() {
                    if let Some(name) = entry.file_name().to_str()
                        && !name.starts_with('.')
                    {
                        self.attachments_touched(&format!("{rel}/{name}"));
                    }
                }
            }
            _ => {}
        }
    }
}
