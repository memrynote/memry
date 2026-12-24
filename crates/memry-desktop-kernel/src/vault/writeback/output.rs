//! What a pass writes into a note's file: the body over the file, with its frontmatter kept
//! byte for byte unless the `writing` data, a pulled record or a day's date changed it.

use std::path::Path;

use memry_core::api::vault::Vault;
use memry_core::domain::app_settings::AppSettings;
use memry_core::domain::external_feed::same_text;
use memry_core::domain::write_back::BodyRead;
use memry_core::markdown::frontmatter::{
    ParsedMarkdownNote, YamlMap, YamlValue, serialize_parsed_markdown_note,
};
use memry_core::markdown::shared::writing_tools::{WritingFrontmatter, merge_writing_yaml};

use super::journal::{Dated, dated_block, set_date};
use super::place::{Patch, patch};
use super::{Keep, Outcome};
use crate::vault::consumer::converter_for;
use crate::vault::embeds::Resolved;
use crate::vault::note_file::NoteFile;

const BOM: char = '\u{feff}';

/// What stands where [`output_over`] writes the body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Over {
    /// The file on disk: the read restores the author's spelling from its body, and a body that
    /// forked keeps it ([`memry_core::domain::write_back::body_for_file`]).
    OnDisk,
    /// A note's first file: no bytes exist yet, and `file` is the frontmatter it is made with. A
    /// forked body gets its first root's text
    /// ([`memry_core::domain::write_back::body_for_first_file`]).
    FirstFile,
}

/// The file the note's body makes of `file`, the note's file at `path`, as a pass writes it;
/// `Err` with the pass's outcome when the body is not written over it.
pub(crate) fn output_over(
    (vault, settings, root): (&Vault, Option<&AppSettings>, &Path),
    note_id: &str,
    path: &str,
    file: &NoteFile,
    over: Over,
    pulled: Option<&Patch<'_>>,
) -> Result<String, Outcome> {
    // A journal day's file takes the day's date in its frontmatter (`journal`).
    let file_date = match vault.write_back().file_date(note_id) {
        Ok(date) => date,
        Err(error) => return Err(Outcome::Failed(format!("the journal day: {error}"))),
    };
    // A block that does not parse is bytes the document does not hold, and the row may name
    // such a file (`vault::consumer`): it is never written over.
    let parsed = match file.parse() {
        Ok(parsed) => parsed,
        Err(error) => return Err(Outcome::FrontmatterUnreadable(error.to_string())),
    };
    let old_body = file.split().body;
    let converter = converter_for(settings);
    // Outside the read: the lookup reads the database the read holds.
    let embeds = Resolved::of_markdown(root, &vault.note_files(), old_body, path);
    let bare = old_body.strip_prefix(BOM).unwrap_or(old_body);
    let write_back = vault.write_back();
    let read = match over {
        Over::OnDisk => write_back.body(&converter, note_id, path, Some(bare), &embeds),
        Over::FirstFile => write_back
            .first_body(&converter, note_id, path, &embeds)
            .map(|first| {
                if first.forked && matches!(first.read, BodyRead::Body(_)) {
                    tracing::warn!(
                        scope = "vault_writeback",
                        note_id,
                        "the body holds more than one root: its first file gets the first one's"
                    );
                }
                first.read
            }),
    };
    let body = match read {
        Ok(BodyRead::Body(body)) => body,
        Ok(BodyRead::NoNote) => return Err(Outcome::Kept(Keep::NoNote)),
        Ok(BodyRead::FileAhead) => return Err(Outcome::Kept(Keep::FileAhead)),
        Ok(BodyRead::BodyNotPulled) => return Err(Outcome::Kept(Keep::BodyNotPulled)),
        Ok(BodyRead::NotRepresentable(what)) => {
            return Err(Outcome::Kept(Keep::NotRepresentable(what)));
        }
        Ok(BodyRead::Forked(fork)) => return Err(Outcome::Kept(Keep::Forked(fork))),
        Ok(BodyRead::Failed(reason)) => return Err(Outcome::Broken(reason.to_owned())),
        Err(error) => {
            return Err(Outcome::Failed(format!(
                "the body could not be read: {error}"
            )));
        }
    };
    // The same text in the file's spelling (mixed line ends, extra final newlines) is the
    // file's: the document does not hold the spelling, so the file keeps it.
    let markdown = if same_text(&body.markdown, bare) {
        old_body
    } else {
        body.markdown.as_str()
    };
    file_for(
        parsed,
        markdown,
        &body.writing,
        &file.raw,
        (note_id, file_date.as_deref()),
        pulled,
    )
    .map_err(Outcome::Broken)
}

/// The file the body makes of `parsed`: its frontmatter block kept byte for byte unless the
/// `writing` data changed it, or, for `note_id` a journal day whose file carries `file_date`,
/// its `date` entry (`journal`); its line ends, and the byte order mark of `raw`.
fn file_for(
    mut parsed: ParsedMarkdownNote,
    markdown: &str,
    writing: &WritingFrontmatter,
    raw: &str,
    (note_id, file_date): (&str, Option<&str>),
    pulled: Option<&Patch<'_>>,
) -> Result<String, String> {
    // A file with no block takes a pulled frontmatter as an empty map.
    if pulled.is_some() && parsed.raw_frontmatter_block.is_none() {
        parsed.frontmatter = YamlValue::map(YamlMap::new());
    }
    let edited = match &parsed.frontmatter {
        YamlValue::Map(map) => {
            let mut merged: YamlMap = (**map).clone();
            let patched = pulled.is_some_and(|pulled| {
                patch(
                    &mut merged,
                    pulled.record,
                    raw,
                    &pulled.types,
                    pulled.preserve_property,
                )
            });
            let edited = merge_writing_yaml(&mut merged, writing) | patched;
            if edited {
                if let Some(date) = file_date {
                    set_date(&mut merged, date);
                }
                parsed.frontmatter = YamlValue::map(merged);
            }
            edited
        }
        // A top level that is a list or a scalar is the author's; no key is added to it.
        _ => false,
    };
    // The date rides on a write of the body; it never writes a file on its own.
    if !edited
        && markdown != parsed.content
        && let Some(date) = file_date
    {
        match dated_block(&parsed, raw, date) {
            Dated::Says => {}
            Dated::Set(block) => parsed.raw_frontmatter_block = Some(block),
            Dated::NotInPlace(why) => tracing::warn!(
                scope = "vault_writeback",
                note_id,
                "a journal day's file is written without the day's date: {why}"
            ),
        }
    }
    let mut output = serialize_parsed_markdown_note(&parsed, markdown, edited)
        .map_err(|error| format!("the frontmatter could not be written: {error}"))?;
    if raw.starts_with(BOM) && !output.starts_with(BOM) {
        output.insert(0, BOM);
    }
    Ok(output)
}
