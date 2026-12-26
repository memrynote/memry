//! A block moved to a journal day (`journal_append_blocks`, #6184), after Electron's
//! `appendBlocksToJournalDay`, on a real vault under the running tier and its watcher: the day's
//! file, its document and its outbox, and the source.
//!
//! | Test                                                            | Rule                                  |
//! | --------------------------------------------------------------- | ------------------------------------- |
//! | a block with nested children, a linked task and a canceled item | file and document once each, one push |
//! | lands once on a day with no file                                |                                       |
//! | a day with text takes the block after a blank line, once        | `appendToJournalEntry`                |
//! | a day with no entry takes the template above the block          | the seed, decided in the day's turn   |
//! | a day written after the renderer saw it empty keeps its text    | no template over a newer write        |
//! | a day whose document is ahead of its file keeps the typing      | the write-back flushed first          |
//! | a document ahead with no write-back to run refuses the move     | `journal_day_unwritable`, nothing lost |
//! | a move onto the source's own day is refused                     | `invalid_append`, nothing written     |
//! | a missing source and nothing to move are refused                | `note_not_found`, `invalid_append`    |
//!
//! Every refusal leaves the day as it was: the renderer removes the block from the source only
//! after the move answers.

use std::sync::Arc;

use memry_core::crdt::blocks::Block;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::error::CoreError;
use memry_desktop::journal::append_blocks::{AppendBlocksToDayInput, JournalDaySeed};
use memry_desktop::journal::update::DayUpdated;
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;

use crate::notes_link_rewrite::id_at;
use crate::vault_env::{self, Env, env, indexed};

const DAY: &str = "2025-01-17";
const DAY_FILE: &str = "journal/2025-01-17.md";
const SOURCE: &str = "Intro\n\n- [ ] Errand {canceled}\n    - [ ] Keep as a box {check}\n    - [ ] Call Ann {task:t-ann}\n";
/// The block the source editor serializes: a canceled checklist item, a plain checkbox and a
/// linked task nested under it.
const MOVED: &str =
    "- [ ] Errand {canceled}\n    - [ ] Keep as a box {check}\n    - [ ] Call Ann {task:t-ann}\n";

fn opened(files: &[(&str, &str)]) -> (Env, Arc<NotesService>) {
    let (e, notes, _) = opened_with_store(files);
    (e, notes)
}

fn opened_with_store(files: &[(&str, &str)]) -> (Env, Arc<NotesService>, Arc<dyn SecureStore>) {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    for (rel, text) in files {
        e.write(rel, text);
    }
    e.open();
    e.facts_until(indexed);
    let store = kept.expect("the store");
    let notes = NotesService::new(e.tier.clone(), store.clone());
    (e, notes, store)
}

fn append(
    e: &Env,
    notes: &NotesService,
    source: &str,
    markdown: &str,
) -> Result<DayUpdated, NotesError> {
    append_seeded(e, notes, source, markdown, None)
}

fn append_seeded(
    e: &Env,
    notes: &NotesService,
    source: &str,
    markdown: &str,
    seed: Option<JournalDaySeed>,
) -> Result<DayUpdated, NotesError> {
    let open = e.session.current().unwrap();
    let input = AppendBlocksToDayInput {
        source_note_id: source.to_owned(),
        date: DAY.to_owned(),
        markdown: markdown.to_owned(),
        seed,
    };
    notes.append_blocks_to_day(&open, input)
}

/// The day's template as the renderer resolves it for a day it saw with no entry.
fn template() -> JournalDaySeed {
    JournalDaySeed {
        content: "## Plan\n\n## Notes\n".to_owned(),
        tags: Some(vec!["daily".to_owned()]),
        properties: Some(serde_json::Map::from_iter([(
            "mood".to_owned(),
            serde_json::Value::String("calm".to_owned()),
        )])),
    }
}

fn text(block: &Block) -> String {
    block.inline.iter().map(|run| run.text.as_str()).collect()
}

fn prop<'a>(block: &'a Block, name: &str) -> Option<&'a str> {
    block
        .props
        .iter()
        .find(|prop| prop.name == name)
        .map(|prop| prop.value.as_str())
}

/// The day's document blocks whose text is `wanted`.
fn blocks_saying<'a>(blocks: &'a [Block], wanted: &str) -> Vec<&'a Block> {
    blocks
        .iter()
        .filter(|block| text(block) == wanted)
        .collect()
}

/// The ops queued for the day's record.
fn queued(e: &Env, id: &str) -> Vec<String> {
    let id = id.to_owned();
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            let mut statement = conn
                .prepare("SELECT op FROM outbox WHERE item_type = 'journal' AND item_id = ?1")
                .unwrap();
            Ok(statement
                .query_map([id], |row| row.get(0))
                .unwrap()
                .collect::<Result<Vec<String>, _>>()
                .unwrap())
        })
        .unwrap()
}

/// The moved block, its nested children, the linked task and the canceled marker are in the
/// day's file once and in its document once.
fn holds_the_block_once(e: &Env, id: &str) {
    let file = e.read(DAY_FILE);
    for line in MOVED.lines() {
        assert_eq!(file.matches(line).count(), 1, "{line:?} once in {file:?}");
    }
    let blocks = e.core().notes().blocks(id.to_owned()).unwrap().unwrap();
    let errand = blocks_saying(&blocks, "Errand");
    assert_eq!(errand.len(), 1, "{blocks:#?}");
    assert_eq!(errand[0].kind, "checkListItem");
    assert_eq!(prop(errand[0], "canceled"), Some("true"));
    let plain = blocks_saying(&blocks, "Keep as a box");
    assert_eq!(plain.len(), 1, "{blocks:#?}");
    assert_eq!(prop(plain[0], "plain"), Some("true"));
    assert_eq!(
        plain[0].depth,
        errand[0].depth + 1,
        "nested under the errand"
    );
    // The task line keeps its `{task:<id>}` suffix in the body, as a moved note line does; the
    // editor that opens the day shows it as the task (`normalizeTaskBlocks`).
    let task = blocks_saying(&blocks, "Call Ann {task:t-ann}");
    assert_eq!(task.len(), 1, "{blocks:#?}");
    assert_eq!(
        task[0].depth,
        errand[0].depth + 1,
        "nested under the errand"
    );
}

#[test]
fn a_block_with_nested_children_a_linked_task_and_a_canceled_item_lands_once_on_a_new_day() {
    let (mut e, notes) = opened(&[("Source.md", SOURCE)]);
    let source = id_at(&e, "Source.md");
    e.drain();

    let appended = append(&e, &notes, &source, &format!("\n{MOVED}\n")).unwrap();
    assert!(appended.created, "the day is made by the move");
    let id = appended.entry.id.clone();
    holds_the_block_once(&e, &id);
    assert_eq!(
        queued(&e, &id)
            .iter()
            .filter(|op| *op == "crdt-update")
            .count(),
        1,
        "one body change goes out: {:?}",
        queued(&e, &id)
    );
    assert_eq!(
        e.read("Source.md"),
        SOURCE,
        "the source is the renderer's to edit"
    );

    // The write-back and the watcher bring nothing a second time.
    std::thread::sleep(vault_env::QUIET);
    e.drain();
    holds_the_block_once(&e, &id);
}

#[test]
fn a_day_with_text_takes_the_block_after_a_blank_line_once() {
    let (mut e, notes) = opened(&[
        ("Source.md", SOURCE),
        (DAY_FILE, "---\ndate: 2025-01-17\n---\nMorning pages.\n\n\n"),
    ]);
    let source = id_at(&e, "Source.md");
    e.drain();

    let appended = append(&e, &notes, &source, MOVED).unwrap();
    assert!(!appended.created);
    assert_eq!(
        e.read(DAY_FILE),
        format!("---\ndate: 2025-01-17\n---\nMorning pages.\n\n{MOVED}")
    );
    let id = appended.entry.id.clone();
    holds_the_block_once(&e, &id);

    std::thread::sleep(vault_env::QUIET);
    e.drain();
    holds_the_block_once(&e, &id);
}

#[test]
fn a_day_with_no_entry_takes_the_template_above_the_block() {
    let (mut e, notes) = opened(&[("Source.md", SOURCE)]);
    let source = id_at(&e, "Source.md");
    e.drain();

    let appended = append_seeded(&e, &notes, &source, MOVED, Some(template())).unwrap();
    assert!(appended.created);
    let file = e.read(DAY_FILE);
    assert!(
        file.contains(&format!("## Plan\n\n## Notes\n\n{MOVED}")),
        "{file:?}"
    );
    assert!(file.contains("tags:\n  - daily\n"), "{file:?}");
    assert!(file.contains("mood: calm\n"), "{file:?}");
    assert_eq!(appended.entry.tags, vec!["daily".to_owned()]);
    holds_the_block_once(&e, &appended.entry.id);
}

#[test]
fn a_day_written_after_the_renderer_saw_it_empty_keeps_its_text() {
    let (mut e, notes) = opened(&[("Source.md", SOURCE)]);
    let source = id_at(&e, "Source.md");
    e.drain();
    // The renderer resolved the template for an empty day; this write landed before the append.
    let open = e.session.current().unwrap();
    notes
        .append_to_day(&open, DAY, "Synced from the phone.", None)
        .unwrap();

    let appended = append_seeded(&e, &notes, &source, MOVED, Some(template())).unwrap();
    assert!(!appended.created);
    let file = e.read(DAY_FILE);
    assert!(
        file.contains(&format!("Synced from the phone.\n\n{MOVED}")),
        "{file:?}"
    );
    assert!(!file.contains("## Plan"), "{file:?}");
    // Nor the template's frontmatter: the day keeps its own tags and properties.
    assert!(!file.contains("daily"), "{file:?}");
    assert!(!file.contains("mood"), "{file:?}");
    assert!(appended.entry.tags.is_empty(), "{:?}", appended.entry.tags);
}

/// Typing in the day's editor reaches its document at once and its file only after the
/// write-back's debounce. A move in that window appends to the file as the write-back left it:
/// without the write-back flushed first, the save would put the file's older text and the block
/// over the document, and the typing would be gone from the day.
#[test]
fn a_day_whose_document_is_ahead_of_its_file_keeps_the_typing() {
    let day = "---\ndate: 2025-01-17\n---\nMorning pages.\n\nFirst moved.\n";
    let (mut e, notes, store) = opened_with_store(&[("Source.md", SOURCE), (DAY_FILE, day)]);
    let source = id_at(&e, "Source.md");
    let day_id = id_at(&e, DAY_FILE);
    e.drain();
    let open = e.session.current().unwrap();
    let typed = BlockEdit::InsertParagraph {
        after_block_id: None,
        text: "Typed not written back.".into(),
        new_block_id: "b-typed".into(),
    };
    open.vault
        .journal(store)
        .unwrap()
        .edit_day(DAY.into(), typed)
        .unwrap();
    // The editor schedules the write-back once its edit is durable (`vault_boot`).
    e.tier.schedule(&day_id);

    let id = append(&e, &notes, &source, MOVED).unwrap().entry.id;
    assert_eq!(id, day_id);
    let typed_kept = |e: &Env| {
        let file = e.read(DAY_FILE);
        assert!(file.contains("Typed not written back."), "{file:?}");
        assert!(file.contains("First moved."), "{file:?}");
        let blocks = e.core().notes().blocks(id.clone()).unwrap().unwrap();
        assert_eq!(
            blocks_saying(&blocks, "Typed not written back.").len(),
            1,
            "{blocks:#?}"
        );
        holds_the_block_once(e, &id);
    };
    typed_kept(&e);

    std::thread::sleep(vault_env::QUIET);
    e.drain();
    typed_kept(&e);
}

/// A document ahead of its file that the write-back does not write (a sync merge whose body is
/// still owed, a write-back that refused): the append would put the file's text over it.
#[test]
fn a_document_ahead_with_no_write_back_to_run_refuses_the_move() {
    let day = "---\ndate: 2025-01-17\n---\nMorning pages.\n";
    let (mut e, notes, store) = opened_with_store(&[("Source.md", SOURCE), (DAY_FILE, day)]);
    let source = id_at(&e, "Source.md");
    let day_id = id_at(&e, DAY_FILE);
    e.drain();
    let open = e.session.current().unwrap();
    let merged = BlockEdit::InsertParagraph {
        after_block_id: None,
        text: "Synced in.".into(),
        new_block_id: "b-synced".into(),
    };
    open.vault
        .journal(store)
        .unwrap()
        .edit_day(DAY.into(), merged)
        .unwrap();

    let error = append(&e, &notes, &source, MOVED).unwrap_err();
    assert_eq!(
        error.kind_and_code().1,
        "journal_day_unwritable",
        "{error:?}"
    );
    assert_eq!(e.read(DAY_FILE), day);
    let blocks = e.core().notes().blocks(day_id).unwrap().unwrap();
    assert_eq!(blocks_saying(&blocks, "Synced in.").len(), 1, "{blocks:#?}");
    assert!(blocks_saying(&blocks, "Errand").is_empty(), "{blocks:#?}");
}

#[test]
fn a_move_onto_the_sources_own_day_is_refused() {
    let day = "---\ndate: 2025-01-17\n---\nMorning pages.\n\n- [ ] Errand {canceled}\n";
    let (mut e, notes) = opened(&[(DAY_FILE, day)]);
    let source = id_at(&e, DAY_FILE);
    e.drain();

    let error = append(&e, &notes, &source, "- [ ] Errand {canceled}").unwrap_err();
    assert_eq!(error.kind_and_code().1, "invalid_append", "{error:?}");
    assert_eq!(e.read(DAY_FILE), day);
}

#[test]
fn a_missing_source_and_nothing_to_move_are_refused() {
    let (mut e, notes) = opened(&[("Source.md", SOURCE)]);
    let source = id_at(&e, "Source.md");
    e.drain();

    let error = append(&e, &notes, "no-such-note", MOVED).unwrap_err();
    assert_eq!(error.kind_and_code().1, "note_not_found", "{error:?}");
    let error = append(&e, &notes, &source, " \n\n").unwrap_err();
    assert_eq!(error.kind_and_code().1, "invalid_append", "{error:?}");
    assert!(
        !e.vault.join(DAY_FILE).exists(),
        "a refused move makes no day"
    );
}
