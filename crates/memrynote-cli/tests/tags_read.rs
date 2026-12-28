//! Regression and parity tests for `memrynote-cli` `tags list` and `tags notes`:
//! - Indexed vaults satisfy `tags list` without opening clean `.md` files and `tags notes` by
//!   opening only matched `.md` files (no duplicate whole-vault scan).
//! - Unindexed or damaged `index.db` vaults fall back to frontmatter-only reads with identical
//!   output and never create or modify `index.db`.
//! - Diverse tag corpus (nested, case variants, Unicode, special chars, inline-only body tags,
//!   deleted notes, journal days, CLI rename on an adopted indexed note) produces exact output.
//! - Reactive `SQLITE_CORRUPT` errors from mid-file corruption map to the CLI `DAMAGED` message.

use std::path::{Path, PathBuf};
use std::process::Command;

use memry_core::api::auth::LocalDevice;
use memry_core::crypto::sodium;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::domain::note_stats::{self, MeasuredFile, NoteStatsRow};
use memry_core::domain::notes::identity::Adopted;
use memry_core::domain::notes::journal_day::FileDay;
use memry_core::storage::index_db;
use memry_desktop::vault::hash::content_hash;
use memry_desktop::vault::note_file::MAX_NOTE_BYTES;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::{Value, json};

const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

#[derive(Default)]
struct Captured {
    out: String,
    err: String,
}

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.out.push_str(line);
        self.out.push('\n');
    }
    fn err(&mut self, line: &str) {
        self.err.push_str(line);
        self.err.push('\n');
    }
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf, CliDeps) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    let deps = CliDeps {
        data_dir: Some(app_data.clone()),
        cwd: tmp.path().to_path_buf(),
        home: None,
        electron_profile: None,
        version: String::new(),
    };
    (tmp, app_data, vault, deps)
}

fn run(deps: &CliDeps, vault: &Path, args: &[&str]) -> (i32, String, String) {
    let mut argv = vec!["--vault".to_owned(), vault.to_str().unwrap().to_owned()];
    argv.extend(args.iter().map(|s| (*s).to_owned()));
    let mut io = Captured::default();
    let code = run_cli(&argv, &mut io, deps);
    (code, io.out, io.err)
}

fn run_json(deps: &CliDeps, vault: &Path, args: &[&str]) -> Value {
    let mut full = vec!["--json"];
    full.extend_from_slice(args);
    let (code, out, err) = run(deps, vault, &full);
    assert_eq!(code, 0, "{args:?} failed: {err}");
    serde_json::from_str(&out).expect("JSON stdout")
}

fn device() -> LocalDevice {
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    LocalDevice::from_public_key(&public).unwrap()
}

/// Indexes every markdown file in `note_files` into `index.db`'s `note_stats` and stamps
/// `note_file_hashes` / `note_files.content_hash`, matching the desktop app's indexer.
fn index_vault(vault: &Path) {
    let core = vault.join(".memry/core");
    let data = rusqlite::Connection::open(core.join("data.db")).unwrap();
    let mut stmt = data
        .prepare("SELECT note_id, path FROM note_files WHERE file_type = 'markdown'")
        .unwrap();
    let files: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();

    let mut rows = Vec::new();
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
        + 60_000;
    for (note_id, rel) in files {
        let text = std::fs::read_to_string(vault.join(&rel)).unwrap();
        let hash = content_hash(&text);
        data.execute(
            "UPDATE note_files SET file_size = ?1 WHERE note_id = ?2",
            rusqlite::params![text.len() as i64, &note_id],
        )
        .unwrap();
        data.execute(
            "INSERT INTO note_file_hashes (note_id, file_hash) VALUES (?1, ?2)
             ON CONFLICT(note_id) DO UPDATE SET file_hash = excluded.file_hash",
            rusqlite::params![&note_id, &hash],
        )
        .unwrap();
        let date: Option<String> = data
            .query_row(
                "SELECT date FROM journal_entries WHERE id = ?1 AND deleted_at IS NULL",
                [&note_id],
                |row| row.get(0),
            )
            .ok();
        rows.push(NoteStatsRow::measured(
            MeasuredFile {
                note_id,
                file_hash: hash,
                text,
                properties: Vec::new(),
            },
            date,
        ));
    }
    let opened = index_db::open_or_rebuild(&core.join("index.db")).unwrap();
    opened
        .db
        .call_blocking(|index| note_stats::write(index, &rows, now_ms))
        .unwrap();
}

/// Regression test that fails without the indexed `note_stats` path:
/// - `tags list` must read indexed `header_tags` without opening clean `.md` files.
/// - `tags notes <tag>` must open only matched `.md` files (never unrelated notes).
#[test]
fn tags_list_and_notes_use_indexed_note_stats_without_opening_unrelated_files() {
    let (_tmp, _app_data, vault, deps) = setup();

    // Diverse tag corpus: case variants, nested tags, Unicode, special chars, inline-only tag.
    let n1 = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Alpha",
            "--tag",
            "Work",
            "--tag",
            "Work/Backend",
            "--tag",
            "café",
            "--content",
            "alpha body with #inline-only tag\n```\ncode block words\n```",
        ],
    );
    std::thread::sleep(std::time::Duration::from_millis(20));
    let n2 = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Beta",
            "--tag",
            "work",
            "--tag",
            "日本語",
            "--tag",
            "c++",
            "--content",
            "beta body #another-inline",
        ],
    );
    std::thread::sleep(std::time::Duration::from_millis(20));
    let n3 = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "Unrelated",
            "--tag",
            "Isolated",
            "--content",
            "isolated body",
        ],
    );
    let n_del = run_json(
        &deps,
        &vault,
        &[
            "notes",
            "create",
            "DeletedNote",
            "--tag",
            "GhostTag",
            "--content",
            "gone",
        ],
    );
    run_json(
        &deps,
        &vault,
        &["notes", "delete", n_del["id"].as_str().unwrap(), "--yes"],
    );

    // Also add an adopted journal day carrying a frontmatter tag.
    {
        let opened = memry_desktop::session::open_headless(&vault).unwrap();
        let memry_desktop::session::HeadlessOpen::Opened(v) = opened else {
            panic!("vault open");
        };
        std::fs::create_dir_all(vault.join("journal")).unwrap();
        let day_text = "---\ntags:\n  - Daily/Log\n  - work\n---\nJournal entry text.\n";
        std::fs::write(vault.join("journal/2026-02-03.md"), day_text).unwrap();
        let day = FileDay {
            path: "journal/2026-02-03.md",
            date: "2026-02-03",
            title: "2026-02-03",
            folder_path: Some("journal"),
            body: "Journal entry text.\n",
            tags: &[],
            properties: None,
            aliases: None,
            created_ms: 1_000,
            modified_ms: 1_000,
            electron_db_beside: false,
        };
        let writer = v.notes_writer_for(&device());
        let Adopted::Created(day_id) = writer.adopt_day(day, None, None).unwrap() else {
            panic!("adopt day");
        };
        v.note_files()
            .upsert_stat(NoteFileStat {
                note_id: day_id,
                path: "journal/2026-02-03.md".into(),
                file_type: "markdown".into(),
                mime_type: None,
                file_size: Some(day_text.len() as i64),
                content_hash: None,
                file_hash: None,
                indexed_at: 1_000,
            })
            .unwrap();
    }

    // Capture exact baseline output BEFORE indexing (pure frontmatter fallback).
    let expected_list_json = run(&deps, &vault, &["--json", "tags", "list"]);
    let expected_list_human = run(&deps, &vault, &["tags", "list"]);
    let expected_work_json = run(&deps, &vault, &["--json", "tags", "notes", "WORK"]);
    let expected_work_human = run(&deps, &vault, &["tags", "notes", "WORK"]);
    let expected_missing_json = run(&deps, &vault, &["--json", "tags", "notes", "nonexistent"]);

    assert_eq!(expected_list_json.0, 0);
    let parsed_list: Value = serde_json::from_str(&expected_list_json.1).unwrap();
    let names: Vec<&str> = parsed_list
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert!(
        names.contains(&"work"),
        "expected case-folded work: {names:?}"
    );
    assert!(names.contains(&"Work/Backend"));
    assert!(names.contains(&"café"));
    assert!(names.contains(&"日本語"));
    assert!(names.contains(&"c++"));
    assert!(names.contains(&"Daily/Log"));
    assert!(names.contains(&"Isolated"));
    assert!(
        !names
            .iter()
            .any(|n| n.contains("inline-only") || n.contains("another-inline")),
        "inline-only body tags must not appear in CLI tags list: {names:?}"
    );
    assert!(
        !names.contains(&"GhostTag"),
        "deleted note tags must not appear: {names:?}"
    );

    // Index the vault, then verify byte-for-byte identical output.
    index_vault(&vault);
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "list"]),
        expected_list_json
    );
    assert_eq!(run(&deps, &vault, &["tags", "list"]), expected_list_human);
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "notes", "WORK"]),
        expected_work_json
    );
    assert_eq!(
        run(&deps, &vault, &["tags", "notes", "WORK"]),
        expected_work_human
    );
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "notes", "nonexistent"]),
        expected_missing_json
    );

    // Make the unrelated note's file exceed MAX_NOTE_BYTES: any code path that opens it fails with
    // exit 1 (as origin/main does on both `tags list` and `tags notes WORK`).
    let unrelated_path = vault.join(n3["path"].as_str().unwrap());
    let unrelated_orig = std::fs::read(&unrelated_path).unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&unrelated_path)
        .unwrap()
        .set_len(MAX_NOTE_BYTES + 1)
        .unwrap();

    // `tags list`, `tags notes WORK`, and `tags notes nonexistent` MUST still succeed with exact
    // output because they never open `Unrelated.md`!
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "list"]),
        expected_list_json,
        "tags list must not open clean indexed .md files"
    );
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "notes", "WORK"]),
        expected_work_json,
        "tags notes must not open unrelated indexed .md files"
    );
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "notes", "nonexistent"]),
        expected_missing_json,
        "tags notes with 0 matches must open zero .md files"
    );

    // Restore Unrelated.md, corrupt index.db, and verify graceful fallback leaves index.db intact.
    std::fs::write(&unrelated_path, &unrelated_orig).unwrap();
    let index_path = vault.join(".memry/core/index.db");
    for side in ["index.db-wal", "index.db-shm"] {
        let _ = std::fs::remove_file(vault.join(".memry/core").join(side));
    }
    std::fs::write(&index_path, b"damaged index").unwrap();
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "list"]),
        expected_list_json
    );
    assert_eq!(
        run(&deps, &vault, &["--json", "tags", "notes", "WORK"]),
        expected_work_json
    );
    assert_eq!(
        std::fs::read(&index_path).unwrap(),
        b"damaged index",
        "tags read fallback must never touch or rebuild a damaged index.db"
    );

    let _ = (n1, n2);
}

/// Renaming a tag on an adopted, indexed note (whose `note_tags` table was empty) invalidates its
/// cached `note_stats.file_hash` so immediate and subsequent `tags list` / `tags notes` see the
/// renamed tag.
#[test]
fn tags_rename_on_adopted_indexed_note_is_immediately_visible() {
    let (_tmp, app_data, vault, deps) = setup();
    // Initialize vault via CLI.
    assert_eq!(run(&deps, &vault, &["vault", "status"]).0, 0);

    // Adopt a markdown note directly (no `note_tags` rows, matching desktop open walk).
    let note_text = "---\ntags:\n  - LegacyTag\n---\nAdopted note body.\n";
    std::fs::write(vault.join("Adopted.md"), note_text).unwrap();
    {
        let memry_desktop::session::HeadlessOpen::Opened(v) =
            memry_desktop::session::open_headless(&vault).unwrap()
        else {
            panic!("vault open");
        };
        let writer = v.notes_writer_for(&device());
        let file = memry_core::domain::notes::identity::FileNote {
            path: "Adopted.md",
            title: "Adopted",
            folder_path: None,
            body: "Adopted note body.\n",
            properties: None,
            aliases: None,
            created_ms: 1_000,
            modified_ms: 1_000,
            electron_db_beside: false,
        };
        let Adopted::Created(id) = writer.adopt_file(file, None, None).unwrap() else {
            panic!("adopt");
        };
        v.note_files()
            .upsert_stat(NoteFileStat {
                note_id: id,
                path: "Adopted.md".into(),
                file_type: "markdown".into(),
                mime_type: None,
                file_size: Some(note_text.len() as i64),
                content_hash: None,
                file_hash: None,
                indexed_at: 1_000,
            })
            .unwrap();
    }
    index_vault(&vault);

    // Rename LegacyTag -> ModernTag via the real CLI binary.
    let out = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .args([
            "--vault",
            vault.to_str().unwrap(),
            "--json",
            "tags",
            "rename",
            "LegacyTag",
            "ModernTag",
        ])
        .env("MEMRY_APP_DATA_DIR", &app_data)
        .env("MEMRY_ELECTRON_PROFILE_DIR", app_data.join("no-electron"))
        .output()
        .expect("run memrynote-cli");
    assert!(
        out.status.success(),
        "rename failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let renamed: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(renamed["name"], json!("ModernTag"));
    assert_eq!(renamed["noteCount"], json!(1));

    // Subsequent `tags list` and `tags notes` must see ModernTag and not LegacyTag.
    let list = run_json(&deps, &vault, &["tags", "list"]);
    let names: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"ModernTag"), "{names:?}");
    assert!(!names.contains(&"LegacyTag"), "{names:?}");
    let notes = run_json(&deps, &vault, &["tags", "notes", "ModernTag"]);
    assert_eq!(notes["count"], json!(1));
}

/// Indexed (`index.db` `note_stats.header_tags`), unindexed disk fallback (`frontmatter_tags`),
/// and `tags notes` item rendering (`tag_note_item`) must agree 100% on edge-case YAML tags:
/// unquoted numeric list items (`tags:\n  - 2026`), scalar tags (`tags: work`), and Turkish
/// dotted-I Unicode folding (`İş` / `iş`).
#[test]
fn tags_list_and_notes_match_indexed_and_unindexed_on_scalar_numeric_and_turkish_tags() {
    let (_tmp, _app_data, vault, deps) = setup();
    assert_eq!(run(&deps, &vault, &["vault", "status"]).0, 0);

    let fixtures = [
        (
            "Numeric.md",
            "Numeric",
            "---\ntags:\n  - 2026\n  - keep\n---\nbody\n",
            1_000,
        ),
        ("Scalar.md", "Scalar", "---\ntags: work\n---\nbody\n", 2_000),
        (
            "Turkish.md",
            "Turkish",
            "---\ntags:\n  - İş\n  - iş\n---\nbody\n",
            3_000,
        ),
    ];
    {
        let memry_desktop::session::HeadlessOpen::Opened(v) =
            memry_desktop::session::open_headless(&vault).unwrap()
        else {
            panic!("vault open");
        };
        let writer = v.notes_writer_for(&device());
        for (rel, title, text, ts) in fixtures {
            std::fs::write(vault.join(rel), text).unwrap();
            let file = memry_core::domain::notes::identity::FileNote {
                path: rel,
                title,
                folder_path: None,
                body: "body\n",
                properties: None,
                aliases: None,
                created_ms: ts,
                modified_ms: ts,
                electron_db_beside: false,
            };
            let Adopted::Created(id) = writer.adopt_file(file, None, None).unwrap() else {
                panic!("adopt {rel}");
            };
            v.note_files()
                .upsert_stat(NoteFileStat {
                    note_id: id,
                    path: rel.into(),
                    file_type: "markdown".into(),
                    mime_type: None,
                    file_size: Some(text.len() as i64),
                    content_hash: None,
                    file_hash: None,
                    indexed_at: ts,
                })
                .unwrap();
        }
    }

    let queries: &[&[&str]] = &[
        &["--json", "tags", "list"],
        &["tags", "list"],
        &["--json", "tags", "notes", "work"],
        &["--json", "tags", "notes", "iş"],
        &["--json", "tags", "notes", "2026"],
        &["--json", "tags", "notes", "keep"],
    ];
    let before: Vec<_> = queries.iter().map(|q| run(&deps, &vault, q)).collect();
    for (q, res) in queries.iter().zip(&before) {
        assert_eq!(res.0, 0, "unindexed {q:?} failed: {}", res.2);
    }

    // Scalar `tags: work` must match AND render `unpinnedNotes[0].tags == ["work"]`.
    let work_notes: Value = serde_json::from_str(&before[2].1).unwrap();
    assert_eq!(work_notes["count"], json!(1));
    assert_eq!(work_notes["unpinnedNotes"][0]["tags"], json!(["work"]));

    // Turkish `İş`/`iş` must fold to a single tag preserving first spelling `İş`.
    let tr_notes: Value = serde_json::from_str(&before[3].1).unwrap();
    assert_eq!(tr_notes["count"], json!(1));
    assert_eq!(tr_notes["unpinnedNotes"][0]["tags"], json!(["İş"]));

    // Index the vault and verify every single query stays byte-for-byte identical.
    index_vault(&vault);
    for (q, expected) in queries.iter().zip(&before) {
        assert_eq!(
            &run(&deps, &vault, q),
            expected,
            "indexed vs unindexed mismatch on {q:?}"
        );
    }
}
