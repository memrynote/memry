//! `Notes::list_details`: the detailed browse row's preview and tags (#6317),
//! filled by the real search reindex from a real body document.

use std::sync::atomic::{AtomicU64, Ordering};

use memry_core::api::vault::Vault;
use memry_core::crdt::epoch::HeldBody;
use memry_core::domain::notes::{self, NewNote};
use memry_core::storage::{Db, open_data};
use rusqlite::Connection;
use yrs::{
    Doc, ReadTxn as _, StateVector, Text as _, Transact as _, XmlElementPrelim, XmlFragment as _,
    XmlTextPrelim, XmlTextRef,
};

const NOW: i64 = 1_760_000_000_000;

static SCRATCH: AtomicU64 = AtomicU64::new(0);

fn vault() -> (Db, Vault) {
    let unique = SCRATCH.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "memry-api-note-previews-{}-{unique}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("the scratch directory");
    let opened = Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open");
    (
        open_data(&dir.join("data.db")).expect("second open"),
        opened,
    )
}

fn create(db: &Db, id: &str, tags: &[String]) {
    db.call_blocking(|conn: &mut Connection| {
        let note = NewNote {
            id,
            title: "Plan",
            folder_path: None,
            content: "",
            tags,
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, "device-a", NOW).map(|_| ())
    })
    .expect("the note");
}

fn append(db: &Db, id: &str, sequence: i64, update: &[u8]) {
    db.call_blocking(|conn: &mut Connection| {
        HeldBody::never_purged(conn, id)
            .and_then(|held| held.append_server_update(sequence, update, NOW))
            .expect("the body update");
        Ok(())
    })
    .expect("the write");
}

/// A peer's document holding one paragraph, `ship today` with `today` bold.
fn authored() -> (Doc, XmlTextRef) {
    let author = Doc::with_client_id(7);
    let fragment = author.get_or_insert_xml_fragment("prosemirror");
    let text = {
        let mut txn = author.transact_mut();
        let group = fragment.push_back(&mut txn, XmlElementPrelim::empty("blockGroup"));
        let container = group.push_back(&mut txn, XmlElementPrelim::empty("blockContainer"));
        let paragraph = container.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        let text = paragraph.push_back(&mut txn, XmlTextPrelim::new("ship today"));
        text.format(&mut txn, 5, 5, [("bold".into(), true.into())].into());
        text
    };
    (author, text)
}

fn preview(vault: &Vault, id: &str) -> Vec<(String, Vec<String>)> {
    vault
        .search(None)
        .expect("the index")
        .reindex()
        .expect("the reindex");
    vault
        .notes()
        .list_details()
        .expect("details")
        .into_iter()
        .find(|detail| detail.note_id == id)
        .map(|detail| {
            detail
                .preview
                .into_iter()
                .map(|run| (run.text, run.marks))
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn the_preview_keeps_marks_and_follows_an_edit() {
    let (db, vault) = vault();
    create(&db, "n1", &[]);
    let (author, text) = authored();
    let first = author
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    append(&db, "n1", 1, &first);

    assert_eq!(
        preview(&vault, "n1"),
        [
            ("ship ".to_owned(), Vec::new()),
            ("today".to_owned(), vec!["bold".to_owned()]),
        ]
    );

    let before = author.transact().state_vector();
    text.insert(&mut author.transact_mut(), 0, "we ");
    let edit = author.transact().encode_state_as_update_v1(&before);
    append(&db, "n1", 2, &edit);

    assert_eq!(
        preview(&vault, "n1"),
        [
            ("we ship ".to_owned(), Vec::new()),
            ("today".to_owned(), vec!["bold".to_owned()]),
        ]
    );
}

#[test]
fn tags_are_listed_once_per_fold_and_an_empty_note_is_absent() {
    let (db, vault) = vault();
    create(&db, "tagged", &["Work".to_owned(), "ideas".to_owned()]);
    create(&db, "bare", &[]);
    vault
        .search(None)
        .expect("the index")
        .reindex()
        .expect("the reindex");

    let details = vault.notes().list_details().expect("details");
    assert_eq!(
        details.len(),
        1,
        "a note with no preview and no tag is left out"
    );
    assert_eq!(details[0].note_id, "tagged");
    assert_eq!(details[0].tags, ["ideas", "Work"]);
    assert!(details[0].preview.is_empty());
}
