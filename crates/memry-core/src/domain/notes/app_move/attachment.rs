use std::path::Path;

use rusqlite::Connection;

use super::{AppMoved, folder_of, live_place};
use crate::api::errors::StorageError;
use crate::domain::note_pulled_marks;
use crate::sync::attachments::records;
use crate::sync::attachments::store::{files, upload_queue};

/// The title and folder must still describe the bytes write-back inspected.
pub fn landed_attachment(
    conn: &Connection,
    note_id: &str,
    path: &str,
    title: &str,
) -> Result<Option<String>, StorageError> {
    let Some(id) = records::own_file(conn, note_id, path)?.and_then(|file| file.named) else {
        return Ok(None);
    };
    if files::recorded_id(conn, note_id, path)?.as_ref() != Some(&id)
        || !live_place(conn, note_id)?.is_some_and(|(current, folder)| {
            current == title && folder.as_deref().unwrap_or("") == folder_of(path)
        })
    {
        return Ok(None);
    }
    Ok(Some(id))
}

/// The expected owner and title travel only with a live pull. A version-one
/// interrupted move records neither, so it must not commit a guessed title.
#[derive(Clone, Copy)]
pub struct Placement<'a> {
    pub moved: AppMoved<'a>,
    pub root: &'a Path,
    pub pulled: Option<PulledFile<'a>>,
}

#[derive(Clone, Copy)]
pub struct PulledFile<'a> {
    pub title: &'a str,
    pub attachment: &'a str,
    pub pulls: i64,
}

impl<'a> AppMoved<'a> {
    pub fn at(self, root: &'a Path) -> Placement<'a> {
        Placement {
            moved: self,
            root,
            pulled: None,
        }
    }
}

pub enum AttachmentMove {
    None,
    Carry,
    Refused(&'static str),
}

impl Placement<'_> {
    /// Check before touching disk and again under the transaction that carries the stamp.
    pub fn attachment(
        &self,
        conn: &Connection,
        note_id: &str,
    ) -> Result<AttachmentMove, StorageError> {
        use AttachmentMove::{Carry, Refused};
        let moved = self.moved;
        let (old, new) = (moved.old_path, moved.new_path);
        if old == new || !moved.keeps_kind {
            return Ok(AttachmentMove::None);
        }
        let Some(own) = records::own_file(conn, note_id, old)? else {
            return Ok(if self.pulled.is_some() {
                Refused("the pulled file no longer belongs to this note")
            } else {
                AttachmentMove::None
            });
        };
        for path in [old, new] {
            if upload_queue::has_pending(conn, note_id, path)?
                || upload_queue::has_pending(
                    conn,
                    note_id,
                    &self.root.join(path).to_string_lossy(),
                )?
            {
                return Ok(Refused("a file note move path has a pending upload"));
            }
        }
        let recorded = files::recorded_id(conn, note_id, old)?;
        if let Some(expected) = self.pulled {
            if note_pulled_marks::pulled_mark(conn, note_id)?.map(|mark| mark.pulls)
                != Some(expected.pulls)
                || recorded.as_deref() != Some(expected.attachment)
                || !live_place(conn, note_id)?.is_some_and(|(title, folder)| {
                    title == expected.title && folder.as_deref().unwrap_or("") == folder_of(new)
                })
            {
                return Ok(Refused("the pulled file changed during its rename"));
            }
        } else if moved.title.is_none() && folder_of(old) == folder_of(new) {
            // A local rename always supplies a title. Replay an interrupted pull
            // from its original name using the surviving mark instead.
            return Ok(Refused(
                "the interrupted rename needs a fresh pull placement",
            ));
        }
        if (recorded.is_some() && own.named != recorded)
            || files::records(conn, note_id)?
                .iter()
                .any(|file| file.path == new)
        {
            return Ok(Refused(
                "attachment records conflict with the file note move",
            ));
        }
        Ok(if recorded.is_some() {
            Carry
        } else {
            AttachmentMove::None
        })
    }
}
