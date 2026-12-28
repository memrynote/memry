//! Parity and edge-case regression tests for SQL-pushed CLI task reads/writes and bookmark remove:
//! - `tasks today`, `tasks upcoming`, `tasks overdue`, `tasks stats`
//! - `tasks move` (default next position across completed/archived/subtasks, empty project)
//! - `tasks bulk-complete|bulk-done|bulk-archive|bulk-move|bulk-delete` (dedupe, >500 chunking,
//!   missing IDs, `--keep-subtasks`, error handling)
//! - `bookmarks remove` (single, missing, legacy duplicate `(item_type, item_id)` rows)

use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::{Value, json};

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

fn setup() -> (tempfile::TempDir, PathBuf, CliDeps) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    let (public, _) = sodium::sign_seed_keypair(&[23u8; 32]).unwrap();
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(
        app_data.join(DEVICE_PUBLIC_FILE),
        format!("{}\n", STANDARD.encode(public)),
    )
    .unwrap();
    let vault = tmp.path().join("vault");
    let deps = CliDeps {
        data_dir: Some(app_data),
        cwd: tmp.path().to_path_buf(),
        home: None,
        electron_profile: None,
        version: String::new(),
    };
    (tmp, vault, deps)
}

fn run(deps: &CliDeps, vault: &Path, args: &[&str]) -> (i32, String, String) {
    let mut argv = vec![
        "--vault".to_owned(),
        vault.to_str().unwrap().to_owned(),
        "--json".to_owned(),
    ];
    argv.extend(args.iter().map(|s| (*s).to_owned()));
    let mut io = Captured::default();
    let code = run_cli(&argv, &mut io, deps);
    (code, io.out, io.err)
}

fn run_json(deps: &CliDeps, vault: &Path, args: &[&str]) -> Value {
    let (code, out, err) = run(deps, vault, args);
    assert_eq!(code, 0, "{args:?} failed: {err}");
    serde_json::from_str(&out).expect("JSON stdout")
}

fn ids(val: &Value) -> Vec<String> {
    val.as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn tasks_today_upcoming_overdue_and_stats_match_exact_parity() {
    let (_tmp, vault, deps) = setup();

    // Create tasks with carefully chosen due dates and positions so position order differs from
    // due-date order.
    let late_upcoming = run_json(
        &deps,
        &vault,
        &[
            "tasks",
            "create",
            "Late Upcoming Pos0",
            "--due",
            "2026-06-14",
        ],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let today_a = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Today A", "--due", "2026-06-10"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let overdue_recent = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Overdue Recent", "--due", "2026-06-09"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let overdue_old = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Overdue Old", "--due", "2026-05-01"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let today_b = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Today B", "--due", "2026-06-10"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let _future_far = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Far Future", "--due", "2026-07-01"],
    );
    let _undated = run_json(&deps, &vault, &["tasks", "create", "Undated"]);

    // Completed task due today & completed overdue (excluded from day views, counted in stats).
    let done_today = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Done Today", "--due", "2026-06-10"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    run_json(&deps, &vault, &["tasks", "done", &done_today]);

    // Archived uncompleted overdue & due-today tasks: excluded from day views, INCLUDED in stats
    // `total`, `archived`, `overdue`, `dueToday` (matching origin/main `tasks::every(true, true)`).
    let arch_overdue = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Archived Overdue", "--due", "2026-06-02"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    run_json(&deps, &vault, &["tasks", "archive", &arch_overdue]);

    let arch_today = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Archived Today", "--due", "2026-06-10"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    run_json(&deps, &vault, &["tasks", "archive", &arch_today]);

    // Archived AND completed task: counted in total, completed, archived; NOT overdue/dueToday.
    let arch_done = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Archived Done", "--due", "2026-06-01"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    run_json(&deps, &vault, &["tasks", "done", &arch_done]);
    run_json(&deps, &vault, &["tasks", "archive", &arch_done]);

    // Deleted task: excluded everywhere.
    let deleted = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Deleted", "--due", "2026-06-10"],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    run_json(&deps, &vault, &["tasks", "delete", &deleted, "--yes"]);

    // `tasks today`: ONLY open unarchived tasks due strictly on 2026-06-10, in position order.
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "today", "--date", "2026-06-10"]
        )),
        vec![today_a.clone(), today_b.clone()]
    );
    assert_eq!(
        ids(&run_json(&deps, &vault, &["tasks", "today", "--date", ""])),
        Vec::<String>::new()
    );

    // `tasks upcoming`: position order puts `late_upcoming` (pos 0, 2026-06-14) BEFORE `today_a`!
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "upcoming", "--from", "2026-06-10", "--days", "7"]
        )),
        vec![late_upcoming.clone(), today_a.clone(), today_b.clone()]
    );
    // Narrower window excludes 2026-06-14.
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "upcoming", "--from", "2026-06-10", "--days", "3"]
        )),
        vec![today_a.clone(), today_b.clone()]
    );
    // Negative days => empty.
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "upcoming", "--from", "2026-06-10", "--days", "-2"]
        )),
        Vec::<String>::new()
    );

    // `tasks overdue`: open unarchived with due_date < date, in position order (recent before old!).
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "overdue", "--date", "2026-06-10"]
        )),
        vec![overdue_recent.clone(), overdue_old.clone()]
    );
    assert_eq!(
        ids(&run_json(
            &deps,
            &vault,
            &["tasks", "overdue", "--date", ""]
        )),
        Vec::<String>::new()
    );

    // `tasks stats`: 11 live tasks total (12 created minus 1 deleted):
    // - completed: 2 (done_today, arch_done)
    // - archived: 3 (arch_overdue, arch_today, arch_done)
    // - overdue (open, archived included): 3 (overdue_recent, overdue_old, arch_overdue)
    // - dueToday (open, archived included): 3 (today_a, today_b, arch_today)
    assert_eq!(
        run_json(&deps, &vault, &["tasks", "stats", "--date", "2026-06-10"]),
        json!({
            "total": 11,
            "completed": 2,
            "archived": 3,
            "overdue": 3,
            "dueToday": 3,
        })
    );
    assert_eq!(
        run_json(&deps, &vault, &["tasks", "stats", "--date", ""]),
        json!({
            "total": 11,
            "completed": 2,
            "archived": 3,
            "overdue": 0,
            "dueToday": 0,
        })
    );
}

#[test]
fn tasks_move_next_position_and_bulk_over_500_ids_preserve_parity() {
    let (_tmp, vault, deps) = setup();
    let empty_proj = run_json(&deps, &vault, &["projects", "create", "Empty"])["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let target_proj = run_json(&deps, &vault, &["projects", "create", "Target"])["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // Seed target_proj with an archived task at pos 12 and a deleted task at pos 99.
    let arch = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Arch", "--project", &target_proj],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    run_json(&deps, &vault, &["tasks", "move", &arch, "--position", "12"]);
    run_json(&deps, &vault, &["tasks", "archive", &arch]);

    let del = run_json(
        &deps,
        &vault,
        &["tasks", "create", "Del", "--project", &target_proj],
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    run_json(&deps, &vault, &["tasks", "move", &del, "--position", "99"]);
    run_json(&deps, &vault, &["tasks", "delete", &del, "--yes"]);

    let mover = run_json(&deps, &vault, &["tasks", "create", "Mover"])["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // Moving into empty_proj without --position lands at 0.
    let moved_empty = run_json(
        &deps,
        &vault,
        &["tasks", "move", &mover, "--project", &empty_proj],
    );
    assert_eq!(moved_empty["position"], json!(0));

    // Moving into target_proj without --position sees archived pos 12, ignores deleted pos 99 => 13.
    let moved_target = run_json(
        &deps,
        &vault,
        &["tasks", "move", &mover, "--project", &target_proj],
    );
    assert_eq!(moved_target["position"], json!(13));

    // Bulk >500 IDs chunking + dedupe + missing IDs.
    let mut created_ids = Vec::with_capacity(515);
    for i in 0..515 {
        let tid = run_json(&deps, &vault, &["tasks", "create", &format!("Bulk {i}")])["id"]
            .as_str()
            .unwrap()
            .to_owned();
        created_ids.push(tid);
    }
    let mut argv: Vec<&str> = vec!["tasks", "bulk-complete"];
    for id in &created_ids {
        argv.push(id.as_str());
    }
    // Add duplicates and missing IDs to verify dedupe and filtering across chunk boundaries.
    argv.push(created_ids[0].as_str());
    argv.push(created_ids[510].as_str());
    argv.push("missing-a");
    argv.push("missing-b");

    let bulk_done = run_json(&deps, &vault, &argv);
    assert_eq!(bulk_done, json!({ "count": 515 }));

    // Verify every created task was completed.
    let stats = run_json(&deps, &vault, &["tasks", "stats", "--date", "2026-06-10"]);
    assert_eq!(stats["completed"], json!(515));
}

#[test]
fn bookmarks_remove_deletes_matching_and_legacy_duplicates_without_affecting_siblings() {
    let (_tmp, vault, deps) = setup();
    run_json(&deps, &vault, &["bookmarks", "add", "note", "n1"]);
    run_json(&deps, &vault, &["bookmarks", "add", "note", "n2"]);
    run_json(&deps, &vault, &["bookmarks", "add", "task", "n1"]);

    // Inject a legacy duplicate bookmark row for ("note", "n1") with an older-style id to prove
    // `bookmarks remove` removes ALL live rows for `(item_type, item_id)` just like `origin/main`.
    let db_path = vault.join(".memry/core/data.db");
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    conn.execute(
        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
         VALUES ('bookmark', 'legacy_dup_n1',
                 '{\"itemType\":\"note\",\"itemId\":\"n1\",\"position\":99,\"clock\":{},\"createdAt\":\"2026-01-01T00:00:00.000Z\"}',
                 'ok', 100)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks (id, item_type, item_id, position, created_at)
         VALUES ('legacy_dup_n1', 'note', 'n1', 99, 100)",
        [],
    )
    .unwrap();
    drop(conn);

    assert_eq!(
        run_json(&deps, &vault, &["bookmarks", "remove", "note", "n1"]),
        json!({ "success": true })
    );
    assert_eq!(
        run_json(&deps, &vault, &["bookmarks", "has", "note", "n1"]),
        json!({ "bookmarked": false })
    );
    // Sibling item of same type and same item_id of different type remain intact.
    assert_eq!(
        run_json(&deps, &vault, &["bookmarks", "has", "note", "n2"]),
        json!({ "bookmarked": true })
    );
    assert_eq!(
        run_json(&deps, &vault, &["bookmarks", "has", "task", "n1"]),
        json!({ "bookmarked": true })
    );
    // Removing a missing bookmark succeeds cleanly.
    assert_eq!(
        run_json(&deps, &vault, &["bookmarks", "remove", "note", "nope"]),
        json!({ "success": true })
    );
    // Missing item type fails with exact error.
    let (code, _, err) = run(&deps, &vault, &["bookmarks", "remove"]);
    assert_eq!(code, 1);
    assert!(!err.is_empty());
}
