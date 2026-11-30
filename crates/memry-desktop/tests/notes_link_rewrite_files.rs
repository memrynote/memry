//! The path links to a file other than a note (a PDF, an image) follow its rename, its move
//! and its folder's move, spelled with its extension as Electron's `noteLinkStem` keeps it
//! (`packages/shared/src/wiki-target.ts:71-73`, called from `vault/notes-rename.ts:191-192,
//! 328-329` and `vault/folder-move-index.ts:200-201`). Title links follow a new title only.

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

use index_support::until;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_desktop::notes::links::NoteLinks;
use serde_json::json;
use std::fs;
use vault_env::{Env, indexed};

use crate::notes_folder_move::armed;
use crate::notes_link_rewrite::{id_at, opened};

/// A `file_type` file at `folder/name` titled `title`: its bytes, the record a peer pushes for
/// it (`fileType` other than markdown; the walk makes no note of such a file) and its row. The
/// vault opens again so the tier and the index know it; the call returns once the watcher is
/// armed and a link to the file is indexed.
fn file_note(
    e: &mut Env,
    (folder, name, title): (&str, &str, &str),
    (file_type, mime): (&str, &str),
) -> String {
    let id = format!("{file_type}-{title}");
    let rel = format!("{folder}/{name}");
    fs::create_dir_all(e.vault.join(folder)).unwrap();
    fs::write(e.vault.join(&rel), b"bytes").unwrap();
    let record = InboundRecord {
        item_type: "note".to_owned(),
        item_id: id.clone(),
        payload_json: json!({
            "title": title,
            "folderPath": folder,
            "fileType": file_type,
            "mimeType": mime,
            "clock": { "device-b": 1 },
            "createdAt": "2026-01-01T00:00:00.000Z",
            "modifiedAt": "2026-01-01T00:00:00.000Z",
        })
        .to_string(),
        server_cursor: Some(1),
        signer_device_id: Some("device-b".to_owned()),
        updated_at: 1,
        deleted_at: None,
    };
    let core = e.core();
    core.db_handle()
        .call_blocking(move |conn| {
            sync_items::apply_remote(conn, &record, 1).unwrap();
            Ok(())
        })
        .unwrap();
    core.note_files()
        .upsert_stat(NoteFileStat {
            note_id: id.clone(),
            path: rel,
            file_type: file_type.into(),
            mime_type: Some(mime.into()),
            file_size: Some(5),
            content_hash: None,
            file_hash: None,
            indexed_at: 0,
        })
        .unwrap();
    drop(core);
    e.close();
    e.open();
    e.facts_until(indexed);
    armed(e);
    id
}

/// Waits until a link to `id` is indexed.
fn linked(e: &Env, id: &str) {
    let open = e.session.current().unwrap();
    let links = NoteLinks::new(&open);
    until("a link to the file indexed", || {
        !links.get(id).unwrap().incoming.is_empty()
    });
}

fn pdf(e: &mut Env) -> String {
    let id = file_note(e, ("Docs", "spec.pdf", "spec"), ("pdf", "application/pdf"));
    linked(e, &id);
    id
}

/// The id of the note `target` opens.
fn opens(e: &Env, target: &str) -> Option<String> {
    let open = e.session.current().unwrap();
    let found = open.search.resolve_link_target(target).unwrap();
    found.map(|(target, _)| target.id)
}

#[test]
fn a_moved_pdf_s_path_links_follow_with_its_extension_and_its_title_links_stay() {
    let (mut e, notes, _) = opened(&[(
        "linker.md",
        "See [[Docs/spec.pdf]], [[/Docs/spec.pdf#Intro|the spec]] and [[spec]].\n",
    )]);
    let id = pdf(&mut e);
    let open = e.session.current().unwrap();

    let moved = notes.move_to_folder(&open, &id, "Shelf").unwrap();

    assert_eq!(moved.note.path, "Shelf/spec.pdf");
    assert_eq!(
        e.read("linker.md"),
        "See [[Shelf/spec.pdf]], [[/Shelf/spec.pdf#Intro|the spec]] and [[spec]].\n"
    );
    assert_eq!(opens(&e, "Shelf/spec.pdf"), Some(id));
}

#[test]
fn a_renamed_pdf_s_path_and_title_links_follow() {
    let (mut e, notes, _) = opened(&[("linker.md", "See [[Docs/spec.pdf]] and [[spec]].\n")]);
    let id = pdf(&mut e);
    let open = e.session.current().unwrap();

    let renamed = notes.rename(&open, &id, "plan").unwrap();

    assert_eq!(renamed.path, "Docs/plan.pdf");
    assert_eq!(e.read("linker.md"), "See [[Docs/plan.pdf]] and [[plan]].\n");
    assert_eq!(opens(&e, "Docs/plan.pdf"), Some(id));
}

#[test]
fn a_folder_move_re_points_the_path_links_to_an_image_in_it() {
    let (mut e, notes, _) = opened(&[(
        "linker.md",
        "See [[Assets/img.png]], [[/Assets/img.png|the picture]] and [[img]].\n",
    )]);
    let id = file_note(&mut e, ("Assets", "img.png", "img"), ("image", "image/png"));
    linked(&e, &id);
    let open = e.session.current().unwrap();

    notes
        .rename_folder(&open, "Assets", "Media", |_| {})
        .unwrap();

    assert_eq!(
        e.read("linker.md"),
        "See [[Media/img.png]], [[/Media/img.png|the picture]] and [[img]].\n"
    );
    assert_eq!(opens(&e, "Media/img.png"), Some(id));
}

/// `Docs/spec.pdf.md` is a note titled `spec.pdf`: a link to its file names that note, not
/// the PDF, as Electron's whole-stem compare leaves it (`rewrite-wiki-links.ts:87`).
#[test]
fn a_moved_pdf_leaves_the_link_to_the_note_named_after_its_file() {
    let (mut e, notes, _) = opened(&[
        ("Docs/spec.pdf.md", "A note.\n"),
        ("linker.md", "See [[spec]] and [[Docs/spec.pdf.md]].\n"),
    ]);
    let note = id_at(&e, "Docs/spec.pdf.md");
    let id = pdf(&mut e);
    let open = e.session.current().unwrap();

    notes.move_to_folder(&open, &id, "Shelf").unwrap();

    assert_eq!(
        e.read("linker.md"),
        "See [[spec]] and [[Docs/spec.pdf.md]].\n"
    );
    assert_eq!(opens(&e, "Docs/spec.pdf.md"), Some(note));
    assert_eq!(opens(&e, "Shelf/spec.pdf"), Some(id));
}
