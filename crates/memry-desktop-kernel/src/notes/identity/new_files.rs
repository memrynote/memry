//! The notes identity's answer for many new files at once (#3530 13q-7): the files
//! [`NotesIdentity`]'s `adopt_or_create` would make a new note of without comparing a body go
//! to the core together, with the bodies the consumer authored for them, in one transaction
//! (`memry_core::domain::notes::new_files`). Every other file is answered `false` and asked
//! about alone. Each record is made with its file's dates, property values and aliases in that
//! one write (#3547).

use memry_core::domain::notes::identity::FileNote;
use memry_core::domain::notes::new_files::NewFileNote;
use memry_core::markdown::frontmatter::split_frontmatter_block;

use super::{
    NotesIdentity, aliases, cover, created_ms, electron_db_beside, is_large_file, moving, place,
};
use crate::notes::properties::{definition_types, file_values};
use crate::vault::consumer::identity::{Candidate, IdentityCtx, IdentityError, NewFile};
use crate::vault::file_types::FileType;
use crate::vault::journal_format::JournalDays;
use crate::vault::note_file::NoteFile;
use crate::vault::path_key::folded_key;

/// Whether `adopt_or_create` would name `file` without a body to compare, unless a record
/// matches it: markdown with its text read, not large-file class, not a journal day's path.
fn may_be_a_new_note(journal: &JournalDays, file: &Candidate<'_>) -> bool {
    file.file_type == FileType::Markdown
        && file
            .file
            .is_some_and(|text| !is_large_file(file.size, &text.raw))
        && journal.day_of(file.path).is_none()
}

/// The vault config is read once for all of `files`.
pub(super) fn may_be_new(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    files: &[Candidate<'_>],
) -> Vec<bool> {
    match identity.journal(ctx.root) {
        Some(journal) => files
            .iter()
            .map(|file| may_be_a_new_note(&journal, file))
            .collect(),
        None => vec![false; files.len()],
    }
}

/// The vault config is read once for all of `files`, and Electron's database looked for once.
pub(super) fn adopt(
    identity: &NotesIdentity,
    ctx: &IdentityCtx<'_>,
    files: &[NewFile<'_>],
) -> Result<Vec<bool>, IdentityError> {
    let mut created = vec![false; files.len()];
    let Some(journal) = identity.journal(ctx.root) else {
        return Ok(created);
    };
    let writer = identity.writer(ctx)?;
    identity.settle_owed(ctx.root, &writer, &journal, None);
    // Asked about alone, where it waits (`moving`).
    let moving_to = moving::moving_to(&writer)?;
    let electron_db_beside = electron_db_beside(ctx.root);
    let asked: Vec<(usize, &NoteFile)> = files
        .iter()
        .enumerate()
        .filter_map(|(at, new)| {
            let file = &new.candidate;
            let asks =
                may_be_a_new_note(&journal, file) && !moving_to.contains(&folded_key(file.path));
            Some((at, file.file.filter(|_| asks)?))
        })
        .collect();
    let types = definition_types(ctx.root, ctx.vault, &identity.device);
    let read: Vec<_> = asked
        .iter()
        .map(|(_, text)| (file_values(text, &types), aliases::of_new_file(text)))
        .collect();
    let mut notes = Vec::with_capacity(asked.len());
    for ((at, text), (values, names)) in asked.iter().zip(&read) {
        let new = &files[*at];
        let file = &new.candidate;
        let (folder_path, title) = place(file.path);
        notes.push(NewFileNote {
            file: FileNote {
                path: file.path,
                title,
                folder_path,
                body: split_frontmatter_block(&text.raw).body,
                created_ms: created_ms(&ctx.root.join(file.path)).unwrap_or(file.modified_ms),
                modified_ms: file.modified_ms,
                properties: values.as_ref(),
                aliases: names.as_deref(),
                electron_db_beside,
            },
            id: new.id,
            body: new.body,
        });
    }
    let answers = writer
        .adopt_new_files(&notes)
        .map_err(|error| IdentityError::Other(error.to_string()))?;
    for ((at, text), answer) in asked.into_iter().zip(answers) {
        if answer {
            cover::found(&writer, files[at].id, text);
            identity.named(ctx.root, files[at].candidate.path);
            created[at] = true;
        }
    }
    Ok(created)
}
