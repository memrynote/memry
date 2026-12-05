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
/// it (`fileType` other than markdown) and its row, which names the file so the walk adopts no
/// second note for it. The vault opens again so the tier and the index know it; the call returns
/// once the watcher is armed.
fn file_note(e: &mut Env, named: (&str, &str, &str), kind: (&str, &str)) -> String {
    let id = file_record(e, named, kind);
    reopened(e);
    id
}

/// [`file_note`] before the vault opens again.
fn file_record(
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
    id
}

/// The file note the vault made for a binary file it opened with, as Electron's watcher makes
/// one (`watcher.ts:1249`); the call returns once the watcher is armed.
fn made(e: &mut Env, path: &str) -> String {
    armed(e);
    id_at(e, path)
}

fn reopened(e: &mut Env) {
    e.close();
    e.open();
    e.facts_until(indexed);
    armed(e);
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

/// The notes linking to `id`, by id.
fn backlinks(e: &Env, id: &str) -> Vec<String> {
    let open = e.session.current().unwrap();
    let mut ids: Vec<String> = NoteLinks::new(&open)
        .get(id)
        .unwrap()
        .incoming
        .into_iter()
        .map(|link| link.source_id)
        .collect();
    ids.sort();
    ids
}

/// An embed is a link to the image, as Electron's `extractWikiLinks` finds the `[[...]]` in it
/// (`wiki-target.ts:212`): the embedding note is a backlink of the image, and the image's move
/// re-points the embed, the only reference the note holds to it (#6105).
#[test]
fn a_moved_image_drags_the_embed_that_is_its_only_reference() {
    let (mut e, notes, _) = opened(&[
        ("Assets/img.png", "bytes"),
        ("linker.md", "Look: ![[Assets/img.png]]\n"),
    ]);
    let linker = id_at(&e, "linker.md");
    let id = made(&mut e, "Assets/img.png");
    linked(&e, &id);
    assert_eq!(backlinks(&e, &id), vec![linker]);
    let open = e.session.current().unwrap();

    notes.move_to_folder(&open, &id, "Shelf").unwrap();

    assert_eq!(e.read("linker.md"), "Look: ![[Shelf/img.png]]\n");
    assert_eq!(opens(&e, "Shelf/img.png"), Some(id));
}

/// A path embed follows the image's rename; a bare `![[img.png]]` is a title link Electron's
/// rewrite leaves (`rewrite-wiki-links.ts:96-100`), which still finds the image by its file
/// name.
#[test]
fn a_renamed_image_drags_its_path_embed_and_leaves_a_bare_one() {
    let (mut e, notes, _) = opened(&[
        ("Assets/img.png", "bytes"),
        ("linker.md", "![[Assets/img.png|300]] and ![[img.png]]\n"),
    ]);
    let id = made(&mut e, "Assets/img.png");
    linked(&e, &id);
    let open = e.session.current().unwrap();

    notes.rename(&open, &id, "pic").unwrap();

    assert_eq!(
        e.read("linker.md"),
        "![[Assets/pic.png|300]] and ![[img.png]]\n"
    );
}

/// A folder move carries two embedded images at once: the note's document is compared with
/// both at their old paths, from a note in another folder.
#[test]
fn a_folder_move_re_points_every_embed_of_a_note() {
    let (mut e, notes, _) = opened(&[
        ("Assets/a.png", "bytes"),
        ("Assets/b.png", "bytes"),
        (
            "Notes/linker.md",
            "![[Assets/a.png]]\n\n![[Assets/b.png]]\n",
        ),
    ]);
    let a = made(&mut e, "Assets/a.png");
    let b = id_at(&e, "Assets/b.png");
    linked(&e, &a);
    linked(&e, &b);
    let open = e.session.current().unwrap();

    notes
        .rename_folder(&open, "Assets", "Media", |_| {})
        .unwrap();

    assert_eq!(
        e.read("Notes/linker.md"),
        "![[Media/a.png]]\n\n![[Media/b.png]]\n"
    );
}

/// An embed that named no file when the note's document took it stays text there. The image
/// appearing since does not make the document read as ahead of its file: the link follows, as
/// Electron's raw rewrite of the file does.
#[test]
fn an_embed_unresolved_when_the_note_was_read_does_not_refuse_the_rewrite() {
    let (mut e, notes, _) = opened(&[("linker.md", "Look: ![[Assets/img.png]] [[img]]\n")]);
    let id = file_note(&mut e, ("Assets", "img.png", "img"), ("image", "image/png"));
    linked(&e, &id);
    let open = e.session.current().unwrap();

    notes.move_to_folder(&open, &id, "Shelf").unwrap();

    assert_eq!(e.read("linker.md"), "Look: ![[Shelf/img.png]] [[img]]\n");
}

/// An embed that names no file is a link left as written, and the note's other links follow.
#[test]
fn a_note_with_a_broken_embed_follows_a_rename() {
    let (e, notes, _) = opened(&[
        ("Plan.md", "A plan.\n"),
        ("linker.md", "See [[Plan]] and ![[gone.png]]\n"),
    ]);
    let plan = id_at(&e, "Plan.md");
    linked(&e, &plan);
    let open = e.session.current().unwrap();

    notes.rename(&open, &plan, "Goals").unwrap();

    assert_eq!(e.read("linker.md"), "See [[Goals]] and ![[gone.png]]\n");
}
