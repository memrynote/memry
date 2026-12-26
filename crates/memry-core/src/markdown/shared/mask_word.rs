//! Port of `packages/shared/src/mask-word.ts`: the word every text mask puts
//! inside its placeholders (`MEMRYHBK<word>0;`), drawn once per process.
//!
//! A mask hides a construct behind a placeholder before the parse and swaps it
//! back after, so a note whose own text spells a placeholder would have that
//! text eaten or swapped for a construct. With a word the note cannot know, no
//! text spells one. A placeholder never leaves the process that made it.

use std::sync::LazyLock;

use crate::markdown::shared::html_comments::random_process_word;

static WORD: LazyLock<String> = LazyLock::new(random_process_word);

/// Twelve capital letters, the same for the whole process.
#[doc(hidden)]
pub fn mask_word() -> &'static str {
    &WORD
}
