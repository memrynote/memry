//! Differential parity and SQLite query-plan regression tests for:
//! - `domain::task_filter::grouping` (`bucket_tasks_by_note`, `group_by_folder`, `group_by_project`)
//! - `domain::task_views::tab_counts`
//! - `domain::related_items::search`
//! - `domain::tag_reads::{tagged, tagged_indexed}` & `Search::tagged_notes`

use std::collections::HashMap;

use memry_core::domain::calendar::LocalDateTime;
use memry_core::domain::related_items::{self, RECENT_LIMIT, RelatedItem, SEARCH_LIMIT};
use memry_core::domain::task_filter::{
    FilterProject, FilterStatus, FilterTask, Priority, SortDirection, SortField, StatusType,
    TaskGroup, TaskNoteInfo, group_tasks_for_sort, task_note_id,
};
use memry_core::domain::task_views::{self, DueWindow, Selection, TabCounts, ViewTask};
use memry_core::storage::migrations::{self, DATA_MIGRATIONS};
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use rusqlite::Connection;
use serde_json::{Value, json};

const NOW_MS: i64 = 1_760_000_000_000;

fn at(s: &str) -> LocalDateTime {
    LocalDateTime::parse(s).expect("local instant")
}

/// Reference baseline for `tab_counts`: the original `scoped` + `filtered` + `in_due_window`
/// composition, used as an oracle to assert 100% parity across all edge cases.
fn reference_tab_counts(tasks: &[ViewTask], scope: Option<&str>, now: LocalDateTime) -> TabCounts {
    let scoped = task_views::scoped(tasks, scope);
    let open: Vec<ViewTask> = task_views::filtered(&scoped, &Selection::View("all".into()), now)
        .into_iter()
        .cloned()
        .collect();
    TabCounts {
        all: u32::try_from(open.len()).unwrap_or(u32::MAX),
        archived: u32::try_from(
            scoped
                .iter()
                .filter(|t| t.archived_at.is_some() && t.parent_id.is_none())
                .count(),
        )
        .unwrap_or(u32::MAX),
        today: u32::try_from(task_views::in_due_window(&open, DueWindow::Today, now).len())
            .unwrap_or(u32::MAX),
        tomorrow: u32::try_from(task_views::in_due_window(&open, DueWindow::Tomorrow, now).len())
            .unwrap_or(u32::MAX),
        next7: u32::try_from(task_views::in_due_window(&open, DueWindow::Next7, now).len())
            .unwrap_or(u32::MAX),
    }
}

fn filter_task(
    id: &str,
    project_id: &str,
    source_note_id: Option<&str>,
    linked: &[&str],
) -> FilterTask {
    FilterTask {
        id: id.to_owned(),
        title: id.to_owned(),
        description: None,
        project_id: project_id.to_owned(),
        status_id: "todo".to_owned(),
        parent_id: None,
        priority: Priority::Medium,
        due_date: None,
        due_time: None,
        created_at: at("2026-04-01T00:00:00"),
        completed_at: None,
        archived_at: None,
        is_repeating: false,
        tags: Vec::new(),
        source_note_id: source_note_id.map(str::to_owned),
        linked_note_ids: linked.iter().map(|s| (*s).to_owned()).collect(),
    }
}

#[test]
fn grouping_preserves_order_ties_duplicates_case_and_empty_buckets() {
    let now = at("2026-04-16T12:00:00");
    // Empty inputs produce no groups.
    let empty_notes: HashMap<String, TaskNoteInfo> = HashMap::new();
    for field in [SortField::Note, SortField::Folder, SortField::Project] {
        assert!(
            group_tasks_for_sort(
                &[],
                &field,
                &SortDirection::Asc,
                &[],
                now,
                Some(&empty_notes)
            )
            .is_empty()
        );
    }

    // Projects include: duplicate project id (last wins), empty project id (must still land in
    // `no-project`), and two distinct projects with identical display name (first-seen tie order).
    let status = FilterStatus {
        id: "todo".into(),
        status_type: StatusType::Todo,
        color: "#888".into(),
        order: 0,
    };
    let projects = [
        FilterProject {
            id: "".into(),
            name: "Should Never Match Empty".into(),
            color: "#000".into(),
            statuses: vec![status.clone()],
        },
        FilterProject {
            id: "dup".into(),
            name: "Old Dup".into(),
            color: "#111".into(),
            statuses: vec![status.clone()],
        },
        FilterProject {
            id: "dup".into(),
            name: "Tie".into(),
            color: "#222".into(),
            statuses: vec![status.clone()],
        },
        FilterProject {
            id: "tie-b".into(),
            name: "Tie".into(),
            color: "#333".into(),
            statuses: vec![status.clone()],
        },
        FilterProject {
            id: "Case".into(),
            name: "Alpha".into(),
            color: "#444".into(),
            statuses: vec![status.clone()],
        },
        FilterProject {
            id: "case".into(),
            name: "Beta".into(),
            color: "#555".into(),
            statuses: vec![status],
        },
    ];

    // Note index includes: two keys sharing the same `note.id` (merged into one bucket),
    // case-distinct ids, root folder (`""`), nested folders, and tied note titles.
    let mut notes = HashMap::new();
    notes.insert(
        "alias-1".into(),
        TaskNoteInfo {
            id: "shared".into(),
            title: "SameTitle".into(),
            folder_path: "Work/Sub".into(),
        },
    );
    notes.insert(
        "alias-2".into(),
        TaskNoteInfo {
            id: "shared".into(),
            title: "SameTitle".into(),
            folder_path: "Work/Sub".into(),
        },
    );
    notes.insert(
        "NoteA".into(),
        TaskNoteInfo {
            id: "NoteA".into(),
            title: "SameTitle".into(),
            folder_path: "Work/Sub".into(),
        },
    );
    notes.insert(
        "notea".into(),
        TaskNoteInfo {
            id: "notea".into(),
            title: "Root Note".into(),
            folder_path: "".into(),
        },
    );

    let tasks = [
        filter_task("t1", "tie-b", Some("NoteA"), &[]),
        filter_task("t2", "dup", Some("alias-1"), &[]),
        filter_task("t3", "", Some(""), &["notea"]),
        filter_task("t4", "unknown", None, &["notea"]),
        filter_task("t5", "Case", Some("alias-2"), &[]),
        filter_task("t6", "case", None, &["missing"]),
        filter_task("t7", "tie-b", Some("NoteA"), &[]),
    ];
    let refs: Vec<&FilterTask> = tasks.iter().collect();

    // Verify `task_note_id` treats empty `source_note_id` as empty (unfiled), not linked fallback.
    assert_eq!(task_note_id(&tasks[2]), Some(""));

    let proj_groups: Vec<TaskGroup> = group_tasks_for_sort(
        &refs,
        &SortField::Project,
        &SortDirection::Asc,
        &projects,
        now,
        Some(&notes),
    );
    let proj_summary: Vec<(&str, Option<&str>, Vec<&str>)> = proj_groups
        .iter()
        .map(|g| {
            (
                g.key.as_str(),
                g.color.as_deref(),
                g.task_ids.iter().map(String::as_str).collect(),
            )
        })
        .collect();
    assert_eq!(
        proj_summary,
        vec![
            ("Case", Some("#444"), vec!["t5"]),
            ("case", Some("#555"), vec!["t6"]),
            ("tie-b", Some("#333"), vec!["t1", "t7"]),
            ("dup", Some("#222"), vec!["t2"]),
            ("no-project", None, vec!["t3", "t4"]),
        ]
    );

    let note_groups = group_tasks_for_sort(
        &refs,
        &SortField::Note,
        &SortDirection::Asc,
        &projects,
        now,
        Some(&notes),
    );
    let note_summary: Vec<(&str, Vec<&str>)> = note_groups
        .iter()
        .map(|g| {
            (
                g.key.as_str(),
                g.task_ids.iter().map(String::as_str).collect(),
            )
        })
        .collect();
    // Root folder `""` sorts before `"Work/Sub"`; tied titles in `"Work/Sub"` keep first-seen
    // order (`NoteA` before `shared`); `alias-1` and `alias-2` merge into `note-shared`.
    assert_eq!(
        note_summary,
        vec![
            ("note-notea", vec!["t4"]),
            ("note-NoteA", vec!["t1", "t7"]),
            ("note-shared", vec!["t2", "t5"]),
            ("no-source-note", vec!["t3", "t6"]),
        ]
    );

    let folder_groups = group_tasks_for_sort(
        &refs,
        &SortField::Folder,
        &SortDirection::Asc,
        &projects,
        now,
        Some(&notes),
    );
    let folder_summary: Vec<(&str, Option<&str>, Vec<&str>)> = folder_groups
        .iter()
        .map(|g| {
            (
                g.key.as_str(),
                g.name.as_deref(),
                g.task_ids.iter().map(String::as_str).collect(),
            )
        })
        .collect();
    // Named folders sorted first, then vault root, then unfiled; task order inside `"Work/Sub"`
    // follows bucket-by-note first-seen order (`NoteA`'s `[t1, t7]`, then `shared`'s `[t2, t5]`).
    assert_eq!(
        folder_summary,
        vec![
            (
                "folder-Work/Sub",
                Some("Work / Sub"),
                vec!["t1", "t7", "t2", "t5"]
            ),
            ("folder-vault-root", None, vec!["t4"]),
            ("no-source-note", None, vec!["t3", "t6"]),
        ]
    );

    // Desc reverses exact group order without reordering tasks within a group.
    let folder_desc = group_tasks_for_sort(
        &refs,
        &SortField::Folder,
        &SortDirection::Desc,
        &projects,
        now,
        Some(&notes),
    );
    let mut expected_desc = folder_groups;
    expected_desc.reverse();
    assert_eq!(folder_desc, expected_desc);
}

fn view_task(
    id: &str,
    project: &str,
    parent: Option<&str>,
    due: Option<&str>,
    start: Option<&str>,
    archived: bool,
    done: bool,
) -> ViewTask {
    ViewTask {
        id: id.to_owned(),
        project_id: project.to_owned(),
        status_id: Some(if done { "done" } else { "todo" }.to_owned()),
        parent_id: parent.map(str::to_owned),
        position: 0,
        due: task_views::stored_date(due),
        start: task_views::stored_date(start),
        completed_at: done.then(|| at("2026-04-16T09:00:00")),
        archived_at: archived.then(|| at("2026-04-15T00:00:00")),
        done,
    }
}

#[test]
fn tab_counts_matches_reference_across_subtasks_cycles_scopes_and_edge_cases() {
    let now = at("2026-04-16T12:00:00");

    // 1. Empty list.
    assert_eq!(
        task_views::tab_counts(&[], None, now),
        reference_tab_counts(&[], None, now)
    );

    // 2. Flat list (no `parent_id` set on any live task — exercises flat fast path).
    let flat = [
        view_task("f1", "p1", None, Some("2026-04-10"), None, false, false),
        view_task("f2", "p1", None, Some("2026-04-16"), None, false, false),
        view_task(
            "f3",
            "p1",
            None,
            Some("2026-04-17"),
            Some("2026-04-16"),
            false,
            false,
        ),
        view_task("f4", "p1", None, Some("2026-04-22"), None, false, false),
        view_task("f5", "p1", None, Some("2026-04-23"), None, false, false),
        view_task("f6", "p1", None, None, Some("2026-04-15"), false, false),
        view_task(
            "f7",
            "p1",
            None,
            Some("2026-04-10"),
            Some("2026-04-15"),
            false,
            false,
        ),
        view_task("f8", "p1", None, Some("2026-04-16"), None, false, true),
        view_task("f9", "p1", None, Some("2026-04-16"), None, true, false),
    ];
    assert_eq!(
        task_views::tab_counts(&flat, None, now),
        reference_tab_counts(&flat, None, now)
    );

    // 3. Complex hierarchy: done subtask under open root, open subtask under done root,
    //    subtask under archived parent, archived subtask, cross-project parent, self-parent,
    //    3-node cycles (both open-min and done-min), orphan and grandchild of orphan.
    let complex = [
        view_task(
            "open-root",
            "p1",
            None,
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
        view_task(
            "done-child",
            "p1",
            Some("open-root"),
            Some("2026-04-16"),
            None,
            false,
            true,
        ),
        view_task(
            "open-grandchild",
            "p1",
            Some("done-child"),
            Some("2026-04-17"),
            None,
            false,
            false,
        ),
        view_task(
            "done-root",
            "p1",
            None,
            Some("2026-04-16"),
            None,
            false,
            true,
        ),
        view_task(
            "open-under-done",
            "p1",
            Some("done-root"),
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
        view_task(
            "arch-root",
            "p1",
            None,
            Some("2026-04-16"),
            None,
            true,
            false,
        ),
        view_task(
            "live-under-arch",
            "p1",
            Some("arch-root"),
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
        view_task(
            "arch-sub",
            "p1",
            Some("open-root"),
            Some("2026-04-16"),
            None,
            true,
            false,
        ),
        view_task("cross-parent", "p2", None, None, None, false, false),
        view_task(
            "cross-child",
            "p1",
            Some("cross-parent"),
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
        view_task(
            "self-loop",
            "p1",
            Some("self-loop"),
            Some("2026-04-18"),
            None,
            false,
            false,
        ),
        // Cycle 1: smallest id `cyc-a` is open, `cyc-b` is done -> all 3 in `all`, 2 in due windows.
        view_task(
            "cyc-c",
            "p1",
            Some("cyc-b"),
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
        view_task(
            "cyc-a",
            "p1",
            Some("cyc-c"),
            Some("2026-04-17"),
            None,
            false,
            false,
        ),
        view_task(
            "cyc-b",
            "p1",
            Some("cyc-a"),
            Some("2026-04-16"),
            None,
            false,
            true,
        ),
        // Cycle 2: smallest id `dcyc-a` is done -> entire cycle excluded from open.
        view_task(
            "dcyc-a",
            "p1",
            Some("dcyc-b"),
            Some("2026-04-16"),
            None,
            false,
            true,
        ),
        view_task(
            "dcyc-b",
            "p1",
            Some("dcyc-a"),
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
        // Orphan chain.
        view_task(
            "orphan",
            "p1",
            Some("missing"),
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
        view_task(
            "orphan-child",
            "p1",
            Some("orphan"),
            Some("2026-04-16"),
            None,
            false,
            false,
        ),
    ];
    for scope in [None, Some("p1"), Some("p2"), Some("nonexistent")] {
        assert_eq!(
            task_views::tab_counts(&complex, scope, now),
            reference_tab_counts(&complex, scope, now),
            "scope={scope:?}"
        );
    }

    // 4. Synthetic duplicate-id input (exercises fallback).
    let dup = [
        view_task("same", "p1", None, Some("2026-04-16"), None, false, false),
        view_task("same", "p1", None, Some("2026-04-17"), None, false, false),
        view_task(
            "child",
            "p1",
            Some("same"),
            Some("2026-04-18"),
            None,
            false,
            false,
        ),
    ];
    assert_eq!(
        task_views::tab_counts(&dup, None, now),
        reference_tab_counts(&dup, None, now)
    );
}

fn data_db() -> Connection {
    let mut conn = Connection::open_in_memory().expect("data.db");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("data migrations");
    conn
}

fn apply_record(conn: &Connection, item_type: &str, id: &str, payload: Value, deleted: bool) {
    let outcome = sync_items::apply_remote(
        conn,
        &InboundRecord {
            item_type: item_type.to_owned(),
            item_id: id.to_owned(),
            payload_json: payload.to_string(),
            server_cursor: None,
            signer_device_id: None,
            updated_at: NOW_MS,
            deleted_at: deleted.then_some(NOW_MS + 1),
        },
        NOW_MS,
    )
    .expect("apply");
    assert_eq!(outcome, ApplyOutcome::Applied, "{id}");
}

fn explain(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("explain");
    stmt.query_map([], |row| row.get::<_, String>(3))
        .expect("plan")
        .collect::<Result<Vec<_>, _>>()
        .expect("rows")
}

#[test]
fn related_items_search_preserves_exact_order_fallback_and_non_empty_ranking() {
    let conn = data_db();
    // Seed 60 notes so the oldest note is far outside `SEARCH_LIMIT` (20) and `RECENT_LIMIT` (50).
    for i in 0..60i64 {
        let title = if i == 0 {
            "Roadmap master plan".to_owned()
        } else {
            format!("Weekly roadmap discussion {i:02}")
        };
        apply_record(
            &conn,
            "note",
            &format!("n-{i:03}"),
            json!({
                "title": title,
                "modifiedAt": NOW_MS + i * 60_000,
                "createdAt": NOW_MS + i * 60_000,
                "clock": {"dev": 1}
            }),
            false,
        );
    }
    // Add a journal day (must be excluded) and a deleted note (must be excluded).
    apply_record(
        &conn,
        "journal",
        "j2026-04-16",
        json!({"date": "2026-04-16", "modifiedAt": NOW_MS + 999 * 60_000, "clock": {"dev": 1}}),
        false,
    );
    apply_record(
        &conn,
        "note",
        "deleted-newest",
        json!({"title": "Roadmap deleted", "modifiedAt": NOW_MS + 999 * 60_000, "clock": {"dev": 1}}),
        true,
    );
    // Custom icon color on the newest note.
    conn.execute(
        "INSERT INTO item_icon_colors (item_type, item_id, icon_color) VALUES ('note', 'n-059', '#ff0000')",
        [],
    )
    .expect("icon color");

    // Empty query fast path: exact top-K order and icon color, both pre- and post-ANALYZE.
    let top5 = related_items::search(&conn, "   ", 5).expect("search");
    let top5_ids: Vec<&str> = top5.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(top5_ids, ["n-059", "n-058", "n-057", "n-056", "n-055"]);
    assert_eq!(top5[0].icon_color.as_deref(), Some("#ff0000"));
    assert!(
        related_items::search(&conn, "", 0)
            .expect("zero")
            .is_empty()
    );
    assert_eq!(
        related_items::search(&conn, "", usize::MAX)
            .expect("max")
            .len(),
        60
    );

    // Verify fast-path SQL uses `idx_notes_live_modified` with no temp B-tree sort, pre and post ANALYZE.
    let fast_sql = "SELECT n.id, n.title, n.folder_path, n.emoji, ic.icon_color, n.file_type, n.modified_at \
         FROM notes n \
         LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id \
         WHERE n.deleted_at IS NULL \
           AND n.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
           AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id) \
         ORDER BY n.modified_at DESC, n.id LIMIT 50";
    for phase in ["pre-ANALYZE", "post-ANALYZE"] {
        if phase == "post-ANALYZE" {
            conn.execute_batch("ANALYZE;").expect("analyze");
        }
        let plan = explain(&conn, fast_sql);
        assert!(
            plan.iter().any(|s| s.contains("idx_notes_live_modified")),
            "{phase}: expected idx_notes_live_modified in {plan:?}"
        );
        assert!(
            !plan.iter().any(|s| s.contains("TEMP B-TREE")),
            "{phase}: unexpected temp B-tree in {plan:?}"
        );
    }

    // Non-empty query MUST NOT truncate early: `n-000` is the oldest note (rank #60 by recency)
    // yet is the only Tier-0 title prefix match for "roadmap", so it must rank #1!
    let ranked = related_items::search(&conn, "roadmap", SEARCH_LIMIT).expect("ranked");
    assert_eq!(ranked.len(), SEARCH_LIMIT);
    assert_eq!(ranked[0].id, "n-000");
    assert_eq!(ranked[1].id, "n-059");

    // NULL `modified_at` fallback path: insert notes with NULL `modified_at` (one with high
    // `created_at` that beats newer notes, one with both NULL -> 0, and tie-breaking by `id`).
    conn.execute(
        "INSERT INTO notes (id, title, file_type, created_at, modified_at) VALUES
         ('null-newest', 'Created Only New', 'markdown', ?1, NULL),
         ('null-tie-b', 'Tie B', 'markdown', ?2, NULL),
         ('null-tie-a', 'Tie A', 'markdown', ?2, NULL),
         ('null-zero', 'Zero', 'markdown', NULL, NULL)",
        rusqlite::params![NOW_MS + 100 * 60_000, NOW_MS + 59 * 60_000],
    )
    .expect("null modified notes");

    let all_recent: Vec<RelatedItem> = related_items::search(&conn, "", RECENT_LIMIT).expect("fb");
    let first4: Vec<&str> = all_recent.iter().take(4).map(|i| i.id.as_str()).collect();
    // `null-newest` leads by created_at; then `n-059`, `null-tie-a`, `null-tie-b` all share
    // `NOW_MS + 59*60_000` and tie-break by ascending `id`.
    assert_eq!(first4, ["null-newest", "n-059", "null-tie-a", "null-tie-b"]);
    assert_eq!(all_recent[1].icon_color.as_deref(), Some("#ff0000"));
    assert_eq!(
        related_items::search(&conn, "", 2)
            .expect("fb limit 2")
            .iter()
            .map(|i| i.id.as_str())
            .collect::<Vec<_>>(),
        ["null-newest", "n-059"]
    );
}

#[cfg(feature = "markdown")]
mod tag_reads_parity {
    use super::*;
    use memry_core::api::search::Search;
    use memry_core::api::vault::Vault;
    use memry_core::domain::body_tags;
    use memry_core::domain::note_files::NoteFileStat;
    use memry_core::domain::note_list::NoteSort;
    use memry_core::domain::note_stats::{self, MeasuredFile};
    use memry_core::domain::tag_reads::{self, TagNotes};
    use std::sync::Arc;

    fn open_vault() -> (tempfile::TempDir, Vault, Arc<Search>) {
        let dir = tempfile::Builder::new()
            .prefix("memry-perf-tag-parity-")
            .tempdir()
            .expect("tempdir");
        let vault = Vault::open("v".into(), dir.path().display().to_string()).expect("open");
        let search = vault.search(None).expect("search");
        (dir, vault, search)
    }

    fn apply_at(vault: &Vault, kind: &str, id: &str, payload: Value, deleted: bool, now: i64) {
        let (kind, id, payload) = (kind.to_owned(), id.to_owned(), payload.to_string());
        vault
            .db_handle()
            .call_blocking(move |conn| {
                sync_items::apply_remote(
                    conn,
                    &InboundRecord {
                        item_type: kind,
                        item_id: id,
                        payload_json: payload,
                        server_cursor: None,
                        signer_device_id: None,
                        updated_at: now,
                        deleted_at: deleted.then_some(now + 1),
                    },
                    now,
                )?;
                Ok(())
            })
            .expect("apply");
    }

    fn file_note(vault: &Vault, id: &str, path: &str, hash: Option<&str>) {
        vault
            .note_files()
            .upsert_stat(NoteFileStat {
                note_id: id.to_owned(),
                path: path.to_owned(),
                file_type: "markdown".to_owned(),
                mime_type: None,
                file_size: Some(10),
                content_hash: None,
                file_hash: hash.map(str::to_owned),
                indexed_at: 1,
            })
            .expect("file");
    }

    fn measure_file(search: &Search, id: &str, text: &str) {
        search
            .index_note_files(vec![MeasuredFile {
                note_id: id.to_owned(),
                file_hash: format!("hash-{id}"),
                text: text.to_owned(),
                properties: Vec::new(),
            }])
            .expect("measure");
    }

    fn assert_both_paths_match(
        dir: &std::path::Path,
        search: &Search,
        tag: &str,
        descendants: bool,
        sort: NoteSort,
        ascending: bool,
    ) -> TagNotes {
        let via_search = search
            .tagged_notes(tag, descendants, sort, ascending)
            .expect("search.tagged_notes");
        let data = Connection::open(dir.join("data.db")).expect("data");
        let index = Connection::open(dir.join("index.db")).expect("index");
        let files = note_stats::file_tags(&index).expect("files");
        let via_direct =
            tag_reads::tagged(&data, &files, tag, descendants, sort, ascending).expect("direct");
        assert_eq!(
            via_search, via_direct,
            "mismatch for tag={tag:?} desc={descendants} sort={sort:?} asc={ascending}"
        );
        via_search
    }

    #[test]
    fn tagged_notes_handles_unicode_descendants_dual_carrier_and_unsettled_folds() {
        let (dir, vault, search) = open_vault();

        // 1. Unicode case-folding across record, body, and header (`İş` / `iş` / `i̇ş`), plus
        //    distinct dotless `ış` that MUST NOT match `iş`.
        apply_at(
            &vault,
            "note",
            "uni-rec",
            json!({"title": "Rec", "tags": ["İş"], "pinnedTags": ["İş"], "clock": {"p": 1}, "modifiedAt": "2026-01-03T00:00:00.000Z"}),
            false,
            10,
        );
        file_note(&vault, "uni-rec", "Rec.md", None);

        apply_at(
            &vault,
            "note",
            "uni-body",
            json!({"title": "Body", "tags": [], "clock": {"p": 1}, "modifiedAt": "2026-01-02T00:00:00.000Z"}),
            false,
            11,
        );
        file_note(&vault, "uni-body", "Body.md", None);
        vault
            .db_handle()
            .call_blocking(|conn| body_tags::write(conn, "uni-body", &["i\u{0307}ş/Alt".into()]))
            .expect("body");

        apply_at(
            &vault,
            "note",
            "uni-hdr",
            json!({"title": "Hdr", "tags": [], "clock": {"p": 1}, "modifiedAt": "2026-01-01T00:00:00.000Z"}),
            false,
            12,
        );
        file_note(&vault, "uni-hdr", "Hdr.md", Some("hash-uni-hdr"));
        measure_file(&search, "uni-hdr", "---\ntags: [\"iş\"]\n---\nhello\n");

        apply_at(
            &vault,
            "note",
            "dotless",
            json!({"title": "Dotless", "tags": ["ış"], "clock": {"p": 1}, "modifiedAt": "2026-01-04T00:00:00.000Z"}),
            false,
            13,
        );
        file_note(&vault, "dotless", "Dotless.md", None);

        // 2. Dual-carrier #5730 journal day (live in both `notes` and `journal_entries`).
        apply_at(
            &vault,
            "note",
            "j2026-04-16",
            json!({"title": "Shadow", "tags": ["work"], "clock": {"p": 1}, "modifiedAt": "2026-01-05T00:00:00.000Z"}),
            false,
            14,
        );
        apply_at(
            &vault,
            "journal",
            "j2026-04-16",
            json!({"date": "2026-04-16", "tags": ["work"], "pinnedTags": ["work"], "clock": {"p": 1}, "modifiedAt": "2026-01-05T00:00:00.000Z"}),
            false,
            15,
        );
        file_note(
            &vault,
            "j2026-04-16",
            "journal/2026-04-16.md",
            Some("hash-j2026-04-16"),
        );
        measure_file(&search, "j2026-04-16", "---\ntags: [header-only]\n---\n");

        // 3. Deleted note with lingering file & index rows (must be excluded).
        apply_at(
            &vault,
            "note",
            "gone",
            json!({"title": "Gone", "tags": ["work"], "clock": {"p": 1}}),
            false,
            16,
        );
        file_note(&vault, "gone", "Gone.md", Some("hash-gone"));
        measure_file(&search, "gone", "---\ntags: [work]\n---\n");
        apply_at(
            &vault,
            "note",
            "gone",
            json!({"title": "Gone", "tags": ["work"], "clock": {"p": 2}}),
            true,
            17,
        );

        // 4. Current file hash overriding stale record tag.
        apply_at(
            &vault,
            "note",
            "overridden",
            json!({"title": "Overridden", "tags": ["work"], "clock": {"p": 1}}),
            false,
            18,
        );
        file_note(
            &vault,
            "overridden",
            "Overridden.md",
            Some("hash-overridden"),
        );
        measure_file(&search, "overridden", "---\ntags: [other]\n---\n");

        // 5. Tag definitions: plain ASCII + non-ASCII.
        apply_at(
            &vault,
            "tag_definition",
            "work",
            json!({"name": "work", "color": "teal", "clock": {"p": 1}}),
            false,
            19,
        );
        apply_at(
            &vault,
            "tag_definition",
            "İş",
            json!({"name": "İş", "color": "coral", "clock": {"p": 1}}),
            false,
            20,
        );

        let exact_uni =
            assert_both_paths_match(dir.path(), &search, "İŞ", false, NoteSort::Modified, false);
        assert_eq!(exact_uni.color, "coral");
        let exact_ids: Vec<&str> = exact_uni.notes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(exact_ids, ["uni-rec", "uni-hdr"]);
        assert_eq!(exact_uni.notes[0].pinned_at, Some(10));

        let desc_uni =
            assert_both_paths_match(dir.path(), &search, "iş", true, NoteSort::Modified, false);
        let desc_ids: Vec<&str> = desc_uni.notes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(desc_ids, ["uni-rec", "uni-body", "uni-hdr"]);

        let work =
            assert_both_paths_match(dir.path(), &search, "WORK", false, NoteSort::Title, true);
        assert_eq!(work.color, "teal");
        let work_ids: Vec<&str> = work.notes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(work_ids, ["j2026-04-16"]);
        assert_eq!(work.notes[0].pinned_at, Some(15));

        // Journal header-only tag must not match the journal day (#3931).
        let hdr_only = assert_both_paths_match(
            dir.path(),
            &search,
            "header-only",
            false,
            NoteSort::Title,
            true,
        );
        assert!(hdr_only.notes.is_empty());

        // 6. Unsettled `tag_folds_owed` fallback: raw SQL insert of non-ASCII tag triggers
        //    `tag_folds_owed` without calling `settle_one`.
        apply_at(
            &vault,
            "note",
            "raw-uni",
            json!({"title": "Raw", "tags": [], "clock": {"p": 1}, "modifiedAt": "2026-01-06T00:00:00.000Z"}),
            false,
            21,
        );
        file_note(&vault, "raw-uni", "Raw.md", None);
        vault
            .db_handle()
            .call_blocking(|conn| {
                conn.execute(
                    "INSERT INTO note_tags (note_id, tag, position) VALUES ('raw-uni', 'Ünal', 0)",
                    [],
                )
                .expect("raw insert");
                Ok(())
            })
            .expect("raw");
        let raw_res =
            assert_both_paths_match(dir.path(), &search, "ünal", false, NoteSort::Title, true);
        assert_eq!(
            raw_res
                .notes
                .iter()
                .map(|n| n.id.as_str())
                .collect::<Vec<_>>(),
            ["raw-uni"]
        );
    }

    #[test]
    fn tagged_notes_query_plans_use_primary_key_seeks_pre_and_post_analyze() {
        let (dir, vault, _search) = open_vault();
        vault
            .db_handle()
            .call_blocking(|conn| {
                let tx = conn.unchecked_transaction().expect("tx");
                for i in 0..400usize {
                    let id = format!("n-{i:03}");
                    let tag = if i % 20 == 0 {
                        "proj"
                    } else if i % 20 == 1 {
                        "proj/sub"
                    } else {
                        "other"
                    };
                    tx.execute(
                        "INSERT INTO notes (id, title, file_type, created_at, modified_at) \
                         VALUES (?1, ?1, 'markdown', 1, 1)",
                        [&id],
                    )
                    .expect("note");
                    tx.execute(
                        "INSERT INTO note_files (note_id, path, file_type, indexed_at) \
                         VALUES (?1, ?2, 'markdown', 1)",
                        rusqlite::params![&id, format!("{id}.md")],
                    )
                    .expect("note_file");
                    tx.execute(
                        "INSERT INTO note_tags (note_id, tag, position) VALUES (?1, ?2, 0)",
                        rusqlite::params![&id, tag],
                    )
                    .expect("note_tag");
                }
                tx.commit().expect("commit");
                Ok(())
            })
            .expect("seed");

        let conn = Connection::open(dir.path().join("data.db")).expect("data");

        let exact_sql = "SELECT DISTINCT note_id FROM note_tag_index WHERE tag_folded = 'proj'";
        let desc_sql = "SELECT note_id FROM note_tag_index WHERE tag_folded = 'proj' \
                        UNION ALL \
                        SELECT note_id FROM note_tag_index WHERE tag_folded >= 'proj/' AND tag_folded < 'proj0'";
        let filed_sql = "SELECT f.note_id, f.path, COALESCE(n.title, j.date), n.emoji, ic.icon_color, \
                COALESCE(n.created_at, j.created_at), COALESCE(n.modified_at, j.modified_at), \
                h.file_hash, j.id IS NOT NULL \
           FROM note_files f \
           LEFT JOIN notes n ON n.id = f.note_id AND n.deleted_at IS NULL \
           LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id \
           LEFT JOIN journal_entries j ON j.id = f.note_id AND j.deleted_at IS NULL \
           LEFT JOIN note_file_hashes h ON h.note_id = f.note_id \
          WHERE (n.id IS NOT NULL OR j.id IS NOT NULL) \
            AND f.note_id IN (SELECT value FROM json_each('[\"n-000\",\"n-010\"]'))";

        for phase in ["pre-ANALYZE", "post-ANALYZE"] {
            if phase == "post-ANALYZE" {
                conn.execute_batch("ANALYZE;").expect("analyze");
            }
            for (label, sql) in [("exact", exact_sql), ("desc", desc_sql)] {
                let plan = explain(&conn, sql);
                assert!(
                    plan.iter()
                        .any(|s| s.contains("SEARCH note_tag_index USING PRIMARY KEY")),
                    "{phase} {label}: expected PK search in {plan:?}"
                );
                assert!(
                    !plan.iter().any(|s| s.contains("SCAN note_tag_index")),
                    "{phase} {label}: unexpected table scan in {plan:?}"
                );
            }
            let filed_plan = explain(&conn, filed_sql);
            assert!(
                filed_plan
                    .iter()
                    .any(|s| s.contains("SEARCH f USING INDEX")),
                "{phase} filed: expected index search on note_files in {filed_plan:?}"
            );
            assert!(
                !filed_plan.iter().any(|s| s.contains("SCAN f")),
                "{phase} filed: unexpected scan of note_files in {filed_plan:?}"
            );
        }
    }
}
