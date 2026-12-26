//! [`full_pair`]: one fixed Electron vault that holds a row in every table of both databases,
//! built from the typed builders of `electron_rows.rs`, with a value no other column shares in
//! every instant column (#3553, W1 and A10).
#![allow(dead_code)]

use std::path::Path;

use memry_core::crypto::agent_envelope::{Purpose, seal};
use rusqlite::Connection;
use rusqlite::types::Value;

use super::electron_db::{self, ElectronPair};
use super::electron_rows::*;

fn t(value: &str) -> Option<String> {
    Some(value.to_owned())
}

fn i(value: i64) -> Option<i64> {
    Some(value)
}

/// `drizzle` `integer(..., { mode: 'timestamp' })` columns: epoch seconds, where every other
/// integer instant is epoch ms (`packages/db-schema/src/schema/sync-*.ts`).
pub const SECONDS: &[(&str, &str)] = &[
    ("sync_devices", "linked_at"),
    ("sync_devices", "last_sync_at"),
    ("sync_history", "created_at"),
    ("sync_intents", "created_at"),
    ("sync_pending_deletes", "created_at"),
    ("sync_queue", "created_at"),
    ("sync_state", "updated_at"),
    ("sync_tombstone_clocks", "updated_at"),
    ("sync_unknown_fields", "updated_at"),
];

/// One `*_at` or `*_until` column of the pair: an instant Electron stores.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstantColumn {
    pub db: &'static str,
    pub table: String,
    pub column: String,
    /// Declared `INTEGER`: epoch ms, or epoch seconds for a [`SECONDS`] column. Else ISO text.
    pub integer: bool,
}

impl InstantColumn {
    pub fn seconds(&self) -> bool {
        SECONDS.contains(&(self.table.as_str(), self.column.as_str()))
    }
}

/// Every instant column of the pair, by database, table and column.
pub fn instant_columns(pair: &ElectronPair) -> Vec<InstantColumn> {
    let mut found = Vec::new();
    for (db, path) in [("data.db", &pair.data), ("index.db", &pair.index)] {
        let conn = Connection::open(path).unwrap();
        for (table, _) in electron_db::tables(&conn) {
            if table == "__drizzle_migrations" {
                continue;
            }
            let mut stmt = conn
                .prepare(&format!(
                    "SELECT name, type FROM pragma_table_info('{table}')"
                ))
                .unwrap();
            let columns = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            for (column, ty) in columns {
                if column.ends_with("_at") || column.ends_with("_until") {
                    found.push(InstantColumn {
                        db,
                        table: table.clone(),
                        column,
                        integer: ty.eq_ignore_ascii_case("integer"),
                    });
                }
            }
        }
    }
    found
}

/// The instant [`full_pair`] stores in the `n`th of [`instant_columns`]: day `n` after
/// 2026-01-01 at `n` seconds past midnight UTC, in epoch ms. No two columns share a day, and
/// every one is whole seconds, so a seconds column holds it exactly.
pub fn instant_ms(n: usize) -> i64 {
    const JAN_1_2026_MS: i64 = 1_767_225_600_000;
    JAN_1_2026_MS + n as i64 * 86_400_000 + n as i64 * 1_000
}

/// `instant_ms(n)` as Electron's ISO text (`toISOString`, ms precision, `Z`).
pub fn instant_iso(n: usize) -> String {
    // Days since 1970-01-01 to a civil date (Howard Hinnant's `civil_from_days`).
    let ms = instant_ms(n);
    let days = ms.div_euclid(86_400_000);
    let of_day = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        of_day / 3_600_000,
        of_day / 60_000 % 60,
        of_day / 1_000 % 60,
        of_day % 1_000
    )
}

/// The value Electron keeps for column `n` of [`instant_columns`].
pub fn instant_value(columns: &[InstantColumn], n: usize) -> Value {
    let column = &columns[n];
    match (column.integer, column.seconds()) {
        (true, true) => Value::Integer(instant_ms(n) / 1_000),
        (true, false) => Value::Integer(instant_ms(n)),
        (false, _) => Value::Text(instant_iso(n)),
    }
}

/// The vault's uuid (`vault_metadata`); the import of [`full_pair`] runs under it.
pub const VAULT_ID: &str = "0b9c6a52-3f41-4c1e-9a57-6d2f8e1b4c70";
pub const NOTE: &str = "Full-note001";
const NOTE_PATH: &str = "Full note.md";
const NOTE_FILE: &str = "---\ntags: [full]\n---\n\nThe full fixture.\n";
const CLOCK: &str = r#"{"dev-A":3}"#;

/// A vault whose `.memry/` is `memry_dir`, with one row in every table of both databases:
/// a note on disk and its derived rows, a project with a status and a task linked to the note
/// and a canvas, a clean and a dirty Inbox capture, a google calendar with an event, an `ics`
/// feed with one, a binding, a bookmark, a triggered reminder, a canvas and a canvas library
/// row, queued pushes of a task and of the note's body, a pending delete, every `sync_state`
/// key Electron writes, and the rest of the record and device-local tables. Every instant
/// column then holds its [`instant_value`].
pub fn full_pair(memry_dir: &Path) -> ElectronPair {
    let pair = electron_db::create_pair(memry_dir);
    let vault = memry_dir.parent().unwrap();
    std::fs::write(vault.join(NOTE_PATH), NOTE_FILE).unwrap();
    let data = Connection::open(&pair.data).unwrap();
    let index = Connection::open(&pair.index).unwrap();
    seed_notes(&data, &index, vault);
    seed_tasks(&data);
    seed_inbox(&data);
    seed_calendar(&data);
    seed_records(&data);
    seed_canvas(&data);
    seed_sync(&data);
    seed_derived(&index);
    let columns = instant_columns(&pair);
    for (n, column) in columns.iter().enumerate() {
        let conn = if column.db == "data.db" {
            &data
        } else {
            &index
        };
        conn.execute(
            &format!("UPDATE \"{}\" SET \"{}\" = ?1", column.table, column.column),
            [instant_value(&columns, n)],
        )
        .unwrap_or_else(|e| panic!("{}.{}: {e}", column.table, column.column));
    }
    // The dirty capture: edited after its last push.
    data.execute(
        "UPDATE inbox_items SET synced_at = '2025-12-01T00:00:00.000Z' WHERE id = 'inbox-dirty'",
        [],
    )
    .unwrap();
    pair
}

fn seed_notes(data: &Connection, index: &Connection, vault: &Path) {
    NoteMetadata {
        id: t(NOTE),
        path: t(NOTE_PATH),
        title: t("Full note"),
        file_type: t("markdown"),
        local_only: i(0),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    NoteCache {
        id: t(NOTE),
        path: t(NOTE_PATH),
        title: t("Full note"),
        content_hash: t(&memry_core::domain::content_hash::content_hash(NOTE_FILE)),
        frontmatter_hash: t("electron-frontmatter-hash"),
        ..Default::default()
    }
    .seed(index);
    NotePositions {
        path: t(NOTE_PATH),
        folder_path: t(""),
        position: i(0),
    }
    .seed(data);
    NotesCreatedHere {
        note_id: t(NOTE),
        ..Default::default()
    }
    .seed(data);
    FolderConfigs {
        path: t("Projects"),
        icon: t("folder"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    PropertyDefinitions {
        name: t("status"),
        r#type: t("select"),
        options: t(r#"["draft"]"#),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    TagCategories {
        id: t("cat-1"),
        name: t("Areas"),
        sort_order: i(0),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    TagDefinitions {
        name: t("full"),
        color: t("blue"),
        clock: t(CLOCK),
        category_id: t("cat-1"),
        ..Default::default()
    }
    .seed(data);
    Templates {
        id: t("tpl-1"),
        name: t("Daily"),
        tags: t("[]"),
        properties: t("[]"),
        content: t("Body"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    CustomIcons {
        id: t("icon-1"),
        name: t("star"),
        ext: t("png"),
        data: t("iVBORw0KGgo="),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    VaultMetadata {
        id: t("singleton"),
        vault_uuid: t(VAULT_ID),
        ..Default::default()
    }
    .seed(data);
    VaultLocks {
        id: t("lock-1"),
        target_kind: t("note"),
        target: t(NOTE),
        locked: i(1),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    VaultLockBaselines {
        note_id: t(NOTE),
        content_hash: t("h"),
        content: t(NOTE_FILE),
        ..Default::default()
    }
    .seed(data);
    VaultLockFileModes {
        path: t(NOTE_PATH),
        mode: i(0o100644),
        identity: t("1234:1767000000000"),
    }
    .seed(data);
    AttachmentFiles {
        note_id: t(NOTE),
        path: t("attachments/a.png"),
        attachment_id: t("att-1"),
        ..Default::default()
    }
    .seed(data);
    AttachmentUploadQueue {
        id: t("up-1"),
        note_id: t(NOTE),
        disk_path: t(&vault.join("attachments").join("a.png").to_string_lossy()),
        attempts: i(0),
        ..Default::default()
    }
    .seed(data);
    AttachmentDownloadFailures {
        id: t("fail-1"),
        owner_id: t(NOTE),
        attachment_id: t("att-2"),
        reason: t("missing"),
        attempts: i(1),
        ..Default::default()
    }
    .seed(data);
    DeletedAssetReleases {
        item_type: t("note"),
        item_id: t("Gone-note001"),
        attachment_ids: t(r#"["att-3"]"#),
        ..Default::default()
    }
    .seed(data);
    CrdtBodyDebts {
        note_id: t(NOTE),
        reason: t("withheld"),
        lowest_cursor: i(1),
        generation: i(1),
        failures: i(0),
        needs_walk: i(0),
        ..Default::default()
    }
    .seed(data);
    CrdtBodyWithheld {
        note_id: t(NOTE),
        ..Default::default()
    }
    .seed(data);
    CrdtOwedFileBodies {
        note_id: t(NOTE),
        ..Default::default()
    }
    .seed(data);
    NoteBodySync {
        note_id: t(NOTE),
        pushed_state_vector: t("AAE="),
        ..Default::default()
    }
    .seed(data);
    NoteSnapshots {
        id: t("snap-1"),
        note_id: t(NOTE),
        content: t(NOTE_FILE),
        title: t("Full note"),
        word_count: i(3),
        content_hash: t("h"),
        reason: t("manual"),
        ..Default::default()
    }
    .seed(index);
    for (table, values) in [
        ("note_tags", vec![("note_id", NOTE), ("tag", "full")]),
        (
            "note_names",
            vec![
                ("note_id", NOTE),
                ("key", "full note"),
                ("display", "Full note"),
                ("kind", "title"),
            ],
        ),
        (
            "note_links",
            vec![("source_id", NOTE), ("target_title", "Other")],
        ),
        (
            "note_properties",
            vec![("note_id", NOTE), ("name", "status"), ("value", "draft")],
        ),
        (
            "block_link_refs",
            vec![("source_note_id", NOTE), ("target_key", "other")],
        ),
        (
            "portal_refs",
            vec![("host_note_id", NOTE), ("source_note_id", NOTE)],
        ),
        (
            "property_refs",
            vec![("source_note_id", NOTE), ("property_name", "status")],
        ),
        (
            "property_definitions",
            vec![("name", "status"), ("type", "select")],
        ),
        (
            "note_fold_chunks",
            vec![("chunk_hash", "c1"), ("language", "en"), ("model_id", "m")],
        ),
        (
            "graph_layouts",
            vec![
                ("view_key", "global"),
                (
                    "positions",
                    r#"{"Full-note001":{"x":1,"y":2,"pinned":true}}"#,
                ),
            ],
        ),
        ("fts_notes", vec![("id", NOTE), ("title", "Full note")]),
    ] {
        let values: Vec<(&str, Value)> = values
            .into_iter()
            .map(|(c, v)| (c, Value::Text(v.to_owned())))
            .collect();
        electron_db::seed(index, table, &values);
    }
}

fn seed_tasks(data: &Connection) {
    Projects {
        id: t("proj-1"),
        name: t("Launch"),
        color: t("red"),
        position: i(0),
        is_inbox: i(0),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    Statuses {
        id: t("status-1"),
        project_id: t("proj-1"),
        name: t("Todo"),
        color: t("gray"),
        position: i(0),
        is_default: i(1),
        is_done: i(0),
        ..Default::default()
    }
    .seed(data);
    ProjectLinks {
        id: t("plink-1"),
        project_id: t("proj-1"),
        item_type: t("note"),
        item_id: t(NOTE),
        position: i(0),
        ..Default::default()
    }
    .seed(data);
    Tasks {
        id: t("task-1"),
        project_id: t("proj-1"),
        status_id: t("status-1"),
        title: t("Ship it"),
        priority: i(1),
        position: i(0),
        due_date: t("2026-02-01"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    TaskNotes {
        task_id: t("task-1"),
        note_id: t(NOTE),
        ..Default::default()
    }
    .seed(data);
    TaskCanvases {
        task_id: t("task-1"),
        canvas_id: t("canvas-1"),
        ..Default::default()
    }
    .seed(data);
    TaskTags {
        task_id: t("task-1"),
        tag: t("full"),
    }
    .seed(data);
    TaskActivity {
        id: t("act-1"),
        task_id: t("task-1"),
        action: t("updated"),
        field: t("title"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    FtsTasks {
        id: t("task-1"),
        title: t("Ship it"),
        ..Default::default()
    }
    .seed(data);
}

fn seed_inbox(data: &Connection) {
    for id in ["inbox-clean", "inbox-dirty"] {
        InboxItems {
            id: t(id),
            r#type: t("note"),
            title: t(id),
            content: t("Captured"),
            clock: t(CLOCK),
            local_only: i(0),
            ..Default::default()
        }
        .seed(data);
    }
    InboxItemTags {
        id: t("itag-1"),
        item_id: t("inbox-clean"),
        tag: t("full"),
        ..Default::default()
    }
    .seed(data);
    InboxJobs {
        id: t("job-1"),
        item_id: t("inbox-clean"),
        r#type: t("transcription"),
        status: t("complete"),
        attempts: i(0),
        max_attempts: i(3),
        ..Default::default()
    }
    .seed(data);
    InboxAttachmentUploads {
        item_id: t("inbox-clean"),
        ..Default::default()
    }
    .seed(data);
    InboxStats {
        id: t("stats-1"),
        date: t("2026-01-05"),
        ..Default::default()
    }
    .seed(data);
    FilingHistory {
        id: t("filed-1"),
        item_type: t("note"),
        item_content: t("x"),
        filed_to: t(NOTE),
        filed_action: t("folder"),
        ..Default::default()
    }
    .seed(data);
    SuggestionFeedback {
        id: t("sugg-1"),
        item_id: t("inbox-clean"),
        item_type: t("note"),
        suggested_to: t("Projects"),
        accepted: i(1),
        ..Default::default()
    }
    .seed(data);
    FtsInbox {
        id: t("inbox-clean"),
        title: t("Captured"),
        ..Default::default()
    }
    .seed(data);
}

fn seed_calendar(data: &Connection) {
    for (id, provider) in [("source-google", "google"), ("source-ics", "ics")] {
        CalendarSources {
            id: t(id),
            provider: t(provider),
            kind: t("calendar"),
            account_id: t("acct-1"),
            remote_id: t(id),
            title: t(provider),
            is_primary: i(0),
            is_selected: i(1),
            is_memry_managed: i(0),
            clock: t(CLOCK),
            ..Default::default()
        }
        .seed(data);
        CalendarExternalEvents {
            id: t(&format!("ext-{provider}")),
            source_id: t(id),
            remote_event_id: t(&format!("remote-{provider}")),
            title: t(provider),
            is_all_day: i(0),
            status: t("confirmed"),
            clock: t(CLOCK),
            ..Default::default()
        }
        .seed(data);
    }
    CalendarEvents {
        id: t("event-1"),
        title: t("Standup"),
        timezone: t("UTC"),
        is_all_day: i(0),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    CalendarBindings {
        id: t("binding-1"),
        source_type: t("event"),
        source_id: t("event-1"),
        provider: t("google"),
        remote_calendar_id: t("source-google"),
        remote_event_id: t("remote-1"),
        ownership_mode: t("memry_managed"),
        writeback_mode: t("broad"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    Bookmarks {
        id: t("bookmark-1"),
        item_type: t("note"),
        item_id: t(NOTE),
        position: i(0),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    Reminders {
        id: t("reminder-1"),
        target_type: t("note"),
        target_id: t(NOTE),
        status: t("triggered"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
}

/// The at-rest key the agent envelopes are sealed under; the import never opens them.
const AGENT_KEY: [u8; 32] = [7; 32];

fn sealed(purpose: Purpose, plain: &str) -> Option<String> {
    Some(seal(purpose, plain, &AGENT_KEY).unwrap())
}

fn seed_records(data: &Connection) {
    AgentConversations {
        id: t("conv-1"),
        vault_id: t(VAULT_ID),
        title_ciphertext: sealed(Purpose::ConversationTitle, "Plan"),
        backend: t("claude_cli"),
        trust_list: t(r#"["search"]"#),
        pinned: i(0),
        vector_clock: t(r#"{"dev":3}"#),
        field_clocks: t(r#"{"title":{"dev":2},"pinned":{"dev":3}}"#),
        ..Default::default()
    }
    .seed(data);
    AgentMessages {
        id: t("msg-1"),
        conversation_id: t("conv-1"),
        role: t("assistant"),
        content_ciphertext: sealed(
            Purpose::MessageContent,
            r#"{"role":"assistant","text":"Hi"}"#,
        ),
        attachments_ciphertext: sealed(Purpose::Attachments, "[]"),
        status: t("completed"),
        vector_clock: t(r#"{"dev":1}"#),
        ..Default::default()
    }
    .seed(data);
    HomePages {
        id: t("home-1"),
        name: t("Home"),
        position: i(0),
        widgets: t(r#"[{"type":"tasks"}]"#),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    StickyDrafts {
        id: t("sticky-1"),
        content: t("Draft"),
        kind: t("task"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    SavedFilters {
        id: t("filter-1"),
        name: t("Due"),
        config: t("{}"),
        position: i(0),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    RecentlyOpened {
        id: t("recent-1"),
        item_id: t(NOTE),
        item_type: t("note"),
        ..Default::default()
    }
    .seed(data);
    SearchReasons {
        id: t("reason-1"),
        item_id: t(NOTE),
        item_type: t("note"),
        item_title: t("Full note"),
        search_query: t("full"),
        ..Default::default()
    }
    .seed(data);
    ReadwiseLinks {
        id: i(1),
        readwise_book_id: i(7),
        note_id: t(NOTE),
        state: t("linked"),
        ..Default::default()
    }
    .seed(data);
    ReadwiseHighlights {
        highlight_id: i(1),
        book_id: i(7),
        deleted: i(0),
        ..Default::default()
    }
    .seed(data);
    Settings {
        key: t("ai.enabled"),
        value: t("true"),
        ..Default::default()
    }
    .seed(data);
    SyncDevices {
        id: t("device-electron"),
        name: t("Mac"),
        platform: t("macos"),
        is_current_device: i(1),
        ..Default::default()
    }
    .seed(data);
}

fn seed_canvas(data: &Connection) {
    CanvasFolders {
        id: t("cfolder-1"),
        vault_id: t(VAULT_ID),
        path: t("Boards"),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    Canvases {
        id: t("canvas-1"),
        vault_id: t(VAULT_ID),
        title: t("Board"),
        vector_clock: t(CLOCK),
        clock: t(CLOCK),
        file_path: t("Board.excalidraw"),
        ..Default::default()
    }
    .seed(data);
    CanvasAssets {
        vault_id: t(VAULT_ID),
        canvas_id: t("canvas-1"),
        content_hash: t("h"),
        attachment_id: t("att-4"),
        file_id: t("file-1"),
        filename: t("a.png"),
        mime_type: t("image/png"),
        size_bytes: i(1),
        chunk_hashes: t("[]"),
        ..Default::default()
    }
    .seed(data);
    CanvasLibraryItems {
        id: t("lib-1"),
        vault_id: t(VAULT_ID),
        item_ciphertext: t("AQID"),
        vector_clock: t(CLOCK),
        clock: t(CLOCK),
        ..Default::default()
    }
    .seed(data);
    CanvasEntityRefs {
        canvas_id: t("canvas-1"),
        entity_type: t("note"),
        entity_id: t(NOTE),
    }
    .seed(data);
    CanvasEntityEdges {
        canvas_id: t("canvas-1"),
        arrow_id: t("arrow-1"),
        source_type: t("note"),
        source_id: t(NOTE),
        target_type: t("task"),
        target_id: t("task-1"),
    }
    .seed(data);
}

/// Every `sync_state` key Electron writes (`sync_state.rs` `SYNC_STATE_KEYS`), each with a
/// value Electron reads.
pub const SYNC_STATE: &[(&str, &str)] = &[
    ("lastCursor", "4200"),
    ("lastSyncAt", "1767225600000"),
    ("syncPaused", "false"),
    ("initialSeedDone", "true"),
    ("quarantinedItems", r#"{"v":2,"entries":[]}"#),
    ("schemaInvalidItems", "{}"),
    ("cursorSkipRepair", "done"),
    ("noteBodyFeedCursor", "17"),
    ("noteBodyLegacySweep", "done"),
    ("packsAppliedThroughCursor", "4100"),
    ("packSeedSettlePending", "false"),
    ("packSeeded:note", "true"),
    ("lastManifestCheckAt", "1767225600000"),
    ("crdtStoreEpoch", "1"),
    ("crdtBodyDebtMirrorAt", "1767225600000"),
    ("crdtUnmergedDebt", "1"),
    ("lastCrdtSweepAt", "1767225600000"),
    ("declinedSyncRefs", "[]"),
    (
        "journalDayMerge:2026-01-05",
        r#"{"foreignId":"journal-foreign","date":"2026-01-05"}"#,
    ),
    ("note-cover:Full-note001", "{}"),
    ("journalClockEra", "2026-01-01T00:00:00.000Z"),
    ("caseTwinHeldChanges", r#"["full.png"]"#),
    ("caseTwinLandedHashes", r#"{"full.png":"ab"}"#),
    (
        "caseTwinKeptCopies",
        r#"{"full.png":{"sha256":"ab","copy":"full 1.png"}}"#,
    ),
    ("caseTwinForeignBytes", r#"{"Full-note001":null}"#),
    ("caseTwinForeignBytes:Full-note001", r#"{"sha256":"ab"}"#),
    ("attachmentUploadRefusals", "{}"),
    ("binarySyncedHash:Full-note001", "ab"),
    ("sync.binaryNoteRecordHeal:Full-note001", "1"),
    ("sync.reviveHeal:Full-note001", "healthy"),
    ("sync.reviveHealTried:Full-note001", "1767225600000"),
    ("journal.fields:journal-1", r#"{"tags":[],"properties":{}}"#),
    ("journalReplayTick:journal-1", "ab"),
    ("binaryNoteTextBlobs", "[]"),
    ("bootstrapPending", "1"),
    ("recordPacksApplied", "{}"),
    ("recordPacksUnresolved", "[]"),
    ("bodyRepublishPending", "1"),
    ("attachmentRecheckPending", "1"),
];

fn seed_sync(data: &Connection) {
    for (key, value) in SYNC_STATE {
        SyncState {
            key: t(key),
            value: t(value),
            ..Default::default()
        }
        .seed(data);
    }
    SyncQueue {
        id: t("queue-1"),
        r#type: t("task"),
        item_id: t("task-1"),
        operation: t("update"),
        payload: t("{}"),
        priority: i(0),
        attempts: i(0),
        ..Default::default()
    }
    .seed(data);
    SyncQueue {
        id: t("queue-2"),
        r#type: t("note_body"),
        item_id: t(NOTE),
        operation: t("update"),
        payload: t(""),
        priority: i(0),
        attempts: i(0),
        ..Default::default()
    }
    .seed(data);
    SyncPendingDeletes {
        r#type: t("task"),
        item_id: t("task-gone"),
        payload: t(r#"{"clock":{"dev-A":4}}"#),
        ..Default::default()
    }
    .seed(data);
    SyncTombstoneClocks {
        r#type: t("task"),
        item_id: t("task-gone"),
        clock: t(r#"{"dev-A":4}"#),
        ..Default::default()
    }
    .seed(data);
    SyncUnknownFields {
        r#type: t("task"),
        item_id: t("task-1"),
        fields: t(r#"{"future":1}"#),
        ..Default::default()
    }
    .seed(data);
    SyncHistory {
        id: t("hist-1"),
        r#type: t("push"),
        item_count: i(1),
        direction: t("push"),
        ..Default::default()
    }
    .seed(data);
    SyncIntents {
        seq: i(1),
        r#type: t("task"),
        item_id: t("task-gone"),
        op: t("delete"),
        args: t(r#"["{\"clock\":{\"dev-A\":4}}"]"#),
        attempts: i(0),
        ..Default::default()
    }
    .seed(data);
}

fn seed_derived(index: &Connection) {
    let vector: Vec<u8> = (0..electron_db::VECTOR_WIDTH)
        .flat_map(|n| (n as f32 / 1000.0).to_le_bytes())
        .collect();
    NoteEmbeddingState {
        note_id: t(NOTE),
        input_version: i(6),
        chunk_count: i(1),
        ..Default::default()
    }
    .seed(index);
    VecNotes {
        note_id: t(NOTE),
        embedding: Some(vector.clone()),
    }
    .seed(index);
    VecNoteChunks {
        chunk_id: t(&format!("{NOTE}#1")),
        embedding: Some(vector.clone()),
    }
    .seed(index);
    VecNoteSimilar {
        note_id: t(NOTE),
        embedding: Some(vector.clone()),
    }
    .seed(index);
    ImageEmbeddingState {
        note_id: t(NOTE),
        source: t("a.png"),
        signature: t("9:8"),
        input_version: i(2),
    }
    .seed(index);
    VecImages {
        image_key: t(&format!("{NOTE}/a.png")),
        embedding: Some(vector.clone()),
    }
    .seed(index);
    VoiceEmbeddingState {
        item_id: t("inbox-clean"),
        source: t("transcript"),
        input_version: i(6),
        chunks: i(1),
    }
    .seed(index);
    VecVoice {
        chunk_id: t("inbox-clean#0"),
        embedding: Some(vector),
    }
    .seed(index);
    ExtractedText {
        note_id: t(NOTE),
        source: t("a.pdf"),
        part: i(1),
        method: t("pdf-text"),
        text: t("Attached words"),
    }
    .seed(index);
    FileTextJobs {
        note_id: t(NOTE),
        source: t("a.pdf"),
        signature: t("12:34"),
        status: t("done"),
        page_count: i(1),
        app_version: t("1.9.0"),
        ocr_languages: t("eng"),
        ..Default::default()
    }
    .seed(index);
}
