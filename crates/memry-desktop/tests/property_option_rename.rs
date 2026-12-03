//! A renamed select, multi-select or status option reaches the notes holding it (#3517, Kaan,
//! 2 Dec): Electron renamed it in the definition only, so those notes stopped matching it
//! (`vault/property-definitions.ts:309-314`, `:646-669`). Run as the command runs it, under the
//! running vault tier with `NotesIdentity` and the note index: the definition's rename
//! (`PropertyDefinitions::rename_option`), then the queue on its own thread
//! (`option_rename::spawn`), and the next open's resume. A second device takes the rewritten
//! note record through the sync apply and its write-back, beside an edit of its own.

use std::sync::{Arc, Mutex};

use memry_core::api::vault::Vault as CoreVault;
use memry_core::domain::property_admin::option_renames::OptionRenameJob;
use memry_core::markdown::frontmatter::{YamlValue, parse_markdown_note};
use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::option_rename::{self, OptionRenameError, run_queued};
use memry_desktop::notes::property_definitions::{
    DefinitionType, DefinitionsError, PropertyDefinitions,
};
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::OpenVault;
use memry_desktop::vault::consumer::Applied;
use serde_json::{Value, json};

use crate::index_support::until;
use crate::notes_outside_aliases::id_at;
use crate::notes_tag_rename::{clear_outbox, upserts};
use crate::property_definitions::{input, option};
use crate::vault_env::{Env, env, indexed};

const PLAN: &str = "---\nStage: Draft\nLabels:\n  - Draft\n  - x\n---\nPlan body\n";
const DONE: &str = "---\nStage: Done\n---\nDone body\n";
const PLAIN: &str = "---\ntags: [a]\nOwner: kaan\n---\nPlain\n";
const NEAR: &str = "---\nLabels: [x, Draft]\nStage: Drafted\n---\nNear\n";
const DAY_PATH: &str = "journal/2026-01-01.md";
const DAY: &str = "---\nStage: Draft\n---\nA day\n";

pub(crate) struct Device {
    pub(crate) e: Env,
    pub(crate) notes: Arc<NotesService>,
    index: Arc<NoteIndex>,
    pub(crate) store: Arc<dyn SecureStore>,
}

impl Device {
    pub(crate) fn open(&self) -> OpenVault {
        self.e.session.current().expect("open")
    }

    pub(crate) fn definitions(&self) -> PropertyDefinitions {
        PropertyDefinitions::open(&self.open(), self.store.clone()).unwrap()
    }

    pub(crate) fn id(&self, path: &str) -> String {
        id_at(&self.e, path)
    }

    /// Renames the option as `notes_rename_property_option` does, and waits for its thread.
    pub(crate) fn rename(&self, name: &str, old: &str, new: &str) -> Option<OptionRenameJob> {
        let job = self.definitions().rename_option(name, old, new).unwrap();
        if job.is_some() {
            let spawned = option_rename::spawn(self.open(), self.notes.clone(), self.index.clone());
            spawned.expect("a thread").join().unwrap();
        }
        job
    }

    pub(crate) fn queued(&self) -> Vec<OptionRenameJob> {
        self.definitions().option_renames().unwrap()
    }

    /// The note's or the day's record, as its payload holds it.
    fn record(&self, id: &str) -> Value {
        payload(&self.e.core(), id)
    }

    /// The option values the definition lists.
    pub(crate) fn options(&self, name: &str) -> Vec<String> {
        let views = self.definitions().list().unwrap();
        let view = views.into_iter().find(|v| v.name == name).expect(name);
        let options: Value = serde_json::from_str(&view.options.unwrap()).unwrap();
        options
            .as_array()
            .unwrap()
            .iter()
            .map(|o| o["value"].as_str().unwrap().to_owned())
            .collect()
    }

    /// The value the file's frontmatter holds under `name`.
    fn value(&self, path: &str, name: &str) -> YamlValue {
        let parsed = parse_markdown_note(&self.e.read(path)).unwrap();
        let YamlValue::Map(map) = parsed.frontmatter else {
            panic!("{path} has no frontmatter map");
        };
        map.get(name).cloned().unwrap_or(YamlValue::Null)
    }
}

fn payload(core: &CoreVault, id: &str) -> Value {
    let id = id.to_owned();
    core.db_handle()
        .call_blocking(move |conn| {
            let raw: String = conn
                .query_row(
                    "SELECT payload FROM sync_items \
                     WHERE item_id = ?1 AND item_type IN ('note', 'journal')",
                    [id],
                    |row| row.get(0),
                )
                .unwrap();
            Ok(serde_json::from_str(&raw).unwrap())
        })
        .unwrap()
}

fn texts(items: &[&str]) -> YamlValue {
    YamlValue::seq(
        items
            .iter()
            .map(|t| YamlValue::String((*t).to_owned()))
            .collect(),
    )
}

/// An open device holding `files`, each `Stage` and `Labels` read by the index, with `Stage` a
/// select (`Draft`, `Done`) and `Labels` a multi-select (`Draft`, `x`), and the queue resumed
/// at every open.
pub(crate) fn device(files: &[(&str, &str)]) -> Device {
    let store: Mutex<Option<Arc<dyn SecureStore>>> = Mutex::default();
    let mut e = env(|s| {
        *store.lock().unwrap() = Some(s.clone());
        Some(NotesIdentity::new(s))
    });
    for (path, text) in files {
        e.write(path, text);
    }
    let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&e.session);
    let store = store.into_inner().unwrap().unwrap();
    // A delete unlinks the file: the tests never use the OS trash.
    let notes = NotesService::with_trash(e.tier.clone(), store.clone(), |path| {
        std::fs::remove_file(path).map_err(|error| error.to_string())
    });
    option_rename::register_resume(&notes, &index, &e.session);
    e.open();
    e.facts_until(indexed);
    let device = Device {
        e,
        notes,
        index,
        store,
    };
    let holding = |name: &str| {
        let key = format!("\n{name}:");
        files.iter().filter(|(_, t)| t.contains(&key)).count()
    };
    let search = device.open().search;
    until("the index read every Stage and Labels", || {
        ["Stage", "Labels"].iter().all(|name| {
            let held = search.notes_holding_properties(vec![(*name).to_owned()]);
            held.unwrap().len() == holding(name)
        })
    });
    // The index learns a read property's type and writes it into `properties.md`; let it land
    // first, so the definitions below are the last word on both.
    let definitions = device.definitions();
    until("the index learned the types", || {
        let types = definitions.types().unwrap();
        ["Stage", "Labels"]
            .iter()
            .all(|name| holding(name) == 0 || types.contains_key(*name))
    });
    let mut stage = input("Stage", Some(DefinitionType::Select));
    stage.options = Some(vec![option("Draft", "violet"), option("Done", "green")]);
    definitions.create(stage).unwrap();
    let mut labels = input("Labels", Some(DefinitionType::Multiselect));
    labels.options = Some(vec![option("Draft", "sky"), option("x", "rose")]);
    definitions.create(labels).unwrap();
    device
}

#[test]
fn renaming_an_option_rewrites_exactly_the_notes_holding_it() {
    let d = device(&[
        ("Plan.md", PLAN),
        ("Done.md", DONE),
        ("Plain.md", PLAIN),
        ("Near.md", NEAR),
        (DAY_PATH, DAY),
    ]);
    let [plan, done, plain, near, day] =
        ["Plan.md", "Done.md", "Plain.md", "Near.md", DAY_PATH].map(|p| d.id(p));
    clear_outbox(&d.e);

    let job = d.rename("Stage", "Draft", "Ready");
    assert!(job.is_some());
    assert_eq!(d.queued(), [], "the job is cleared once its notes followed");

    // The notes holding the old option take the new one in place; nothing else in them moves.
    assert_eq!(
        d.e.read("Plan.md"),
        PLAN.replace("Stage: Draft", "Stage: Ready")
    );
    assert_eq!(d.e.read(DAY_PATH), DAY.replace("Draft", "Ready"));
    // A note holding another option, another property or a longer value is not written.
    assert_eq!(d.e.read("Done.md"), DONE);
    assert_eq!(d.e.read("Plain.md"), PLAIN);
    assert_eq!(d.e.read("Near.md"), NEAR);
    // They still match the definition, and their records carry the new value to every device.
    assert_eq!(d.options("Stage"), ["Ready", "Done"]);
    assert_eq!(d.record(&plan)["properties"]["Stage"], json!("Ready"));
    assert_eq!(d.record(&day)["properties"]["Stage"], json!("Ready"));
    assert_eq!(upserts(&d.e, &plan), 1);
    for untouched in [&done, &plain, &near] {
        assert_eq!(upserts(&d.e, untouched), 0, "{untouched}");
    }

    // A multi-select replaces the entry, wherever it sits in the list.
    d.rename("Labels", "Draft", "Ready");
    assert_eq!(d.value("Plan.md", "Labels"), texts(&["Ready", "x"]));
    assert_eq!(d.value("Near.md", "Labels"), texts(&["x", "Ready"]));
    assert_eq!(
        d.value("Near.md", "Stage"),
        YamlValue::String("Drafted".into())
    );
    assert_eq!(d.options("Labels"), ["Ready", "x"]);
    assert_eq!(d.e.read("Plain.md"), PLAIN);

    // Run again, the queue changes nothing.
    let before = d.e.read("Plan.md");
    assert!(
        run_queued(&d.open(), &d.notes, &|| false)
            .unwrap()
            .is_empty()
    );
    assert_eq!(d.e.read("Plan.md"), before);
}

#[test]
fn a_rename_stopped_after_its_first_note_is_finished_by_the_next_open_writing_nothing_twice() {
    let paths = ["A.md", "B.md", "C.md"];
    let files = paths.map(|p| (p, "---\nStage: Draft\n---\nBody\n"));
    let mut d = device(&files);
    let originals = paths.map(|p| d.e.read(p));
    let changed = |d: &Device| -> Vec<usize> {
        (0..paths.len())
            .filter(|at| d.e.read(paths[*at]) != originals[*at])
            .collect()
    };

    // Queued and the definition renamed, as the command leaves it, then stopped mid-run.
    let job = d
        .definitions()
        .rename_option("Stage", "Draft", "Ready")
        .unwrap();
    assert!(job.is_some());
    let stopped = run_queued(&d.open(), &d.notes, &|| !changed(&d).is_empty());
    assert!(
        matches!(stopped, Err(OptionRenameError::Stopped)),
        "{stopped:?}"
    );
    let [first] = changed(&d)[..] else {
        panic!("one note written before the stop: {:?}", changed(&d));
    };
    let first_text = d.e.read(paths[first]);
    assert_eq!(d.queued().len(), 1, "the job stays queued");
    clear_outbox(&d.e);

    // The watcher has reported the first note's write before the close: its events come in
    // order, and a file written now is reported after it.
    d.e.watcher_live();
    d.e.close();
    d.e.drain();
    d.e.open();
    until("the next open finished the rename", || {
        d.queued().is_empty()
    });

    for path in paths {
        assert_eq!(d.e.read(path), "---\nStage: Ready\n---\nBody\n", "{path}");
    }
    assert_eq!(d.e.read(paths[first]), first_text);
    assert_eq!(
        upserts(&d.e, &d.id(paths[first])),
        0,
        "the first note was written once"
    );
}

#[test]
fn renaming_an_option_onto_one_the_definition_lists_is_refused_and_queues_nothing() {
    let d = device(&[("Plan.md", PLAN), ("Done.md", DONE)]);
    let refused = d.definitions().rename_option("Stage", "Draft", "Done");
    assert!(
        matches!(&refused, Err(DefinitionsError::OptionExists(label)) if label == "Done"),
        "{refused:?}"
    );
    assert_eq!(d.options("Stage"), ["Draft", "Done"]);
    assert_eq!(d.queued(), []);
    assert!(
        run_queued(&d.open(), &d.notes, &|| false)
            .unwrap()
            .is_empty()
    );
    assert_eq!(d.e.read("Plan.md"), PLAN);
    assert_eq!(d.e.read("Done.md"), DONE);

    // A refused rename takes back only its own job: one queued before it stays at the head.
    let queued = d.definitions().rename_option("Stage", "Draft", "Ready");
    let queued = queued.unwrap().expect("queued");
    let refused = d.definitions().rename_option("Stage", "Ready", "Done");
    assert!(matches!(refused, Err(DefinitionsError::OptionExists(_))));
    assert_eq!(d.queued(), [queued]);
}

#[test]
fn a_rename_that_did_not_land_rewrites_nothing() {
    let d = device(&[("Plan.md", PLAN)]);
    // No such option: nothing is queued.
    assert_eq!(d.rename("Stage", "Gone", "Ready"), None);
    assert_eq!(d.rename("Stage", "Draft", "Draft"), None);
    assert_eq!(d.queued(), []);
    // A job left queued while the definition still lists the old option (its definition write
    // never landed) is dropped, and the notes keep their value.
    let records = d.open().vault.property_definition_records(d.store.clone());
    let stale = OptionRenameJob {
        property: "Stage".into(),
        from: "Draft".into(),
        to: "Ready".into(),
    };
    records.unwrap().begin_option_rename(&stale).unwrap();
    assert!(
        run_queued(&d.open(), &d.notes, &|| false)
            .unwrap()
            .is_empty()
    );
    assert_eq!(d.queued(), []);
    assert_eq!(d.e.read("Plan.md"), PLAN);
}

/// Device B holds `Plan.md` as a pulled record of A's note, its file written after it and
/// adopted.
fn second_device(a: &Device, plan: &str) -> Env {
    let (mut b, _store) = crate::notes_outside_tags::opened();
    b.watcher_live();
    pull(
        &b,
        plan,
        &pulled(&a.record(plan), "2025-01-01T00:00:00.000Z"),
        1,
    );
    b.write("Plan.md", PLAN);
    b.facts_until(|f| matches!(f, Applied::Added { path, .. } if path == "Plan.md"));
    assert_eq!(id_at(&b, "Plan.md"), plan, "B adopted A's note");
    b
}

/// The payload a pull of `Plan.md` brings B, with the properties and the clock of A's record.
fn pulled(a_record: &Value, modified_at: &str) -> Value {
    json!({
        "title": "Plan",
        "content": "Plan body\n",
        "fileType": "markdown",
        "folderPath": null,
        "properties": a_record["properties"],
        "clock": a_record["clock"],
        "createdAt": "2025-01-01T00:00:00.000Z",
        "modifiedAt": modified_at,
    })
}

/// Applies `payload` as a pulled record of the note `id`, as the sync apply does.
fn pull(b: &Env, id: &str, payload: &Value, cursor: i64) {
    let record = InboundRecord {
        item_type: "note".to_owned(),
        item_id: id.to_owned(),
        payload_json: payload.to_string(),
        server_cursor: Some(cursor),
        signer_device_id: Some("device-a".to_owned()),
        updated_at: 1_760_000_000_000 + cursor,
        deleted_at: None,
    };
    b.core()
        .db_handle()
        .call_blocking(move |conn| sync_items::apply_remote(conn, &record, 1_760_000_000_000))
        .unwrap();
}

#[test]
fn another_device_takes_the_new_label_beside_its_own_edit() {
    let a = device(&[("Plan.md", PLAN)]);
    let plan = a.id("Plan.md");
    let mut b = second_device(&a, &plan);

    // B edits the note's body while A renames the option.
    let edited = PLAN.replace("Plan body", "Plan body\nB's line");
    b.write("Plan.md", &edited);
    b.facts_until(|f| matches!(f, Applied::Changed { path, .. } if path == "Plan.md"));
    a.rename("Stage", "Draft", "Ready");
    assert_eq!(a.record(&plan)["properties"]["Stage"], json!("Ready"));

    // The sync observer marks the applied note and schedules its write-back (`sync/disk.rs`).
    pull(
        &b,
        &plan,
        &pulled(&a.record(&plan), "2999-01-01T00:00:00.000Z"),
        2,
    );
    b.core().note_files().mark_pulled(&plan, None).unwrap();
    b.tier.schedule(&plan);
    until("B's file takes the new label", || {
        b.read("Plan.md").contains("Stage: Ready")
    });
    let text = b.read("Plan.md");
    assert!(text.contains("B's line"), "B's edit is kept:\n{text}");
    assert_eq!(text, edited.replace("Stage: Draft", "Stage: Ready"));
}
