//! The sandbox replay (`memry_desktop::sandbox::replay`) through its real seams: the committed
//! template replayed into a folder, then opened by a real session, vault tier and note identity,
//! as the app opens the Sandbox. Every note the replay created in the core keeps its id once the
//! open walk finds its file, so the ids in other notes' links hold; a crash and a rerun converge
//! on one vault; a folder with someone's files is never replaced unasked; and hostile templates
//! are refused before anything is written.
//!
//! ```text
//! cargo test -p memry-desktop --test sandbox_replay
//! ```

mod device_key;
mod vault_env;

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use chrono::{DateTime, Utc};
use memry_core::api::errors::SecureStoreError;
use memry_core::domain::content_hash::content_hash;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::registry::vault_icon;
use memry_desktop::sandbox::replay::{MAX_DEPTH, SANDBOX_VAULT_ICON};
use memry_desktop::sandbox::{
    ReplayOptions, SandboxError, SeedCounts, Template, TemplateInfo, replay,
};
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use vault_env::{env_named, indexed};

const TEMPLATE_NOW: &str = "2026-01-14T12:00:00.000Z";

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn template() -> Template {
    let assets = crate_dir().join("tests/fixtures/sandbox-assets");
    Template::load(&crate_dir().join("resources/sandbox"), &assets).unwrap()
}

fn at(iso: &str) -> DateTime<Utc> {
    iso.parse().unwrap()
}

fn options(replace: bool) -> ReplayOptions {
    ReplayOptions {
        rebase_dates: false,
        now: at(TEMPLATE_NOW),
        replace,
    }
}

fn data_db(vault: &Path) -> rusqlite::Connection {
    rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap()
}

/// The live markdown notes in the vault's core: id, folder and title.
fn core_notes(vault: &Path) -> BTreeSet<(String, Option<String>, String)> {
    let db = data_db(vault);
    let mut statement = db
        .prepare(
            "SELECT id, folder_path, title FROM notes \
             WHERE deleted_at IS NULL AND file_type = 'markdown'",
        )
        .unwrap();
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// Vault-relative paths of every file under `root`, the core's databases left out.
fn files(root: &Path) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let rel = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if rel.starts_with(".memry/core") {
                continue;
            }
            if path.is_dir() {
                stack.push(path);
            } else {
                out.insert(rel);
            }
        }
    }
    out
}

/// The replayed rows are in the core's tables under minted ids, every reference between them
/// resolves once the first open made the journal days.
fn replayed_rows_hold_together(vault: &Path, template: &Template, counts: &SeedCounts) {
    let db = data_db(vault);
    let count = |sql: &str| -> usize {
        let n: i64 = db.query_row(sql, [], |row| row.get(0)).unwrap();
        usize::try_from(n).unwrap()
    };
    for (table, expected) in [
        ("projects", counts.projects),
        ("tasks", counts.tasks),
        ("task_activity", counts.task_activity),
        ("calendar_events", counts.calendar_events),
        ("inbox_items", counts.inbox_items),
        ("pdf_highlights", counts.pdf_highlights),
    ] {
        assert_eq!(
            count(&format!("SELECT count(*) FROM {table}")),
            expected,
            "{table}"
        );
    }
    let data = &template.manifest.data;
    let rows = |table: &str| data[table].len();
    assert_eq!(
        count("SELECT count(*) FROM project_statuses"),
        rows("statuses")
    );
    // The open links notes to their projects itself; the template's links are the others.
    assert_eq!(
        count("SELECT count(*) FROM project_links WHERE item_type != 'note'"),
        rows("project_links")
    );
    assert_eq!(
        count("SELECT count(*) FROM inbox_item_tags"),
        rows("inbox_item_tags")
    );
    let dangling = [
        "SELECT count(*) FROM tasks t WHERE NOT EXISTS \
         (SELECT 1 FROM projects p WHERE p.id = t.project_id)",
        "SELECT count(*) FROM tasks t WHERE t.status_id IS NOT NULL AND NOT EXISTS \
         (SELECT 1 FROM project_statuses s WHERE s.id = t.status_id AND s.project_id = t.project_id)",
        "SELECT count(*) FROM tasks t WHERE t.parent_id IS NOT NULL AND NOT EXISTS \
         (SELECT 1 FROM tasks p WHERE p.id = t.parent_id)",
        // A task made from a journal day names the day's note.
        "SELECT count(*) FROM tasks t WHERE t.source_note_id IS NOT NULL AND NOT EXISTS \
         (SELECT 1 FROM notes n WHERE n.id = t.source_note_id) AND NOT EXISTS \
         (SELECT 1 FROM journal_entries j WHERE j.id = t.source_note_id)",
        "SELECT count(*) FROM tasks t, json_each(t.linked_note_ids) j WHERE NOT EXISTS \
         (SELECT 1 FROM notes n WHERE n.id = j.value)",
        "SELECT count(*) FROM task_activity a WHERE NOT EXISTS \
         (SELECT 1 FROM tasks t WHERE t.id = a.task_id)",
        "SELECT count(*) FROM project_links l WHERE l.item_type = 'calendar_event' AND NOT EXISTS \
         (SELECT 1 FROM calendar_events c WHERE c.id = l.item_id)",
        "SELECT count(*) FROM projects p WHERE p.home_note_id IS NOT NULL AND NOT EXISTS \
         (SELECT 1 FROM notes n WHERE n.id = p.home_note_id)",
        "SELECT count(*) FROM inbox_items i WHERE i.filed_action = 'task' AND NOT EXISTS \
         (SELECT 1 FROM tasks t WHERE t.id = i.filed_to)",
        "SELECT count(*) FROM inbox_item_tags g WHERE NOT EXISTS \
         (SELECT 1 FROM inbox_items i WHERE i.id = g.item_id)",
    ];
    for sql in dangling {
        assert_eq!(count(sql), 0, "{sql}");
    }

    // Every row id is minted, except the Inbox project and its statuses, whose ids every
    // desktop vault shares (`projects::ensure_inbox`).
    let template_ids: BTreeSet<&str> = ["projects", "statuses", "tasks", "task_activity"]
        .into_iter()
        .chain([
            "calendar_events",
            "inbox_items",
            "project_links",
            "pdf_highlights",
        ])
        .flat_map(|table| data[table].iter())
        .filter(|row| row["id"] != "inbox" && row.get("project_id") != Some(&json!("inbox")))
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    let mut stmt = db
        .prepare("SELECT payload FROM sync_items WHERE item_type != 'note'")
        .unwrap();
    let payloads: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert!(!payloads.is_empty());
    for payload in &payloads {
        let value: Value = serde_json::from_str(payload).unwrap();
        for id in &template_ids {
            assert!(!payload.contains(id), "{id} is a template id: {value}");
        }
    }
    // A checklist's `{task:<id>}`, an event link and a canvas's `entityId` follow the new ids.
    for rel in files(vault)
        .iter()
        .filter(|rel| rel.ends_with(".md") || rel.ends_with(".excalidraw"))
    {
        let text = fs::read_to_string(vault.join(rel)).unwrap();
        for id in &template_ids {
            assert!(!text.contains(id), "{rel} keeps the template id {id}");
        }
    }
    // Every attachment PDF highlight names an existing note and PDF file on disk, and every
    // `memry://pdf-highlight/<id>` URI and canvas `pdf_highlight` card resolves to a live row.
    assert_eq!(
        count(
            "SELECT count(*) FROM pdf_highlights h WHERE h.source_kind = 'attachment' \
             AND (h.owner_note_id IS NULL OR NOT EXISTS (SELECT 1 FROM notes n WHERE n.id = h.owner_note_id))"
        ),
        0,
        "attachment PDF highlight has dangling owner_note_id"
    );
    let mut stmt = db
        .prepare("SELECT id, source_kind, source_id FROM pdf_highlights WHERE deleted_at IS NULL")
        .unwrap();
    let pdf_hl_rows: Vec<(String, String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let pdf_hl_ids: BTreeSet<&str> = pdf_hl_rows.iter().map(|(id, _, _)| id.as_str()).collect();
    for (_, kind, source_id) in &pdf_hl_rows {
        if kind == "attachment" {
            assert!(
                vault.join(source_id).is_file(),
                "attachment PDF highlight target {source_id} is missing"
            );
        }
    }
    let hl_uri = Regex::new(r"memry://pdf-highlight/([A-Za-z0-9_-]+)").unwrap();
    let mut hl_uri_count = 0;
    for rel in files(vault).iter().filter(|rel| rel.ends_with(".md")) {
        let text = fs::read_to_string(vault.join(rel)).unwrap();
        for cap in hl_uri.captures_iter(&text) {
            hl_uri_count += 1;
            assert!(
                pdf_hl_ids.contains(&cap[1]),
                "{rel} links missing pdf highlight {}",
                &cap[1]
            );
        }
    }
    assert!(
        hl_uri_count >= 7,
        "expected >= 7 PDF highlight note citations, got {hl_uri_count}"
    );
    let mut canvas_hl_cards = 0;
    for rel in files(vault)
        .iter()
        .filter(|rel| rel.ends_with(".excalidraw"))
    {
        let scene: Value =
            serde_json::from_str(&fs::read_to_string(vault.join(rel)).unwrap()).unwrap();
        for el in scene["elements"].as_array().into_iter().flatten() {
            if el["customData"]["entityType"] == "pdf_highlight" {
                canvas_hl_cards += 1;
                let id = el["customData"]["entityId"].as_str().unwrap();
                assert!(
                    pdf_hl_ids.contains(id),
                    "{rel} card references missing {id}"
                );
            }
        }
    }
    assert_eq!(canvas_hl_cards, 3, "expected 3 pdf_highlight canvas cards");

    // The local columns the Inbox view reads from the payload survive.
    assert_eq!(
        count("SELECT count(*) FROM inbox_view WHERE viewed_at_raw IS NOT NULL"),
        data["inbox_items"]
            .iter()
            .filter(|row| !row["viewed_at"].is_null())
            .count()
    );
    // A capture's file keeps the template's folder name, which the files were copied under.
    let mut stmt = db
        .prepare("SELECT attachment_path FROM inbox_view WHERE attachment_path IS NOT NULL")
        .unwrap();
    let attachments: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        attachments.len(),
        data["inbox_items"]
            .iter()
            .filter(|row| !row["attachment_path"].is_null())
            .count()
    );
    for path in &attachments {
        assert!(vault.join(path).is_file(), "{path} is missing");
    }
    assert_eq!(
        count("SELECT count(*) FROM meta WHERE key = 'electron_import.v1'"),
        0,
        "a replayed sandbox is not an Electron import"
    );
    assert_eq!(
        count("SELECT count(*) FROM tasks WHERE completed_at IS NOT NULL"),
        data["tasks"]
            .iter()
            .filter(|row| !row["completed_at"].is_null())
            .count()
    );
}

/// The reminders, bookmarks, templates, saved filters, tags, folder icons, Home page and
/// note versions are in the core's tables under minted ids, and each names a row that exists.
fn organizing_rows_hold_together(vault: &Path, template: &Template, counts: &SeedCounts) {
    let db = data_db(vault);
    let count = |sql: &str| -> usize {
        let n: i64 = db.query_row(sql, [], |row| row.get(0)).unwrap();
        usize::try_from(n).unwrap()
    };
    let data = &template.manifest.data;
    for (table, expected) in [
        ("reminders", counts.reminders),
        ("bookmarks", counts.bookmarks),
        ("templates", counts.templates),
        ("saved_filters", counts.saved_filters),
        ("tag_definitions", counts.tags),
        ("note_snapshots", counts.versions),
        ("tag_categories", data["tag_categories"].len()),
        ("property_definitions", data["property_definitions"].len()),
        ("home_pages", data["home_pages"].len()),
    ] {
        assert_eq!(
            count(&format!("SELECT count(*) FROM {table}")),
            expected,
            "{table}"
        );
    }
    // A folder's icon is its `folders` row's; the open adds a row for every other folder.
    assert_eq!(
        count("SELECT count(*) FROM folders WHERE icon IS NOT NULL"),
        data["folder_configs"].len()
    );
    // A tag's fields live in its payload, which the core reads them from.
    let tag_schema = "(SELECT item_id AS name, json_extract(payload, '$.schema') AS schema \
                      FROM sync_items WHERE item_type = 'tag_definition')";
    assert_eq!(
        count(&format!(
            "SELECT count(*) FROM {tag_schema} WHERE json_type(schema) = 'object'"
        )),
        counts.tags_with_fields
    );
    assert_eq!(
        count(
            "SELECT count(*) FROM sync_items WHERE item_type = 'task' \
             AND json_type(payload, '$.fields') = 'object'"
        ),
        counts.tasks_with_fields
    );
    assert_eq!(
        count(
            "SELECT count(*) FROM reminders WHERE status = 'snoozed' AND snoozed_until IS NOT NULL"
        ),
        1
    );
    let note = "(SELECT id FROM notes UNION SELECT id FROM journal_entries)";
    let dangling = [
        format!(
            "SELECT count(*) FROM reminders r WHERE r.target_type IN ('note', 'highlight') \
             AND r.target_id NOT IN {note}"
        ),
        "SELECT count(*) FROM reminders r WHERE r.target_type = 'task' AND NOT EXISTS \
         (SELECT 1 FROM tasks t WHERE t.id = r.target_id)"
            .to_owned(),
        // `noteReminderSyncId` (`packages/contracts/src/reminder-types.ts:52`).
        "SELECT count(*) FROM reminders WHERE target_type = 'note' \
         AND id != 'rem_note_' || target_id"
            .to_owned(),
        format!(
            "SELECT count(*) FROM bookmarks b WHERE b.item_type IN ('note', 'journal') \
             AND b.item_id NOT IN {note}"
        ),
        "SELECT count(*) FROM bookmarks b WHERE b.item_type = 'task' AND NOT EXISTS \
         (SELECT 1 FROM tasks t WHERE t.id = b.item_id)"
            .to_owned(),
        // `bookmarkSyncId` (`packages/contracts/src/bookmark-types.ts:31`).
        "SELECT count(*) FROM bookmarks WHERE id != 'bmk_' || item_type || '_' || item_id"
            .to_owned(),
        format!("SELECT count(*) FROM note_snapshots s WHERE s.note_id NOT IN {note}"),
        "SELECT count(*) FROM tag_definitions d WHERE d.category_id IS NOT NULL AND NOT EXISTS \
         (SELECT 1 FROM tag_categories c WHERE c.id = d.category_id)"
            .to_owned(),
        // A tag's template, as its schema names it.
        format!(
            "SELECT count(*) FROM {tag_schema} d WHERE json_extract(d.schema, '$.template.id') \
             IS NOT NULL AND NOT EXISTS (SELECT 1 FROM templates t \
             WHERE t.id = json_extract(d.schema, '$.template.id'))"
        ),
    ];
    for sql in &dangling {
        assert_eq!(count(sql), 0, "{sql}");
    }
    // The minted ids leave no template id in a payload or a vault file (a folder's template).
    let template_ids: BTreeSet<&str> = ["templates", "saved_filters", "home_pages"]
        .into_iter()
        .flat_map(|table| data[table].iter())
        .chain(template.manifest.index["note_snapshots"].iter())
        .chain(data["reminders"].iter())
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    let mut stmt = db.prepare("SELECT payload FROM sync_items").unwrap();
    let payloads: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut texts: Vec<String> = files(vault)
        .iter()
        .filter(|rel| rel.ends_with(".md"))
        .map(|rel| fs::read_to_string(vault.join(rel)).unwrap())
        .collect();
    texts.extend(payloads);
    for text in &texts {
        for id in &template_ids {
            assert!(!text.contains(id), "{id} is a template id: {text}");
        }
    }
    // A version's hash is its replayed text's, as the core compares it with the next.
    let mut stmt = db
        .prepare("SELECT content, content_hash FROM note_snapshots")
        .unwrap();
    let versions: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for (content, hash) in versions {
        assert_eq!(content_hash(&content), hash);
    }
}

fn siblings(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn replayed_notes_keep_their_core_ids_through_the_first_open() {
    let template = template();
    let info = TemplateInfo::parse(
        &fs::read(crate_dir().join("resources/sandbox/manifest.json")).unwrap(),
    )
    .unwrap();
    let mut e = env_named("Sandbox", |store| Some(NotesIdentity::new(store)));
    let counts = replay(
        &template,
        &e.vault,
        &options(false),
        device_key::with_device_key(),
    )
    .unwrap();
    let count = |name: &str| usize::try_from(info.count(name).unwrap()).unwrap();
    assert_eq!(
        counts,
        SeedCounts {
            notes: count("notes"),
            journal_entries: count("journal entries"),
            files: count("files"),
            canvases: count("canvases"),
            projects: count("projects"),
            tasks: count("tasks"),
            task_activity: count("task activity"),
            calendar_events: count("calendar events"),
            inbox_items: count("inbox items"),
            reminders: count("reminders"),
            bookmarks: count("bookmarks"),
            templates: count("templates"),
            saved_filters: count("saved filters"),
            tags: count("tags"),
            tags_with_fields: count("tags with fields"),
            tasks_with_fields: count("tasks with fields"),
            versions: count("versions"),
            pdf_highlights: count("pdf highlights"),
        }
    );
    let created = core_notes(&e.vault);
    assert_eq!(created.len(), counts.notes);
    // Notes are created through the notes writer, which queues them as on any vault; the
    // rows queue nothing.
    let queued: i64 = data_db(&e.vault)
        .query_row(
            "SELECT count(*) FROM outbox WHERE item_type IN \
             ('project', 'task', 'task_activity', 'calendar_event', 'inbox', 'reminder', \
              'bookmark', 'template', 'filter', 'home_page', 'tag_category', \
              'tag_definition', 'property_definition', 'folder_config', 'pdf_highlight')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(queued, 0, "a replayed row was queued");

    e.drain();
    e.open();
    e.facts_until(indexed);
    let rows: BTreeSet<(String, String)> = e.rows().into_iter().collect();
    for (id, folder, title) in &created {
        let path = match folder {
            Some(folder) => format!("{folder}/{title}.md"),
            None => format!("{title}.md"),
        };
        assert!(
            rows.contains(&(id.clone(), path.clone())),
            "{path} is not the note {id} the replay created"
        );
    }
    let orphans: i64 = data_db(&e.vault)
        .query_row(
            "SELECT count(*) FROM notes n WHERE n.deleted_at IS NULL \
             AND NOT EXISTS (SELECT 1 FROM note_files f WHERE f.note_id = n.id)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        orphans, 0,
        "a replayed note has no file: the open made a second one"
    );
    replayed_rows_hold_together(&e.vault, &template, &counts);
    organizing_rows_hold_together(&e.vault, &template, &counts);

    // Every note link in the vault names a note the open kept; no template note id is left.
    let row_ids: BTreeSet<&str> = rows.iter().map(|(id, _)| id.as_str()).collect();
    let link = Regex::new(r"memry://note/([A-Za-z0-9_-]+)").unwrap();
    let template_ids: BTreeSet<&str> = template.manifest.data["note_metadata"]
        .iter()
        .filter(|row| row["file_type"] == "markdown" && row["journal_date"].is_null())
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    let mut links = 0;
    for rel in files(&e.vault).iter().filter(|rel| rel.ends_with(".md")) {
        let text = fs::read_to_string(e.vault.join(rel)).unwrap();
        for found in link.captures_iter(&text) {
            links += 1;
            assert!(row_ids.contains(&found[1]), "{rel} links {}", &found[1]);
        }
        assert!(
            !template_ids.iter().any(|old| text.contains(old)),
            "{rel} keeps a template note id"
        );
    }
    assert!(links > 0);
    assert_eq!(
        vault_icon::read(&e.vault).and_then(|icon| icon.value),
        Some(SANDBOX_VAULT_ICON.to_owned())
    );
    e.close();
}

/// Replayed on 2028-03-01, the vault has the paths Electron's generator wrote that day
/// (`tests/fixtures/sandbox/rebase-2028-03-01.json`): journal days moved, two past-year days
/// on 2027-02-28 kept once.
#[test]
fn a_rebased_replay_writes_the_generators_paths_for_that_day() {
    let vector: Value = serde_json::from_slice(
        &fs::read(crate_dir().join("tests/fixtures/sandbox/rebase-2028-03-01.json")).unwrap(),
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Sandbox");
    let options = ReplayOptions {
        rebase_dates: true,
        now: at(vector["now"].as_str().unwrap()),
        replace: false,
    };
    replay(
        &template(),
        &target,
        &options,
        device_key::with_device_key(),
    )
    .unwrap();
    // The vector leaves out `attachments/` and `.memry/pdf-annotations/`, whose paths carry
    // per-run minted ids.
    let expected: BTreeSet<String> = vector["paths"]
        .as_array()
        .unwrap()
        .iter()
        .map(|path| path.as_str().unwrap().to_owned())
        .collect();
    let written: BTreeSet<String> = files(&target)
        .into_iter()
        .filter(|path| {
            !path.starts_with("attachments/") && !path.starts_with(".memry/pdf-annotations/")
        })
        .collect();
    assert_eq!(written, expected);
    let sidecars: Vec<String> = files(&target)
        .into_iter()
        .filter(|path| path.starts_with(".memry/pdf-annotations/") && path.ends_with(".json"))
        .collect();
    assert_eq!(sidecars.len(), 3, "expected 3 PDF annotation sidecar files");
}

#[test]
fn a_rerun_after_a_crash_converges_on_one_vault() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Sandbox");
    // What a replay killed mid-build, and one killed after its two renames (the previous
    // sandbox), leave behind.
    let leave = |left: &str| {
        fs::create_dir_all(dir.path().join(left).join(".memry")).unwrap();
        fs::write(dir.path().join(left).join("half.md"), "half\n").unwrap();
        if left.contains(".replaced-") {
            vault_icon::adopt(&dir.path().join(left), Some(SANDBOX_VAULT_ICON), 0).unwrap();
        }
    };
    leave(".Sandbox.sandbox-dead");
    let store = device_key::with_device_key();
    let first = replay(&template(), &target, &options(false), store.clone()).unwrap();
    assert_eq!(siblings(dir.path()), ["Sandbox"]);
    assert_eq!(core_notes(&target).len(), first.notes);

    leave(".Sandbox.replaced-dead");
    let again = replay(&template(), &target, &options(true), store.clone()).unwrap();
    assert_eq!(again, first);
    assert_eq!(siblings(dir.path()), ["Sandbox"]);
    assert_eq!(core_notes(&target).len(), first.notes);

    // A replay that fails mid-build leaves the previous vault as it was and nothing beside it.
    let before = core_notes(&target);
    let mut broken = template();
    broken.assets = dir.path().join("no-assets");
    let failed = replay(&broken, &target, &options(true), store);
    assert!(matches!(failed, Err(SandboxError::Io { .. })), "{failed:?}");
    assert_eq!(siblings(dir.path()), ["Sandbox"]);
    assert_eq!(core_notes(&target), before);
}

/// A replay killed between its two renames left the previous sandbox aside and no target; a
/// rerun that then fails to build still leaves that sandbox in place.
#[test]
fn a_sandbox_left_aside_by_a_crash_is_put_back_before_the_sweep() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Sandbox");
    let store = device_key::with_device_key();
    replay(&template(), &target, &options(false), store.clone()).unwrap();
    let before = core_notes(&target);
    fs::rename(&target, dir.path().join(".Sandbox.replaced-dead")).unwrap();

    let mut broken = template();
    broken.assets = dir.path().join("no-assets");
    let failed = replay(&broken, &target, &options(true), store);
    assert!(matches!(failed, Err(SandboxError::Io { .. })), "{failed:?}");
    assert_eq!(siblings(dir.path()), ["Sandbox"]);
    assert_eq!(core_notes(&target), before);
}

/// `replace` replaces only an earlier sandbox: a vault, or a folder holding vaults, is refused
/// and keeps every file.
#[test]
fn replace_never_replaces_a_folder_that_is_not_a_sandbox() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("MyVault");
    let mine = [".memry/config.json", "Mine.md", "Child/.memry/config.json"];
    for rel in mine {
        fs::create_dir_all(target.join(rel).parent().unwrap()).unwrap();
        fs::write(target.join(rel), "{}\n").unwrap();
    }
    let refused = replay(
        &template(),
        &target,
        &options(true),
        device_key::with_device_key(),
    );
    assert!(
        matches!(refused, Err(SandboxError::TargetNotEmpty(_))),
        "{refused:?}"
    );
    assert_eq!(files(&target), mine.map(str::to_owned).into());
    assert_eq!(siblings(dir.path()), ["MyVault"]);
}

/// A folder a failed put-back left aside that is not a sandbox (someone's folder) outlives the
/// next replay's sweep with every file.
#[test]
fn a_folder_left_aside_that_is_not_a_sandbox_is_never_swept() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Sandbox");
    let store = device_key::with_device_key();
    replay(&template(), &target, &options(false), store.clone()).unwrap();
    let aside = dir.path().join(".Sandbox.replaced-left");
    fs::create_dir(&aside).unwrap();
    fs::write(aside.join("Mine.md"), "my note\n").unwrap();
    let empty = dir.path().join(".Sandbox.replaced-empty");
    fs::create_dir(&empty).unwrap();

    replay(&template(), &target, &options(true), store).unwrap();
    assert_eq!(files(&aside), BTreeSet::from(["Mine.md".to_owned()]));
    assert_eq!(siblings(dir.path()), [".Sandbox.replaced-left", "Sandbox"]);
}

/// With the target missing, a kept folder left aside stays aside: the replay makes a new
/// sandbox, and a previous sandbox beside it is the one renamed back.
#[test]
fn a_folder_left_aside_that_is_not_a_sandbox_is_never_renamed_into_the_target() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Sandbox");
    let store = device_key::with_device_key();
    let aside = dir.path().join(".Sandbox.replaced-left");
    fs::create_dir(&aside).unwrap();
    fs::write(aside.join("Mine.md"), "my note\n").unwrap();

    let counts = replay(&template(), &target, &options(true), store.clone()).unwrap();
    assert_eq!(core_notes(&target).len(), counts.notes);
    assert_eq!(files(&aside), BTreeSet::from(["Mine.md".to_owned()]));
    assert_eq!(siblings(dir.path()), [".Sandbox.replaced-left", "Sandbox"]);

    let before = core_notes(&target);
    fs::rename(&target, dir.path().join(".Sandbox.replaced-dead")).unwrap();
    let mut broken = template();
    broken.assets = dir.path().join("no-assets");
    let failed = replay(&broken, &target, &options(true), store);
    assert!(matches!(failed, Err(SandboxError::Io { .. })), "{failed:?}");
    assert_eq!(core_notes(&target), before);
    assert_eq!(files(&aside), BTreeSet::from(["Mine.md".to_owned()]));
    assert_eq!(siblings(dir.path()), [".Sandbox.replaced-left", "Sandbox"]);
}

/// A folder renamed into the target while the build runs is not the sandbox the check saw: it
/// is put back with every file and the replay stops.
#[test]
fn a_folder_renamed_into_the_target_during_the_build_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Sandbox");
    let store = device_key::with_device_key();
    replay(&template(), &target, &options(false), store.clone()).unwrap();
    let mine = dir.path().join("Mine");
    fs::create_dir(&mine).unwrap();
    fs::write(mine.join("Mine.md"), "my note\n").unwrap();
    let (old, swapped) = (dir.path().join("Old"), target.clone());
    let store = Arc::new(LateWrite {
        store,
        act: Box::new(move || {
            fs::rename(&swapped, &old).unwrap();
            fs::rename(&mine, &swapped).unwrap();
        }),
        written: AtomicBool::new(false),
    });
    let refused = replay(&template(), &target, &options(true), store.clone());
    assert!(store.written.load(Ordering::SeqCst));
    assert!(
        matches!(refused, Err(SandboxError::TargetNotEmpty(_))),
        "{refused:?}"
    );
    assert_eq!(files(&target), BTreeSet::from(["Mine.md".to_owned()]));
    assert_eq!(siblings(dir.path()), ["Old", "Sandbox"]);
}

/// A store that acts on the target the first time the build reads it, as a user saving into
/// the folder, or moving folders, while the replay runs.
struct LateWrite {
    store: Arc<dyn SecureStore>,
    act: Box<dyn Fn() + Send + Sync>,
    written: AtomicBool,
}

impl SecureStore for LateWrite {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if !self.written.swap(true, Ordering::SeqCst) {
            (self.act)();
        }
        self.store.get(key)
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.store.set(key, value)
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.store.delete(key)
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.store.clear()
    }
}

#[test]
fn a_file_added_to_an_empty_target_during_the_build_stops_the_replay() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Notes");
    fs::create_dir(&target).unwrap();
    let late = target.join("Late.md");
    let file = late.clone();
    let store = Arc::new(LateWrite {
        store: device_key::with_device_key(),
        act: Box::new(move || fs::write(&file, "written during the build\n").unwrap()),
        written: AtomicBool::new(false),
    });
    let refused = replay(&template(), &target, &options(false), store.clone());
    assert!(store.written.load(Ordering::SeqCst));
    assert!(
        matches!(refused, Err(SandboxError::TargetNotEmpty(_))),
        "{refused:?}"
    );
    assert_eq!(
        fs::read_to_string(&late).unwrap(),
        "written during the build\n"
    );
    assert_eq!(files(&target), BTreeSet::from(["Late.md".to_owned()]));
    assert_eq!(siblings(dir.path()), ["Notes"]);
}

/// No template file or asset copy lands in the core's folder, in any case.
#[test]
fn nothing_is_written_into_the_core_folder_in_any_case() {
    let mini = Mini::new("A.md", "a\n");
    mini.file(".MEMRY/core/data.db", b"not a database");
    let refused = mini.replay();
    assert!(
        matches!(refused, Err(SandboxError::UnsafePath(_))),
        "{refused:?}"
    );
    mini.assert_untouched();

    for path in [".memry/core/data.db", ".Memry/Core/data.db"] {
        let mini = Mini::new("A.md", "a\n");
        let bytes = b"not a database";
        fs::write(mini.dir.path().join("assets/db.bin"), bytes).unwrap();
        let sha256 = hex::encode(Sha256::digest(bytes));
        let copy = json!({ "path": path, "asset": "db.bin", "sha256": sha256 });
        let row = json!({
            "id": "note_AAAAAAAAAAAA", "path": "A.md", "file_type": "markdown",
            "journal_date": null, "created_at": TEMPLATE_NOW, "modified_at": TEMPLATE_NOW,
        });
        mini.seed(json!([copy]), json!([row]));
        let refused = mini.replay();
        assert!(
            matches!(refused, Err(SandboxError::UnsafePath(_))),
            "{path}: {refused:?}"
        );
        mini.assert_untouched();
    }
}

#[test]
fn a_folder_with_files_is_never_replaced_unasked() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("Notes");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("Mine.md"), "my note\n").unwrap();
    let store = device_key::with_device_key();
    let refused = replay(&template(), &target, &options(false), store.clone());
    assert!(
        matches!(refused, Err(SandboxError::TargetNotEmpty(_))),
        "{refused:?}"
    );
    assert_eq!(
        fs::read_to_string(target.join("Mine.md")).unwrap(),
        "my note\n"
    );
    assert_eq!(siblings(dir.path()), ["Notes"]);

    let file = dir.path().join("file");
    fs::write(&file, "x").unwrap();
    let refused = replay(&template(), &file, &options(true), store.clone());
    assert!(
        matches!(refused, Err(SandboxError::UnsafeTarget(_))),
        "{refused:?}"
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), "x");

    #[cfg(unix)]
    {
        let link = dir.path().join("Link");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let refused = replay(&template(), &link, &options(true), store);
        assert!(
            matches!(refused, Err(SandboxError::UnsafeTarget(_))),
            "{refused:?}"
        );
        assert_eq!(
            fs::read_to_string(target.join("Mine.md")).unwrap(),
            "my note\n"
        );
    }
}

/// A one-note template in `dir/tpl`, with its assets in `dir/assets`.
struct Mini {
    dir: tempfile::TempDir,
}

impl Mini {
    fn new(note_path: &str, text: &str) -> Self {
        let mini = Self {
            dir: tempfile::tempdir().unwrap(),
        };
        let row = json!({
            "id": "note_AAAAAAAAAAAA", "path": note_path, "file_type": "markdown",
            "journal_date": null, "created_at": TEMPLATE_NOW, "modified_at": TEMPLATE_NOW,
        });
        mini.seed(json!([]), json!([row]));
        mini.file(note_path, text.as_bytes());
        fs::create_dir_all(mini.dir.path().join("assets")).unwrap();
        mini
    }

    fn seed(&self, assets: Value, notes: Value) {
        let seed = json!({
            "version": 1, "generatedAt": TEMPLATE_NOW, "timezone": "UTC",
            "assets": assets, "data": { "note_metadata": notes }, "index": {},
        });
        fs::create_dir_all(self.dir.path().join("tpl/vault")).unwrap();
        fs::write(self.dir.path().join("tpl/seed.json"), seed.to_string()).unwrap();
    }

    fn file(&self, rel: &str, bytes: &[u8]) {
        let path = self.dir.path().join("tpl/vault").join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    fn replay(&self) -> Result<SeedCounts, SandboxError> {
        let template = Template::load(
            &self.dir.path().join("tpl"),
            &self.dir.path().join("assets"),
        )?;
        let target = self.target();
        replay(
            &template,
            &target,
            &options(false),
            device_key::with_device_key(),
        )
    }

    fn target(&self) -> PathBuf {
        self.dir.path().join("out/Sandbox")
    }

    /// Nothing was written beside the target, nor the target itself.
    fn assert_untouched(&self) {
        let out = self.dir.path().join("out");
        assert!(
            !out.exists() || siblings(&out).is_empty(),
            "{:?}",
            siblings(&out)
        );
    }
}

fn on_small_stack<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(work)
        .unwrap()
        .join()
        .unwrap()
}

#[test]
fn folders_deeper_than_the_limit_are_refused_on_a_small_stack() {
    let nested = |levels: usize| vec!["d"; levels].join("/");
    let deepest = format!("{}/Deep.md", nested(MAX_DEPTH));
    let ok = on_small_stack(move || Mini::new(&deepest, "deep\n").replay());
    assert_eq!(ok.unwrap().notes, 1);

    let too_deep = format!("{}/Deep.md", nested(MAX_DEPTH + 1));
    let (refused, mini) = on_small_stack(move || {
        let mini = Mini::new(&too_deep, "deep\n");
        (mini.replay(), mini)
    });
    assert!(
        matches!(refused, Err(SandboxError::TooLarge(_))),
        "{refused:?}"
    );
    mini.assert_untouched();
}

#[test]
fn hostile_templates_are_refused_before_anything_is_written() {
    let mini = Mini::new("A.md", "a\n");
    mini.file(".memry/core/data.db", b"not a database");
    let refused = mini.replay();
    assert!(
        matches!(refused, Err(SandboxError::UnsafePath(_))),
        "{refused:?}"
    );
    mini.assert_untouched();

    let mini = Mini::new("A.md", "a\n");
    fs::remove_file(mini.dir.path().join("tpl/vault/A.md")).unwrap();
    let refused = mini.replay();
    assert!(
        matches!(refused, Err(SandboxError::MissingFile(_))),
        "{refused:?}"
    );
    mini.assert_untouched();

    let mini = Mini::new("A.md", "a\n");
    fs::write(mini.dir.path().join("assets/photo.jpg"), b"other bytes").unwrap();
    let copy = json!({ "path": "photo.jpg", "asset": "photo.jpg", "sha256": "0".repeat(64) });
    let row = json!({
        "id": "note_AAAAAAAAAAAA", "path": "A.md", "file_type": "markdown",
        "journal_date": null, "created_at": TEMPLATE_NOW, "modified_at": TEMPLATE_NOW,
    });
    mini.seed(json!([copy]), json!([row]));
    let refused = mini.replay();
    assert!(
        matches!(refused, Err(SandboxError::BadAsset(_))),
        "{refused:?}"
    );
    mini.assert_untouched();

    #[cfg(unix)]
    {
        let mini = Mini::new("A.md", "a\n");
        std::os::unix::fs::symlink("/etc", mini.dir.path().join("tpl/vault/etc")).unwrap();
        let refused = mini.replay();
        assert!(
            matches!(refused, Err(SandboxError::UnsafePath(_))),
            "{refused:?}"
        );
        mini.assert_untouched();
    }
}

/// A fence other than YAML's is the body's text, as the open walk reads it: the note is
/// created with the file as written, and nothing in the fence runs.
#[test]
fn a_non_yaml_fence_is_kept_as_body_text() {
    for text in [
        "---js\nmodule.exports = { title: process.exit(1) }\n---\nbody\n",
        "---json\n{\"title\": \"x\"}\n---\nbody\n",
    ] {
        let mini = Mini::new("Fenced.md", text);
        assert_eq!(mini.replay().unwrap().notes, 1);
        assert_eq!(
            fs::read_to_string(mini.target().join("Fenced.md")).unwrap(),
            text
        );
        assert_eq!(core_notes(&mini.target()).len(), 1);
    }
}

/// A byte-order mark a note without frontmatter starts with stays in its file, as Electron keeps
/// it in the note's content, also when the replay rewrites a table its minted id widened.
#[test]
fn a_byte_order_mark_stays_in_the_file() {
    for text in ["\u{feff}", "\u{feff}\n", "\u{feff}body\n"] {
        let mini = Mini::new("Bom.md", text);
        assert_eq!(mini.replay().unwrap().notes, 1);
        assert_eq!(
            fs::read_to_string(mini.target().join("Bom.md")).unwrap(),
            text
        );
    }

    let table = "\u{feff}| a |\n| - |\n| attachments/note_AAAAAAAAAAAA/x.png |\n";
    let mini = Mini::new("Table.md", table);
    assert_eq!(mini.replay().unwrap().notes, 1);
    let written = fs::read_to_string(mini.target().join("Table.md")).unwrap();
    assert!(written.starts_with('\u{feff}'), "{written:?}");
    assert!(!written.contains("note_AAAAAAAAAAAA"), "{written:?}");
}

/// Electron keeps a note's attachments in `attachments/<note id>/` (#3557 40f): the demo
/// template's kitchen-sink note with its folder named by its own id. The replay renames the
/// folder with the minted id, which widens a table cell that embeds from it; the first open still
/// claims the note for its file instead of writing a second one.
#[test]
fn a_note_whose_attachments_folder_is_named_by_its_own_id_is_indexed() {
    let demo = crate_dir().join("../xtask/seed-data/demo/vault");
    let (old, own) = ("p3h56icp44ni", "note_AAAAAAAAAAAA");
    let text = fs::read_to_string(demo.join("notes/iOS Parity Test.md"))
        .unwrap()
        .replace(old, own);
    let mini = Mini::new("notes/Parity.md", &text);
    for entry in fs::read_dir(demo.join("attachments").join(old)).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        mini.file(
            &format!("attachments/{own}/{name}"),
            &fs::read(entry.path()).unwrap(),
        );
    }
    let template = Template::load(
        &mini.dir.path().join("tpl"),
        &mini.dir.path().join("assets"),
    )
    .unwrap();
    let mut e = env_named("Sandbox", |store| Some(NotesIdentity::new(store)));
    replay(
        &template,
        &e.vault,
        &options(false),
        device_key::with_device_key(),
    )
    .unwrap();
    let created = core_notes(&e.vault);
    assert_eq!(created.len(), 1);
    let (id, _, _) = created.iter().next().unwrap().clone();
    assert!(files(&e.vault).contains(&format!("attachments/{id}/parity-cell.png")));

    e.drain();
    e.open();
    e.facts_until(indexed);
    let rows: BTreeSet<(String, String)> = e.rows().into_iter().collect();
    assert_eq!(
        rows,
        BTreeSet::from([(id.clone(), "notes/Parity.md".to_owned())]),
        "the open did not claim the replayed note for its file"
    );
    e.close();
}
