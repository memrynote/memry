//! What the desktop write-back (Step 12e-3) may put in a note's vault file: the body as the
//! note's document holds it, or why the file must be kept.
//!
//! The file is the user's data, and a write is permanent: the next outside read takes what
//! was written for the note. So every answer but [`BodyRead::Body`] keeps the file:
//! - the file holds an edit the document did not take (the owed-file-body marker, recorded
//!   for an owed and for a refused feed alike, [`super::owed_file_body`]);
//! - the note's server body has not been pulled ([`crate::sync::body_debt`]), so the
//!   document is not the note's body yet and could be empty;
//! - a write would lose content: the read does not keep every element, text run, mark and
//!   attribute ([`Converter::reads_losslessly`]): a node the schema cannot build, an element
//!   the read drops, a mark or attribute a newer build wrote;
//! - the body forked ([`Fork`]): it holds two roots, or another root replaced the one the file
//!   was written from and left no text, so the write would wipe the file. A note's first file,
//!   where no bytes stand yet, has nothing to wipe: it gets the first root's body, the one the
//!   reader and the editor show ([`body_for_first_file`]), and the document keeps every root;
//! - the serializer gave nothing, which includes an author's spelling it could not restore.
//!
//! The file-side rules (the row's hash, the bytes on disk) are the shell's. A journal day's
//! body is read as a note's is (Step 13m); the shell writes its frontmatter by the day's rule,
//! with the day's date ([`crate::domain::notes::journal_day::file_date`]).

use std::sync::Arc;

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::crdt::BODY_FRAGMENT;
use crate::crdt::errors::CrdtError;
use crate::crdt::registry::Document;
use crate::crdt::update_log::{Namespace, next_local_seq};
use crate::domain::note_files::LogMark;
use crate::domain::note_snapshots::Reason;
use crate::domain::notes::journal_day::body_owner;
use crate::domain::{note_snapshots, owed_file_body, reads};
use crate::markdown::convert::EmbedResolver;
use crate::markdown::convert::api::Converter;
use crate::markdown::convert::note_body::NoteBody;
use crate::markdown::convert::restore::SerializeOptions;
use crate::sync::body_debt;

mod stamp;

pub use stamp::text_moved_since_stamp;

/// How a body forked: a body seeded from the file beside the server body it was owed, merged
/// into one document. The editor shows one root and deletes the other, and that delete syncs,
/// so a write of what is left would empty the file or keep part of it. The file is kept, and
/// nothing heals the body on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fork {
    /// The body holds more than one live root.
    Roots,
    /// The body has no text, its file has, and its live root is not the one it held when the
    /// note's row was last stamped (the file written or read), or the log cannot say which that
    /// was. A user who clears a note keeps its root, so that write still happens.
    RootReplaced,
}

#[derive(Debug, Clone, PartialEq)]
pub enum BodyRead {
    /// What the file gets: the body and its `writing` frontmatter.
    Body(NoteBody),
    /// No live note or journal day by that id.
    NoNote,
    /// The file holds an edit the document did not take.
    FileAhead,
    /// The server body has not been pulled.
    BodyNotPulled,
    /// Writing the body would lose content; the names of the nodes the schema cannot build,
    /// when that is what would go.
    NotRepresentable(Vec<String>),
    /// The body forked; writing it would wipe or cut the file.
    Forked(Fork),
    /// The serializer gave nothing.
    Failed(&'static str),
}

/// What a note's first file gets ([`body_for_first_file`]).
#[derive(Debug, Clone, PartialEq)]
pub struct FirstFileBody {
    pub read: BodyRead,
    /// The body holds more than one live root, and [`BodyRead::Body`] is the first one's.
    pub forked: bool,
}

/// The body for the file at `note_path`, whose body is `file_body` (read with the bytes the
/// caller compared): the serializer restores the author's spelling from it. `None` is a write
/// with no file there (a kept note's restore and trash copy, a held day's first file): no
/// spelling is restored and no mark is mapped against a file. `embeds` is the
/// vault's image embed lookup for the proof parse, the one the body was seeded with. It runs
/// while this database's writer is held, so it must not read this database.
pub fn body_for_file(
    conn: &Connection,
    converter: &Converter,
    note_id: &str,
    note_path: &str,
    file_body: Option<&str>,
    embeds: &dyn EmbedResolver,
) -> Result<BodyRead, CrdtError> {
    let document = match readable_document(conn, note_id)? {
        Ok(document) => document,
        Err(read) => return Ok(read),
    };
    let roots = stamp::live_roots(&document)?;
    if roots.len() > 1 {
        return Ok(BodyRead::Forked(Fork::Roots));
    }
    let body = match serialized(
        converter,
        &document,
        note_path,
        file_body,
        embeds,
        Converter::reads_losslessly,
    ) {
        BodyRead::Body(body) => body,
        refused => return Ok(refused),
    };
    if !has_text(&body.markdown)
        && file_body.is_some_and(has_text)
        && stamp::roots_moved_since_stamp(conn, note_id, &roots)?
    {
        return Ok(BodyRead::Forked(Fork::RootReplaced));
    }
    Ok(BodyRead::Body(body))
}

/// The body for the first file of a note no file stands for yet, at `note_path`: no bytes exist
/// to restore the author's spelling from or to wipe. A body that holds more than one root (two
/// writers each made the first content of an empty body, merged) gets the first root's, as the
/// core reader and the editor show it; [`Fork::Roots`] keeps the file of every later write.
/// Every other refusal is [`body_for_file`]'s.
pub fn body_for_first_file(
    conn: &Connection,
    converter: &Converter,
    note_id: &str,
    note_path: &str,
    embeds: &dyn EmbedResolver,
) -> Result<FirstFileBody, CrdtError> {
    let document = match readable_document(conn, note_id)? {
        Ok(document) => document,
        Err(read) => {
            return Ok(FirstFileBody {
                read,
                forked: false,
            });
        }
    };
    let forked = stamp::live_roots(&document)?.len() > 1;
    let read = serialized(
        converter,
        &document,
        note_path,
        None,
        embeds,
        Converter::reads_losslessly_in_roots,
    );
    Ok(FirstFileBody { read, forked })
}

/// The note's document, or why no file gets its body: no note, a file edit it owes, or a
/// server body not pulled.
fn readable_document(
    conn: &Connection,
    note_id: &str,
) -> Result<Result<Arc<Document>, BodyRead>, CrdtError> {
    if body_owner(conn, note_id)?.is_none() {
        return Ok(Err(BodyRead::NoNote));
    }
    if owed_file_body::owes(conn, note_id)? {
        return Ok(Err(BodyRead::FileAhead));
    }
    if body_debt::is_owed(conn, note_id)? {
        return Ok(Err(BodyRead::BodyNotPulled));
    }
    Ok(Ok(reads::document_of(conn, note_id)?))
}

/// The body serialized for the file, or why it is not written: it did not serialize, or
/// `lossless` says the read loses content.
fn serialized(
    converter: &Converter,
    document: &Document,
    note_path: &str,
    file_body: Option<&str>,
    embeds: &dyn EmbedResolver,
    lossless: fn(&Converter, &Document, &str) -> bool,
) -> BodyRead {
    let read_file_body = || Ok(file_body.map(str::to_owned));
    let options = SerializeOptions {
        note_path: Some(note_path),
        read_file_body: Some(&read_file_body),
        embeds: Some(embeds),
        ..SerializeOptions::default()
    };
    // `None` too when the author's spelling could not be restored from the file
    // (`SourceRestoreOutcome::FileUnreadable`, `RestoreThrew`), or when a suggestion has no
    // place in the body: writing it would drop the suggestion and the text it replaced.
    let Some(body) = converter.serialize_note_body(document, BODY_FRAGMENT, &options) else {
        return BodyRead::Failed(
            "the body did not serialize, or a suggestion it holds has no place in it",
        );
    };
    // One structural check: the read keeps every element, text run, mark and attribute. A
    // node the schema cannot build and an element the read drops both fail it.
    if !lossless(converter, document, BODY_FRAGMENT) {
        return BodyRead::NotRepresentable(body.unrepresentable);
    }
    BodyRead::Body(body)
}

fn has_text(markdown: &str) -> bool {
    !markdown.trim().is_empty()
}

/// The note's [`LogMark`] now: taken before its body is compared, it makes a feed that finds
/// the document moved since refuse ([`super::external_feed::AppRead`]).
pub fn body_mark(conn: &Connection, note_id: &str) -> Result<LogMark, CrdtError> {
    Ok(LogMark {
        server: next_local_seq(conn, &Namespace::Server.row_id(note_id))?,
        local: next_local_seq(conn, &Namespace::Local.row_id(note_id))?,
    })
}

/// Keeps `content`, the whole file a write is about to replace, as a version of the note.
/// True when a row was written; a version with that content is not kept twice.
pub fn keep_replaced(
    conn: &Connection,
    note_id: &str,
    content: &str,
    body: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let title = live_title(conn, note_id)?;
    let version = version(note_id, content, body, &title, Reason::Significant);
    note_snapshots::keep(conn, version, now_ms)
}

/// [`keep_replaced`] for bytes the app did not write and is about to write over (a locked
/// note's revert, an outside edit under a document ahead of it, a file the write-back did not
/// write this run): an
/// [`Reason::OutsideWrite`] version, which prunes only significant ones.
pub fn keep_outside_write(
    conn: &Connection,
    note_id: &str,
    content: &str,
    body: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let title = live_title(conn, note_id)?;
    let version = version(note_id, content, body, &title, Reason::OutsideWrite);
    note_snapshots::keep(conn, version, now_ms)
}

/// Keeps `content`, the whole file a restore is about to replace, as the note's newest
/// version, even when the note holds one with that content ([`note_snapshots::keep_always`]).
pub fn keep_restore_point(
    conn: &Connection,
    note_id: &str,
    content: &str,
    body: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let title = live_title(conn, note_id)?;
    let version = version(note_id, content, body, &title, Reason::Significant);
    note_snapshots::keep_always(conn, version, now_ms)
}

fn version<'a>(
    note_id: &'a str,
    content: &'a str,
    body: &'a str,
    title: &'a str,
    reason: Reason,
) -> note_snapshots::Version<'a> {
    note_snapshots::Version {
        note_id,
        content,
        body,
        title,
        reason,
    }
}

fn live_title(conn: &Connection, note_id: &str) -> Result<String, StorageError> {
    title(conn, note_id)?.ok_or_else(|| StorageError::Failed {
        what: format!("no note {note_id}"),
    })
}

/// The live note's title, or the live day's date: the title its versions carry. `None` for
/// neither.
pub fn title(conn: &Connection, note_id: &str) -> Result<Option<String>, StorageError> {
    Ok(body_owner(conn, note_id)?.map(|owner| owner.title))
}
