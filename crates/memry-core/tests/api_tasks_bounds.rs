//! The exported task writes (`Vault::tasks`, the surface iOS calls) keep the bounds desktop's
//! `TaskCreateSchema` and `TaskUpdateSchema` hold (`packages/contracts/src/tasks-api.ts:88-140`):
//! a write out of them is refused and leaves no task row and no outbox row to sync.
//!
//! | Test                                                         | Rule                       |
//! | ------------------------------------------------------------ | -------------------------- |
//! | a create out of bounds is refused and writes nothing         | `TaskCreateSchema`         |
//! | a create at the bounds lands, counted in UTF-16 units        | zod `.max()` units         |
//! | a setter out of bounds is refused and keeps the task         | `TaskUpdateSchema`         |

#[allow(unused_imports)]
use crate::http_fakes;

use std::sync::Arc;

use http_fakes::FakeSecureStore;
use memry_core::api::errors::StorageError;
use memry_core::api::task_records::TaskChange;
use memry_core::api::tasks::Tasks;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};

fn vault() -> Vault {
    let dir = tempfile::Builder::new()
        .prefix("memry-api-tasks-bounds-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open")
}

fn tasks(vault: &Vault) -> Arc<Tasks> {
    let (_public, secret) = sodium::sign_seed_keypair(&[3u8; 32]).expect("a keypair");
    let store = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    let tasks = vault.tasks(store).expect("the task surface");
    tasks.ensure_inbox().expect("the inbox");
    tasks
}

fn input(title: &str) -> NewTaskInput {
    NewTaskInput {
        title: title.to_string(),
        project_id: "inbox".to_string(),
        status_id: None,
        parent_id: None,
        priority: 0,
        description: None,
        due_date: None,
        due_time: None,
        start_date: None,
        repeat: None,
        repeat_from: None,
        tags: Vec::new(),
        linked_note_ids: Vec::new(),
        linked_canvas_ids: Vec::new(),
        source_note_id: None,
        position: None,
    }
}

/// The task rows and the task rows waiting to sync.
fn task_rows(vault: &Vault) -> (i64, i64) {
    vault
        .db_handle()
        .call_blocking(|conn| {
            let count = |sql: &str| conn.query_row(sql, [], |row| row.get::<_, i64>(0));
            let items = count("SELECT COUNT(*) FROM sync_items WHERE item_type = 'task'");
            let queued = count("SELECT COUNT(*) FROM outbox WHERE item_type = 'task'");
            Ok((items.expect("items"), queued.expect("outbox")))
        })
        .expect("count")
}

fn refused(result: Result<TaskChange, StorageError>, case: &str) {
    assert!(
        matches!(result, Err(StorageError::Invalid { .. })),
        "{case}: {result:?}"
    );
}

#[test]
fn a_create_out_of_bounds_is_refused_and_writes_nothing() {
    let vault = vault();
    let tasks = tasks(&vault);
    let cases: Vec<(&str, NewTaskInput)> = vec![
        ("empty title", input("")),
        ("title of 501 units", input(&"a".repeat(501))),
        (
            "priority 5",
            NewTaskInput {
                priority: 5,
                ..input("Milk")
            },
        ),
        (
            "priority -1",
            NewTaskInput {
                priority: -1,
                ..input("Milk")
            },
        ),
        (
            "dueTime 9:30",
            NewTaskInput {
                due_date: Some("2026-01-14".into()),
                due_time: Some("9:30".into()),
                ..input("Milk")
            },
        ),
        (
            "dueDate 2026-02-30",
            NewTaskInput {
                due_date: Some("2026-02-30".into()),
                ..input("Milk")
            },
        ),
        (
            "21 tags",
            NewTaskInput {
                tags: (0..21).map(|n| format!("t{n}")).collect(),
                ..input("Milk")
            },
        ),
        (
            "a tag of 51 units",
            NewTaskInput {
                tags: vec!["t".repeat(51)],
                ..input("Milk")
            },
        ),
        (
            "description of 10001 units",
            NewTaskInput {
                description: Some("d".repeat(10_001)),
                ..input("Milk")
            },
        ),
    ];
    for (case, bad) in cases {
        refused(tasks.create(bad), case);
    }
    assert!(tasks.all().unwrap().is_empty());
    assert_eq!(task_rows(&vault), (0, 0));
}

#[test]
fn a_create_at_the_bounds_lands_counted_in_utf16_units() {
    let vault = vault();
    let tasks = tasks(&vault);
    // 250 emoji are 500 UTF-16 units; one more is 502.
    refused(tasks.create(input(&"\u{1F600}".repeat(251))), "502 units");
    let edge = NewTaskInput {
        priority: 4,
        due_date: Some("2026-01-14".into()),
        due_time: Some("09:30".into()),
        tags: (0..20).map(|n| format!("{n:0>50}")).collect(),
        ..input(&"\u{1F600}".repeat(250))
    };
    let id = tasks.create(edge).expect("a create at the bounds").created[0].clone();
    let task = tasks.get(id).unwrap().expect("the task");
    assert_eq!(task.title.encode_utf16().count(), 500);
    assert_eq!((task.priority, task.tags.len()), (4, 20));
}

#[test]
fn a_setter_out_of_bounds_is_refused_and_keeps_the_task() {
    let vault = vault();
    let tasks = tasks(&vault);
    let task = NewTaskInput {
        description: Some("oat".into()),
        priority: 2,
        due_date: Some("2026-01-14".into()),
        due_time: Some("09:30".into()),
        tags: vec!["home".into()],
        ..input("Milk")
    };
    let id = tasks.create(task).unwrap().created[0].clone();
    let before = tasks.get(id.clone()).unwrap();
    let rows = task_rows(&vault);
    let id = || id.clone();
    refused(tasks.set_title(id(), String::new()), "empty title");
    refused(tasks.set_title(id(), "a".repeat(501)), "title of 501 units");
    refused(
        tasks.set_description(id(), Some("d".repeat(10_001))),
        "long description",
    );
    refused(tasks.set_priority(id(), 9), "priority 9");
    refused(tasks.set_priority(id(), -1), "priority -1");
    let due = (Some("2026-01-15".to_string()), Some("9:30".to_string()));
    refused(tasks.set_due(id(), due.0, due.1), "dueTime 9:30");
    refused(
        tasks.set_due(id(), Some("15/01/2026".into()), None),
        "dueDate",
    );
    refused(
        tasks.set_start_date(id(), Some("2026-13-01".into())),
        "startDate",
    );
    let many = (0..21).map(|n| format!("t{n}")).collect();
    refused(tasks.set_tags(id(), many), "21 tags");
    refused(
        tasks.set_tags(id(), vec!["t".repeat(51)]),
        "a tag of 51 units",
    );
    assert_eq!(tasks.get(id()).unwrap(), before);
    assert_eq!(task_rows(&vault), rows);
    // A clear is not a bound.
    tasks
        .set_description(id(), None)
        .expect("a cleared description");
    tasks.set_due(id(), None, None).expect("a cleared due date");
}
