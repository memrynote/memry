//! The text of a note's file that its document has not taken yet (#7697).
//!
//! The command line writes a note's text to its file alone (memry-desktop
//! `session::headless_writer`, `BodySink::File`) and the app's vault consumer
//! feeds that file into the note's document later: into an empty body only,
//! when the file's row carries no hash (memry-desktop `vault::consumer`).
//! Until then the document holds nothing, and a search reading only the
//! document cannot find text the user wrote. In that state the file owns the
//! body, so the index reads it, through the converter the feed uses and the
//! same `extract_text`. Once the feed lands, the document has a body and the
//! row a hash, and the index reads the document again.
//!
//! The file is read only the way the app reads a vault file (memry-desktop
//! `shell::file_open::open_under_root`): a regular file whose real location is
//! inside the real vault folder, with one hard link, never more than the feed's
//! size cap. A link out of the vault, a second name for a file elsewhere, a FIFO
//! or a device is not read, so the index never holds text from outside the
//! vault and a pass never blocks on a file. On Windows the core has no handle
//! API for the link count, so no file is read there and an unfed note keeps its
//! empty body until the app feeds it.

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::markdown_seed::body_is_empty;
use crate::crdt::registry::{DocumentRegistry, UpdateSink};
use crate::crdt::text_extract::extract_text;
use crate::markdown::convert::NoEmbeds;
use crate::markdown::convert::api::Converter;
use crate::markdown::frontmatter::split_frontmatter_block;
use crate::markdown::schema::callout_types::CalloutTypes;
use crate::markdown::shared::markdown_class::{MarkdownClassThresholds, classify_markdown_content};

use super::body_cache::{body_document, crdt_failed};
use super::failed;

/// The device id the scratch document opens under. It writes no update.
const READER_DEVICE_ID: &str = "memry-core-indexer";

/// The text of `id`'s file when the file fills its body: a markdown row
/// without a hash, whose document body is empty. `None` in every other state,
/// and when the database is not in a vault folder (`<vault>/.memry/core/`), as
/// on iOS or in a test over a bare database.
pub(super) fn unfed_file_text(data: &Connection, id: &str) -> Result<Option<String>, StorageError> {
    let Some(root) = data.path().and_then(|path| vault_root(Path::new(path))) else {
        return Ok(None);
    };
    let row = data
        .query_row(
            "SELECT path FROM note_files
             WHERE note_id = ?1 AND content_hash IS NULL AND file_type = 'markdown'",
            params![id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(failed)?;
    let Some(rel) = row.filter(|rel| is_inside(rel)) else {
        return Ok(None);
    };
    if let Some(document) = body_document(data, id)?
        && !body_is_empty(&document).map_err(|error| crdt_failed(id, error))?
    {
        return Ok(None);
    }
    let thresholds = MarkdownClassThresholds::default();
    // Not written yet, gone, unreadable or refused: the walk or the watcher settles the row,
    // and the consumer, which reads the same file, reports a read it could not make. One such
    // file never fails the pass; its note keeps the empty body.
    let Some(raw) = read_under_root(&root, &rel, thresholds.max_file_bytes as u64) else {
        return Ok(None);
    };
    let raw = String::from_utf8_lossy(&raw).into_owned();
    let body = split_frontmatter_block(&raw).body;
    let body = body.strip_prefix('\u{feff}').unwrap_or(body);
    // The feed refuses a large file too, and its note stays without a body.
    if classify_markdown_content(body, thresholds)
        .large_file
        .is_some()
    {
        return Ok(None);
    }
    let sink: UpdateSink = Arc::new(|_, _| {});
    let document = DocumentRegistry::new(READER_DEVICE_ID, sink)
        .get_or_open(id)
        .map_err(|error| crdt_failed(id, error))?;
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    if !converter.seed_body(&document, body, Some(&rel), None, &NoEmbeds) {
        return Ok(None);
    }
    extract_text(&document)
        .map(Some)
        .map_err(|error| crdt_failed(id, error))
}

/// The vault folder of a `data.db` at `<vault>/.memry/core/data.db`, the one
/// place desktop keeps it (memry-desktop `session::open::core_dir`).
fn vault_root(data_db: &Path) -> Option<PathBuf> {
    let core = data_db.parent()?;
    let memry = core.parent()?;
    (core.file_name()? == "core" && memry.file_name()? == ".memry")
        .then(|| memry.parent().map(Path::to_path_buf))
        .flatten()
}

/// The bytes of the file `rel` names under `root`, by the rule in the module
/// doc, or `None` when it is missing, unreadable, refused or over `max` bytes.
#[cfg(unix)]
fn read_under_root(root: &Path, rel: &str, max: u64) -> Option<Vec<u8>> {
    use std::io::Read as _;
    use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};

    let root = root.canonicalize().ok()?;
    let resolve = || {
        root.join(rel)
            .canonicalize()
            .ok()
            .filter(|real| real.starts_with(&root))
    };
    let real = resolve()?;
    // O_NONBLOCK: a FIFO swapped in after the resolve never blocks the open.
    // O_NOFOLLOW: neither does a link swapped in for the file itself.
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
        .open(&real)
        .ok()?;
    let opened = file.metadata().ok()?;
    if !opened.is_file() || opened.nlink() != 1 {
        return None;
    }
    // A folder on the way swapped for a link between the resolve and the open: the
    // path must still resolve inside the root, to the file that was opened.
    let now = std::fs::metadata(resolve()?).ok()?;
    if (now.dev(), now.ino()) != (opened.dev(), opened.ino()) {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}

#[cfg(not(unix))]
fn read_under_root(_root: &Path, _rel: &str, _max: u64) -> Option<Vec<u8>> {
    None
}

/// A vault-relative path that stays inside the vault.
fn is_inside(rel: &str) -> bool {
    Path::new(rel)
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_vault_is_the_folder_holding_memry_core() {
        assert_eq!(
            vault_root(Path::new("/v/.memry/core/data.db")),
            Some(PathBuf::from("/v"))
        );
        assert_eq!(vault_root(Path::new("/tmp/x/data.db")), None);
        assert_eq!(vault_root(Path::new("/v/memry/core/data.db")), None);
    }

    #[test]
    fn a_row_path_never_leaves_the_vault() {
        assert!(is_inside("journal/2026-12-15.md"));
        assert!(!is_inside("../outside.md"));
        assert!(!is_inside("/etc/passwd"));
        assert!(!is_inside("a/../../b.md"));
    }
}
