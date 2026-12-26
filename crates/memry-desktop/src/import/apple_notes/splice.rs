//! The inline attachments of a converted note spliced into its body in one pass.
//!
//! Electron replaced each attachment's `![](apple-notes-attachment:<id>)` token with
//! `split(token).join(replacement)`, once per distinct id over the whole body
//! (`apple-notes-importer.ts:308-371`): a body of a million distinct tokens was scanned a
//! million times, a token repeated a million times copied its table a million times, and a
//! replacement holding another token was spliced again. Here every id is resolved first, the
//! body is read once, and a replacement is never read again.

use std::collections::HashMap;

/// `![](` and `ATTACHMENT_TOKEN_PREFIX`.
pub(super) const TOKEN_START: &str = "![](apple-notes-attachment:";

/// The bytes a note may reach with its attachments in, as many as its inflated body may have.
pub(super) const MAX_NOTE_BYTES: usize = 64 * 1024 * 1024;

/// Why a note past [`MAX_NOTE_BYTES`] fails.
pub(super) const NOTE_TOO_LARGE: &str = "Note is larger than 64 MB with its attachments";

/// Whether `id` can stand in a token the splice reads: its id ends at the first `)`, and a
/// token never holds another.
pub(super) fn spliceable(id: &str) -> bool {
    !id.contains(')') && !id.contains(TOKEN_START)
}

/// Text of at most [`MAX_NOTE_BYTES`].
#[derive(Default)]
struct Capped(String);

impl Capped {
    fn push(&mut self, piece: &str) -> Result<(), &'static str> {
        if self.0.len().saturating_add(piece.len()) > MAX_NOTE_BYTES {
            return Err(NOTE_TOO_LARGE);
        }
        self.0.push_str(piece);
        Ok(())
    }
}

/// `body` with each token whose id `resolved` holds replaced by its text; any other token stays
/// as written. Each token start and each `)` is looked for once, so the pass is linear in the
/// body, and the output is capped.
pub(super) fn splice(
    body: &str,
    resolved: &HashMap<String, String>,
) -> Result<String, &'static str> {
    let mut out = Capped::default();
    let mut starts = body.match_indices(TOKEN_START).map(|(at, _)| at).peekable();
    let (mut copied, mut close) = (0, 0);
    while let Some(start) = starts.next() {
        let id_at = start + TOKEN_START.len();
        if close < id_at {
            match body[id_at..].find(')') {
                Some(at) => close = id_at + at,
                None => break,
            }
        }
        // A `)` past the next token start would make an id that holds a token.
        let next = starts.peek().copied().unwrap_or(body.len());
        let Some(replacement) = (close < next)
            .then(|| resolved.get(&body[id_at..close]))
            .flatten()
        else {
            continue;
        };
        out.push(&body[copied..start])?;
        out.push(replacement)?;
        copied = close + 1;
    }
    out.push(&body[copied..])?;
    Ok(out.0)
}
