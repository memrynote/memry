//! The note list carries each note's task ids in body order (#3538), read from the note
//! index's `note_stats.task_ids` as Electron's list reads `note_cache.task_ids`: filled when the
//! index measures a file, current after an outside edit, absent while a note has no row, and
//! back once the open measures the file again. Tasks grouped by note orders by it.

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::index_support;
#[allow(unused_imports)]
use crate::vault_env;

use std::collections::HashMap;
use std::sync::Arc;

use index_support::{all_indexed, until};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::read;
use memry_desktop::notes::view::{NoteListFields, NoteListOptions};
use vault_env::{Env, env, indexed};

/// Out of id order, with text between the task lines.
const BUILD: &str = "# Build\n\n- [ ] Verify {task:t-verify}\n- [x] Start {task:t-start}\n\nBetween.\n\n- [ ] Check {task:t-check}\n";

/// A vault of `Build.md` and a note without tasks, opened with its index running and measured.
fn opened() -> (Env, Arc<NoteIndex>) {
    let mut e = env(|store| Some(NotesIdentity::new(store)));
    e.write("Build.md", BUILD);
    e.write("Loose.md", "Just text\n");
    let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&e.session);
    e.open();
    e.facts_until(indexed);
    until("both notes measured", || all_indexed(&e));
    (e, index)
}

/// Each note's task ids in the tree list the Tasks page reads, by path.
fn listed(e: &Env) -> HashMap<String, Option<Vec<String>>> {
    let options = NoteListOptions {
        fields: Some(NoteListFields::Tree),
        ..NoteListOptions::default()
    };
    let page = read::list(&e.session.current().unwrap(), &options).unwrap();
    page.notes
        .into_iter()
        .map(|note| (note.path, note.task_ids))
        .collect()
}

fn ids(list: &[&str]) -> Option<Vec<String>> {
    Some(list.iter().map(|id| (*id).to_owned()).collect())
}

fn id_at(e: &Env, path: &str) -> String {
    e.rows().into_iter().find(|(_, p)| p == path).unwrap().0
}

#[test]
fn a_listed_note_carries_its_task_ids_in_body_order_and_an_edit_reorders_them() {
    let (mut e, _index) = opened();
    let list = listed(&e);
    assert_eq!(list["Build.md"], ids(&["t-verify", "t-start", "t-check"]));
    assert_eq!(list["Loose.md"], ids(&[]));
    let open = e.session.current().unwrap();
    let item = read::list_item(&open, &id_at(&e, "Build.md")).unwrap();
    assert_eq!(
        item.unwrap().task_ids,
        ids(&["t-verify", "t-start", "t-check"])
    );

    e.write(
        "Build.md",
        "- [ ] Check {task:t-check}\n- [ ] Verify {task:t-verify}\n",
    );
    until("the edit measured", || {
        listed(&e)["Build.md"] == ids(&["t-check", "t-verify"])
    });
    e.close();
}

#[test]
fn a_note_without_a_row_lists_no_task_ids_until_the_open_measures_it_again() {
    let (mut e, _index) = opened();
    let open = e.session.current().unwrap();
    assert!(
        open.search
            .forget_note_stats(&id_at(&e, "Build.md"))
            .unwrap()
    );
    // The open vault is held while a handle to it lives.
    drop(open);
    assert_eq!(listed(&e)["Build.md"], None);
    e.close();

    e.open();
    until("the row measured again", || {
        listed(&e)["Build.md"].is_some()
    });
    assert_eq!(
        listed(&e)["Build.md"],
        ids(&["t-verify", "t-start", "t-check"])
    );
    e.close();
}
