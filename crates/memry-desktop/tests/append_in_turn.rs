//! The command line's appends (#7733) join the text their own write turn reads. A save that lands
//! after any point where a caller could have read the day or the note (here, a file another
//! process writes right before the append) stays, with the appended text after it.
//! `append_line_to_day(date, text)` and `update_appending_line(input)` take no text a caller
//! read, so no stale base can reach the write.

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use memry_core::crdt::body_edit::BlockEdit;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::update::NoteUpdateInput;

use crate::journal_update::{DAY, DAY_FILE, ID, made, opened};

const SAVED: &str = "Saved by the app.";
const APPENDED: &str = "From the CLI.";

#[test]
fn a_day_save_that_lands_before_the_line_append_stays() {
    let (mut e, notes, _) = opened();
    made(&mut e, &notes);
    let open = e.session.current().unwrap();
    let read = e.read(DAY_FILE);
    e.write(DAY_FILE, &format!("{read}\n{SAVED}\n"));

    let appended = notes.append_line_to_day(&open, DAY, APPENDED).unwrap();

    assert_eq!(e.read(DAY_FILE), format!("{read}\n{SAVED}\n\n{APPENDED}\n"));
    assert_eq!(
        appended.entry.content,
        format!("Morning pages.\n\n- [ ] call Ann\n\n{SAVED}\n\n{APPENDED}")
    );
}

#[test]
fn a_note_save_that_lands_before_the_line_append_stays() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    let note = NewNoteFile {
        title: "Race".into(),
        content: "    indented start".into(),
        ..NewNoteFile::default()
    };
    let note = notes.create(&open, note).unwrap();
    e.drain();
    let read = e.read(&note.path);
    e.write(&note.path, &format!("{read}\n{SAVED}\n"));

    let input = NoteUpdateInput {
        id: note.id.clone(),
        content: Some(APPENDED.into()),
        ..NoteUpdateInput::default()
    };
    notes.update_appending_line(&open, input).unwrap();

    assert_eq!(
        e.read(&note.path),
        format!("{read}\n{SAVED}\n\n{APPENDED}\n")
    );
}

/// A day only its record holds (another device's, its file not written yet) keeps that text,
/// with the append after it; the update the command line used to send wrote over it.
#[test]
fn a_line_append_over_a_text_only_the_record_holds_goes_after_it() {
    let (e, notes, store) = opened();
    let open = e.session.current().unwrap();
    let journal = open.vault.journal(store).unwrap();
    let edit = BlockEdit::InsertParagraph {
        after_block_id: None,
        text: "From the phone.".into(),
        new_block_id: "b-phone".into(),
    };
    journal.edit_day(DAY.into(), edit).unwrap();

    let appended = notes.append_line_to_day(&open, DAY, APPENDED).unwrap();

    assert!(appended.created, "the day had no file");
    assert_eq!(
        appended.entry.content,
        format!("From the phone.\n\n{APPENDED}")
    );
    assert_eq!(e.body(ID), format!("From the phone.\n{APPENDED}"));
}
