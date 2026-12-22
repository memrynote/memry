//! A note's whiteboards go with the note, and come back with a note put back from the Trash
//! (#6668, #6718). Exercises real `data.db`, `index.db`, vault files, `NotesService`,
//! `CanvasService`, and the vault watcher/consumer tier.

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use memry_core::domain::notes::{self, NewNote};
use memry_core::sync::attachments::plan::RELEASE_GRACE_MS;
use memry_desktop::canvas::note_owned::{
    deleted_hook, prune_note_canvas_stash, put_back_hook, restored_canvas_id,
};
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasService, Written};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::consumer::Applied;
use rusqlite::params;

use crate::canvas_service::{NOW, scene, world};
use crate::vault_env::env;

fn stash_dir(vault: &Path) -> std::path::PathBuf {
    vault.join(".memry").join("deleted-canvases")
}

fn stash_entries(vault: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(stash_dir(vault)) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn seed_note(conn: &rusqlite::Connection, id: &str, device_id: &str) {
    let note = NewNote {
        id,
        title: id,
        folder_path: None,
        content: "",
        tags: &[],
        properties: None,
        emoji: None,
    };
    notes::create(conn, &note, device_id, NOW)
        .unwrap()
        .acknowledge();
}

fn live_owned_ids(conn: &rusqlite::Connection, note_id: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(
            "SELECT id FROM canvases WHERE owner_note_id = ?1 AND deleted_at IS NULL ORDER BY id",
        )
        .unwrap();
    stmt.query_map([note_id], |r| r.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

fn board(w: &crate::canvas_service::World, title: &str, owner: Option<&str>) -> Written {
    w.canvases
        .create(
            &CanvasCreateInput {
                title: Some(title.to_owned()),
                owner_note_id: owner.map(str::to_owned),
                scene: Some(scene("ink")),
                ..Default::default()
            },
            NOW,
        )
        .unwrap()
}

#[test]
fn remove_note_canvases_tombstones_and_stashes_owned_boards_and_keeps_unrelated_ones() {
    let w = world();
    let own = board(&w, "Plan whiteboard", Some("note-1"));
    let copy = board(&w, "Plan whiteboard (conflict copy)", Some("note-1"));
    let free = board(&w, "Free", None);
    let other = board(&w, "Other", Some("note-2"));

    let mut deleted = w.canvases.remove_note_canvases("note-1", NOW + 1);
    deleted.sort();

    let mut expected = vec![
        own.canvas.summary.id.clone(),
        copy.canvas.summary.id.clone(),
    ];
    expected.sort();
    assert_eq!(deleted, expected);
    assert!(w.canvases.get(&own.canvas.summary.id).unwrap().is_none());
    assert!(w.canvases.get(&copy.canvas.summary.id).unwrap().is_none());
    assert!(w.canvases.get(&free.canvas.summary.id).unwrap().is_some());
    assert!(w.canvases.get(&other.canvas.summary.id).unwrap().is_some());
    assert!(!w.vault.join("canvases/Plan whiteboard.excalidraw").exists());
    let mut expected_stash = vec![
        format!("{}.excalidraw", own.canvas.summary.id),
        format!("{}.excalidraw", copy.canvas.summary.id),
    ];
    expected_stash.sort();
    assert_eq!(stash_entries(&w.vault), expected_stash);
}

#[test]
fn restore_note_canvas_brings_board_and_assets_back_idempotently() {
    let w = world();
    let own = board(&w, "Plan whiteboard", Some("note-1"));
    let own_id = own.canvas.summary.id.clone();
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            conn.execute(
                "INSERT INTO canvas_assets (
                     vault_id, canvas_id, content_hash, attachment_id, file_id, filename,
                     mime_type, size_bytes, chunk_hashes, created_at
                 ) VALUES (?1, ?2, 'hash-1', 'att-1', 'file-1', 'a.png', 'image/png', 1, '[]', 1)",
                params![w.core.vault_id(), &own_id],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);

    let first = w
        .canvases
        .restore_note_canvas(&own_id, "note-restored", NOW + 2)
        .unwrap()
        .expect("restored");
    assert_ne!(first.summary.id, own_id);
    assert_eq!(
        first.summary.id,
        restored_canvas_id(&own_id, "note-restored")
    );
    assert_eq!(
        first.summary.owner_note_id.as_deref(),
        Some("note-restored")
    );
    assert_eq!(first.summary.title.as_deref(), Some("Plan whiteboard"));
    assert!(first.announce.is_some());
    assert_eq!(w.canvases.list_assets(&first.summary.id).unwrap().len(), 1);
    assert!(w.canvases.get(&own_id).unwrap().is_none());
    assert!(stash_entries(&w.vault).is_empty());

    // A second ask reuses the same board and announces nothing.
    let second = w
        .canvases
        .restore_note_canvas(&own_id, "note-restored", NOW + 3)
        .unwrap()
        .expect("reused");
    assert_eq!(second.summary.id, first.summary.id);
    assert!(second.announce.is_none());
    let owned = w
        .core
        .db()
        .read_blocking(|conn| Ok(live_owned_ids(conn, "note-restored")))
        .unwrap();
    assert_eq!(owned, vec![first.summary.id]);
}

#[test]
fn concurrent_block_restore_during_put_back_write_ends_on_one_board_announced_once() {
    let w = world();
    let own = board(&w, "Plan whiteboard", Some("note-1"));
    let own_id = own.canvas.summary.id.clone();
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            Ok(())
        })
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);

    let mut asked = None;
    let (body, announced) = w
        .canvases
        .restore_note_canvases_in_body(
            "note-restored",
            &format!("![whiteboard](memry://canvas/{own_id})"),
            |_| {
                asked = w
                    .canvases
                    .restore_note_canvas(&own_id, "note-restored", NOW + 2)
                    .unwrap();
                Ok(())
            },
            NOW + 2,
        )
        .unwrap();

    let asked = asked.expect("block restore");
    assert!(asked.announce.is_some(), "block announced it");
    assert!(
        announced.is_empty(),
        "put-back did not announce a second time"
    );
    assert_eq!(
        body,
        format!("![whiteboard](memry://canvas/{})", asked.summary.id)
    );
    assert!(stash_entries(&w.vault).is_empty());
}

#[test]
fn deleted_board_during_put_back_write_is_not_announced_afterward() {
    let w = world();
    let own = board(&w, "Plan whiteboard", Some("note-1"));
    let own_id = own.canvas.summary.id.clone();
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            Ok(())
        })
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);

    let (_, announced) = w
        .canvases
        .restore_note_canvases_in_body(
            "note-restored",
            &format!("![whiteboard](memry://canvas/{own_id})"),
            |_| {
                let asked = w
                    .canvases
                    .restore_note_canvas(&own_id, "note-restored", NOW + 2)
                    .unwrap()
                    .unwrap();
                w.canvases.delete(&asked.summary.id, NOW + 3).unwrap();
                Ok(())
            },
            NOW + 2,
        )
        .unwrap();

    assert!(announced.is_empty());
    let owned = w
        .core
        .db()
        .read_blocking(|conn| Ok(live_owned_ids(conn, "note-restored")))
        .unwrap();
    assert!(owned.is_empty());
}

#[test]
fn reconcile_adopted_board_gets_its_note_back_as_owner() {
    let w = world();
    let own = board(&w, "Plan whiteboard", Some("note-1"));
    let own_id = own.canvas.summary.id.clone();
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            Ok(())
        })
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);
    let first = w
        .canvases
        .restore_note_canvas(&own_id, "note-restored", NOW + 2)
        .unwrap()
        .unwrap();
    let restored_id = first.summary.id.clone();

    // Simulate a crash after writing the .excalidraw file before the DB row and stash removal.
    w.core
        .db()
        .call_blocking(|conn| {
            conn.execute("DELETE FROM canvases WHERE id = ?1", [&restored_id])
                .unwrap();
            conn.execute(
                "DELETE FROM sync_items WHERE item_type = 'canvas' AND item_id = ?1",
                [&restored_id],
            )
            .unwrap();
            conn.execute(
                "DELETE FROM canvas_files WHERE canvas_id = ?1",
                [&restored_id],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    fs::create_dir_all(stash_dir(&w.vault)).unwrap();
    fs::write(
        stash_dir(&w.vault).join(format!("{own_id}.excalidraw")),
        scene("ink"),
    )
    .unwrap();
    w.canvases.reconcile(NOW + 3, &|| false).unwrap();
    assert_eq!(
        w.canvases
            .get(&restored_id)
            .unwrap()
            .unwrap()
            .summary
            .owner_note_id,
        None
    );

    let reowned = w
        .canvases
        .restore_note_canvas(&own_id, "note-restored", NOW + 4)
        .unwrap()
        .unwrap();
    assert_eq!(reowned.summary.id, restored_id);
    assert_eq!(
        reowned.summary.owner_note_id.as_deref(),
        Some("note-restored")
    );
    let owned = w
        .core
        .db()
        .read_blocking(|conn| Ok(live_owned_ids(conn, "note-restored")))
        .unwrap();
    assert_eq!(owned, vec![restored_id]);
}

#[test]
fn put_back_announces_even_when_another_note_or_prune_drops_the_stash_mid_write() {
    let w = world();
    let own_a = board(&w, "Board A", Some("note-1"));
    let own_b = board(&w, "Board B", Some("note-1"));
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            seed_note(conn, "note-other", w.core.device_id());
            Ok(())
        })
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);

    let (_, announced_a) = w
        .canvases
        .restore_note_canvases_in_body(
            "note-restored",
            &format!("![whiteboard](memry://canvas/{})", own_a.canvas.summary.id),
            |_| {
                let other = w
                    .canvases
                    .restore_note_canvas(&own_a.canvas.summary.id, "note-other", NOW + 2)
                    .unwrap()
                    .unwrap();
                assert!(other.announce.is_some());
                Ok(())
            },
            NOW + 2,
        )
        .unwrap();
    assert_eq!(announced_a.len(), 1);

    let (_, announced_b) = w
        .canvases
        .restore_note_canvases_in_body(
            "note-restored",
            &format!("![whiteboard](memry://canvas/{})", own_b.canvas.summary.id),
            |_| {
                prune_note_canvas_stash(&w.vault, NOW + RELEASE_GRACE_MS + 60_000);
                Ok(())
            },
            NOW + 2,
        )
        .unwrap();
    assert_eq!(announced_b.len(), 1);
}

#[test]
fn failed_put_back_write_keeps_board_live_and_stash_for_block_retry() {
    let w = world();
    let own = board(&w, "Plan whiteboard", Some("note-1"));
    let own_id = own.canvas.summary.id.clone();
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            Ok(())
        })
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);

    let failed = w.canvases.restore_note_canvases_in_body(
        "note-restored",
        &format!("![whiteboard](memry://canvas/{own_id})"),
        |_| Err("disk full".to_owned()),
        NOW + 2,
    );
    assert!(failed.is_err());

    let owned = w
        .core
        .db()
        .read_blocking(|conn| Ok(live_owned_ids(conn, "note-restored")))
        .unwrap();
    assert_eq!(owned.len(), 1);
    assert_eq!(
        stash_entries(&w.vault),
        vec![format!("{own_id}.excalidraw")]
    );

    // A later block restore reuses that exact canvas, announces it once, and drops the stash.
    let retry = w
        .canvases
        .restore_note_canvas(&own_id, "note-restored", NOW + 3)
        .unwrap()
        .unwrap();
    assert_eq!(retry.summary.id, owned[0]);
    assert!(retry.announce.is_some());
    assert!(stash_entries(&w.vault).is_empty());
}

#[test]
fn restores_only_whole_whiteboard_lines_outside_code_and_preserves_crlf() {
    let w = world();
    let inline = board(&w, "Shot", Some("note-1"));
    let fenced = board(&w, "Fenced", Some("note-1"));
    let own = board(&w, "Plan whiteboard", Some("note-1"));
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            Ok(())
        })
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);

    let input = format!(
        "```md\r\n![whiteboard](memry://canvas/{})\r\n```\r\nSee ![shot](memry://canvas/{}) inline.\r\n![whiteboard](memry://canvas/{})\r\n",
        fenced.canvas.summary.id, inline.canvas.summary.id, own.canvas.summary.id
    );
    let (body, announced) = w
        .canvases
        .restore_note_canvases_in_body("note-restored", &input, |_| Ok(()), NOW + 2)
        .unwrap();

    assert_eq!(announced.len(), 1);
    let new_id = &announced[0].canvas.summary.id;
    assert_eq!(
        body,
        input.replace(
            &format!("memry://canvas/{}", own.canvas.summary.id),
            &format!("memry://canvas/{new_id}")
        )
    );
    assert!(stash_entries(&w.vault).contains(&format!("{}.excalidraw", inline.canvas.summary.id)));
    assert!(stash_entries(&w.vault).contains(&format!("{}.excalidraw", fenced.canvas.summary.id)));
}

#[test]
fn restores_nothing_for_deleted_note_live_canvas_standalone_delete_or_expired_stash() {
    let w = world();
    let own = board(&w, "Plan", Some("note-1"));
    let live = board(&w, "Live", Some("note-restored"));
    let alone = board(&w, "Alone", Some("note-3"));
    w.core
        .db()
        .call_blocking(|conn| {
            seed_note(conn, "note-restored", w.core.device_id());
            Ok(())
        })
        .unwrap();
    w.canvases
        .delete(&alone.canvas.summary.id, NOW + 1)
        .unwrap();
    w.canvases.remove_note_canvases("note-1", NOW + 1);

    assert!(
        w.canvases
            .restore_note_canvas(&own.canvas.summary.id, "note-gone", NOW + 2)
            .unwrap()
            .is_none()
    );
    assert!(
        w.canvases
            .restore_note_canvas(&live.canvas.summary.id, "note-restored", NOW + 2)
            .unwrap()
            .is_none()
    );
    assert!(
        w.canvases
            .restore_note_canvas(&alone.canvas.summary.id, "note-restored", NOW + 2)
            .unwrap()
            .is_none()
    );

    // Past the grace period, restore drops it and returns None.
    let late = NOW + 1 + RELEASE_GRACE_MS + 60_000;
    assert!(
        w.canvases
            .restore_note_canvas(&own.canvas.summary.id, "note-restored", late)
            .unwrap()
            .is_none()
    );
    assert!(stash_entries(&w.vault).is_empty());
}

fn rm_trash(path: &Path) -> Result<(), String> {
    let res = if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    res.map_err(|e| e.to_string())
}

#[test]
fn app_note_delete_and_folder_delete_take_owned_canvases_and_keep_unrelated_ones() {
    let mut e = env(|store| Some(NotesIdentity::new(store)));
    let deleted_events = Arc::new(Mutex::new(Vec::<String>::new()));
    let del_sink = deleted_events.clone();
    e.tier.set_note_deleted(deleted_hook(
        e.tier.store(),
        Arc::new(move |id| del_sink.lock().unwrap().push(id)),
    ));
    e.open();
    e.facts_until(|f| matches!(f, Applied::Indexed { .. }));
    let open = e.session.current().unwrap();
    let notes = NotesService::with_trash(e.tier.clone(), e.tier.store(), rm_trash);
    let canvases = CanvasService::open(&open, e.tier.store()).unwrap();

    let n1 = notes
        .create(
            &open,
            NewNoteFile {
                title: "Solo".into(),
                ..Default::default()
            },
        )
        .unwrap();
    notes.create_folder(&open, "Work").unwrap();
    let n2 = notes
        .create(
            &open,
            NewNoteFile {
                title: "Spec".into(),
                folder: Some("Work".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let n3 = notes
        .create(
            &open,
            NewNoteFile {
                title: "Keep".into(),
                ..Default::default()
            },
        )
        .unwrap();

    let mk = |title: &str, owner: Option<&str>| {
        canvases
            .create(
                &CanvasCreateInput {
                    title: Some(title.to_owned()),
                    owner_note_id: owner.map(str::to_owned),
                    scene: Some(scene("ink")),
                    ..Default::default()
                },
                NOW,
            )
            .unwrap()
            .canvas
            .summary
            .id
    };
    let cv_solo = mk("Solo board", Some(&n1.id));
    let cv_folder = mk("Spec board", Some(&n2.id));
    let cv_other = mk("Keep board", Some(&n3.id));
    let cv_free = mk("Free board", None);

    notes.delete(&open, &n1.id, true).unwrap();
    assert!(canvases.get(&cv_solo).unwrap().is_none());
    assert!(canvases.get(&cv_folder).unwrap().is_some());
    assert!(canvases.get(&cv_other).unwrap().is_some());
    assert!(canvases.get(&cv_free).unwrap().is_some());

    notes.delete_folder(&open, "Work").unwrap();
    assert!(canvases.get(&cv_folder).unwrap().is_none());
    assert!(canvases.get(&cv_other).unwrap().is_some());
    assert!(canvases.get(&cv_free).unwrap().is_some());

    let mut announced = deleted_events.lock().unwrap().clone();
    announced.sort();
    let mut expected = vec![cv_solo.clone(), cv_folder.clone()];
    expected.sort();
    assert_eq!(announced, expected);
    assert_eq!(stash_entries(&e.vault), {
        let mut v = vec![
            format!("{cv_solo}.excalidraw"),
            format!("{cv_folder}.excalidraw"),
        ];
        v.sort();
        v
    });
}

#[test]
fn external_note_removal_deletes_whiteboard_and_put_back_restores_it_in_file() {
    let mut e = env(|store| Some(NotesIdentity::new(store)));
    let deleted_events = Arc::new(Mutex::new(Vec::<String>::new()));
    let created_events = Arc::new(Mutex::new(Vec::<String>::new()));
    let del_sink = deleted_events.clone();
    let cre_sink = created_events.clone();
    e.tier.set_note_deleted(deleted_hook(
        e.tier.store(),
        Arc::new(move |id| del_sink.lock().unwrap().push(id)),
    ));
    e.tier.set_note_put_back(put_back_hook(
        e.tier.store(),
        Arc::new(move |written| cre_sink.lock().unwrap().push(written.canvas.summary.id)),
    ));
    e.open();
    e.facts_until(|f| matches!(f, Applied::Indexed { .. }));
    let open = e.session.current().unwrap();
    let notes = NotesService::with_trash(e.tier.clone(), e.tier.store(), rm_trash);
    let canvases = CanvasService::open(&open, e.tier.store()).unwrap();

    let cv_free = canvases
        .create(
            &CanvasCreateInput {
                title: Some("Free".into()),
                scene: Some(scene("free")),
                ..Default::default()
            },
            NOW,
        )
        .unwrap()
        .canvas
        .summary
        .id;
    let gone_note = notes
        .create(
            &open,
            NewNoteFile {
                title: "Gone".into(),
                ..Default::default()
            },
        )
        .unwrap();
    let cv_owned = canvases
        .create(
            &CanvasCreateInput {
                title: Some("Gone whiteboard".into()),
                owner_note_id: Some(gone_note.id.clone()),
                scene: Some(scene("ink")),
                ..Default::default()
            },
            NOW,
        )
        .unwrap()
        .canvas
        .summary
        .id;
    let moved_note = notes
        .create(
            &open,
            NewNoteFile {
                title: "Moved".into(),
                content: format!("# Moved\n\n![whiteboard](memry://canvas/{cv_owned})\n"),
                ..Default::default()
            },
        )
        .unwrap();
    // Remove Gone.md outside the app and rename Moved.md while the vault is closed.
    let gone_path = gone_note.path.clone();
    let moved_dest = match moved_note.path.rsplit_once('/') {
        Some((dir, _)) => format!("{dir}/Moved-2.md"),
        None => "Moved-2.md".to_owned(),
    };
    drop(canvases);
    drop(open);
    e.close();
    fs::remove_file(e.vault.join(&gone_path)).unwrap();
    fs::rename(e.vault.join(&moved_note.path), e.vault.join(&moved_dest)).unwrap();

    // Reopen: rescan replays the removal (deleting cv_owned) and pairs Moved-2.md as a rename.
    e.open();
    e.facts_until(|f| matches!(f, Applied::Indexed { .. }));
    e.after_reconcile();

    let open = e.session.current().unwrap();
    let canvases = CanvasService::open(&open, e.tier.store()).unwrap();
    assert!(canvases.get(&cv_owned).unwrap().is_none());
    assert!(canvases.get(&cv_free).unwrap().is_some());
    assert!(deleted_events.lock().unwrap().contains(&cv_owned));
    // Moved note kept its id and did NOT steal cv_owned.
    let moved_owned = open
        .vault
        .db_handle()
        .read_blocking(|conn| Ok(live_owned_ids(conn, &moved_note.id)))
        .unwrap();
    assert!(moved_owned.is_empty());

    // Put Gone.md back from the Trash: watcher adds it under a new id and main brings the
    // whiteboard back, rewriting only the whiteboard line.
    let body = format!(
        "# Gone\r\n\n![whiteboard](memry://canvas/{cv_owned})\n\n![](memry://canvas/{cv_free})  \n"
    );
    fs::write(e.vault.join(&gone_path), &body).unwrap();
    e.facts_until(
        |f| matches!(f, Applied::Added { path, created: true, .. } if *path == gone_path),
    );

    let restored_note_id = open
        .vault
        .note_files()
        .by_path(&gone_path)
        .unwrap()
        .unwrap()
        .note_id;
    assert_ne!(restored_note_id, gone_note.id);
    let owned = open
        .vault
        .db_handle()
        .read_blocking(|conn| Ok(live_owned_ids(conn, &restored_note_id)))
        .unwrap();
    assert_eq!(owned.len(), 1);
    let restored_id = &owned[0];
    assert_eq!(
        fs::read_to_string(e.vault.join(&gone_path)).unwrap(),
        body.replace(
            &format!("canvas/{cv_owned}"),
            &format!("canvas/{restored_id}")
        )
    );
    assert!(canvases.get(&cv_owned).unwrap().is_none());
    assert!(created_events.lock().unwrap().contains(restored_id));
}
