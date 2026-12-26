//! The vault open's finish of the app moves a crash cut short (Step 13g, #3530), under the
//! running tier. Each test records moves in the core as the app does before it moves a file,
//! leaves the files as a crash would, and opens the vault: a move whose file got to its new
//! path is finished before the walk, one with nothing to finish is forgotten, and one the open
//! cannot settle, or cannot read, is logged and stays.

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use memry_core::api::notes_write::NotesWriter;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::domain::notes;
use memry_core::domain::notes::app_move::{AppMoved, record_key};
use memry_core::seams::secure_store::SecureStore;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::moves::MoveTo;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::consumer::Applied;
use rusqlite::OptionalExtension as _;
use vault_env::{Env, env, indexed};

/// An open vault under the notes identity, through its first walk, and its store.
fn opened() -> (Env, Arc<dyn SecureStore>) {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.open();
    e.facts_until(indexed);
    (e, kept.expect("the store"))
}

fn writer(e: &Env, store: &Arc<dyn SecureStore>) -> Arc<NotesWriter> {
    e.core().notes_writer(store.clone()).unwrap()
}

/// The note the watcher makes of a markdown file written at `rel`.
fn markdown_note(e: &mut Env, rel: &str) -> String {
    e.write(rel, "About it\n");
    let facts = e.facts_until(|fact| matches!(fact, Applied::Added { path, .. } if path == rel));
    let Some(Applied::Added { note_id, .. }) = facts.last() else {
        unreachable!()
    };
    note_id.clone()
}

fn begin(e: &Env, store: &Arc<dyn SecureStore>, id: &str, old: &str, new: &str, title: &str) {
    let moved = AppMoved {
        old_path: old,
        new_path: new,
        title: Some(title),
        keeps_kind: true,
    };
    writer(e, store).begin_app_move(id, moved).unwrap();
}

/// Closes the vault, runs `between` on it closed, and opens it through its walk. `quiet`: the
/// walk must report no file added, removed or moved.
fn reopen(e: &mut Env, quiet: bool, between: impl FnOnce(&Env)) {
    e.close();
    e.drain();
    between(e);
    e.open();
    let found = e.facts_until(indexed);
    let reported = found.iter().find(|fact| {
        matches!(
            fact,
            Applied::Added { .. } | Applied::Removed { .. } | Applied::Renamed { .. }
        )
    });
    assert!(!quiet || reported.is_none(), "the walk saw {reported:?}");
}

fn rename(e: &Env, old: &str, new: &str) {
    fs::rename(e.vault.join(old), e.vault.join(new)).unwrap();
}

fn title(e: &Env, id: &str) -> String {
    let id = id.to_owned();
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            Ok(conn
                .query_row("SELECT title FROM notes WHERE id = ?1", [id], |row| {
                    row.get(0)
                })
                .unwrap())
        })
        .unwrap()
}

fn record(e: &Env, id: &str) -> Option<String> {
    let key = record_key(id);
    e.core()
        .db_handle()
        .call_blocking(move |conn| {
            Ok(conn
                .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
                    row.get(0)
                })
                .optional()
                .unwrap())
        })
        .unwrap()
}

fn row(e: &Env, id: &str) -> Option<String> {
    e.core().note_files().by_id(id).unwrap().map(|row| row.path)
}

/// Moves of several notes, interleaved and cut short at different steps, each converge.
#[test]
fn interrupted_moves_of_several_notes_each_converge_when_the_vault_opens() {
    let (mut e, store) = opened();
    let plan = markdown_note(&mut e, "Plan.md");
    let idea = markdown_note(&mut e, "Idea.md");
    let draft = markdown_note(&mut e, "Draft.md");
    begin(&e, &store, &plan, "Plan.md", "Plan Q3.md", "Plan: Q3");
    begin(&e, &store, &idea, "Idea.md", "Idea 2.md", "Idea 2");
    begin(&e, &store, &draft, "Draft.md", "Final.md", "Final");

    reopen(&mut e, true, |e| {
        rename(e, "Idea.md", "Idea 2.md");
        rename(e, "Plan.md", "Plan Q3.md");
    });

    // The title given, which no file name holds: the watcher would have titled the note by
    // its file name.
    assert_eq!(row(&e, &plan).as_deref(), Some("Plan Q3.md"));
    assert_eq!(title(&e, &plan), "Plan: Q3");
    assert_eq!(row(&e, &idea).as_deref(), Some("Idea 2.md"));
    assert_eq!(row(&e, &draft).as_deref(), Some("Draft.md"));
    assert_eq!(title(&e, &draft), "Draft");
    for id in [&plan, &idea, &draft] {
        assert_eq!(record(&e, id), None);
    }
}

fn landed_pdf() -> (Env, Arc<dyn SecureStore>, String) {
    let (mut e, store) = opened();
    e.write("scan.pdf", "%PDF-1.4\n");
    let facts =
        e.facts_until(|fact| matches!(fact, Applied::Added { path, .. } if path == "scan.pdf"));
    let Some(Applied::Added { note_id, .. }) = facts.last() else {
        unreachable!()
    };
    let id = note_id.clone();
    reopen(&mut e, true, |_| {});
    let metadata = fs::metadata(e.vault.join("scan.pdf")).unwrap();
    let stamp = files::stamp(&metadata).unwrap();
    let device = writer(&e, &store).device_id();
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            notes::record_own_file(conn, &id, "own", &device, 1)?;
            files::record(conn, &id, "scan.pdf", "own", Some(&stamp), 1)
        })
        .unwrap();
    (e, store, id)
}

fn check_pdf(e: &Env, id: &str, path: &str, expected_title: &str) {
    assert_eq!(e.rows(), [(id.to_owned(), path.to_owned())]);
    assert_eq!(title(e, id), expected_title);
    assert_eq!(record(e, id), None);
    assert_eq!(e.read(path), "%PDF-1.4\n");
    let current = fs::metadata(e.vault.join(path)).unwrap();
    e.core()
        .db_handle()
        .read_blocking(|conn| {
            assert_eq!(notes::own_file(conn, id)?.as_deref(), Some("own"));
            assert_eq!(files::path_of(conn, id, "own")?.as_deref(), Some(path));
            assert_eq!(
                files::holds_recorded(conn, id, path, Some(&current))?,
                Some(true)
            );
            Ok(())
        })
        .unwrap();
}

/// A file note's row has no hash, so only the record pairs its moved file with it.
#[test]
fn a_recorded_move_of_a_file_note_is_finished_when_the_vault_opens() {
    let (mut e, store, id) = landed_pdf();
    begin(&e, &store, &id, "scan.pdf", "Scan March.pdf", "Scan: March");

    reopen(&mut e, true, |e| rename(e, "scan.pdf", "Scan March.pdf"));

    check_pdf(&e, &id, "Scan March.pdf", "Scan: March");
    assert!(
        e.core()
            .db_handle()
            .read_blocking(|conn| files::recorded_id(conn, &id, "scan.pdf"))
            .unwrap()
            .is_none()
    );
}

#[test]
fn a_conflicting_attachment_rolls_back_the_interrupted_move_before_the_walk() {
    for (new, requested) in [("Receipt.pdf", "Receipt"), ("SCAN.pdf", "SCAN")] {
        let (mut e, store, id) = landed_pdf();
        let original = title(&e, &id);
        begin(&e, &store, &id, "scan.pdf", new, requested);
        e.core()
            .db_handle()
            .call_blocking(|conn| files::record(conn, &id, new, "other", None, 2))
            .unwrap();

        // Both paths can resolve to one file. Only the directory entry tells its spelling.
        let listed = |e: &Env, name: &str| {
            fs::read_dir(&e.vault)
                .unwrap()
                .any(|entry| entry.unwrap().file_name() == name)
        };
        reopen(&mut e, true, |e| {
            rename(e, "scan.pdf", new);
            assert!(listed(e, new));
        });
        assert!(listed(&e, "scan.pdf"), "did not roll back {new}");
        assert!(!listed(&e, new));
        check_pdf(&e, &id, "scan.pdf", &original);
        assert_eq!(
            e.core()
                .db_handle()
                .read_blocking(|conn| files::path_of(conn, &id, "other"))
                .unwrap()
                .as_deref(),
            Some(new)
        );
    }
}

fn upload_path(e: &Env, path: &str, absolute: bool) -> String {
    if absolute {
        e.session
            .current()
            .unwrap()
            .path
            .join(path)
            .to_string_lossy()
            .into_owned()
    } else {
        path.to_owned()
    }
}

#[test]
fn uploads_at_either_endpoint_hold_a_local_rename_until_settlement() {
    for absolute in [true, false] {
        for endpoint in ["scan.pdf", "Receipt.pdf"] {
            let (e, store, id) = landed_pdf();
            let original = title(&e, &id);
            let notes = NotesService::new(e.tier.clone(), store);
            let open = e.session.current().unwrap();
            let path = upload_path(&e, endpoint, absolute);
            let db = e.core().db_handle();
            let result = notes.move_checked(&open, &id, MoveTo::Title("Receipt"), &mut || {
                db.call_blocking(|conn| upload_queue::enqueue(conn, &id, &path, 1))
                    .unwrap();
                Ok(())
            });
            assert!(result.is_err(), "{path}");
            assert!(notes.rename(&open, &id, "Receipt").is_err());
            check_pdf(&e, &id, "scan.pdf", &original);
            assert!(!e.vault.join("Receipt.pdf").try_exists().unwrap());
            db.call_blocking(|conn| {
                assert!(upload_queue::has_pending(conn, &id, &path)?);
                upload_queue::clear(conn, &id, &path)?;
                upload_queue::enqueue(conn, &id, "other.pdf", 2)
            })
            .unwrap();
            notes.rename(&open, &id, "Receipt").unwrap();
            check_pdf(&e, &id, "Receipt.pdf", "Receipt");
            assert_eq!(
                db.read_blocking(upload_queue::list_all).unwrap(),
                [(id, "other.pdf".to_owned())]
            );
        }
    }
}

#[test]
fn uploads_at_either_endpoint_hold_an_interrupted_rename_on_reopen() {
    for absolute in [true, false] {
        for endpoint in ["scan.pdf", "Receipt.pdf", "other.pdf"] {
            let (mut e, store, id) = landed_pdf();
            let original = title(&e, &id);
            begin(&e, &store, &id, "scan.pdf", "Receipt.pdf", "Receipt");
            let path = upload_path(&e, endpoint, absolute);
            e.core()
                .db_handle()
                .call_blocking(|conn| upload_queue::enqueue(conn, &id, &path, 1))
                .unwrap();
            reopen(&mut e, true, |e| rename(e, "scan.pdf", "Receipt.pdf"));
            if endpoint == "other.pdf" {
                check_pdf(&e, &id, "Receipt.pdf", "Receipt");
                assert!(!e.vault.join("scan.pdf").try_exists().unwrap());
            } else {
                check_pdf(&e, &id, "scan.pdf", &original);
                assert!(!e.vault.join("Receipt.pdf").try_exists().unwrap());
            }
            assert_eq!(
                e.core()
                    .db_handle()
                    .read_blocking(upload_queue::list_all)
                    .unwrap(),
                [(id, path)]
            );
        }
    }
}

/// On a volume that folds case both spellings name the file, so the open looks for the exact
/// name in its folder.
#[test]
fn a_recorded_move_that_changes_only_case_is_finished_when_the_vault_opens() {
    let (mut e, store) = opened();
    let id = markdown_note(&mut e, "plan.md");
    begin(&e, &store, &id, "plan.md", "Plan.md", "Plan");

    reopen(&mut e, true, |e| rename(e, "plan.md", "Plan.md"));

    assert_eq!(row(&e, &id).as_deref(), Some("Plan.md"));
    assert_eq!(record(&e, &id), None);
}

/// A note moved into a journal day's path is that day once the move is finished: the open
/// finishes the move with the record owed it, and its walk makes the file the day, deleting the
/// note (Step 13m-6, `renameKeepsJournalDate`).
#[test]
fn a_recorded_move_into_a_days_path_makes_the_day_at_the_open() {
    let (mut e, store) = opened();
    let id = markdown_note(&mut e, "work/2025-01-14.md");
    begin(
        &e,
        &store,
        &id,
        "work/2025-01-14.md",
        "journal/2025-01-14.md",
        "Jan 14",
    );

    reopen(&mut e, false, |e| {
        fs::create_dir_all(e.vault.join("journal")).unwrap();
        rename(e, "work/2025-01-14.md", "journal/2025-01-14.md");
    });

    assert_eq!(row(&e, &id), None);
    assert_eq!(
        row(&e, "j2025-01-14").as_deref(),
        Some("journal/2025-01-14.md")
    );
    assert!(writer(&e, &store).owed_places().unwrap().is_empty());
    assert_eq!(record(&e, &id), None);
}

/// Nothing of these moves is left to finish, so each record goes and the walk reports what is
/// on disk: another file at the new path (the move never replaces one), and neither file.
#[test]
fn a_recorded_move_whose_file_is_not_at_the_new_path_alone_is_forgotten() {
    let (mut e, store) = opened();
    let taken = markdown_note(&mut e, "Taken.md");
    let lost = markdown_note(&mut e, "Lost.md");
    begin(&e, &store, &taken, "Taken.md", "Other.md", "Other");
    begin(&e, &store, &lost, "Lost.md", "Found.md", "Found");

    reopen(&mut e, false, |e| {
        e.write("Other.md", "Someone else's\n");
        fs::remove_file(e.vault.join("Lost.md")).unwrap();
    });

    assert_eq!(row(&e, &taken).as_deref(), Some("Taken.md"));
    assert_eq!(title(&e, &taken), "Taken");
    assert_eq!(record(&e, &taken), None);
    assert_eq!(record(&e, &lost), None);
}

/// A move whose note's row is no longer at the old path has nothing left to finish, though the
/// file is at the new path alone: the row moved already (an older build's watcher paired the
/// file), or the note was deleted and its row went. The record goes, and the note's title stays.
#[test]
fn a_recorded_move_whose_row_moved_already_or_went_is_forgotten() {
    let (mut e, store) = opened();
    let there = markdown_note(&mut e, "There.md");
    let deleted = markdown_note(&mut e, "Deleted.md");
    begin(
        &e,
        &store,
        &there,
        "Before.md",
        "There.md",
        "There: at last",
    );
    begin(&e, &store, &deleted, "Deleted.md", "Gone.md", "Gone");
    writer(&e, &store).delete(deleted.clone()).unwrap();
    e.core().note_files().remove(&deleted).unwrap();

    reopen(&mut e, false, |e| rename(e, "Deleted.md", "Gone.md"));

    assert_eq!(row(&e, &there).as_deref(), Some("There.md"));
    assert_eq!(title(&e, &there), "There");
    assert_eq!(record(&e, &there), None);
    assert_eq!(title(&e, &deleted), "Deleted");
    assert_eq!(record(&e, &deleted), None);
}

/// A move the open cannot settle stays, logged, and does not stop the open or another note's
/// move: one whose finish fails (another row holds the new path), one whose folder cannot be
/// listed, and records another version wrote or no version can read, byte for byte.
#[test]
fn a_recorded_move_the_open_cannot_settle_is_logged_and_stays() {
    let (mut e, store) = opened();
    let held = markdown_note(&mut e, "Held.md");
    let later = markdown_note(&mut e, "Later.md");
    let newer = markdown_note(&mut e, "Newer.md");
    let garbled = markdown_note(&mut e, "Garbled.md");
    let plan = markdown_note(&mut e, "Plan.md");
    begin(&e, &store, &held, "Held.md", "Holder.md", "Holder");
    begin(&e, &store, &plan, "Plan.md", "Plan 2.md", "Plan 2");
    let unread = [
        (
            &newer,
            r#"{"version":2,"oldPath":"Newer.md","newPath":"N.md"}"#,
        ),
        (&garbled, "not json"),
    ];
    for (id, value) in unread {
        let (key, value) = (record_key(id), value.to_owned());
        e.core()
            .db_handle()
            .call_blocking(move |conn| {
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES (?1, ?2)",
                    [key, value],
                )
                .unwrap();
                Ok(())
            })
            .unwrap();
    }
    let holder = writer(&e, &store).create("Holder".into(), None).unwrap();
    e.core()
        .note_files()
        .upsert_stat(NoteFileStat {
            note_id: holder,
            path: "Holder.md".into(),
            file_type: "markdown".into(),
            mime_type: None,
            file_size: None,
            content_hash: None,
            file_hash: None,
            indexed_at: 0,
        })
        .unwrap();
    let log = logged(tracing::Level::WARN, || {
        reopen(&mut e, false, |e| {
            rename(e, "Held.md", "Holder.md");
            rename(e, "Plan.md", "Plan 2.md");
        });
    });

    assert!(record(&e, &held).is_some());
    for (id, value) in unread {
        assert_eq!(record(&e, id).as_deref(), Some(value));
    }
    assert_eq!(log.matches(STAYS).count(), 3, "{log}");
    assert_eq!(row(&e, &later).as_deref(), Some("Later.md"));
    assert_eq!(row(&e, &plan).as_deref(), Some("Plan 2.md"));
}

/// A folder of the move that cannot be listed leaves the open unable to tell where the file
/// is: the record stays. The open's hooks run before `open` returns, so the finish has run;
/// the walk is not awaited, since a watcher on Linux cannot start over a folder it cannot read.
#[cfg(unix)]
#[test]
fn a_recorded_move_whose_folder_cannot_be_listed_stays() {
    use std::os::unix::fs::PermissionsExt as _;

    let (mut e, store) = opened();
    let id = markdown_note(&mut e, "Plan.md");
    begin(&e, &store, &id, "Plan.md", "locked/Plan.md", "Plan");
    let locked = e.vault.join("locked");
    let mode = |mode| fs::set_permissions(&locked, fs::Permissions::from_mode(mode)).unwrap();

    e.close();
    fs::create_dir(&locked).unwrap();
    rename(&e, "Plan.md", "locked/Plan.md");
    mode(0o000);
    let log = logged(tracing::Level::WARN, || e.open());
    mode(0o755);

    assert!(record(&e, &id).is_some());
    assert_eq!(log.matches(STAYS).count(), 1, "{log}");
}

/// A name the user's file system holds is a path of the vault: a `:` in a file name and a
/// folder whose name ends in a space (both refused on Windows, which never lists them).
#[cfg(unix)]
#[test]
fn a_recorded_move_of_a_name_with_a_colon_is_finished_when_the_vault_opens() {
    let (mut e, store) = opened();
    let id = markdown_note(&mut e, "Notes /Re: plan.md");
    begin(
        &e,
        &store,
        &id,
        "Notes /Re: plan.md",
        "Notes /Re: plan Q3.md",
        "Re: plan Q3",
    );

    reopen(&mut e, true, |e| {
        rename(e, "Notes /Re: plan.md", "Notes /Re: plan Q3.md");
    });

    assert_eq!(row(&e, &id).as_deref(), Some("Notes /Re: plan Q3.md"));
    assert_eq!(title(&e, &id), "Re: plan Q3");
    assert_eq!(record(&e, &id), None);
}

/// A volume that stores names decomposed (HFS+) lists `Café.md` as `Cafe\u{301}.md`, while
/// the record holds what the app asked for. The open compares the two composed. Asserted on
/// the finish's own line, since a volume that does not normalize then sees two names.
#[test]
fn a_recorded_move_whose_name_is_stored_decomposed_is_finished() {
    let (mut e, store) = opened();
    let id = markdown_note(&mut e, "Plan.md");
    begin(
        &e,
        &store,
        &id,
        "Plan.md",
        "Caf\u{e9}.md",
        "Caf\u{e9}: menu",
    );
    e.close();
    rename(&e, "Plan.md", "Cafe\u{301}.md");

    let log = logged(tracing::Level::INFO, || e.open());

    let finished = log
        .lines()
        .any(|line| line.contains("finished an interrupted app move") && line.contains(&id));
    assert!(finished, "{log}");
    assert_eq!(record(&e, &id), None);
}

const STAYS: &str = "an interrupted app move stays for the next open";

/// What `f` logged at `level` and above on this thread, where the open's hooks run.
pub(crate) fn logged(level: tracing::Level, f: impl FnOnce()) -> String {
    let log = Log::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(log.clone())
        .with_max_level(level)
        .with_ansi(false)
        .finish();
    tracing::subscriber::with_default(subscriber, f);
    log.text()
}

/// What the open logged, for the test that it said why it left a record.
#[derive(Clone, Default)]
pub(crate) struct Log(Arc<Mutex<Vec<u8>>>);

impl Log {
    pub(crate) fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }
}

impl Write for Log {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Log {
    type Writer = Log;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}
