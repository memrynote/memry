//! The moves a note's or journal day's record is owed (Step 13m-6, #3530): a move that changes
//! what the file is ([`keeps_kind`]) is made at the next open's walk ([`crossings`]), the
//! record deleted for the consumer to make the file anew, as Electron does
//! (`renameKeepsJournalDate`, `vault/watcher.ts`). A day the whole journal folder carried is
//! held, never crossed, and stays held whatever is on disk later ([`held`]). A held day renamed
//! outside to a name that no longer names its day is listed on the vault's notices
//! ([`renamed_away`]) for the user to turn into a note ([`cross_renamed`]), as Electron crosses
//! it at the rename.

use std::collections::BTreeSet;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use memry_core::api::notes_write::NotesWriter;
use memry_core::domain::notes::identity::{Crossing, Moved, OwedPlace, Removed};
use memry_core::markdown::frontmatter::split_frontmatter_block;
use memry_core::markdown::shared::markdown_class::NOTE_MAX_BYTES;

use super::identity::{NotesIdentity, electron_db_beside, is_large_file, place};
use crate::journal::folder_follow::{
    Follow, batch_held, follow_after_batch, journal_folder_moved, mark_batch,
};
use crate::vault::app_move::on_disk;
use crate::vault::consumer::identity::{
    Crossed, IdentityCtx, IdentityError, NoteIdentity, Settled,
};
use crate::vault::journal_format::JournalDays;
use crate::vault::note_file::large_by_size;
use crate::vault::notices::{LISTED, Listed, RenamedDay, VaultNotice, VaultNotices};

const SCOPE: &str = "note_identity";

/// Whether the record `id` at `path` is what it was: its day (none for a note) is the day
/// `path` names.
pub(super) fn keeps_kind(
    journal: &JournalDays,
    writer: &NotesWriter,
    id: &str,
    path: &str,
) -> Result<bool, IdentityError> {
    Ok(writer.journal_date(id)? == journal.day_of(path))
}

/// Whether the record `id` moved from `old` to `new` with the journal folder, the setting
/// following it from `days.0` to `days.1`, is what it was: [`keeps_kind`] under the new
/// setting, or its path a day of the same date (or of none) under each setting. A note a date
/// names in the journal folder stays the note it was, as Electron's `renameKeepsJournalDate`
/// keeps it; crossed, the note would be deleted and the delete synced.
pub(crate) fn keeps_kind_followed(
    days: &(JournalDays, JournalDays),
    writer: &NotesWriter,
    id: &str,
    (old, new): (&str, &str),
) -> Result<bool, IdentityError> {
    let date = writer.journal_date(id)?;
    Ok(keeps_kind_followed_for(days, date.as_deref(), (old, new)))
}

/// [`keeps_kind_followed`] with a pre-fetched `journal_date` (`journal_entries.date`), avoiding a
/// per-note SQLite lookup when moving a folder carrying many notes.
pub(crate) fn keeps_kind_followed_for(
    days: &(JournalDays, JournalDays),
    journal_date: Option<&str>,
    (old, new): (&str, &str),
) -> bool {
    let new_day = days.1.day_of(new);
    new_day.as_deref() == journal_date || days.0.day_of(old) == new_day
}

/// The owed moves of the files a move of the journal folder carried (`(id, old, new)`), settled
/// by [`keeps_kind_followed`] once the setting followed: an open that could not read the
/// settings paired the moved files as moves owed while the days were unknown (`on_renamed`).
/// Crossed under the followed setting alone, a note a date names would be deleted.
pub(crate) fn settle_followed(
    days: &(JournalDays, JournalDays),
    writer: &NotesWriter,
    carried: &[(&str, &str, &str)],
) -> Result<(), IdentityError> {
    for owed in writer.owed_places()? {
        let Some(&(id, old, new)) = carried.iter().find(|(id, old, new)| {
            *id == owed.note_id && *old == owed.from_path && *new == owed.path
        }) else {
            continue;
        };
        if keeps_kind_followed(days, writer, id, (old, new))? {
            let (folder_path, title) = place(new);
            let moved = Moved {
                old_path: new,
                new_path: new,
                title,
                folder_path,
            };
            writer.file_moved(id, moved)?;
        }
    }
    Ok(())
}

/// Whether the day `id`, moved from `from` to `to` by the watcher's move, is held: owed its
/// move until the journal setting follows the folder ([`crate::journal::folder_follow`]), never
/// crossed. Crossed, a folder renamed in Finder would delete every day and sync the delete. A day
/// held already stays held whatever is on disk now ([`NotesWriter::owed_place`]); otherwise it is
/// held when the move is the journal folder moving whole ([`journal_folder_moved`]), read from
/// where the day was before its first owed move, so the held folder renamed again before the
/// setting followed is the journal moving on. The disk decides only here, once, and the hold is
/// kept ([`NotesWriter::hold_place`]): the old folder made again later (a folder or note create,
/// or by hand) never turns a held day into a crossing. A day at a path the setting reads as a day
/// is not held. The consumer's batch is marked before the hold is kept, so a command that sees
/// the hold waits for the batch's follow ([`mark_batch`]). `notices` lists the day while it is
/// held and [`renamed_away`], and takes it off otherwise.
pub(crate) fn held(
    root: &Path,
    journal: &JournalDays,
    writer: &NotesWriter,
    notices: Option<&VaultNotices>,
    (id, from, to): (&str, &str, &str),
) -> Result<bool, IdentityError> {
    let (from, already) = match writer.owed_place(id)? {
        Some((first, already)) => (first, already),
        None => (from.to_owned(), false),
    };
    let held = decide(root, journal, writer, id, (&from, to), already, true)?;
    if let Some(notices) = notices {
        let path = on_disk(root, to).to_string_lossy().into_owned();
        let item = Listed::Renamed {
            note_id: id,
            path: &path,
        };
        if held && renamed_away(journal, writer, id, to)? {
            notices.add(root, item);
        } else {
            notices.remove(root, item);
        }
    }
    Ok(held)
}

/// Whether the held day `id` at `path` was renamed away from its day: no follow of the journal
/// folder reads `path` as that day ([`JournalDays::names_day_anywhere`]), so it waits for good
/// unless renamed back. Electron crosses such a file into a note at the rename
/// (`renameKeepsJournalDate`); here the user decides ([`cross_renamed`]).
fn renamed_away(
    journal: &JournalDays,
    writer: &NotesWriter,
    id: &str,
    path: &str,
) -> Result<bool, IdentityError> {
    Ok(writer
        .journal_date(id)?
        .is_some_and(|date| !journal.names_day_anywhere(path, &date)))
}

/// Lists every held day [`renamed_away`] on `notices`, in place of what it listed, or takes the
/// notice down when there is none: at the open, and after the user turned some into notes.
pub(crate) fn list_renamed(
    notices: &VaultNotices,
    root: &Path,
    journal: &JournalDays,
    writer: &NotesWriter,
) -> Result<(), IdentityError> {
    let mut days = Vec::new();
    for held in writer.held_places()? {
        if renamed_away(journal, writer, &held.note_id, &held.path)? {
            days.push(RenamedDay {
                path: on_disk(root, &held.path).to_string_lossy().into_owned(),
                note_id: held.note_id,
            });
        }
    }
    if days.is_empty() {
        let more = false;
        notices.clear(root, &VaultNotice::JournalDaysRenamed { days, more });
        return Ok(());
    }
    let more = days.len() > LISTED;
    days.truncate(LISTED);
    notices.raise(root, VaultNotice::JournalDaysRenamed { days, more });
    Ok(())
}

/// The user turns the held day `id`, its row at `path` and [`renamed_away`], into a note, as
/// Electron's watcher crosses it at the rename: its record is deleted and the delete synced
/// ([`cross`]), for the caller to drop its row and have the file made anew. `false`, nothing
/// changed, for a day not held or not renamed away (renamed back, moved, settled meanwhile),
/// and for one the core keeps (`Removed::Undecided`: the day has text its file does not, or a
/// note claims the path). A crossed day leaves the notice; otherwise the notice is listed anew.
/// The held place of a crossed day goes only with its row, so listing anew would keep it.
pub(crate) fn cross_renamed(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    journal: &JournalDays,
    writer: &NotesWriter,
    (id, path): (&str, &str),
) -> Result<bool, IdentityError> {
    let crossed = cross_if_renamed(identity, ctx, journal, writer, (id, path))?;
    if let Some(notices) = identity.notices() {
        if crossed {
            notices.remove(ctx.root, Listed::Renamed { note_id: id, path });
        } else {
            list_renamed(&notices, ctx.root, journal, writer)?;
        }
    }
    Ok(crossed)
}

fn cross_if_renamed(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    journal: &JournalDays,
    writer: &NotesWriter,
    (id, path): (&str, &str),
) -> Result<bool, IdentityError> {
    let Some((from, true)) = writer.owed_place(id)? else {
        return Ok(false);
    };
    if !renamed_away(journal, writer, id, path)? {
        return Ok(false);
    }
    let removed = cross(identity, ctx, writer, journal, id, &from, path)?;
    Ok(removed == Some(Removed::Deleted))
}

/// The days held already, read once for a pass over every owed move ([`held_owed`]).
pub(crate) fn holds(writer: &NotesWriter) -> Result<BTreeSet<String>, IdentityError> {
    Ok(writer
        .held_places()?
        .into_iter()
        .map(|held| held.note_id)
        .collect())
}

/// [`held`] for the owed move `owed` in a pass over every owed move, `holds` read before the
/// pass. Marks no batch: the pass runs at the open or in a command, not in the consumer's batch.
pub(crate) fn held_owed(
    root: &Path,
    journal: &JournalDays,
    writer: &NotesWriter,
    holds: &BTreeSet<String>,
    owed: &OwedPlace,
) -> Result<bool, IdentityError> {
    let (id, from, to) = (&owed.note_id, &owed.from_path, &owed.path);
    decide(
        root,
        journal,
        writer,
        id,
        (from, to),
        holds.contains(id),
        false,
    )
}

fn decide(
    root: &Path,
    journal: &JournalDays,
    writer: &NotesWriter,
    id: &str,
    (from, to): (&str, &str),
    already: bool,
    batch: bool,
) -> Result<bool, IdentityError> {
    if writer.journal_date(id)?.is_none() {
        return Ok(false);
    }
    if journal.day_of(to).is_some() {
        // A held day back where the setting reads it: the batch's follow takes the hold's
        // notice down.
        if already && batch {
            mark_batch(root);
        }
        return Ok(false);
    }
    if !already && journal_folder_moved(root, journal.folder(), from, to).is_none() {
        return Ok(false);
    }
    if batch {
        mark_batch(root);
    }
    if !already {
        writer.hold_place(id, from)?;
    }
    Ok(true)
}

/// Once the consumer's queue went quiet after a batch, with the rows' lane released: the journal
/// setting follows the folder the batch held days in (`journal::folder_follow`), as Electron's
/// watcher follows at the move's first event. `true` when it followed. A quiet queue after a
/// batch that held nothing asks nothing of the database.
pub(super) fn follow_held(identity: &NotesIdentity, ctx: &IdentityCtx<'_>) -> bool {
    batch_held(ctx.root)
        && identity.writer(ctx).is_ok_and(|writer| {
            follow_after_batch(ctx.root, &writer, identity.notices().as_deref()) == Follow::Followed
        })
}

/// Each owed move that changes what its file is, with its record deleted as the watcher's move
/// deletes it ([`NotesWriter::file_crossed`]); one whose record the core keeps is left owed,
/// its file listed as undecided, and a held day is never crossed ([`held`]). A move that keeps
/// what the file is, or of a held day, leaves the file the record's ([`Settled::theirs`]). The
/// held days renamed away are listed ([`list_renamed`]).
pub(super) fn crossings(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    journal: &JournalDays,
    writer: &NotesWriter,
) -> Settled {
    let root = ctx.root;
    let mut settled = Settled::default();
    let owed = match writer.owed_places() {
        Ok(owed) => owed,
        Err(error) => {
            tracing::error!(scope = SCOPE, "the owed moves could not be read: {error}");
            return settled;
        }
    };
    let holds = match holds(writer) {
        Ok(holds) => holds,
        Err(error) => {
            tracing::error!(scope = SCOPE, "the held days could not be read: {error}");
            return settled;
        }
    };
    for owed in owed {
        let made = keeps_kind(journal, writer, &owed.note_id, &owed.path).and_then(|keeps| {
            if keeps || held_owed(root, journal, writer, &holds, &owed)? {
                return Ok(None);
            }
            let (id, from) = (&owed.note_id, &owed.from_path);
            cross(identity, ctx, writer, journal, id, from, &owed.path).map(Some)
        });
        match made {
            Ok(None) => {
                settled.theirs.insert(owed.note_id);
            }
            Ok(Some(Some(Removed::Deleted))) => settled.crossed.push(Crossed {
                note_id: owed.note_id,
                path: owed.path,
            }),
            // Read, and kept by the core (its record has text the file lacks: a day a pulled
            // edit revived after a crossing a crash cut short, #4258): the file is not the
            // item it names, listed as a file put off is, until a crossing makes it.
            Ok(Some(Some(Removed::Undecided))) => identity.undecided(root, &owed.path),
            // Not read, or of the large-file class: only owed.
            Ok(Some(None)) => tracing::info!(
                scope = SCOPE,
                note_id = owed.note_id,
                "an owed move between note and journal day stays owed: its file was not read, or is large"
            ),
            Err(error) => tracing::error!(
                scope = SCOPE,
                note_id = owed.note_id,
                "an owed move between note and journal day was not made: {error}"
            ),
        }
    }
    if let Some(notices) = identity.notices()
        && let Err(error) = list_renamed(&notices, root, journal, writer)
    {
        tracing::error!(
            scope = SCOPE,
            "the renamed held days could not be listed: {error}"
        );
    }
    settled
}

/// Makes the crossing of the record `id`'s file from `from` to `to` as the core decides
/// ([`NotesWriter::file_crossed`]), with what the file says there. A file not read, or of the
/// large-file class, which the tier would not make a note or a day, is only owed the move:
/// `None`.
pub(super) fn cross(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    writer: &NotesWriter,
    journal: &JournalDays,
    id: &str,
    from: &str,
    to: &str,
) -> Result<Option<Removed>, IdentityError> {
    let raw = match read_unless_large(&ctx.root.join(to)) {
        Ok(Some(raw)) if !is_large_file(u64::try_from(raw.len()).unwrap_or(u64::MAX), &raw) => raw,
        Ok(_) => {
            writer.owe_place(id, from)?;
            return Ok(None);
        }
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = id,
                from,
                to,
                "a crossed file was not read; its record is owed the move: {error}"
            );
            writer.owe_place(id, from)?;
            return Ok(None);
        }
    };
    let body = split_frontmatter_block(&raw).body;
    let (folder_path, title) = place(to);
    let day = journal.day_of(to);
    let crossing = Crossing {
        from_path: from,
        path: to,
        title,
        folder_path,
        day: day.as_deref(),
        body,
        electron_db_beside: electron_db_beside(ctx.root),
    };
    let (converter, embeds) = identity.reader(ctx, to, body)?;
    writer
        .file_crossed(id, crossing, Some(&converter), Some(&embeds))
        .map(Some)
        .map_err(|error| IdentityError::Other(error.to_string()))
}

/// The text of the file at `path`, or `None` when it is of the large-file class by its size:
/// a file past the class ceiling is never read, and one that grew since its size was read is
/// cut one byte past the ceiling, which makes it large too. Text that is not UTF-8 is an
/// `InvalidData` error, as `read_to_string` returns it.
fn read_unless_large(path: &Path) -> io::Result<Option<String>> {
    let file = File::open(path)?;
    if large_by_size(file.metadata()?.len()).is_some() {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.take(NOTE_MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > NOTE_MAX_BYTES {
        return Ok(None);
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Unix only: NTFS allocates the clusters of a file `set_len` extends, 64 GiB of the runner's
    // disk; ext4 and APFS leave it sparse.
    #[cfg(unix)]
    #[test]
    fn a_file_past_the_ceiling_by_its_size_is_large_unread() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("huge.md");
        // 64 GiB on paper, no blocks on disk. Read whole, it would exhaust memory.
        File::create(&path).unwrap().set_len(64 << 30).unwrap();
        assert_eq!(read_unless_large(&path).unwrap(), None);
    }

    #[test]
    fn a_file_one_byte_past_the_ceiling_is_large() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.md");
        std::fs::write(&path, "a".repeat(NOTE_MAX_BYTES + 1)).unwrap();
        assert_eq!(read_unless_large(&path).unwrap(), None);
    }

    #[test]
    fn a_small_file_reads_whole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        let text = "---\ntitle: Ünïcode\n---\nbody\n";
        std::fs::write(&path, text).unwrap();
        assert_eq!(read_unless_large(&path).unwrap().as_deref(), Some(text));
    }

    #[test]
    fn text_that_is_not_utf8_is_invalid_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.md");
        std::fs::write(&path, [b'a', 0xff, 0xfe]).unwrap();
        let error = read_unless_large(&path).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }
}
