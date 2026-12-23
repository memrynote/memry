//! A checklist line the iOS editor converts as it is typed
//! (`Tasks::convert_typed_checklist_item`), held to desktop's
//! `convertChecklistsToTasks` setting.

#[allow(unused_imports)]
use crate::http_fakes;
use crate::support;

use std::sync::Arc;

use http_fakes::FakeSecureStore;
use memry_core::api::tasks::Tasks;
use memry_core::api::vault::Vault;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};

const NOW: &str = "2026-01-14T12:00:00";

struct Fixture {
    vault: Vault,
    store: Arc<dyn SecureStore>,
    tasks: Arc<Tasks>,
    note: String,
    dir: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let dir = support::scratch_dir("typed-checklist");
    let vault = Vault::open("vault-1".to_string(), dir.path().display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[3u8; 32]).expect("a keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    let tasks = vault.tasks(store.clone()).expect("the task surface");
    tasks.ensure_inbox().expect("the Inbox");
    let note = vault
        .notes_writer(store.clone())
        .expect("the note writer")
        .create("Groceries".to_string(), None)
        .expect("the note");
    Fixture {
        vault,
        store,
        tasks,
        note,
        dir,
    }
}

impl Fixture {
    fn edit(&self, edit: BlockEdit) {
        let landed = self
            .vault
            .notes_writer(self.store.clone())
            .expect("the note writer")
            .edit_block(self.note.clone(), edit)
            .expect("the edit");
        assert!(landed, "the note is live");
    }

    fn checklist(&self, id: &str, after: Option<&str>, text: &str) {
        self.edit(BlockEdit::InsertBlock {
            kind: "checkListItem".to_string(),
            after_block_id: after.map(str::to_string),
            text: text.to_string(),
            new_block_id: id.to_string(),
        });
    }

    fn turn_off_conversion(&self) {
        self.vault
            .settings(self.store.clone())
            .expect("the settings")
            .set(
                "editor.convertChecklistsToTasks".to_string(),
                "false".to_string(),
            )
            .expect("the setting");
    }

    fn convert_typed(&self, block: &str) -> Option<String> {
        self.tasks
            .convert_typed_checklist_item(self.note.clone(), block.to_string(), NOW.to_string())
            .expect("the conversion")
    }

    fn kind(&self, block: &str) -> String {
        self.block(block).kind
    }

    fn block(&self, id: &str) -> memry_core::crdt::blocks::Block {
        self.vault
            .notes()
            .blocks(self.note.clone())
            .expect("the blocks")
            .expect("the note")
            .into_iter()
            .find(|candidate| candidate.id.as_deref() == Some(id))
            .expect("the block")
    }
}

#[test]
fn a_typed_line_becomes_a_task_by_default() {
    let fixture = fixture();
    fixture.checklist("c1", None, "Buy milk");

    let id = fixture.convert_typed("c1").expect("a task");

    let task = fixture.tasks.get(id).expect("the read").expect("the task");
    assert_eq!(task.title, "Buy milk");
    assert_eq!(fixture.kind("c1"), "taskBlock");
}

#[test]
fn with_conversion_off_a_top_level_line_stays_a_checkbox() {
    let fixture = fixture();
    fixture.turn_off_conversion();
    fixture.checklist("c1", None, "Buy milk");

    assert_eq!(fixture.convert_typed("c1"), None);
    assert_eq!(fixture.kind("c1"), "checkListItem");
}

#[test]
fn with_conversion_off_a_line_under_a_task_becomes_its_subtask() {
    let fixture = fixture();
    fixture.checklist("parent", None, "Trip");
    let parent = fixture
        .tasks
        .convert_checklist_item(fixture.note.clone(), "parent".to_string(), NOW.to_string())
        .expect("the conversion")
        .expect("the parent task");
    fixture.turn_off_conversion();
    fixture.checklist("child", Some("parent"), "Pack");
    fixture.edit(BlockEdit::Indent {
        block_id: "child".to_string(),
    });

    let id = fixture.convert_typed("child").expect("a subtask");

    let task = fixture.tasks.get(id).expect("the read").expect("the task");
    assert_eq!(task.parent_id.as_deref(), Some(parent.as_str()));
}

#[test]
fn a_plain_checkbox_only_converts_once_and_only_when_asked() {
    let fixture = fixture();
    fixture.checklist("c1", None, "Keep me");
    fixture.checklist("c2", Some("c1"), "Already linked {task:legacy-id}");
    fixture.edit(BlockEdit::SetProp {
        block_id: "c1".to_string(),
        name: "plain".to_string(),
        value: "true".to_string(),
    });

    assert_eq!(fixture.convert_typed("c1"), None);
    assert_eq!(fixture.kind("c1"), "checkListItem");

    let convert = |block: &str| {
        fixture
            .tasks
            .convert_checklist_item(fixture.note.clone(), block.to_string(), NOW.to_string())
            .expect("the conversion request")
    };
    let id = convert("c1").expect("an explicit request converts the plain checkbox");
    assert_eq!(convert("c1"), None);
    assert_eq!(convert("c2"), None);
    assert_eq!(fixture.kind("c2"), "checkListItem");
    assert_eq!(fixture.tasks.all().expect("read tasks").len(), 1);
    let task = fixture
        .tasks
        .get(id.clone())
        .expect("read task")
        .expect("task");
    assert_eq!(task.title, "Keep me");
    assert_eq!(task.linked_note_ids, vec![fixture.note.clone()]);
    let blocks = fixture
        .vault
        .notes()
        .blocks(fixture.note.clone())
        .unwrap()
        .unwrap();
    let line = blocks
        .iter()
        .find(|block| block.id.as_deref() == Some("c1"))
        .unwrap();
    assert_eq!(line.kind, "taskBlock");
    assert!(
        line.props
            .iter()
            .any(|prop| prop.name == "taskId" && prop.value == id)
    );
}

#[test]
fn a_failed_checklist_conversion_leaves_no_unlinked_task() {
    let fixture = fixture();
    fixture.checklist("c1", None, "Pack");
    fixture.edit(BlockEdit::SetProp {
        block_id: "c1".to_owned(),
        name: "checked".to_owned(),
        value: "true".to_owned(),
    });

    let result = fixture.tasks.convert_checklist_item(
        fixture.note.clone(),
        "c1".to_owned(),
        "not a local instant".to_owned(),
    );

    assert!(result.is_err());
    assert_eq!(fixture.kind("c1"), "checkListItem");
    assert!(fixture.tasks.all().expect("read tasks").is_empty());
}

#[test]
fn task_command_rolls_back_task_and_note_when_the_body_outbox_write_fails() {
    let fixture = fixture();
    fixture.checklist("c1", None, "Pack");
    let before = fixture.block("c1");
    let conn = rusqlite::Connection::open(fixture.dir.path().join("data.db")).unwrap();
    let outbox_size = || {
        conn.query_row("SELECT count(*) FROM outbox", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap()
    };
    let queued_before = outbox_size();
    conn.execute_batch(
        "CREATE TRIGGER refuse_body_outbox BEFORE INSERT ON outbox
         WHEN NEW.op = 'crdt-update'
         BEGIN SELECT RAISE(ABORT, 'body outbox write refused'); END;",
    )
    .unwrap();

    let result = fixture.tasks.apply_note_task_command(
        fixture.note.clone(),
        before.clone(),
        "Pack a coat".into(),
        "Pack".into(),
        NOW.into(),
    );

    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("body outbox write refused")
    );
    assert_eq!(fixture.block("c1"), before);
    assert!(fixture.tasks.all().unwrap().is_empty());
    assert_eq!(outbox_size(), queued_before);

    conn.execute_batch("DROP TRIGGER refuse_body_outbox")
        .unwrap();
    assert!(
        fixture
            .tasks
            .apply_note_task_command(
                fixture.note.clone(),
                before,
                "Pack a coat".into(),
                "Pack".into(),
                NOW.into(),
            )
            .unwrap()
            .is_some()
    );
}

#[test]
fn task_command_rebases_onto_the_admitted_block_and_undo_restores_that_title() {
    let fixture = fixture();
    fixture.checklist("c1", None, "Milk");
    fixture.edit(BlockEdit::ReplaceText {
        block_id: "c1".into(),
        text: "Buy Milk".into(),
        base: Some("Milk".into()),
    });
    let refreshed = fixture.block("c1");
    let command = fixture
        .tasks
        .apply_note_task_command(
            fixture.note.clone(),
            refreshed,
            "Milk and eggs".into(),
            "Milk".into(),
            NOW.into(),
        )
        .unwrap()
        .unwrap();
    let id = command.task.as_ref().unwrap().id.clone();
    assert_eq!(
        fixture.tasks.get(id.clone()).unwrap().unwrap().title,
        "Buy Milk and eggs"
    );
    fixture
        .tasks
        .replay_note_task_command(fixture.note.clone(), command, true)
        .unwrap()
        .unwrap();
    assert_eq!(fixture.kind("c1"), "checkListItem");
    assert_eq!(fixture.block("c1").inline[0].text, "Buy Milk and eggs");
    assert!(fixture.tasks.get(id).unwrap().is_none());
}

#[test]
fn undo_does_not_delete_a_task_that_was_edited_after_conversion() {
    let fixture = fixture();
    fixture.checklist("c1", None, "Pack");
    let command = fixture
        .tasks
        .apply_note_task_command(
            fixture.note.clone(),
            fixture.block("c1"),
            "Pack".into(),
            "Pack".into(),
            NOW.into(),
        )
        .unwrap()
        .unwrap();
    let id = command.task.as_ref().unwrap().id.clone();
    fixture.tasks.set_priority(id.clone(), 2).unwrap();
    let linked = fixture.block("c1");

    assert!(
        fixture
            .tasks
            .replay_note_task_command(fixture.note.clone(), command, true)
            .unwrap()
            .is_none()
    );

    assert_eq!(fixture.block("c1"), linked);
    let task = fixture.tasks.get(id).unwrap().unwrap();
    assert_eq!(task.priority, 2);
    assert_eq!(task.source_note_id.as_deref(), Some(fixture.note.as_str()));
}

/// Desktop's context menu converts any checkbox with text, `plain` included
/// (`ContentArea.tsx`, `convertCheckboxToTask`); only the typing analyzer
/// skips `plain`.
#[test]
fn a_plain_checkbox_converts_when_asked() {
    let fixture = fixture();
    fixture.checklist("c1", None, "Passport");
    fixture.edit(BlockEdit::SetProp {
        block_id: "c1".to_string(),
        name: "plain".to_string(),
        value: "true".to_string(),
    });

    let id = fixture
        .tasks
        .convert_checklist_item(fixture.note.clone(), "c1".to_string(), NOW.to_string())
        .expect("the conversion")
        .expect("a task");

    let task = fixture.tasks.get(id).expect("the read").expect("the task");
    assert_eq!(task.title, "Passport");
    assert_eq!(fixture.kind("c1"), "taskBlock");
}
