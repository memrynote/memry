//! The command line's appends (#7733) join the text their own write turn reads. An app save
//! holds the day's (or the note's) turn, its file not landed yet, while the append starts on
//! another thread and waits for that turn: an append that read the text before its turn would
//! join the text the save replaces and write over the save. The save is released after a pause
//! that gives such a read its chance; the appends here read only in their turn, so they pass
//! whatever the timing. `append_line_to_day(date, text)` and `update_appending_line(input)` take
//! no text a caller read.

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use memry_core::crdt::body_edit::BlockEdit;
use memry_desktop::journal::update::DayUpdate;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::update::NoteUpdateInput;

use crate::journal_update::{DAY, DAY_FILE, ID, made, opened, update};

const SAVED: &str = "Saved by the app.";
const APPENDED: &str = "From the CLI.";
/// How long the app's save holds its turn once the append started: room for a read the append
/// should not make. No assertion depends on it.
const PAUSE: Duration = Duration::from_millis(300);

#[test]
fn a_day_save_that_lands_while_the_line_append_waits_stays() {
    let (mut e, notes, _) = opened();
    made(&mut e, &notes);
    let open = e.session.current().unwrap();
    let before = e.read(DAY_FILE);
    let (inside, held) = mpsc::channel();
    let (release, released) = mpsc::channel::<()>();
    notes.before_next_day_file_lands(Box::new(move || {
        inside.send(()).unwrap();
        released.recv().unwrap();
    }));

    let appended = thread::scope(|scope| {
        let save = DayUpdate {
            content: Some(format!("Morning pages.\n\n- [ ] call Ann\n\n{SAVED}")),
            ..update(DAY)
        };
        let app = scope.spawn(|| notes.update_day(&open, save).unwrap());
        held.recv().unwrap();
        let cli = scope.spawn(|| notes.append_line_to_day(&open, DAY, APPENDED).unwrap());
        thread::sleep(PAUSE);
        release.send(()).unwrap();
        app.join().unwrap();
        cli.join().unwrap()
    });

    let joined = format!("- [ ] call Ann\n\n{SAVED}\n\n{APPENDED}\n");
    assert_eq!(
        e.read(DAY_FILE),
        before.replace("- [ ] call Ann\n", &joined)
    );
    assert_eq!(
        appended.entry.content,
        format!("Morning pages.\n\n- [ ] call Ann\n\n{SAVED}\n\n{APPENDED}")
    );
}

#[test]
fn a_note_save_that_lands_while_the_line_append_waits_stays() {
    let (mut e, notes, _) = opened();
    let open = e.session.current().unwrap();
    let note = NewNoteFile {
        title: "Race".into(),
        content: "    indented start".into(),
        ..NewNoteFile::default()
    };
    let note = notes.create(&open, note).unwrap();
    e.drain();
    let (inside, held) = mpsc::channel();
    let (release, released) = mpsc::channel::<()>();

    thread::scope(|scope| {
        let save = NoteUpdateInput {
            id: note.id.clone(),
            content: Some(format!("    indented start\n\n{SAVED}\n")),
            ..NoteUpdateInput::default()
        };
        let (notes, open) = (&notes, &open);
        let app = scope.spawn(move || {
            let mut between = || {
                inside.send(()).unwrap();
                released.recv().unwrap();
            };
            notes.update_checked(open, save, &mut between).unwrap()
        });
        held.recv().unwrap();
        let append = NoteUpdateInput {
            id: note.id.clone(),
            content: Some(APPENDED.into()),
            ..NoteUpdateInput::default()
        };
        let cli = scope.spawn(|| notes.update_appending_line(open, append).unwrap());
        thread::sleep(PAUSE);
        release.send(()).unwrap();
        app.join().unwrap();
        cli.join().unwrap();
    });

    assert_eq!(
        e.read(&note.path),
        format!("    indented start\n\n{SAVED}\n\n{APPENDED}\n")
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
