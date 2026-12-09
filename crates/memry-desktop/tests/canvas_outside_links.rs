//! The vault-open reconcile against canvas documents swapped for a link outside the vault
//! (Electron's `apps/desktop/src/main/canvas/outside-link-readers.test.ts`, #3098). The shapes
//! library cases of that file are `canvas_files.rs`
//! `a_library_linked_outside_the_vault_is_neither_read_nor_saved`.
//!
//! | Test                                                            | Electron                             |
//! | --------------------------------------------------------------- | ------------------------------------ |
//! | a document swapped for an outside link is never adopted         | `outside-link-readers.test.ts:112`   |
//! | edges are never rebuilt from a document linked outside          | `outside-link-readers.test.ts:129`   |
#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};

use memry_core::domain::canvas::file_format::{FileMeta, with_file_meta};

use crate::canvas_service::{NOW, World, scene, world};

/// Two notes joined by an arrow: a scene whose edges would be rebuilt if it were read.
const OUTSIDE_SCENE: &str = r#"{"type":"excalidraw","elements":[{"id":"r1","type":"rectangle","customData":{"entityType":"note","entityId":"n1"}},{"id":"r2","type":"rectangle","customData":{"entityType":"note","entityId":"n2"}},{"id":"a1","type":"arrow","startBinding":{"elementId":"r1"},"endBinding":{"elementId":"r2"}}]}"#;

/// Replaces the document at `rel` with a link to a file outside the vault holding `text`.
fn link_outside(w: &World, rel: &str, text: &str) -> PathBuf {
    let secret = w.vault.parent().unwrap().join("outside.excalidraw");
    fs::write(&secret, text).unwrap();
    let file = w.vault.join(rel);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let _ = fs::remove_file(&file);
    std::os::unix::fs::symlink(&secret, &file).unwrap();
    secret
}

fn meta(id: &str) -> FileMeta {
    FileMeta {
        id: id.to_owned(),
        created_at: 1,
        updated_at: 1,
    }
}

fn edges(w: &World, id: &str) -> i64 {
    let id = id.to_owned();
    w.index
        .read_blocking(move |index| {
            Ok(index
                .query_row(
                    "SELECT COUNT(*) FROM canvas_entity_edges WHERE canvas_id = ?1",
                    [&id],
                    |row| row.get(0),
                )
                .unwrap())
        })
        .unwrap()
}

fn unchanged(secret: &Path, text: &str) {
    assert_eq!(fs::read_to_string(secret).unwrap(), text);
}

#[test]
fn a_document_swapped_for_an_outside_link_is_never_adopted() {
    let w = world();
    let rel = "canvases/Secret.excalidraw";
    let path = w.vault.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, scene("r1")).unwrap();
    let outside = with_file_meta(&scene("r1"), &meta("outside-id"));
    let secret = std::cell::RefCell::new(None);
    let done = w
        .canvases
        .reconcile(NOW + 100, &|| {
            // The listing has run: swap the document before it is adopted.
            if secret.borrow().is_none() {
                *secret.borrow_mut() = Some(link_outside(&w, rel, &outside));
            }
            false
        })
        .unwrap();

    assert!(secret.borrow().is_some(), "the swap ran after the listing");
    assert_eq!(done.adopted, 0);
    assert!(w.canvases.list().unwrap().is_empty());
    unchanged(secret.borrow().as_deref().unwrap(), &outside);
}

#[test]
fn edges_are_never_rebuilt_from_a_document_linked_outside() {
    let w = world();
    let id = w.create("Plan", None, "r1").canvas.summary.id;
    let outside = with_file_meta(OUTSIDE_SCENE, &meta(&id));
    let secret = link_outside(&w, "canvases/Plan.excalidraw", &outside);

    let done = w.canvases.reconcile(NOW + 100, &|| false).unwrap();

    assert_eq!(edges(&w, &id), 0);
    assert_eq!(done.removed, 0);
    let live: Vec<String> = w
        .canvases
        .list()
        .unwrap()
        .into_iter()
        .map(|c| c.id)
        .collect();
    assert_eq!(live, [id]);
    unchanged(&secret, &outside);
}
