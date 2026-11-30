//! A desktop note's image embeds as links (#6105).
//!
//! Electron indexes the note's file text (`extractWikiLinks`,
//! `packages/shared/src/wiki-target.ts:212`), whose scan matches the `[[...]]` inside an embed,
//! so `![[Assets/img.png]]` is a link to the image there, a backlink of it, and a source its
//! move or rename rewrites. Here the index reads the document, where desktop's converter
//! turned a resolved embed into an image block whose `url` is the file's path from the note's
//! folder (`memry-desktop` `vault/embeds.rs`). So the link is the vault path that `url` names
//! from the note's file. An embed left unresolved stays text, and [`super::literal_links`]
//! already finds it.
//!
//! Desktop only: iOS knows no note's file path, and its backlinks stay as they were.
//! Departure, stated: a markdown image (`![alt](Assets/img.png)`) is the same block, so it
//! counts too, where Electron's scan sees no `[[`.

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::blocks::Block;
use crate::markdown::shared::empty_lines::is_wiki_image_embed_target;

use super::failed;

/// The root folder of mobile attachments, which hold no note: a ref there is no link.
const ATTACHMENTS_DIR: &str = "attachments";

/// The vault path of every image `blocks` embed, for the note `id`, in document order.
pub(super) fn targets(
    data: &Connection,
    id: &str,
    blocks: &[Block],
) -> Result<Vec<String>, StorageError> {
    let urls: Vec<&str> = blocks
        .iter()
        .filter(|block| block.kind == "image")
        .filter_map(|block| block.props.iter().find(|prop| prop.name == "url"))
        .map(|prop| prop.value.as_str())
        .collect();
    if urls.is_empty() {
        return Ok(Vec::new());
    }
    let path: Option<String> = data
        .query_row(
            "SELECT path FROM note_files WHERE note_id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    let Some(path) = path else {
        return Ok(Vec::new());
    };
    let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
    Ok(urls
        .into_iter()
        .filter_map(|url| vault_path(folder, url))
        .collect())
}

/// The vault path `url`, an image ref of a note in `folder`, names: `None` for a URL, a rooted
/// path, one above the vault root, one into the mobile attachments, or a file not an image.
/// `%20`, `%28` and `%29` are undone, as `encodeAttachmentUrl` wrote them.
fn vault_path(folder: &str, url: &str) -> Option<String> {
    let scheme = url
        .split_once(':')
        .is_some_and(|(head, _)| !head.contains('/'));
    if url.is_empty() || url.starts_with(['/', '\\']) || scheme {
        return None;
    }
    let decoded = url
        .replace("%20", " ")
        .replace("%28", "(")
        .replace("%29", ")");
    let mut parts: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    let path = parts.join("/");
    let into_attachments = parts.first() == Some(&ATTACHMENTS_DIR) && parts.len() > 1;
    (is_wiki_image_embed_target(&path) && !into_attachments).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::vault_path;

    #[test]
    fn a_ref_names_the_file_from_the_note_s_folder() {
        assert_eq!(
            vault_path("", "Assets/img.png").as_deref(),
            Some("Assets/img.png")
        );
        assert_eq!(
            vault_path("Notes/Work", "../../Assets/my%20img%281%29.png").as_deref(),
            Some("Assets/my img(1).png")
        );
        assert_eq!(
            vault_path("Notes", "./img.PNG").as_deref(),
            Some("Notes/img.PNG")
        );
    }

    #[test]
    fn a_ref_that_names_no_vault_image_is_no_link() {
        for url in [
            "",
            "https://example.com/a.png",
            "memry-file:///vault/a.png",
            "C:/a.png",
            "/Assets/a.png",
            "../a.png",
            "Assets/spec.pdf",
            "attachments/n1/a.png",
        ] {
            assert_eq!(vault_path("", url), None, "{url}");
        }
    }
}
