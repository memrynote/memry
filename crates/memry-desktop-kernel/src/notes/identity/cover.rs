//! What a vault file's frontmatter cover keys give its note record on an outside edit or
//! adoption (#6766): `cover`, `coverFocus`, `coverFocusX`, `coverZoom`, `coverHeight`,
//! `coverCredit`, `coverCreditUrl`. The baseline and journal guard live in the core
//! (`memry_core::domain::notes::file_cover`).

use memry_core::api::notes_write::NotesWriter;
use memry_core::api::search::Search;
use memry_core::markdown::frontmatter::{YamlValue, gray_matter_data};
use memry_core::markdown::shared::cover_image::cover_sync;
use serde_json::{Map, Value};

use super::SCOPE;
use crate::notes::frontmatter::cover_fields;
use crate::vault::consumer::identity::IdentityError;
use crate::vault::note_file::NoteFile;

/// The cover a frontmatter block declares, as a push payload carries it (`cover_sync`):
/// `Some(None)` without a block, in an empty one, or with no valid cover value; `Some(Some(map))`
/// when a cover is declared; `None` when the block does not parse or is not a map, which says
/// nothing of the cover.
pub(super) fn of_block(block: Option<&str>) -> Option<Option<Map<String, Value>>> {
    match block.map(gray_matter_data) {
        None | Some(Ok(YamlValue::Null)) => Some(None),
        Some(Ok(YamlValue::Map(map))) => Some(cover_sync(&cover_fields(&map))),
        Some(_) => None,
    }
}

/// Records what a found note file holds as its cover baseline so a later body-only edit leaves
/// any pulled cover alone, an unchanged adopted cover writes no field into the record, and a
/// later outside edit or removal pushes the change.
pub(super) fn found(writer: &NotesWriter, id: &str, file: &NoteFile) {
    let Some(cover) = of_block(file.split().block) else {
        return;
    };
    if let Err(error) = writer.file_cover_seen(id, cover.as_ref()) {
        tracing::warn!(
            scope = SCOPE,
            note_id = id,
            "a found file's cover baseline was not recorded: {error}"
        );
    }
}

/// An edit outside the app replaced the note's file, whose hash was `previous`: its record
/// takes any change to the cover keys (`file_cover::taken`), against the file's cover baseline
/// or the index's measure of the replaced file. A frontmatter that does not parse or is not a
/// map leaves the record and baseline untouched.
pub(super) fn edited(
    writer: &NotesWriter,
    search: &Search,
    note_id: &str,
    previous: &str,
    file: &NoteFile,
) -> Result<(), IdentityError> {
    let Some(after) = of_block(file.split().block) else {
        tracing::info!(
            scope = SCOPE,
            note_id,
            "an outside edit's frontmatter does not read as a map; the record keeps its cover"
        );
        return Ok(());
    };
    let indexed_had_cover = search
        .note_stats(note_id)?
        .filter(|stored| stored.file_hash.as_deref() == Some(previous) && stored.stats.header_read)
        .map(|stored| stored.stats.cover.is_some());
    writer.file_cover_edited(note_id, indexed_had_cover, after)?;
    Ok(())
}
