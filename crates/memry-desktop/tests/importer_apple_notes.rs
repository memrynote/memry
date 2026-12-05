//! The Apple Notes importer through `Importer::run` on a synthetic `NoteStore.sqlite`
//! (`apple-notes-importer.test.ts` and `apple-notes-locked.test.ts`): what it creates, the
//! attachments it saves, what it skips and the folder pick. The registry lists it on macOS
//! only, and a run elsewhere fails at once (`register-builtins.ts`, `apple-notes-importer.ts`).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use flate2::Compression;
use flate2::write::GzEncoder;
use memry_desktop::import::apple_notes::AppleNotesImporter;
use memry_desktop::import::apple_notes::locked::{CHECK_CANCELLED, check_notes_unlock};
use memry_desktop::import::apple_notes::store::{ACCESS_DENIED_HINT, scan_folders};
use memry_desktop::import::{
    ImportContext, ImportError, ImportInput, ImportSummary, Importer, Registry,
};
use serde_json::{Map, Value};
use tokio_util::sync::CancellationToken;

use crate::import_support::{RecordingSink, Timeline};

fn varint(mut value: u64) -> Vec<u8> {
    let mut out = Vec::new();
    while value >= 0x80 {
        out.push((value as u8) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
    out
}

fn int(number: u64, value: u64) -> Vec<u8> {
    [varint(number << 3), varint(value)].concat()
}

fn bytes(number: u64, value: &[u8]) -> Vec<u8> {
    [
        varint(number << 3 | 2),
        varint(value.len() as u64),
        value.to_vec(),
    ]
    .concat()
}

/// A gzipped `Document` of `text` and its runs, each `(length, fields)`.
fn body(text: &str, runs: &[(u64, Vec<u8>)]) -> Vec<u8> {
    let mut note = bytes(2, text.as_bytes());
    for (length, fields) in runs {
        note.extend(bytes(5, &[int(1, *length), fields.clone()].concat()));
    }
    let mut gz = GzEncoder::new(Vec::new(), Compression::default());
    gz.write_all(&bytes(3, &note)).unwrap();
    gz.finish().unwrap()
}

fn attachment(id: &str, uti: &str) -> Vec<u8> {
    bytes(
        12,
        &[bytes(1, id.as_bytes()), bytes(2, uti.as_bytes())].concat(),
    )
}

/// `buildSyntheticDb` with attachments: account `iCloud` with `Work` and `Work/Clients`, the
/// trash; in `Work` a note with a title, bold text, a checkbox, an image and a URL card, and a
/// locked note; one note in `Clients` and one in the trash.
fn library(dir: &Path) -> PathBuf {
    let library = dir.join("group.com.apple.notes");
    let media = library.join("Accounts/ACCT-UUID/Media/MEDIA-1/GEN-1");
    fs::create_dir_all(&media).unwrap();
    fs::write(media.join("photo.png"), b"\x89PNG fixture").unwrap();
    let db = rusqlite::Connection::open(library.join("NoteStore.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE z_primarykey (Z_ENT INTEGER, Z_NAME TEXT);
         CREATE TABLE ziccloudsyncingobject (
           z_pk INTEGER PRIMARY KEY, z_ent INTEGER, zname TEXT, zidentifier TEXT, ztitle TEXT,
           ztitle1 TEXT, ztitle2 TEXT, zfolder INTEGER, zparent INTEGER, zfoldertype INTEGER,
           zowner INTEGER, zcreationdate1 REAL, zmodificationdate1 REAL,
           zispasswordprotected INTEGER, ztypeuti TEXT, zurlstring TEXT, zmedia INTEGER,
           zgeneration1 TEXT, zfilename TEXT, zmergeabledata1 BLOB);
         CREATE TABLE zicnotedata (z_pk INTEGER PRIMARY KEY, znote INTEGER, zdata BLOB);
         INSERT INTO z_primarykey VALUES (1, 'ICAccount'), (2, 'ICFolder'), (3, 'ICNote'),
           (4, 'ICMedia'), (5, 'ICAttachment');
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, zname, zidentifier)
           VALUES (10, 1, 'iCloud', 'ACCT-UUID');
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, ztitle2, zparent, zidentifier, zfoldertype, zowner)
           VALUES (20, 2, 'Work', NULL, 'WORK-UUID', 0, 10),
                  (21, 2, 'Clients', 20, 'CLIENTS-UUID', 0, 10),
                  (22, 2, 'Recently Deleted', NULL, 'TRASH-UUID', 1, 10);
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, zidentifier, zgeneration1, zfilename)
           VALUES (40, 4, 'MEDIA-1', 'GEN-1', 'photo.png');
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, zidentifier, ztypeuti, ztitle, zurlstring, zmedia)
           VALUES (41, 5, 'IMG-ATT', 'public.png', NULL, NULL, 40),
                  (42, 5, 'URL-ATT', 'public.url', ' Example ', 'https://example.com', NULL);",
    )
    .unwrap();
    let mut note = db
        .prepare(
            "INSERT INTO ziccloudsyncingobject (z_pk, z_ent, ztitle1, zfolder, zcreationdate1, zmodificationdate1, zispasswordprotected) VALUES (?, 3, ?, ?, 700000000, 700000100, ?)",
        )
        .unwrap();
    let mut data = db
        .prepare("INSERT INTO zicnotedata (znote, zdata) VALUES (?, ?)")
        .unwrap();
    let text = "My Note\nsome word\ntask\n\u{fffc}\n\u{fffc}\n";
    let runs = [
        (8, bytes(2, &int(1, 0))),
        (5, Vec::new()),
        (4, int(5, 1)),
        (1, Vec::new()),
        (5, bytes(2, &int(1, 103))),
        (1, attachment("IMG-ATT", "public.png")),
        (1, Vec::new()),
        (1, attachment("URL-ATT", "public.url")),
        (1, Vec::new()),
    ];
    for (pk, title, folder, locked, zdata) in [
        (30, "My Note", 20, 0, body(text, &runs)),
        (31, "Secret", 20, 1, body("Secret\n", &[(7, Vec::new())])),
        (32, "Client", 21, 0, body("Client\n", &[(7, Vec::new())])),
        (33, "Old", 22, 0, body("Old\n", &[(4, Vec::new())])),
    ] {
        note.execute(rusqlite::params![pk, title, folder, locked])
            .unwrap();
        data.execute(rusqlite::params![pk, zdata]).unwrap();
    }
    library
}

fn run(
    path: &Path,
    options: Option<Value>,
) -> (Result<(), ImportError>, ImportSummary, Vec<Value>) {
    let (outcome, summary, timeline) = run_recorded(path, options);
    let notes = timeline
        .into_iter()
        .filter(|entry| entry["op"] == "createNote")
        .collect();
    (outcome, summary, notes)
}

/// [`run`] with every write the sink recorded.
fn run_recorded(
    path: &Path,
    options: Option<Value>,
) -> (Result<(), ImportError>, ImportSummary, Vec<Value>) {
    let timeline: Timeline = Arc::new(Mutex::new(Vec::new()));
    let mut ctx = ImportContext::new("an1", CancellationToken::new(), Box::new(|_| {}));
    let sink = RecordingSink::new(Arc::clone(&timeline));
    let input = ImportInput {
        source_paths: vec![path.to_string_lossy().into_owned()],
        options: options.map(|options| match options {
            Value::Object(map) => map,
            _ => Map::new(),
        }),
    };
    let outcome = AppleNotesImporter.run(&input, &mut ctx, &sink);
    let recorded = timeline.lock().unwrap().clone();
    (outcome, ctx.summary(), recorded)
}

#[test]
fn the_registry_lists_apple_notes_on_macos_only() {
    let listed = Registry::builtin().get("apple-notes").is_some();
    assert_eq!(listed, cfg!(target_os = "macos"));
}

#[cfg(not(target_os = "macos"))]
#[test]
fn a_run_off_macos_fails_at_once() {
    // 'fails fast off macOS'
    let dir = tempfile::tempdir().unwrap();
    let (outcome, summary, notes) = run(&library(dir.path()), None);
    assert!(outcome.is_ok());
    assert_eq!(summary.imported, 0);
    assert_eq!(summary.failed.len(), 1);
    assert_eq!(
        summary.failed[0].error,
        "Apple Notes import is only available on macOS"
    );
    assert!(notes.is_empty());
}

#[cfg(target_os = "macos")]
#[test]
fn imports_the_library_with_attachments_and_keeps_locked_and_trashed_notes_out() {
    // 'imports a note into Apple Notes/<folder> with converted markdown', 'preserves Apple Notes
    // CoreTime created timestamp', 'embeds an image attachment with the final body in one
    // createNote', 'converts a public.url attachment into a markdown link', 'resolves the full
    // folder chain', 'keeps every locked note out when no password is given'
    let dir = tempfile::tempdir().unwrap();
    let (outcome, summary, notes) = run(&library(dir.path()), None);
    outcome.unwrap();

    assert_eq!(summary.imported, 2, "{summary:?}");
    assert_eq!(summary.attachments, 1, "{summary:?}");
    assert_eq!(summary.skipped, 1, "{summary:?}");
    assert!(summary.failed.is_empty(), "{summary:?}");
    let reasons = serde_json::to_value(&summary.skipped_reasons).unwrap();
    assert_eq!(
        reasons[0]["reason"]["code"], "appleNotes.lockedNote",
        "{reasons}"
    );

    let titles: Vec<&str> = notes
        .iter()
        .map(|note| note["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["My Note", "Client"]);
    let mine = &notes[0];
    assert_eq!(mine["folder"], "Apple Notes/Work");
    assert_eq!(mine["id"], "note-1");
    assert_eq!(mine["modified"], "2023-03-08T20:28:20.000Z");
    let content = mine["content"].as_str().unwrap();
    assert!(
        content.starts_with("# My Note\nsome **word**\n- [ ] task\n"),
        "{content}"
    );
    assert!(
        content.contains("(attachments/note-1/photo.png)"),
        "{content}"
    );
    assert!(
        content.ends_with("\n[Example](https://example.com)"),
        "{content}"
    );
    assert!(!content.contains("apple-notes-attachment:"), "{content}");
    assert_eq!(notes[1]["folder"], "Apple Notes/Work/Clients");
}

#[cfg(target_os = "macos")]
#[test]
fn imports_only_the_picked_folders() {
    // 'imports only the picked folders, and everything when the selection is empty'
    let dir = tempfile::tempdir().unwrap();
    let path = library(dir.path());

    let (_, _, picked) = run(
        &path,
        Some(serde_json::json!({ "folderIds": ["CLIENTS-UUID"] })),
    );
    let (_, _, everything) = run(&path, Some(serde_json::json!({ "folderIds": [] })));

    let titles = |notes: &[Value]| -> Vec<String> {
        notes
            .iter()
            .map(|note| note["title"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(titles(&picked), ["Client"]);
    assert_eq!(titles(&everything), ["My Note", "Client"]);
}

#[cfg(target_os = "macos")]
#[test]
fn a_wrong_password_keeps_locked_notes_out_with_its_own_reason() {
    // 'skips every locked note on a wrong password and never echoes it'
    let dir = tempfile::tempdir().unwrap();
    let (_, summary, _) = run(
        &library(dir.path()),
        Some(serde_json::json!({ "notesPassword": "hunter2" })),
    );
    let reasons = serde_json::to_string(&summary.skipped_reasons).unwrap();
    // The fixture's locked note has no key material, so no password can open it.
    assert!(reasons.contains("appleNotes.lockedUnreadable"), "{reasons}");
    assert!(!reasons.contains("hunter2"), "{reasons}");
}

#[cfg(target_os = "macos")]
#[test]
fn a_folder_without_a_library_fails_the_run_with_electrons_sentence() {
    let dir = tempfile::tempdir().unwrap();
    let (outcome, _, notes) = run(dir.path(), None);
    let error = outcome.unwrap_err().to_string();
    assert!(
        error.starts_with("Apple Notes database not found at "),
        "{error}"
    );
    assert!(notes.is_empty());
}

#[cfg(target_os = "macos")]
#[test]
fn a_media_path_that_steps_out_of_the_notes_folder_is_not_read() {
    // Electron joined `zgeneration1` and `zfilename` as the library gave them, so `..` read a
    // file outside the Notes folder (`apple-notes-importer.ts:416-437`).
    let dir = tempfile::tempdir().unwrap();
    let path = library(dir.path());
    fs::write(dir.path().join("planted.png"), b"outside the Notes folder").unwrap();
    // The media folder exists, so the join also resolves on disk, not only as text.
    fs::create_dir_all(path.join("Media/MEDIA-2")).unwrap();
    let db = rusqlite::Connection::open(path.join("NoteStore.sqlite")).unwrap();
    db.execute_batch(
        "INSERT INTO ziccloudsyncingobject (z_pk, z_ent, zidentifier, zgeneration1, zfilename)
           VALUES (43, 4, 'MEDIA-2', '..', '../../planted.png');
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, zidentifier, ztypeuti, zmedia)
           VALUES (44, 5, 'OUT-ATT', 'public.png', 43);
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, ztitle1, zfolder, zispasswordprotected)
           VALUES (34, 3, 'Outside', 21, 0);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO zicnotedata (znote, zdata) VALUES (34, ?)",
        [body(
            "Outside\n\u{fffc}",
            &[(8, Vec::new()), (1, attachment("OUT-ATT", "public.png"))],
        )],
    )
    .unwrap();
    drop(db);

    let (outcome, summary, notes) = run(
        &path,
        Some(serde_json::json!({ "folderIds": ["CLIENTS-UUID"] })),
    );
    outcome.unwrap();
    assert_eq!(summary.attachments, 0, "{summary:?}");
    let reasons = serde_json::to_string(&summary.skipped_reasons).unwrap();
    assert!(reasons.contains("attachment bytes unreadable"), "{reasons}");
    let outside = notes
        .iter()
        .find(|note| note["title"] == "Outside")
        .unwrap();
    assert!(
        outside["content"]
            .as_str()
            .unwrap()
            .contains("apple-notes-attachment:OUT-ATT"),
        "{outside}"
    );
}

#[cfg(target_os = "macos")]
#[test]
fn a_note_past_the_size_cap_discards_the_attachments_saved_for_it() {
    // The image is saved, then the URL card's link takes the note past 64 MB: the note is
    // not written, so the saved image would be a file no note names.
    let dir = tempfile::tempdir().unwrap();
    let path = library(dir.path());
    let db = rusqlite::Connection::open(path.join("NoteStore.sqlite")).unwrap();
    let url = format!("https://example.com/{}", "a".repeat(32 * 1024 * 1024));
    db.execute(
        "INSERT INTO ziccloudsyncingobject (z_pk, z_ent, zidentifier, ztypeuti, zurlstring)
           VALUES (45, 5, 'HUGE-URL', 'public.url', ?)",
        [&url],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO ziccloudsyncingobject (z_pk, z_ent, ztitle1, zfolder, zispasswordprotected)
           VALUES (35, 3, 'Huge', 21, 0);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO zicnotedata (znote, zdata) VALUES (35, ?)",
        [body(
            "Huge\n\u{fffc}\u{fffc}",
            &[
                (5, Vec::new()),
                (1, attachment("IMG-ATT", "public.png")),
                (1, attachment("HUGE-URL", "public.url")),
            ],
        )],
    )
    .unwrap();
    drop(db);

    let (outcome, summary, recorded) = run_recorded(
        &path,
        Some(serde_json::json!({ "folderIds": ["CLIENTS-UUID"] })),
    );
    outcome.unwrap();
    assert_eq!(summary.failed.len(), 1, "{summary:?}");
    assert_eq!(
        summary.failed[0].error,
        "Note is larger than 64 MB with its attachments"
    );
    let ops =
        |op: &str| -> Vec<&Value> { recorded.iter().filter(|entry| entry["op"] == op).collect() };
    let saved = ops("saveAttachment");
    assert_eq!(saved.len(), 1, "{saved:?}");
    let discarded = ops("discardAttachments");
    assert_eq!(discarded.len(), 1, "{recorded:?}");
    assert_eq!(discarded[0]["noteId"], saved[0]["noteId"]);
    assert_eq!(discarded[0]["names"], serde_json::json!(["photo.png"]));
    let titles: Vec<&Value> = ops("createNote")
        .iter()
        .map(|note| &note["title"])
        .collect();
    assert_eq!(titles, ["Client"]);
}

#[test]
fn a_password_check_stops_when_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let path = library(dir.path());
    let path = path.to_str().unwrap();
    assert_eq!(
        check_notes_unlock(path, "hunter2", &|| false).map(|check| check.total),
        Ok(1)
    );
    assert_eq!(
        check_notes_unlock(path, "hunter2", &|| true).unwrap_err().0,
        CHECK_CANCELLED
    );
}

#[test]
fn a_wal_that_cannot_be_copied_fails_the_open_instead_of_reading_a_stale_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = library(dir.path());
    fs::create_dir(path.join("NoteStore.sqlite-wal")).unwrap();
    let error = scan_folders(path.to_str().unwrap()).unwrap_err().0;
    // Windows refuses to copy a folder as an access denial, which the open tells as the access
    // hint; elsewhere the failure names the sidecar.
    if cfg!(windows) {
        assert_eq!(error, ACCESS_DENIED_HINT);
    } else {
        assert!(error.contains("NoteStore.sqlite-wal"), "{error}");
    }
}
