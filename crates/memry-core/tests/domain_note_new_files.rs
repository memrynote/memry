//! New vault files made notes together, against real SQLite (#3530 13q-7): each note ends as
//! the one-file path leaves it (`identity::adopt`, then the feed's seed), the rules of `adopt`
//! hold in the batch's transaction, an error writes nothing, and a batch a crash left without
//! rows is adopted again, not created twice.

#![cfg(feature = "markdown")]

#[allow(unused_imports)]
use crate::note_identity_support;

use memry_core::crdt::update_log::LOCAL_NAMESPACE_PREFIX;
use memry_core::domain::external_feed::{self, FeedInput, FeedOutcome, FirstBody};
use memry_core::domain::notes::identity::{self, Adopted, FileNote};
use memry_core::domain::notes::new_files::{NewFileNote, adopt_new};
use memry_core::domain::projects::{self, NewProject};
use memry_core::domain::properties;
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::frontmatter::parse_markdown_note;
use memry_core::markdown::schema::callout_types::CalloutTypes;
use memry_core::markdown::shared::writing_tools::{WritingFrontmatter, writing_of_yaml};
use memry_core::storage::Db;
use note_identity_support::{
    DEVICE, NOW, clear_outbox, create, file, note_count, outbox, payload, pulled, run,
};
use rusqlite::params;
use serde_json::{Value, json};

const PLAN: &str = "# Plan\n\nShip the **first** open.\n\n- [ ] measure\n- [x] batch\n";
const LOG: &str = "Some words and [[Plan]].\n";
/// Writing alternatives with their frontmatter, CriticMarkup and link references: a body with
/// a value in each side root.
const RICH_PATH: &str = "Rich.md";
const RICH_FRONTMATTER: &str =
    "---\nwriting:\n  alternatives:\n    k3x9q2:\n      versions: [soguk, buz]\n---\n";
const RICH: &str = "Sabah <!--alt:k3x9q2-->ayaz<!--/alt:k3x9q2--> bir ruzgar.\n\n\
                    One {++added++} and {--gone--} and {~~was~>is~~}.\n\n\
                    See [the docs][ref].\n\n[ref]: https://example.com/docs\n";

/// The writing frontmatter the file at `path` declares: only [`RICH_PATH`] has one.
fn writing(path: &str) -> Option<WritingFrontmatter> {
    (path == RICH_PATH).then(|| {
        let parsed = parse_markdown_note(RICH_FRONTMATTER).expect("frontmatter");
        writing_of_yaml(&parsed.frontmatter)
    })
}

fn converter() -> Converter {
    Converter::new(CalloutTypes::new(Vec::new()))
}

fn input<'a>(id: &'a str, file: &FileNote<'a>) -> FeedInput<'a> {
    FeedInput {
        note_id: id,
        markdown: file.body,
        note_path: Some(file.path),
        writing: writing(file.path),
        frontmatter: None,
        embeds: None,
    }
}

/// The body the file's text gives the note `id`, as `device` authors it.
fn body(id: &str, file: &FileNote<'_>, device: &str) -> FirstBody {
    external_feed::first_body(&converter(), input(id, file), device).expect("a body")
}

fn adopt_together(db: &Db, files: &[NewFileNote<'_>]) -> Vec<bool> {
    run(db, |conn| Ok(adopt_new(conn, files, DEVICE, NOW))).expect("an answer")
}

/// Every root of the note's stored document as JSON, block ids aside
/// ([`memry_test_kit::ydoc::doc_json`]).
fn stored_doc(db: &Db, id: &str) -> Value {
    let doc_id = format!("{LOCAL_NAMESPACE_PREFIX}{id}");
    let blobs: Vec<Vec<u8>> = run(db, move |conn| {
        let mut statement = conn
            .prepare("SELECT update_blob FROM yjs_updates WHERE doc_id = ?1 ORDER BY seq")
            .expect("prepare");
        let blobs = statement
            .query_map(params![doc_id], |row| row.get(0))
            .expect("query")
            .map(|blob| blob.expect("a blob"))
            .collect();
        Ok(blobs)
    });
    assert!(!blobs.is_empty(), "{id}: no body stored");
    memry_test_kit::ydoc::doc_json(&blobs)
}

fn count_updates(db: &Db) -> i64 {
    run(db, |conn| {
        Ok(conn
            .query_row("SELECT count(*) FROM yjs_updates", [], |row| row.get(0))
            .expect("count"))
    })
}

/// What the feed's seed answers for the note: `Unchanged` when its body is the file's text.
fn seed(db: &Db, id: &str, file: &FileNote<'_>) -> FeedOutcome {
    let converter = converter();
    run(db, |conn| {
        Ok(external_feed::seed_body_if_empty(
            conn,
            &converter,
            input(id, file),
            DEVICE,
            NOW,
        ))
    })
    .expect("a seed")
}

#[test]
fn new_files_get_the_notes_and_bodies_the_one_file_path_gives_them() {
    let (plan, log, rich) = (
        file("Work/Plan.md", PLAN),
        file("Log.md", LOG),
        file(RICH_PATH, RICH),
    );
    let together = note_identity_support::open("together");
    let bodies = [
        body("n1", &plan, DEVICE),
        body("n2", &log, DEVICE),
        body("n3", &rich, DEVICE),
    ];
    let files = [
        NewFileNote {
            file: plan,
            id: "n1",
            body: &bodies[0],
        },
        NewFileNote {
            file: log,
            id: "n2",
            body: &bodies[1],
        },
        NewFileNote {
            file: rich,
            id: "n3",
            body: &bodies[2],
        },
    ];
    assert_eq!(adopt_together(&together, &files), [true, true, true]);
    // Each side root holds something, so the comparison below covers it.
    let roots = stored_doc(&together, "n3");
    for root in [
        "markdownSource",
        "criticMarkupMarks",
        "linkReferenceDefinitions",
        "linkReferenceUsages",
        "writingAlternatives",
    ] {
        assert!(
            roots
                .get(root)
                .is_some_and(|v| v != &json!([]) && v != &json!({})),
            "{root} is empty: {roots}"
        );
    }

    let alone = note_identity_support::open("alone");
    for (file, id) in [(plan, "n1"), (log, "n2"), (rich, "n3")] {
        assert_eq!(
            note_identity_support::adopt(&alone, file, id),
            Adopted::Created(id.to_owned())
        );
        assert_eq!(seed(&alone, id, &file), FeedOutcome::Fed);
    }

    let queued = |db: &Db| outbox(db);
    assert_eq!(queued(&together), queued(&alone));
    for (file, id) in [(plan, "n1"), (log, "n2"), (rich, "n3")] {
        let (mut a, mut b) = (payload(&together, id), payload(&alone, id));
        // The clock and the stamps each write takes; everything else is the same.
        for p in [&mut a, &mut b] {
            p.as_object_mut().unwrap().remove("clock");
        }
        assert_eq!(a, b, "{id}");
        assert_eq!(a["title"], json!(file.title));
        assert_eq!(stored_doc(&together, id), stored_doc(&alone, id), "{id}");
        assert_eq!(seed(&together, id, &file), FeedOutcome::Unchanged, "{id}");
    }
}

#[test]
fn a_file_a_live_note_without_a_row_may_be_is_left_to_the_one_file_path() {
    let db = note_identity_support::open("claimed");
    pulled(
        &db,
        "pulled1",
        &json!({
            "title": "Plan",
            "content": "",
            "fileType": "markdown",
            "folderPath": "Work",
            "clock": {"device-b": 1},
            "createdAt": "2025-01-01T00:00:00.000Z",
            "modifiedAt": "2025-01-01T00:00:00.000Z",
        }),
    );
    let (plan, log) = (file("Work/Plan.md", PLAN), file("Log.md", LOG));
    let bodies = [body("n1", &plan, DEVICE), body("n2", &log, DEVICE)];
    let files = [
        NewFileNote {
            file: plan,
            id: "n1",
            body: &bodies[0],
        },
        NewFileNote {
            file: log,
            id: "n2",
            body: &bodies[1],
        },
    ];
    assert_eq!(adopt_together(&db, &files), [false, true]);
    assert_eq!(note_count(&db), 2);
    // Alone, the file is the pulled note: no second id.
    assert_eq!(
        note_identity_support::adopt(&db, plan, "n3"),
        Adopted::Existing("pulled1".to_owned())
    );
}

#[test]
fn beside_electron_s_database_a_vault_that_mints_nothing_creates_nothing_together() {
    let db = note_identity_support::open("electron");
    let plan = FileNote {
        electron_db_beside: true,
        ..file("Plan.md", PLAN)
    };
    let log = FileNote {
        electron_db_beside: true,
        ..file("Log.md", LOG)
    };
    let bodies = [body("n1", &plan, DEVICE), body("n2", &log, DEVICE)];
    let files = [
        NewFileNote {
            file: plan,
            id: "n1",
            body: &bodies[0],
        },
        NewFileNote {
            file: log,
            id: "n2",
            body: &bodies[1],
        },
    ];
    assert!(!run(&db, |conn| identity::mints_beside_electron(conn)));
    assert_eq!(adopt_together(&db, &files), [false, false]);
    assert_eq!(note_count(&db), 0);
    assert!(outbox(&db).is_empty());
}

#[test]
fn a_body_authored_under_another_client_id_is_not_stored() {
    let db = note_identity_support::open("client");
    let plan = file("Plan.md", PLAN);
    let other = body("n1", &plan, "device-z");
    let files = [NewFileNote {
        file: plan,
        id: "n1",
        body: &other,
    }];
    assert_eq!(adopt_together(&db, &files), [false]);
    assert_eq!(note_count(&db), 0);
}

#[test]
fn a_body_authored_for_another_note_is_not_stored() {
    let db = note_identity_support::open("other-note");
    let plan = file("Plan.md", PLAN);
    let other = body("n1", &plan, DEVICE);
    let files = [NewFileNote {
        file: plan,
        id: "n2",
        body: &other,
    }];
    assert_eq!(adopt_together(&db, &files), [false]);
    assert_eq!(note_count(&db), 0);
}

/// A crash after the batch's transaction and before the rows: the next open's batch, with
/// ids minted anew, creates nothing, and each file alone adopts the note it got.
#[test]
fn a_batch_a_crash_left_without_rows_is_adopted_again_not_created_twice() {
    let db = note_identity_support::open("crashed");
    let (plan, log) = (file("Work/Plan.md", PLAN), file("Log.md", LOG));
    let first = [body("n1", &plan, DEVICE), body("n2", &log, DEVICE)];
    let files = [
        NewFileNote {
            file: plan,
            id: "n1",
            body: &first[0],
        },
        NewFileNote {
            file: log,
            id: "n2",
            body: &first[1],
        },
    ];
    assert_eq!(adopt_together(&db, &files), [true, true]);
    let queued = outbox(&db);

    let again = [body("n3", &plan, DEVICE), body("n4", &log, DEVICE)];
    let files = [
        NewFileNote {
            file: plan,
            id: "n3",
            body: &again[0],
        },
        NewFileNote {
            file: log,
            id: "n4",
            body: &again[1],
        },
    ];
    assert_eq!(adopt_together(&db, &files), [false, false]);
    assert_eq!(note_count(&db), 2);
    assert_eq!(outbox(&db), queued);
    for (file, id, fresh) in [(plan, "n1", "n3"), (log, "n2", "n4")] {
        assert_eq!(
            note_identity_support::adopt(&db, file, fresh),
            Adopted::Existing(id.to_owned())
        );
    }
    assert_eq!(note_count(&db), 2);
}

#[test]
fn an_error_in_the_batch_writes_none_of_it() {
    let db = note_identity_support::open("atomic");
    let (plan, log) = (file("Plan.md", PLAN), file("Log.md", LOG));
    let bodies = [body("n1", &plan, DEVICE), body("n2", &log, DEVICE)];
    let files = [
        NewFileNote {
            file: plan,
            id: "n1",
            body: &bodies[0],
        },
        // An id another note has: its create fails after the first note's was written.
        NewFileNote {
            file: log,
            id: "n2",
            body: &bodies[1],
        },
    ];
    create(&db, "n2", "Other", None);
    clear_outbox(&db);
    let answer = run(&db, |conn| Ok(adopt_new(conn, &files, DEVICE, NOW)));
    assert!(answer.is_err());
    assert_eq!(note_count(&db), 1);
    assert!(outbox(&db).is_empty());
    assert_eq!(count_updates(&db), 0);
}

#[test]
fn a_text_the_seed_would_not_take_has_no_first_body() {
    let large = "x".repeat(2 * 1024 * 1024);
    let file = FileNote {
        body: &large,
        ..file("Big.md", "")
    };
    assert!(external_feed::first_body(&converter(), input("n1", &file), DEVICE).is_none());
}

/// A found file's properties and aliases go in with its dates, alone and together (#3547): the
/// record's one write carries the file's `modifiedAt`, so the push it queues does too, and its
/// values are the baseline a later outside edit is measured against.
#[test]
fn a_new_files_properties_and_aliases_go_in_with_its_dates_in_one_write() {
    let values = json!({ "status": "Draft" }).as_object().cloned().unwrap();
    // `Plan` is the title, which a stored list never holds.
    let names = ["Roadmap".to_owned(), "Plan".to_owned()];
    let dated = |path| FileNote {
        properties: Some(&values),
        aliases: Some(&names),
        ..file(path, PLAN)
    };
    let alone = note_identity_support::open("dated-alone");
    assert_eq!(
        note_identity_support::adopt(&alone, dated("Plan.md"), "n1"),
        Adopted::Created("n1".to_owned())
    );
    let together = note_identity_support::open("dated-together");
    let (plan, log) = (dated("Plan.md"), file("Log.md", LOG));
    let bodies = [body("n1", &plan, DEVICE), body("n2", &log, DEVICE)];
    let files = [
        NewFileNote {
            file: plan,
            id: "n1",
            body: &bodies[0],
        },
        NewFileNote {
            file: log,
            id: "n2",
            body: &bodies[1],
        },
    ];
    assert_eq!(adopt_together(&together, &files), [true, true]);
    for db in [&alone, &together] {
        let note = payload(db, "n1");
        assert_eq!(note["modifiedAt"], "2023-11-14T22:21:40.000Z", "{note}");
        assert_eq!(note["properties"], json!({ "status": "Draft" }), "{note}");
        assert_eq!(note["aliases"], json!(["Roadmap"]), "{note}");
        assert_eq!(note["clock"], json!({ DEVICE: 1 }), "{note}");
        assert_eq!(outbox(db)[0], ("create".to_owned(), "n1".to_owned()));
        // The baseline: a key the file dropped leaves the record, where a fill would keep it.
        let after = json!({ "owner": "Kaan" }).as_object().cloned().unwrap();
        run(db, |conn| {
            properties::taken(conn, "n1", None, after, DEVICE, NOW).map(drop)
        });
        assert_eq!(payload(db, "n1")["properties"], json!({ "owner": "Kaan" }));
    }
    assert_eq!(payload(&together, "n2").get("aliases"), None);
}

/// Makes the project `Work` (id `p-work`) and forgets the row its create queued, so the
/// outbox holds only what the files' notes queue.
fn work_project(db: &Db) {
    let project = NewProject {
        id: Some("p-work"),
        name: "Work",
        description: None,
        color: None,
        icon: None,
        statuses: None,
    };
    run(db, |conn| {
        projects::create(conn, &project, DEVICE, NOW).map(drop)
    });
    clear_outbox(db);
}

/// `(item type, item id)` of each of `Work`'s links.
fn work_links(db: &Db) -> Vec<(String, String)> {
    let links = run(db, |conn| projects::links(conn, "p-work"));
    links
        .into_iter()
        .map(|link| (link.item_type, link.item_id))
        .collect()
}

fn note_link(id: &str) -> (String, String) {
    ("note".to_owned(), id.to_owned())
}

fn upsert(id: &str) -> (String, String) {
    ("upsert".to_owned(), id.to_owned())
}

/// A found file's `project` property makes its note a member of the project in the note's one
/// write, as desktop derives membership from the file (`note-sync.ts` `syncCanonicalMetadata`).
#[test]
fn a_new_files_project_property_links_its_note_to_the_project() {
    let db = note_identity_support::open("project-link");
    work_project(&db);
    let values = json!({ "project": "Work" }).as_object().cloned().unwrap();
    let plan = FileNote {
        properties: Some(&values),
        ..file("Plan.md", PLAN)
    };
    assert_eq!(
        note_identity_support::adopt(&db, plan, "n1"),
        Adopted::Created("n1".to_owned())
    );
    assert_eq!(work_links(&db), [note_link("n1")]);
    let queued = outbox(&db);
    assert_eq!(
        queued.iter().filter(|row| row.1 == "n1").count(),
        1,
        "{queued:?}"
    );
    assert!(queued.contains(&upsert("p-work")), "{queued:?}");
    assert_eq!(
        payload(&db, "n1")["properties"],
        json!({ "project": "Work" })
    );
}

#[test]
fn a_project_name_no_project_has_links_nothing_and_still_creates_the_note() {
    let db = note_identity_support::open("project-none");
    work_project(&db);
    let values = json!({ "project": "Nowhere" })
        .as_object()
        .cloned()
        .unwrap();
    let plan = FileNote {
        properties: Some(&values),
        ..file("Plan.md", PLAN)
    };
    assert_eq!(
        note_identity_support::adopt(&db, plan, "n1"),
        Adopted::Created("n1".to_owned())
    );
    assert!(work_links(&db).is_empty());
    assert_eq!(outbox(&db), [("create".to_owned(), "n1".to_owned())]);
}

#[test]
fn a_batch_of_new_files_links_each_note_to_its_project() {
    let db = note_identity_support::open("project-batch");
    work_project(&db);
    let values = json!({ "project": ["Work"] }).as_object().cloned().unwrap();
    let (plan, log) = (
        FileNote {
            properties: Some(&values),
            ..file("Plan.md", PLAN)
        },
        FileNote {
            properties: Some(&values),
            ..file("Log.md", LOG)
        },
    );
    let bodies = [body("n1", &plan, DEVICE), body("n2", &log, DEVICE)];
    let files = [
        NewFileNote {
            file: plan,
            id: "n1",
            body: &bodies[0],
        },
        NewFileNote {
            file: log,
            id: "n2",
            body: &bodies[1],
        },
    ];
    assert_eq!(adopt_together(&db, &files), [true, true]);
    let mut links = work_links(&db);
    links.sort();
    assert_eq!(links, [note_link("n1"), note_link("n2")]);
    // Each note also queues its body's `crdt-update`; the record and the project go up once.
    let queued = outbox(&db);
    for (op, id) in [("create", "n1"), ("create", "n2"), ("upsert", "p-work")] {
        let wanted = (op.to_owned(), id.to_owned());
        assert_eq!(
            queued.iter().filter(|row| **row == wanted).count(),
            1,
            "{id}: {queued:?}"
        );
    }
}

/// Chapter 13 §13.7.1.2: a sender that knows the note's names sends `[]` when it has none, and
/// one that did not read them leaves the key out.
#[test]
fn a_note_created_with_no_names_states_an_empty_alias_list() {
    let none: [String; 0] = [];
    let db = note_identity_support::open("aliases-empty");
    let known = FileNote {
        aliases: Some(&none),
        ..file("Plan.md", PLAN)
    };
    assert_eq!(
        note_identity_support::adopt(&db, known, "n1"),
        Adopted::Created("n1".to_owned())
    );
    assert_eq!(payload(&db, "n1")["aliases"], json!([]));
    assert_eq!(
        note_identity_support::adopt(&db, file("Log.md", LOG), "n2"),
        Adopted::Created("n2".to_owned())
    );
    assert_eq!(payload(&db, "n2").get("aliases"), None);
    create(&db, "n3", "Notes", None);
    assert_eq!(payload(&db, "n3")["aliases"], json!([]));
}
