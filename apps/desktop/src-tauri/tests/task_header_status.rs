//! A task write through the IPC a renderer calls moves its note's header status in the note's
//! file, which the property panel reads, not only in its record (#6633): core refreshes the
//! record (`note_status::refresh`), and the file takes the value, as Electron's
//! `syncHeaderStatusForTask` writes it through `mergeEntityProperties`
//! (`tasks/publisher.ts:58,85`, `notes/header-status.ts:85`). On a mock app over a real vault,
//! vault tier, write-back and note index.
//!
//! The same holds for a task write no task command makes (#6727): a checkbox ticked in the
//! file (`reconcile-markdown-tasks.ts:44`) and an agent's checklist (`handles-adapter.ts:107`)
//! move the status the file shows too.

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::agent_tools::{chat, checklists_become_tasks, write};
use crate::inbox::wait_until;
use crate::support::{Mocked, WAIT};
use memry_core::crypto::sodium;
use memry_core::domain::projects::StatusType;
use memry_core::domain::vault_locks::TargetKind;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::notes::property_definitions::{EnsuredType, PropertyDefinitions};
use memry_desktop::notes::service::NotesService;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::session::{OpenSource, OpenVault};
use memry_desktop::vault::config::settings::update_vault_settings;
use memry_desktop::vault::config::{VaultConfigPatch, write_vault_config};
use memry_desktop::vault::consumer::{Applied, VaultTier};
use memry_desktop::vault::hash::content_hash;
use memry_desktop::vault::note_file::write_note_over_checked;
use memry_desktop::vault::writeback::{Keep, Outcome, Pass};
use serde_json::{Value, json};
use tauri::Manager;
use tauri::test::MockRuntime;
use tauri_specta::collect_commands;

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

struct Fixture {
    mocked: Mocked,
    id: String,
    _keys: tempfile::TempDir,
}

/// `Plan.md` holding a status property no task has set yet, declared as a status, and a webview
/// whose IPC routes the commands under test.
fn opened() -> Fixture {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::properties::properties_get::<MockRuntime>,
            memry_tauri::commands::task_projects::tasks_project_create::<MockRuntime>,
            memry_tauri::commands::tasks::tasks_update::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_complete::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_create::<MockRuntime>,
        ]);
    let note = "---\nStatus: Not started\n---\nThe body.\n";
    let mocked = Mocked::open(&[("Plan.md", note)], commands);
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let identity = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    identity
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    mocked.webview.app_handle().manage(identity);
    let open = mocked.session().current().unwrap();
    PropertyDefinitions::open(&open, mocked.store.clone())
        .unwrap()
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    let id = open
        .vault
        .note_files()
        .by_path("Plan.md")
        .unwrap()
        .expect("a row for Plan.md")
        .note_id;
    Fixture {
        mocked,
        id,
        _keys: keys,
    }
}

impl Fixture {
    fn landed(&self, cmd: &str, input: Value) -> Value {
        let answer = self
            .mocked
            .invoke(cmd, json!({ "input": input }))
            .unwrap_or_else(|error| panic!("{cmd}: {error}"));
        assert_eq!(answer["success"], true, "{cmd}: {answer}");
        answer
    }

    fn task(&self, project: &str, title: &str) -> String {
        let input = json!({ "projectId": project, "title": title, "sourceNoteId": self.id });
        let task = self.landed("tasks_create", input);
        task["task"]["id"].as_str().unwrap().to_owned()
    }

    fn file(&self) -> String {
        fs::read_to_string(self.mocked.vault.join("Plan.md")).unwrap()
    }

    /// The status the property panel shows.
    fn panel(&self) -> Value {
        let values = self
            .mocked
            .invoke("properties_get", json!({ "entityId": self.id }))
            .unwrap();
        let status = values
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == "Status");
        status.expect("a Status row")["value"].clone()
    }

    /// The note's file and its panel come to `status`.
    fn shows(&self, status: &str) {
        let line = format!("Status: {status}\n");
        wait_until(&format!("the file says {status}: {}", self.file()), || {
            self.file().contains(&line)
        });
        assert_eq!(self.panel(), json!(status));
    }
}

#[test]
fn completing_a_notes_tasks_moves_the_status_its_file_and_panel_show() {
    let f = opened();
    let project = f.landed("tasks_project_create", json!({ "name": "Work" }));
    let project = project["project"]["id"].as_str().unwrap().to_owned();
    let (a, b) = (f.task(&project, "A"), f.task(&project, "B"));
    let held =
        format!("---\nStatus: Not started\n---\n- [ ] A {{task:{a}}}\n- [ ] B {{task:{b}}}\n");
    fs::write(f.mocked.vault.join("Plan.md"), &held).unwrap();
    let open = f.mocked.session().current().unwrap();
    wait_until("the note took its tasks", || {
        let row = open.vault.note_files().by_id(&f.id).unwrap().unwrap();
        row.content_hash == Some(content_hash(&held))
    });
    assert_eq!(f.panel(), json!("Not started"));

    f.landed("tasks_complete", json!({ "id": a }));
    f.shows("In Progress");
    f.landed("tasks_complete", json!({ "id": b }));
    f.shows("Done");
    wait_until(&format!("the lines are checked: {}", f.file()), || {
        f.file().contains("- [x] B")
    });
    assert!(
        f.file().starts_with("---\nStatus: Done\n---\n"),
        "{}",
        f.file()
    );
}

#[test]
fn a_checkbox_ticked_in_the_file_moves_the_status_the_file_shows() {
    let f = opened();
    let project = f.landed("tasks_project_create", json!({ "name": "Work" }));
    let project = project["project"]["id"].as_str().unwrap().to_owned();
    let (a, b) = (f.task(&project, "A"), f.task(&project, "B"));
    let open = f.mocked.session().current().unwrap();
    let took = |text: &str| {
        let text = text.to_owned();
        let open = open.clone();
        let id = f.id.clone();
        wait_until("the note took the file", move || {
            let row = open.vault.note_files().by_id(&id).unwrap().unwrap();
            row.content_hash == Some(content_hash(&text))
        });
    };
    let held =
        format!("---\nStatus: Not started\n---\n- [ ] A {{task:{a}}}\n- [ ] B {{task:{b}}}\n");
    fs::write(f.mocked.vault.join("Plan.md"), &held).unwrap();
    took(&held);

    let ticked =
        format!("---\nStatus: Not started\n---\n- [x] A {{task:{a}}}\n- [ ] B {{task:{b}}}\n");
    fs::write(f.mocked.vault.join("Plan.md"), &ticked).unwrap();
    f.shows("In Progress");
    assert!(f.file().contains("- [x] A"), "{}", f.file());
}

#[test]
fn an_agents_checklist_moves_the_status_its_note_file_shows() {
    let chat = chat();
    checklists_become_tasks(&chat);
    let open = chat.mocked.session().current().unwrap();
    PropertyDefinitions::open(&open, chat.mocked.store.clone())
        .unwrap()
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    let path = chat.mocked.vault.join("Plan.md");
    fs::write(&path, "---\nStatus: Not started\n---\nThe body.\n").unwrap();
    let mut id = None;
    wait_until("a row for Plan.md", || {
        id = open
            .vault
            .note_files()
            .by_path("Plan.md")
            .unwrap()
            .map(|row| row.note_id);
        id.is_some()
    });
    let conversation = chat.create();

    let note = write(
        &chat,
        &conversation,
        "vault_update_note",
        json!({ "id": id, "mode": "append", "content_markdown": "- [x] A\n" }),
    );
    assert_eq!(
        note["created_tasks"].as_array().map(Vec::len),
        Some(1),
        "{note}"
    );
    file_says(&open, &path, id.as_deref().unwrap(), "Done");
}

/// Waits until the note's file at `path` opens with the header status `status`; a timeout names
/// the file and the status the note's record holds.
fn file_says(open: &OpenVault, path: &Path, id: &str, status: &str) {
    let head = format!("---\nStatus: {status}\n---\n");
    let deadline = Instant::now() + WAIT;
    loop {
        let file = fs::read_to_string(path).unwrap_or_default();
        if file.starts_with(&head) {
            return;
        }
        if Instant::now() > deadline {
            let record = open.vault.note_files().listed_by_id(id).unwrap();
            let record = record.map(|listed| listed.properties);
            panic!("the file does not say {status}: {file:?}, the record holds {record:?}");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Land an actual task mutation, then drop the in-memory notification at the same boundary as a
/// quit before the worker takes it. Moving into In Progress does not flip the task checkbox, so
/// the ordinary body write-back cannot disguise the stale header.
fn unprojected_task_status() -> (Fixture, String) {
    let f = opened();
    let open = f.mocked.session().current().unwrap();
    let handed = Arc::new(Mutex::new(Vec::new()));
    let copied = handed.clone();
    open.vault
        .follow_task_status(Arc::new(move |ids| copied.lock().unwrap().extend(ids)));
    let project = f.landed("tasks_project_create", json!({ "name": "Work" }));
    let project_id = project["project"]["id"].as_str().unwrap();
    let task = f.task(project_id, "A");
    let statuses = open
        .vault
        .task_store(&f.mocked.store)
        .unwrap()
        .project(project_id)
        .unwrap()
        .unwrap()
        .1;
    let progress = statuses
        .iter()
        .find(|it| it.status_type() == StatusType::InProgress)
        .unwrap();
    let held = format!("---\nStatus: Not started\n---\n- [ ] A {{task:{task}}}\n");
    fs::write(f.mocked.vault.join("Plan.md"), &held).unwrap();
    wait_until("Plan.md is indexed with its task", || {
        let row = open.vault.note_files().by_id(&f.id).unwrap().unwrap();
        row.content_hash == Some(content_hash(&held))
    });
    handed.lock().unwrap().clear();
    f.landed(
        "tasks_update",
        json!({ "id": task, "statusId": progress.id }),
    );
    assert_eq!(*handed.lock().unwrap(), vec![f.id.clone()]);
    assert_eq!(f.file(), held);
    assert_eq!(record_status(&open, &f.id), json!("In Progress"));
    drop(open);
    (f, held)
}

fn restart_with_an_unprojected_task_status() -> (Fixture, String) {
    let (f, held) = unprojected_task_status();
    f.mocked.session().close();
    (f, held)
}

fn record_status(open: &OpenVault, id: &str) -> Value {
    open.vault
        .note_files()
        .listed_by_id(id)
        .unwrap()
        .unwrap()
        .properties["Status"]
        .clone()
}

#[test]
fn a_task_status_still_reaches_its_file_after_quit_and_reopen() {
    let (f, held) = restart_with_an_unprojected_task_status();
    let session = f.mocked.session();
    session.open(&f.mocked.vault, OpenSource::Select).unwrap();
    f.shows("In Progress");
    let open = session.current().unwrap();
    wait_until(
        "only the task status was written and the debt was paid",
        || {
            open.vault
                .note_files()
                .owed_task_statuses()
                .unwrap()
                .is_empty()
        },
    );
    assert_eq!(record_status(&open, &f.id), json!("In Progress"));
    assert_eq!(f.file(), held.replace("Not started", "In Progress"));
    drop(open);
    session.close();
}

#[test]
fn an_authored_status_changed_while_closed_wins_over_pending_task_writeback() {
    let (f, held) = restart_with_an_unprojected_task_status();
    let authored = held.replace("Status: Not started", "Status: Done\nExtra: keep me");
    fs::write(f.mocked.vault.join("Plan.md"), &authored).unwrap();
    let session = f.mocked.session();
    session.open(&f.mocked.vault, OpenSource::Select).unwrap();
    let open = session.current().unwrap();
    wait_until(
        "the authored status is in the record and the debt is paid",
        || {
            record_status(&open, &f.id) == json!("Done")
                && open
                    .vault
                    .note_files()
                    .owed_task_statuses()
                    .unwrap()
                    .is_empty()
        },
    );
    assert_eq!(f.file(), authored);
    drop(open);
    session.close();
}

#[test]
fn rename_before_row_and_baseline_stamp_never_rolls_back_a_newer_status() {
    let (f, held) = unprojected_task_status();
    let projected = held.replace("Not started", "In Progress");
    let h0 = content_hash(&held);
    let h1 = content_hash(&projected);
    let session = f.mocked.session();
    let open = session.current().unwrap();
    let files = open.vault.note_files();
    let owed = files.owed_task_status(&f.id).unwrap().unwrap();
    assert!(
        files
            .prepare_task_status(&f.id, &owed, (&h0, &h1), Some(&json!("Not started")))
            .unwrap()
    );
    assert_eq!(
        files.by_id(&f.id).unwrap().unwrap().content_hash.as_deref(),
        Some(h0.as_str())
    );

    // The next status is already durable in the record (as when a pull wins). Do not run
    // task_status_landed or stamp the row: the rename is the last thing the crashed pass did.
    open.vault
        .db_handle()
        .call_blocking(|db| {
            memry_core::domain::properties::set(
                db,
                "note",
                &f.id,
                "Status",
                json!("Done"),
                "other",
                1,
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    drop(open);
    session.close();
    // Complete just the rename without any watcher (the stopped process cannot stamp the
    // row/baseline). The next open sees exactly the durable on-disk state of this crash.
    write_note_over_checked(&f.mocked.vault, "Plan.md", &projected, &h0, &mut || {}).unwrap();
    session.open(&f.mocked.vault, OpenSource::Select).unwrap();
    f.shows("Done");
    let open = session.current().unwrap();
    assert_eq!(record_status(&open, &f.id), json!("Done"));
    drop(open);
    session.close();
}

#[test]
fn a_task_status_kept_by_a_lock_retries_on_unlock_without_reopening() {
    let (f, held) = unprojected_task_status();
    let app = f.mocked.webview.app_handle();
    let notes = app.state::<Arc<NotesService>>();
    let tier = app.state::<Arc<VaultTier>>();
    let session = f.mocked.session();
    let open = session.current().unwrap();
    memry_desktop::locks::set(&open, &notes, TargetKind::Note, &f.id, true, || {}).unwrap();
    tier.schedule(&f.id);
    assert!(tier.flush(WAIT));
    assert_eq!(f.file(), held, "the locked file was kept");
    assert!(open.vault.note_files().owes_task_status(&f.id).unwrap());

    memry_desktop::locks::set(&open, &notes, TargetKind::Note, &f.id, false, || {}).unwrap();
    f.shows("In Progress");
    assert!(tier.flush(WAIT));
    assert!(!open.vault.note_files().owes_task_status(&f.id).unwrap());
    assert_eq!(record_status(&open, &f.id), json!("In Progress"));
}

/// Both histories end with exactly the same bytes. Neither is evidence of what happened
/// between staging the app rename and the author's subsequent save.
#[test]
fn indistinguishable_status_histories_preserve_both_sides_until_a_fresh_edit() {
    const FINAL: &str = "---\nStatus: In Progress\nExtra: independent\n---\nThe body.\n";
    for app_did_rename in [false, true] {
        let f = opened();
        let held = f.file();
        let proposed = held.replace("Not started", "In Progress");
        let session = f.mocked.session();
        let open = session.current().unwrap();
        let files = open.vault.note_files();
        let db = open.vault.db_handle();
        // Seed the precise durable task debt; other tests use a real TaskStore mutation.
        db.call_blocking(|db| {
            memry_core::domain::properties::set(
                db,
                "note",
                &f.id,
                "Status",
                json!("In Progress"),
                "task",
                1,
            )
            .unwrap();
            db.execute(
                "INSERT INTO meta(key, value) VALUES ('vault.owed_task_status:' || ?1,
                json_object('name','Status','generation','test'))",
                [&f.id],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
        let owed = files.owed_task_status(&f.id).unwrap().unwrap();
        let before = content_hash(&held);
        let after = content_hash(&proposed);
        assert!(
            files
                .prepare_task_status(&f.id, &owed, (&before, &after), Some(&json!("Not started")))
                .unwrap()
        );
        db.call_blocking(|db| {
            memry_core::domain::properties::set(
                db,
                "note",
                &f.id,
                "Status",
                json!("Done"),
                "other",
                2,
            )
            .unwrap();
            db.execute(
                "DELETE FROM outbox WHERE item_type = 'note' AND item_id = ?1",
                [&f.id],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
        drop(db);
        drop(files);
        drop(open);
        session.close();

        if app_did_rename {
            write_note_over_checked(&f.mocked.vault, "Plan.md", &proposed, &before, &mut || {})
                .unwrap();
        }
        fs::write(f.mocked.vault.join("Plan.md"), FINAL).unwrap();
        session.open(&f.mocked.vault, OpenSource::Select).unwrap();
        let open = session.current().unwrap();
        wait_until(
            "only the independent authored field reached the record",
            || {
                open.vault
                    .note_files()
                    .conflicted_task_status(&f.id)
                    .unwrap()
                    .is_some()
            },
        );
        let tier = f.mocked.webview.app_handle().state::<Arc<VaultTier>>();
        let files = open.vault.note_files();
        tier.schedule(&f.id);
        assert!(tier.flush(WAIT));
        assert!(files.owes_task_status(&f.id).unwrap());
        let row = files.listed_by_id(&f.id).unwrap().unwrap();
        assert_eq!(row.properties["Status"], json!("Done"));
        assert_eq!(row.properties["Extra"], json!("independent"));
        assert_eq!(f.file(), FINAL);
        // The unrelated property may enqueue an ordinary note update. Its source payload
        // still has Done; there is no queued override carrying the ambiguous file status.
        let db = open.vault.db_handle();
        let (source, stale): (String, i64) = db
            .read_blocking(|db| {
                let status = db
                    .query_row(
                        "SELECT json_extract(payload, '$.properties.Status') FROM sync_items
                WHERE item_type = 'note' AND item_id = ?1",
                        [&f.id],
                        |row| row.get(0),
                    )
                    .unwrap();
                let stale = db
                    .query_row(
                        "SELECT count(*) FROM outbox WHERE item_type = 'note' AND item_id = ?1
                AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.properties.Status')
                    = 'In Progress' ELSE 0 END",
                        [&f.id],
                        |row| row.get(0),
                    )
                    .unwrap();
                Ok((status, stale))
            })
            .unwrap();
        assert_eq!((source.as_str(), stale), ("Done", 0));

        let explicit = FINAL.replace("In Progress", "Not started");
        fs::write(f.mocked.vault.join("Plan.md"), &explicit).unwrap();
        wait_until(
            "a distinct fresh status edit resolves both histories",
            || {
                record_status(&open, &f.id) == json!("Not started")
                    && !files.owes_task_status(&f.id).unwrap()
                    && files.conflicted_task_status(&f.id).unwrap().is_none()
            },
        );
        assert_eq!(f.file(), explicit);
        drop(open);
        session.close();
    }
}

#[test]
fn an_excluded_note_keeps_its_file_on_reopen_and_recovers_after_rewatch() {
    let (f, held) = restart_with_an_unprojected_task_status();
    let tier = f.mocked.webview.app_handle().state::<Arc<VaultTier>>();
    let session = f.mocked.session();
    let mut events = tier.subscribe();
    write_vault_config(
        &f.mocked.vault,
        &VaultConfigPatch {
            exclude_patterns: Some(vec!["Plan.md".into()]),
            ..VaultConfigPatch::default()
        },
    )
    .unwrap();
    session.open(&f.mocked.vault, OpenSource::Select).unwrap();
    let open = session.current().unwrap();
    wait_until("the reopened excluded vault finished its walk", || {
        matches!(events.try_recv(), Ok(Applied::Indexed { .. }))
    });
    assert!(open.vault.excluded().covers("Plan.md"));
    tier.schedule(&f.id);
    assert!(tier.flush(WAIT));
    assert_eq!(
        f.file(),
        held,
        "task status must not write an excluded note"
    );
    assert_eq!(record_status(&open, &f.id), json!("In Progress"));
    assert!(open.vault.note_files().owes_task_status(&f.id).unwrap());

    update_vault_settings(
        &f.mocked.vault,
        Some((&open.vault, &tier)),
        VaultConfigPatch {
            exclude_patterns: Some(Vec::new()),
            ..VaultConfigPatch::default()
        },
        |_| {},
    )
    .unwrap();
    assert!(!open.vault.excluded().covers("Plan.md"));
    f.shows("In Progress");
    assert!(tier.flush(WAIT));
    assert!(!open.vault.note_files().owes_task_status(&f.id).unwrap());
    assert_eq!(f.file(), held.replace("Not started", "In Progress"));
}

#[test]
fn an_exclusion_installed_between_staging_and_rename_refuses_then_rewatch_retries() {
    let (f, held) = unprojected_task_status();
    let session = f.mocked.session();
    let open = session.current().unwrap();
    let tier = f.mocked.webview.app_handle().state::<Arc<VaultTier>>();
    let rows = tier.rows();
    let runner = Pass::new(
        f.mocked.vault.clone(),
        open.vault.clone(),
        rows.clone(),
        rows.session_for(&open.vault).unwrap(),
        tier.echo(),
        open.vault.app_settings(f.mocked.store.clone()).ok(),
        tier.own_files(),
        f.mocked.store.clone(),
    );
    let outbox = || -> i64 {
        open.vault
            .db_handle()
            .read_blocking(|db| {
                Ok(db.query_row(
                "SELECT coalesce(max(id),0) FROM outbox WHERE item_type = 'note' AND item_id = ?1",
                [&f.id], |row| row.get(0),
            ).unwrap())
            })
            .unwrap()
    };
    let before = outbox();
    let outcome = runner.run_checked(&f.id, &mut || {
        // The same rule installation Tier::watch performs, after staging, before rename.
        open.vault.excluded().set(|rel| rel == "Plan.md");
    });
    assert_eq!(outcome, Outcome::Kept(Keep::FileChanged));
    assert_eq!(f.file(), held);
    assert_eq!(outbox(), before);
    assert!(open.vault.note_files().owes_task_status(&f.id).unwrap());

    // Change the stored settings, causing an actual rewatch whose rule includes Plan.md.
    update_vault_settings(
        &f.mocked.vault,
        Some((&open.vault, &tier)),
        VaultConfigPatch {
            exclude_patterns: Some(vec!["Other.md".into()]),
            ..VaultConfigPatch::default()
        },
        |_| {},
    )
    .unwrap();
    f.shows("In Progress");
    assert!(tier.flush(WAIT));
    assert!(!open.vault.note_files().owes_task_status(&f.id).unwrap());
    assert_eq!(outbox(), before);
}
