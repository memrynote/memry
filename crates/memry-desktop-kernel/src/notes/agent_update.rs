//! The agent's body edit of a note (`vault_update_note`, desktop `notes.update` in
//! `agent/mcp/tools/handles-adapter.ts:224`): [`super::update`]'s steps as the app's edit, its
//! body joined to the body the note's turn reads.

use std::collections::HashMap;

use memry_core::markdown::frontmatter::{is_js_whitespace, js_trim};

use super::error::NotesError;
use super::service::NotesService;
use super::update::{Edit, Updated};
use crate::session::OpenVault;

/// How an edit's body joins the body the note's turn reads: the agent's (`mergeContent`, desktop
/// `agent/mcp/tools/handles-adapter.ts:89`), or the command line's `--append` ([`Self::Line`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BodyMerge {
    Append,
    Prepend,
    Replace,
    /// `notes update --append` ([`NotesService::update_appending_line`]).
    Line,
}

impl BodyMerge {
    /// `mergeContent`: `next` after (or before) `current`, the first one's trailing line ends
    /// dropped and a blank line between; a replace, or an empty side, is the other side alone.
    /// [`Self::Line`]: `next` on a line of its own after a `current` that is not all white
    /// space (otherwise `next` alone), and only the end trimmed, so an indented first line keeps
    /// its indentation (#7727; the TypeScript trimmed both ends, `notes.ts:367`).
    pub fn merged(self, current: &str, next: &str) -> String {
        if self == Self::Line {
            let joined = match js_trim(current) {
                "" => next.to_owned(),
                _ => format!("{current}\n{next}"),
            };
            return joined.trim_end_matches(is_js_whitespace).to_owned();
        }
        if self == Self::Replace || current.is_empty() {
            return next.to_owned();
        }
        if next.is_empty() {
            return current.to_owned();
        }
        let (first, second) = match self {
            Self::Append | Self::Line => (current, next),
            Self::Prepend | Self::Replace => (next, current),
        };
        // `/(\r?\n)+$/`: a lone `\r` at the end stays.
        let mut first = first;
        while let Some(rest) = first.strip_suffix('\n') {
            first = rest.strip_suffix('\r').unwrap_or(rest);
        }
        format!("{first}\n\n{second}")
    }
}

impl NotesService {
    /// The agent's body edit (`vault_update_note`, desktop `notes.update` in
    /// `agent/mcp/tools/handles-adapter.ts:224`): `markdown` joined to the body the note's turn
    /// reads ([`BodyMerge`]), never to an earlier read, then [`NotesService::update`]'s header
    /// tags from the body's `#tags` and its record. It goes through the app-edit seam as the
    /// app's edit, not a save: [`Held`] ([`Replace`] for a replace, the body it writes over kept
    /// as a version first), so typing the write-back has not written yet, or an outside edit not
    /// fed yet, refuses it (`note_edit_kept`) and nothing changes, and an editor showing the
    /// note merges the new body ([`AppEdit`]). Answers the update and the body it sent.
    ///
    /// [`Held`]: crate::vault::app_edit::Precondition::Held
    /// [`Replace`]: crate::vault::app_edit::Precondition::Replace
    /// [`AppEdit`]: crate::vault::consumer::ChangeSource::AppEdit
    pub fn update_by_agent(
        &self,
        open: &OpenVault,
        id: &str,
        merge: BodyMerge,
        markdown: String,
    ) -> Result<(Updated, String), NotesError> {
        let edit = Edit {
            id: id.to_owned(),
            content: Some(markdown),
            header_tags: None,
            emoji: None,
            icon_color: None,
            frontmatter: None,
            keep_replaced: false,
            editor: None,
            ignore_inline_tags: false,
            merge: Some(merge),
        };
        let (updated, sent) = self.apply(open, &edit, &HashMap::new(), &mut || {})?;
        Ok((updated, sent.unwrap_or_default()))
    }
}
