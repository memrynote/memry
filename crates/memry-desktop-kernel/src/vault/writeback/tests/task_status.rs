use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Map, json};

use super::schedule::{WAIT, real};
use super::{Fixture, Keep, Outcome, fixture};
use crate::notes::property_definitions::{EnsuredType, PropertyDefinitions};
use crate::tasks::contract::TaskUpdateInput;
use crate::tasks::project_contract::ProjectCreateInput;
use crate::tasks::service::TasksService;
use crate::tasks::write_contract::TaskCreateInput;
use crate::vault::hash::content_hash;
use crate::vault::writeback::reconcile;

mod interleaving;

const OLD: &str = "---\nStatus: Not started\n---\nThe author's body.\n";

/// Leave a real desktop task status pending without starting the background follower.
pub(super) fn pending() -> (Fixture, String, String, String) {
    let mut f = fixture();
    let types = f
        .vault
        .property_definition_records(f.store.clone())
        .unwrap();
    PropertyDefinitions::new(f.root.clone(), types, None)
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    let id = f.adopt("Plan.md", OLD);
    let values = Map::from_iter([("Status".to_owned(), json!("Not started"))]);
    f.writer.file_properties_taken(&id, None, values).unwrap();
    let tasks = TasksService::new(f.vault.task_store(&f.store).unwrap());
    let project = tasks
        .create_project(ProjectCreateInput {
            name: "Work".into(),
            ..Default::default()
        })
        .unwrap()
        .mutation
        .project
        .unwrap()
        .project
        .id;
    let task = tasks
        .create(TaskCreateInput {
            title: "A".into(),
            project_id: project.clone(),
            status_id: Some(format!("{project}-in-progress")),
            source_note_id: Some(id.clone()),
            ..Default::default()
        })
        .unwrap()
        .mutation
        .task
        .unwrap()
        .task
        .id;
    let owed = f.vault.note_files().owed_task_status(&id).unwrap().unwrap();
    assert_eq!(owed.value.as_deref(), Some("In Progress"));
    assert_eq!(f.read("Plan.md"), OLD);
    (f, id, project, task)
}

#[test]
fn open_reconcile_recovers_a_header_with_no_body_change_and_the_next_open_is_quiet() {
    let (mut f, id, _, _) = pending();
    for first in [true, false] {
        f = f.restart();
        assert!(f.behind().is_empty(), "the body must not trigger a pass");
        assert_eq!(f.vault.note_files().owes_task_status(&id).unwrap(), first);
        let (writeback, mut failures) = real(&mut f);
        reconcile(&f.pass, &writeback, &Default::default(), &|| false);
        assert!(writeback.flush(WAIT));
        writeback.stop();
        assert!(failures.try_recv().is_err());
        assert_eq!(f.read("Plan.md"), OLD.replace("Not started", "In Progress"));
        assert!(!f.vault.note_files().owes_task_status(&id).unwrap());
        assert_eq!(f.facts().is_empty(), !first);
    }
}

#[test]
fn status_projection_decides_after_the_other_file_writer_releases_the_lane() {
    let (f, id, _, _) = pending();
    let db = f.vault.db_handle();
    let other_writer = f.rows.lane_of(f.pass.session).unwrap();
    std::thread::scope(|scope| {
        let (started, waiting) = mpsc::channel();
        let pass = &f.pass;
        let by_id = id.as_str();
        let job = scope.spawn(move || {
            started.send(()).unwrap();
            pass.run(by_id)
        });
        waiting.recv().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while f.rows.waiting() == 0 {
            assert!(
                Instant::now() < deadline,
                "writeback did not wait for the row lane"
            );
            std::thread::yield_now();
        }
        // The pass cannot inspect file or record until the row lane is available.
        db.call_blocking(|db| {
            memry_core::domain::properties::set(
                db,
                "note",
                &id,
                "Status",
                json!("Done"),
                "newer",
                2,
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
        drop(other_writer);
        assert!(matches!(job.join().unwrap(), Outcome::Wrote { .. }));
    });
    assert_eq!(f.read("Plan.md"), OLD.replace("Not started", "Done"));
    assert!(
        f.vault
            .note_files()
            .owed_task_statuses()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_new_generation_with_the_same_value_invalidates_the_staged_rename() {
    let (f, id, project, task) = pending();
    let tasks = TasksService::new(f.vault.task_store(&f.store).unwrap());
    let files = f.vault.note_files();
    let first = files.owed_task_status(&id).unwrap().unwrap();
    let outcome = f.pass.run_checked(&id, &mut || {
        // Both writes land after staging. A check of the value alone would accept stale work.
        for status in ["todo", "in-progress"] {
            let result = tasks
                .update(TaskUpdateInput {
                    id: task.clone(),
                    status_id: Some(Some(format!("{project}-{status}"))),
                    ..Default::default()
                })
                .unwrap();
            assert!(result.mutation.success);
        }
    });
    assert_eq!(outcome, Outcome::Kept(Keep::FileChanged));
    assert_eq!(f.read("Plan.md"), OLD);
    assert_eq!(f.hash_of("Plan.md"), Some(content_hash(OLD)));
    let latest = files.owed_task_status(&id).unwrap().unwrap();
    assert_eq!(latest.value, first.value);
    assert_ne!(latest, first);
    assert!(matches!(f.run(&id), Outcome::Wrote { .. }));
    assert_eq!(f.read("Plan.md"), OLD.replace("Not started", "In Progress"));
    assert!(!files.owes_task_status(&id).unwrap());
}

#[test]
fn an_external_replacement_while_the_status_writer_waits_survives() {
    let (f, id, _, _) = pending();
    let db = f.vault.db_handle();
    let external = "A different note.\n";
    let outcome = std::thread::scope(|scope| {
        let (staged, ready) = mpsc::channel();
        let (resume, blocked) = mpsc::channel();
        let pass = &f.pass;
        let note = id.as_str();
        let job = scope.spawn(move || {
            pass.run_checked(note, &mut || {
                staged.send(()).unwrap();
                blocked.recv_timeout(WAIT).unwrap();
            })
        });
        ready.recv_timeout(WAIT).unwrap();
        db.call_blocking(|_| {
            resume.send(()).unwrap();
            let deadline = Instant::now() + WAIT;
            while db.writers_waiting() == 0 {
                assert!(!job.is_finished() && Instant::now() < deadline);
                std::thread::yield_now();
            }
            f.write("outside.md", external);
            std::fs::rename(f.root.join("outside.md"), f.root.join("Plan.md")).unwrap();
            Ok(())
        })
        .unwrap();
        job.join().unwrap()
    });
    assert_eq!(f.read("Plan.md"), external);
    assert_eq!(outcome, Outcome::Kept(Keep::FileChanged));
    assert_eq!(f.hash_of("Plan.md"), Some(content_hash(OLD)));
    assert!(f.vault.note_files().owes_task_status(&id).unwrap());
}

#[test]
fn a_pull_cannot_bypass_a_note_lock_for_pending_status() {
    pull_with_deferred_status(true);
}

#[test]
fn a_pull_cannot_bypass_path_exclusion_for_pending_status() {
    pull_with_deferred_status(false);
}

fn pull_with_deferred_status(locked: bool) {
    use crate::locks::{Locks, TargetKind};

    let (f, id, _, _) = pending();
    let files = f.vault.note_files();
    let read_only = || {
        std::fs::metadata(f.root.join("Plan.md"))
            .unwrap()
            .permissions()
            .readonly()
    };
    let set_lock = |locked| {
        let change = Locks::new(&f.root, &f.vault)
            .set(
                &f.rows,
                f.pass.session,
                TargetKind::Note,
                &id,
                locked,
                "device-b",
            )
            .unwrap();
        assert!(change.changed);
        assert_eq!(read_only(), locked);
    };
    f.writer
        .set_property(id.clone(), "Extra".into(), json!("remote").to_string())
        .unwrap();
    files.mark_pulled(&id, Some("Note")).unwrap();
    if locked {
        set_lock(true);
    } else {
        f.vault.excluded().set(|path| path == "Plan.md");
    }
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    let held = OLD.replace("Not started", "Not started\nExtra: remote");
    assert_eq!(f.read("Plan.md"), held);
    assert!(files.pulled_mark(&id).unwrap().is_none());
    assert!(files.owes_task_status(&id).unwrap());
    if locked {
        assert!(
            read_only(),
            "the pulled patch left the locked file writable"
        );
        set_lock(false);
    } else {
        f.vault.excluded().set(|_| false);
    }
    let outcome = f.run(&id);
    assert!(matches!(outcome, Outcome::Wrote { .. }), "{outcome:?}");
    assert_eq!(
        f.read("Plan.md"),
        held.replace("Not started", "In Progress")
    );
    assert!(!files.owes_task_status(&id).unwrap());
}

#[test]
fn a_late_ack_cannot_retire_a_newer_intent_with_the_same_output() {
    let (f, id, project, task) = pending();
    let files = f.vault.note_files();
    let first = files.owed_task_status(&id).unwrap().unwrap();
    let before = content_hash(OLD);
    let after = content_hash(&OLD.replace("Not started", "In Progress"));
    let tasks = TasksService::new(f.vault.task_store(&f.store).unwrap());
    for status in ["todo", "in-progress"] {
        tasks
            .update(TaskUpdateInput {
                id: task.clone(),
                status_id: Some(Some(format!("{project}-{status}"))),
                ..Default::default()
            })
            .unwrap();
    }
    let newer = files.owed_task_status(&id).unwrap().unwrap();
    assert_ne!(first, newer);
    assert!(
        files
            .prepare_task_status(&id, &newer, (&before, &after), Some(&json!("Not started")))
            .unwrap()
    );
    let values = Map::from_iter([("Status".to_owned(), json!("In Progress"))]);
    assert!(
        !files
            .task_status_landed(&id, &first, &after, values)
            .unwrap()
    );
    assert_eq!(files.owed_task_status(&id).unwrap(), Some(newer.clone()));
    assert!(
        files
            .task_status_commit(&id, "Plan.md", &newer, (&before, &after))
            .unwrap()
            .is_some()
    );
}

#[test]
fn a_reverted_task_does_not_hide_a_later_authored_status() {
    let (f, id, project, task) = pending();
    let files = f.vault.note_files();
    let intent_exists = || {
        f.vault
            .db_handle()
            .read_blocking(|db| {
                Ok(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM meta WHERE key = 'vault.task_status_write:' || ?1)",
                [&id],
                |row| row.get::<_, bool>(0),
            ).unwrap())
            })
            .unwrap()
    };
    let outcome = f.pass.run_checked(&id, &mut || {
        f.vault.excluded().set(|path| path == "Plan.md");
    });
    assert_eq!(outcome, Outcome::Kept(Keep::FileChanged));
    assert!(intent_exists());
    f.vault.excluded().set(|_| false);
    TasksService::new(f.vault.task_store(&f.store).unwrap())
        .update(TaskUpdateInput {
            id: task,
            status_id: Some(Some(format!("{project}-todo"))),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(f.run(&id), Outcome::Unchanged);
    assert!(!files.owes_task_status(&id).unwrap());
    let stale = intent_exists();
    let authored = OLD.replace("Not started", "In Progress");
    f.write("Plan.md", &authored);
    f.writer
        .observed_file_properties(
            &id,
            &content_hash(&authored),
            None,
            Map::from_iter([("Status".to_owned(), json!("In Progress"))]),
        )
        .unwrap();
    let record = files.listed_by_id(&id).unwrap().unwrap();
    assert_eq!(
        (stale, &record.properties["Status"]),
        (false, &json!("In Progress"))
    );
}

fn file_baseline(f: &Fixture, id: &str) -> serde_json::Value {
    let baseline: String = f
        .vault
        .db_handle()
        .read_blocking(|db| {
            Ok(db
                .query_row(
                    "SELECT value FROM meta WHERE key = 'note.file_properties:' || ?1",
                    [id],
                    |row| row.get(0),
                )
                .unwrap())
        })
        .unwrap();
    serde_json::from_str(&baseline).unwrap()
}

// A peer has seen this note and changed its whole property map. Use the real document
// resolver, then persist the same mark the desktop observer records after commit.
fn winning_pull(f: &Fixture, id: &str, properties: &serde_json::Value) {
    pull_note(f, id, "Note", properties);
}

fn pull_note(f: &Fixture, id: &str, title: &str, properties: &serde_json::Value) {
    use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
    use memry_core::sync::apply::apply_inbound;

    let files = f.vault.note_files();
    let before = files.placed(id).unwrap().unwrap().title;
    f.vault
        .db_handle()
        .call_blocking(|db| {
            let local = sync_items::load(db, "note", id)?.unwrap();
            let mut payload: serde_json::Value =
                serde_json::from_str(&local.payload.unwrap()).unwrap();
            let tick = payload["clock"]["peer"].as_u64().unwrap_or(0) + 1;
            payload["clock"]["peer"] = json!(tick);
            payload["title"] = json!(title);
            payload["properties"] = properties.clone();
            let record = InboundRecord {
                item_type: "note".into(),
                item_id: id.into(),
                payload_json: payload.to_string(),
                server_cursor: Some(local.server_cursor.unwrap_or(0) + 1),
                signer_device_id: Some("peer".into()),
                updated_at: local.updated_at + 1,
                deleted_at: None,
            };
            let tx = db.transaction().unwrap();
            assert_eq!(
                apply_inbound(&tx, &record, record.updated_at)?,
                ApplyOutcome::Applied
            );
            tx.commit().unwrap();
            Ok(())
        })
        .unwrap();
    let placed = files.placed(id).unwrap().unwrap();
    assert_eq!(placed.title, title);
    assert_eq!(json!(placed.properties), *properties);
    files.mark_pulled(id, Some(&before)).unwrap();
}

#[test]
fn a_winning_pull_removes_a_superseded_status() {
    superseding_pull(None);
}

#[test]
fn a_winning_pull_replaces_a_retyped_status() {
    superseding_pull(Some("Waiting"));
}

fn superseding_pull(retyped: Option<&str>) {
    let (mut f, id, _, _) = pending();
    let mut properties = json!({"Extra": "remote"});
    let mut header = String::new();
    if let Some(value) = retyped {
        let records = f
            .vault
            .property_definition_records(f.store.clone())
            .unwrap();
        PropertyDefinitions::new(f.root.clone(), records, None)
            .ensure("Status", EnsuredType::Select)
            .unwrap();
        properties["Status"] = json!(value);
        header = format!("Status: {value}\n");
    }
    winning_pull(&f, &id, &properties);
    let expected = OLD.replace("Status: Not started", &format!("{header}Extra: remote"));
    for first in [true, false] {
        f = f.restart();
        let files = f.vault.note_files();
        assert_eq!(files.pulled_mark(&id).unwrap().is_some(), first);
        if first {
            assert_eq!(files.owed_task_status(&id).unwrap().unwrap().value, None);
            assert!(files.conflicted_task_status(&id).unwrap().is_none());
        }
        let (writeback, mut failures) = real(&mut f);
        reconcile(&f.pass, &writeback, &Default::default(), &|| false);
        assert!(writeback.flush(WAIT));
        writeback.stop();
        assert!(failures.try_recv().is_err());
        assert_eq!(f.read("Plan.md"), expected);
        assert_eq!(f.hash_of("Plan.md"), Some(content_hash(&expected)));
        assert_eq!(file_baseline(&f, &id), properties);
        assert_eq!(
            json!(files.placed(&id).unwrap().unwrap().properties),
            properties
        );
        assert!(files.pulled_mark(&id).unwrap().is_none());
        assert!(!files.owes_task_status(&id).unwrap());
        assert_eq!(f.facts().is_empty(), !first);
    }
}

#[test]
fn a_concrete_pulled_status_waits_for_admission_across_reopen() {
    let (f, id, _, _) = pending();
    let properties = json!({"Status": "Done", "Extra": "remote"});
    winning_pull(&f, &id, &properties);
    f.vault.excluded().set(|path| path == "Plan.md");
    assert!(matches!(f.run(&id), Outcome::Wrote { .. }));
    let held = OLD.replace("Not started", "Not started\nExtra: remote");
    assert_eq!(f.read("Plan.md"), held);
    assert_eq!(
        file_baseline(&f, &id),
        json!({"Status": "Not started", "Extra": "remote"})
    );
    let f = f.restart();
    let files = f.vault.note_files();
    assert!(files.pulled_mark(&id).unwrap().is_none());
    let pending = files.owed_task_status(&id).unwrap().unwrap();
    assert_eq!(pending.value.as_deref(), Some("Done"));
    assert!(matches!(f.run(&id), Outcome::Wrote { .. }));
    let f = f.restart();
    assert_eq!(f.read("Plan.md"), held.replace("Not started", "Done"));
    assert_eq!(file_baseline(&f, &id), properties);
    assert!(!f.vault.note_files().owes_task_status(&id).unwrap());
    assert_eq!(f.run(&id), Outcome::Unchanged);
}

#[test]
fn a_winning_removal_does_not_erase_a_disputed_status() {
    let (f, id, authored) = disputed_status();
    winning_pull(&f, &id, &json!({"Extra": "remote"}));
    let f = f.restart();
    let files = f.vault.note_files();
    assert_eq!(files.owed_task_status(&id).unwrap().unwrap().value, None);
    assert!(matches!(f.run(&id), Outcome::Wrote { .. }));
    let f = f.restart();
    let files = f.vault.note_files();
    assert_eq!(
        f.read("Plan.md"),
        authored.replace("Extra: local", "Extra: remote")
    );
    assert_eq!(
        file_baseline(&f, &id),
        json!({"Status": "In Progress", "Extra": "remote"})
    );
    assert!(
        !files
            .placed(&id)
            .unwrap()
            .unwrap()
            .properties
            .contains_key("Status")
    );
    assert_eq!(
        files.conflicted_task_status(&id).unwrap().as_deref(),
        Some("Status")
    );
    assert!(files.owes_task_status(&id).unwrap());
    assert!(files.pulled_mark(&id).unwrap().is_none());
    assert_eq!(f.run(&id), Outcome::Unchanged);
}

fn disputed_status() -> (Fixture, String, String) {
    let (f, id, _, _) = pending();
    let files = f.vault.note_files();
    let proposed = OLD.replace("Not started", "In Progress");
    let owed = files.owed_task_status(&id).unwrap().unwrap();
    assert!(
        files
            .prepare_task_status(
                &id,
                &owed,
                (&content_hash(OLD), &content_hash(&proposed)),
                Some(&json!("Not started"))
            )
            .unwrap()
    );
    f.writer
        .set_property(id.clone(), "Status".into(), json!("Done").to_string())
        .unwrap();
    // An intervening edit leaves the intended status but different bytes on disk.
    let authored = proposed.replace("In Progress", "In Progress\nExtra: local");
    let hash = content_hash(&authored);
    f.write("Plan.md", &authored);
    f.writer
        .observed_file_properties(
            &id,
            &hash,
            None,
            Map::from_iter([
                ("Status".to_owned(), json!("In Progress")),
                ("Extra".to_owned(), json!("local")),
            ]),
        )
        .unwrap();
    f.record(&id, "Plan.md", Some(hash));
    assert_eq!(
        files.conflicted_task_status(&id).unwrap().as_deref(),
        Some("Status")
    );
    (f, id, authored)
}

#[test]
fn a_pull_updates_other_properties_but_keeps_a_disputed_status_in_the_file_and_baseline() {
    let (f, id, authored) = disputed_status();
    let files = f.vault.note_files();
    f.writer
        .set_property(id.clone(), "Extra".into(), json!("remote").to_string())
        .unwrap();
    files.mark_pulled(&id, Some("Note")).unwrap();
    let result = f.run(&id);
    assert!(matches!(result, Outcome::Wrote { .. }), "{result:?}");
    assert_eq!(
        f.read("Plan.md"),
        authored.replace("Extra: local", "Extra: remote")
    );
    let record = files.listed_by_id(&id).unwrap().unwrap();
    assert_eq!(record.properties["Status"], json!("Done"));
    assert_eq!(record.properties["Extra"], json!("remote"));
    let baseline = file_baseline(&f, &id);
    assert_eq!(baseline["Status"], json!("In Progress"));
    assert_eq!(baseline["Extra"], json!("remote"));
    assert!(files.pulled_mark(&id).unwrap().is_none());
    assert!(files.owes_task_status(&id).unwrap());
    assert_eq!(f.run(&id), Outcome::Unchanged);
}
