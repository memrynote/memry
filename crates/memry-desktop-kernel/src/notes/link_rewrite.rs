//! The links to a note follow its rename or move in the app (Step 13g-2, #3530; Electron
//! `rewriteInboundWikiLinks`, `vault/rename-link-rewrite.ts:89`): every `[[Old]]`,
//! `[[Old#Heading|alias]]` and `[[Folder/Old]]` in another note's file names the note by its new
//! title or path, or the next click on it makes a second note (#1711).
//!
//! - **Which files**: the notes and days whose indexed links resolved to the note, or name its
//!   old title or path unresolved, the note's own file included (`getInboundLinkSourceIds`,
//!   [`memry_core::domain::link_reads::rewrite_sources`]).
//! - **Which links**: the core decides, as for iOS's documents
//!   ([`memry_core::domain::notes::link_rewrite::rewrite_file`]), over the whole file,
//!   frontmatter included, as Electron rewrites it; a frontmatter value is written as YAML
//!   writes it where Electron's raw rewrite would break the block. A link the new name would
//!   turn into another link (a `|`, `]` or `#` in it) is left, and the log says so.
//! - **How**: through [`AppEdit`] with [`Precondition::HeldOver`] the move, in each source's own
//!   write turn:
//!   its document, then its file, then its row, then a note event the renderer takes as an
//!   outside edit (`ChangeSource::LinkRewrite`), so an open editor shows the new link. A link in a
//!   frontmatter value is a property value: the record takes it once the file holds it, in the
//!   same turn, and the file's baseline moves with it (`NotesWriter::file_properties`), as for
//!   every app edit of a file's properties. The file's row and the record are two writes, as a
//!   template apply's are: a crash between them leaves the record and the baseline on the old
//!   link, which no replay mends (the file holds the new one), until an edit of the file
//!   outside the app takes the value from the file over a pulled one.
//!
//! **A source whose document is ahead of its file** (an open editor's typing the write-back has
//! not written, [`Kept::BodyAhead`]) cannot take the file's rewrite without losing that typing.
//! Its document takes the rewrite instead, as iOS's do
//! ([`memry_core::domain::notes::link_rewrite::rewrite_in_document`]): only each link's target
//! changes, in a chip or in text, so the typing stays, an editor holding the note keeps its blocks and shows the new
//! link, and the write-back, scheduled here, writes the document to the file. Electron feeds the
//! file's rewritten text into the document over the typing (`landSourceRewrite`). A link in
//! such a source's frontmatter stays as it was: the document does not hold it.
//!
//! The rename already happened, so nothing here fails it: a source that cannot be read, or
//! holds an outside edit not fed yet, keeps its links, and the log says why. So does a source
//! the large-file class keeps out of its document (the index holds no links of it) or whose
//! server body is not pulled. Repairing nine links of ten beats unwinding a rename. A crash between two sources leaves the rest stale, with no record
//! to finish them (as in Electron; a replayed record is a follow-up).
//!
//! **The moved note's own refs** (`rewriteNoteRefsForMove`, `vault/notes-rename.ts:226`): a
//! markdown note moved to another folder has every relative `![](ref)` and file block `url`
//! re-pointed from its new folder at the file it named
//! ([`memry_core::markdown::schema::blocks::note_refs`]), in its own next write turn, through
//! the same [`AppEdit`] with [`Precondition::HeldAt`] its old path, which its document was built
//! at, before the links to it are repaired. Its mobile vault-root refs (`attachments/<id>/...`)
//! stay. A refused edit wrote nothing, so a note that was changing is tried once more after the
//! write-back ran what it had scheduled: that catches a document ahead of its file. An outside
//! edit the watcher has not reported yet (`FileChanged`, `NotRead`, `FileAhead`) is still
//! unread then, since nothing here waits for the watcher. A note still refused keeps its refs,
//! and the move's answer says why ([`RefsKept`]), so the renderer tells the user: Electron only
//! logs it.
//!
//! A moved or renamed note's path links spell its file before and after, as Electron's
//! `noteLinkStem(path)` does, also where the file is named other than its title
//! (`Shelf/alpha 1.md` titled `alpha`, `Work/What now.md` titled `What now?`), and a PDF or an
//! image with its extension (`[[Docs/spec.pdf]]`)
//! ([`LinkNames::file_stem`](memry_core::domain::notes::link_rewrite::LinkNames), #6074, #6082).
//! An image embed is a link in the index on desktop, as in Electron's scan of the file
//! (#6105), and the rewrite's scan, as Electron's regex, matches the `[[...]]` inside `![[...]]`:
//! `![[Assets/img.png]]` follows its image as `[[Assets/img.png]]` does, and a bare
//! `![[img.png]]` is a title link that stays, still resolved by its file name. The document of
//! such a source holds the image at its old path, so it is compared with its embeds resolved as
//! before the move ([`Precondition::HeldOver`]).
//! Divergence from Electron, stated: `[[Folder/Old.md]]` follows too (the core's rule). Not
//! here: the journal page's own event for a rewritten day (Step 13m), and the lock check
//! (Step 14).

use std::cell::RefCell;
#[cfg(feature = "test-hooks")]
use std::sync::atomic::Ordering;
use std::time::Duration;

use memry_core::api::errors::StorageError;
use memry_core::domain::notes::link_rewrite::{FileRewrite, rewrite_file};
use memry_core::markdown::schema::blocks::note_refs::{
    NoteRefsOptions, rewrite_note_refs_for_move,
};

use super::error::{NotesError, SCOPE};
use super::moves::Named;
use super::properties::{EditedValues, mirror_properties, text_values};
use super::service::NotesService;
use super::view::RefsKept;
use crate::session::OpenVault;
use crate::vault::app_edit::{AppEdit, Edited, Kept, Precondition};
use crate::vault::consumer::ChangeSource;
use crate::vault::embeds::Relocated;

/// How long a moved note's refs wait for the write-back before their second try.
const SETTLE: Duration = Duration::from_secs(2);

/// How a moved note's own refs are re-pointed: its mobile vault-root refs stay.
fn own_ref_options(note_id: &str) -> NoteRefsOptions<'_> {
    NoteRefsOptions {
        source_note_id: Some(note_id),
        preserve_root_relative_attachments: true,
    }
}

/// A refused refs edit: what the move answers, and why, for the log.
struct Refused {
    kept: RefsKept,
    why: Result<Kept, NotesError>,
}

impl NotesService {
    /// Re-points the relative refs of `note_id`, a markdown note moved from `from` to `to`, and
    /// answers why they were left when they were. Never fails the move: see the module comment.
    pub(super) fn rewrite_own_refs(
        &self,
        open: &OpenVault,
        note_id: &str,
        from: &Named,
        to: &Named,
    ) -> Option<RefsKept> {
        if !from.link.markdown || from.link.folder == to.link.folder {
            return None;
        }
        let mut refused = self.try_own_refs(open, note_id, from, to)?;
        // A refusal wrote nothing, so one more try is safe; the flush writes a document that is
        // ahead of its file out first.
        if refused.kept == RefsKept::Changing {
            self.tier.flush(SETTLE);
            refused = self.try_own_refs(open, note_id, from, to)?;
        }
        // A file with no relative ref to re-point kept nothing, when the file is what the note
        // holds: not before the retry, nor when the document holds what its file does not.
        let file_is_the_note = !matches!(
            refused.why,
            Ok(Kept::BodyAhead | Kept::BodyNotPulled | Kept::NoBody)
        );
        if file_is_the_note
            && std::fs::read_to_string(open.path.join(&to.path)).is_ok_and(|text| {
                rewrite_note_refs_for_move(&text, &from.path, &to.path, own_ref_options(note_id))
                    .is_none()
            })
        {
            return None;
        }
        match refused.why {
            Ok(kept) => tracing::warn!(
                scope = SCOPE,
                note_id,
                kept = ?kept,
                "a moved note's relative refs were not re-pointed"
            ),
            Err(error) => tracing::warn!(
                scope = SCOPE,
                note_id,
                "a moved note's relative refs were not re-pointed: {error}"
            ),
        }
        Some(refused.kept)
    }

    fn try_own_refs(
        &self,
        open: &OpenVault,
        note_id: &str,
        from: &Named,
        to: &Named,
    ) -> Option<Refused> {
        let held = Precondition::HeldAt(&from.path);
        let rewritten = AppEdit::new(&self.tier, open)
            .map_err(NotesError::from)
            .and_then(|edit| {
                #[cfg(feature = "test-hooks")]
                if self.fail_next_ref_feed.swap(false, Ordering::Relaxed) {
                    edit.fail_next_feed();
                }
                self.order.run(note_id, |turn| {
                    edit.run(turn, held, ChangeSource::LinkRewrite, |text| {
                        Ok::<_, NotesError>(rewrite_note_refs_for_move(
                            text,
                            &from.path,
                            &to.path,
                            own_ref_options(note_id),
                        ))
                    })
                })
            });
        let kept = match rewritten {
            // A write the document did not take is the watcher's to bring in.
            Ok(Edited::Wrote { .. } | Edited::Unchanged { .. }) => return None,
            Ok(Edited::Kept(kept)) => kept,
            Err(error) => {
                return Some(Refused {
                    kept: RefsKept::Changing,
                    why: Err(error),
                });
            }
        };
        let answer = match kept {
            Kept::FrontmatterUnreadable
            | Kept::FrontmatterBroken
            | Kept::NotRepresentable
            | Kept::Locked
            | Kept::Excluded => RefsKept::Unreadable,
            Kept::NoRow
            | Kept::NotMarkdown
            | Kept::NoFile
            | Kept::NotRead
            | Kept::AppWriting
            | Kept::FileChanged
            | Kept::BodyAhead
            | Kept::FileAhead
            | Kept::BodyNotPulled
            | Kept::NoBody => RefsKept::Changing,
        };
        Some(Refused {
            kept: answer,
            why: Ok(kept),
        })
    }

    /// Re-points the links to `note_id`, which was named `from` and is named `to` now by
    /// `moved` (its own move, or its folder's). Never fails: see the module comment.
    pub(super) fn rewrite_inbound(
        &self,
        open: &OpenVault,
        note_id: &str,
        (from, to): (&Named, &Named),
        moved: Relocated<'_>,
    ) {
        let (from, to) = (&from.link, &to.link);
        let sources = match open.search.link_rewrite_sources(note_id, from) {
            Ok(sources) => sources,
            Err(error) => {
                return tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "the links to a renamed note were not repaired: {error}"
                );
            }
        };
        if sources.is_empty() {
            return;
        }
        let edit = match AppEdit::new(&self.tier, open) {
            Ok(edit) => edit,
            Err(error) => {
                return tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "the links to a renamed note were not repaired: {error}"
                );
            }
        };
        // Electron's `otherNoteWithTitleExists`: `[[Sprint #4]]` named `Sprint` all along when
        // another note holds that title.
        let claimed = |title: &str| -> Result<bool, StorageError> {
            let found = open.search.resolve_link_titles(vec![title.to_owned()])?;
            Ok(found
                .into_iter()
                .flatten()
                .any(|target| target.id != note_id))
        };
        let types = self.definition_types(open);
        let writer = match self.tier.device().notes_writer(&open.vault) {
            Ok(writer) => writer,
            Err(error) => {
                return tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "the links to a renamed note were not repaired: {error}"
                );
            }
        };
        let feed = match self.tier.device().external_feed(&open.vault) {
            Ok(feed) => feed,
            Err(error) => {
                return tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "the links to a renamed note were not repaired: {error}"
                );
            }
        };
        for source in sources {
            let mut found = FileRewrite::default();
            let mut in_document = None;
            let values: RefCell<Option<EditedValues>> = RefCell::new(None);
            let rewritten = self.order.run(&source, |turn| {
                let text = |text: &str| {
                    found = rewrite_file(text, note_id, from, to, claimed)?;
                    let next = found.text.take();
                    *values.borrow_mut() = next.as_deref().and_then(|next| {
                        let before = text_values(text, &types)?;
                        Some((before, text_values(next, &types)?))
                    });
                    Ok::<_, NotesError>(next)
                };
                let landed = || {
                    if let Some(values) = values.take().filter(|(before, after)| before != after) {
                        mirror_properties(&writer, &source, values)?;
                    }
                    Ok(false)
                };
                let held = Precondition::HeldOver(moved);
                let edited = edit.run_then(
                    turn,
                    held,
                    ChangeSource::LinkRewrite,
                    text,
                    landed,
                    &mut || {},
                )?;
                if edited == Edited::Kept(Kept::BodyAhead) {
                    in_document = Some(feed.rewrite_links(&source, note_id, (from, to)));
                }
                Ok::<_, NotesError>(edited)
            });
            if found.skipped > 0 || found.frontmatter_kept {
                tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    source,
                    skipped = found.skipped,
                    frontmatter_kept = found.frontmatter_kept,
                    "links to a renamed note were left: the new name would spell another \
                     link, or the frontmatter cannot be edited key by key"
                );
            }
            match &in_document {
                Some(Ok(true)) => self.tier.schedule(&source),
                Some(Ok(false)) => tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    source,
                    "a document ahead of its file kept its links to a renamed note: it holds \
                     none, or the new name would spell another link"
                ),
                Some(Err(error)) => tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    source,
                    "a document ahead of its file kept its links to a renamed note: {error}"
                ),
                None => {}
            }
            match rewritten {
                Ok(Edited::Wrote { held: true, .. } | Edited::Unchanged { .. }) => {}
                // The document took the rewrite, above.
                Ok(Edited::Kept(Kept::BodyAhead)) => {}
                Ok(outcome) => tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    source,
                    outcome = ?outcome,
                    "a file's links to a renamed note were not all repaired"
                ),
                Err(error) => tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    source,
                    "a file's links to a renamed note were not repaired: {error}"
                ),
            }
        }
    }
}
