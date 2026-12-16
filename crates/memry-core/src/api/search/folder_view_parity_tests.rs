//! `folder_view_parity`: a folder's and a tag's rows equal what Electron's
//! `folder-view:list-with-properties` (`apps/desktop/src/main/ipc/folder-view-handlers.ts:317`)
//! returns for the same vault. `scripts/dump-folder-view-fixture.ts` writes
//! `folder_view_parity.json`; [`NOTES`] and that script's `NOTES` describe one vault, so change
//! both together. Sort, grouping and filters run in the renderer and are not compared.
//!
//! Electron's folder `total` counts the page, the offset and one more while `hasMore`
//! (`folder-view-handlers.ts:434-435`); [`Search::folder_rows`] counts every row. A page with more
//! after it compares everything but `total`.

use std::path::PathBuf;

use serde_json::{Value, json};

use crate::api::search::Search;
use crate::domain::folder_view::{ItemKind, Row};
use crate::domain::note_files::{self, NoteFileStat};
use crate::domain::notes::failed;
use crate::storage::Db;
use crate::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
use crate::storage::repositories::instants::to_iso8601;
use crate::storage::repositories::sync_items::{self, InboundRecord};

struct Note {
    id: &'static str,
    path: &'static str,
    title: &'static str,
    created: &'static str,
    modified: &'static str,
    emoji: Option<&'static str>,
    cover: Option<&'static str>,
    words: i64,
    /// A journal day's date.
    date: Option<&'static str>,
    file_type: &'static str,
    tags: &'static [&'static str],
    /// name, type, `note_properties.value` text (`None`: no value)
    properties: &'static [(&'static str, &'static str, Option<&'static str>)],
}

const NOTE: Note = Note {
    id: "",
    path: "",
    title: "",
    created: "",
    modified: "",
    emoji: None,
    cover: None,
    words: 0,
    date: None,
    file_type: "markdown",
    tags: &[],
    properties: &[],
};

/// Modified instants are distinct: Electron's folder query orders by `modified_at` alone.
const NOTES: &[Note] = &[
    Note {
        id: "p-alpha",
        path: "Projects/Alpha.md",
        title: "Alpha",
        created: "2026-01-01T09:00:00.000Z",
        modified: "2026-02-01T10:00:00.000Z",
        emoji: Some("🚀"),
        cover: Some("attachments/alpha-cover.png"),
        words: 120,
        tags: &["work", "focus"],
        properties: &[
            ("status", "status", Some("In Progress")),
            ("priority", "number", Some("3")),
            ("done", "checkbox", Some("false")),
            ("due", "date", Some("2026-03-01")),
            ("labels", "multiselect", Some(r#"["red","blue"]"#)),
            ("site", "url", Some("https://memrynote.com/docs")),
            ("stage", "select", Some("build")),
            ("summary", "text", Some("First of the folder")),
        ],
        ..NOTE
    },
    Note {
        id: "p-beta",
        path: "Projects/Beta.md",
        title: "Beta",
        created: "2025-12-01T08:00:00.000Z",
        modified: "2026-01-15T12:30:00.000Z",
        words: 7,
        tags: &["work"],
        properties: &[
            ("priority", "number", Some("1.5")),
            ("done", "checkbox", Some("true")),
            // Text that is no JSON list reads as a one-item list.
            ("labels", "multiselect", Some("solo")),
            // Values that do not fit their vault-wide type stay the text they are.
            ("rating", "number", Some("good")),
            ("due", "date", Some("2026-13-40")),
            ("site", "url", Some("not a url")),
            ("related", "relation", Some(r#"["memry://note/p-deep"]"#)),
            ("notes", "text", None),
        ],
        ..NOTE
    },
    Note {
        id: "p-deep",
        path: "Projects/2024/Deep.md",
        title: "Deep",
        created: "2024-06-01T00:00:00.000Z",
        modified: "2025-01-01T00:00:00.000Z",
        tags: &["archive/2024"],
        properties: &[
            ("due", "date", Some("2024-12-31T09:30:00.000Z")),
            ("priority", "number", Some("-2")),
            ("labels", "multiselect", Some("[]")),
            ("project", "project", Some(r#"["memry://project/p1"]"#)),
        ],
        ..NOTE
    },
    Note {
        id: "p-spec",
        path: "Projects/Spec.pdf",
        title: "Spec",
        created: "2026-01-20T00:00:00.000Z",
        modified: "2026-03-01T00:00:00.000Z",
        file_type: "pdf",
        ..NOTE
    },
    // The folder's own note: beside the folder, listed after its last row.
    Note {
        id: "p-own",
        path: "Projects.md",
        title: "Projects",
        created: "2025-11-01T00:00:00.000Z",
        modified: "2025-11-02T00:00:00.000Z",
        words: 3,
        tags: &["work"],
        properties: &[
            ("status", "status", Some("Not started")),
            ("summary", "text", Some("The hub")),
        ],
        ..NOTE
    },
    // Only shares the folder's prefix: no row of it.
    Note {
        id: "p-old",
        path: "Projects-old/Out.md",
        title: "Out",
        created: "2025-10-01T00:00:00.000Z",
        modified: "2025-10-02T00:00:00.000Z",
        words: 1,
        tags: &["work"],
        ..NOTE
    },
    Note {
        id: "p-loose",
        path: "Inbox/Loose.md",
        title: "Loose",
        created: "2025-09-01T00:00:00.000Z",
        modified: "2025-09-02T00:00:00.000Z",
        words: 2,
        tags: &["focus"],
        ..NOTE
    },
    // A journal day under the folder is no row of it.
    Note {
        id: "j2026-01-05",
        path: "Projects/2026-01-05.md",
        title: "2026-01-05",
        created: "2026-01-05T00:00:00.000Z",
        modified: "2026-01-05T08:00:00.000Z",
        date: Some("2026-01-05"),
        words: 4,
        ..NOTE
    },
];

/// Each note as a pull applies its record, its file row as the vault tier writes it, and its
/// stats and properties as the note index measured its file.
fn seeded() -> Search {
    let data = Db::open_in_memory().expect("data.db");
    let index = Db::open_in_memory().expect("index.db");
    data.call_blocking(|conn| {
        migrations::run(conn, DATA_MIGRATIONS)?;
        for note in NOTES {
            let (item_type, payload) = match note.date {
                Some(date) => (
                    "journal",
                    json!({"date": date, "createdAt": note.created, "modifiedAt": note.modified,
                        "clock": {"peer": 1}}),
                ),
                None => (
                    "note",
                    json!({"title": note.title, "emoji": note.emoji, "tags": note.tags,
                        "createdAt": note.created, "modifiedAt": note.modified,
                        "clock": {"peer": 1}}),
                ),
            };
            let record = InboundRecord {
                item_type: item_type.to_owned(),
                item_id: note.id.to_owned(),
                payload_json: payload.to_string(),
                server_cursor: Some(1),
                signer_device_id: Some("device-a".to_owned()),
                updated_at: 1,
                deleted_at: None,
            };
            sync_items::apply_remote(conn, &record, 1)?;
        }
        let files: Vec<NoteFileStat> = NOTES
            .iter()
            .map(|note| NoteFileStat {
                note_id: note.id.to_owned(),
                path: note.path.to_owned(),
                file_type: note.file_type.to_owned(),
                mime_type: (note.file_type == "pdf").then(|| "application/pdf".to_owned()),
                file_size: Some(1),
                content_hash: None,
                file_hash: None,
                indexed_at: 1,
            })
            .collect();
        note_files::upsert_stats(conn, &files)
    })
    .expect("seed data.db");
    index
        .call_blocking(|conn| {
            migrations::run(conn, INDEX_MIGRATIONS)?;
            for note in NOTES.iter().filter(|note| note.file_type == "markdown") {
                conn.execute(
                    "INSERT INTO note_stats (note_id, word_count, character_count, snippet, \
                     cover, task_ids, header_tags, indexed_at) \
                     VALUES (?1, ?2, 100, '', ?3, '[]', ?4, 0)",
                    rusqlite::params![
                        note.id,
                        note.words,
                        note.cover,
                        json!(note.tags).to_string()
                    ],
                )
                .map_err(failed)?;
                for (name, type_name, value) in note.properties {
                    conn.execute(
                        "INSERT INTO note_properties (note_id, name, value, type) \
                         VALUES (?1, ?2, ?3, ?4)",
                        rusqlite::params![note.id, name, value, type_name],
                    )
                    .map_err(failed)?;
                }
            }
            Ok(())
        })
        .expect("seed index.db");
    Search {
        data,
        index,
        pass: Default::default(),
        directory: PathBuf::new(),
        semantic: None,
        files: None,
    }
}

/// A row as `NoteWithProperties`, its tags sorted: the tag reads have no ORDER BY.
fn row_json(row: &Row) -> Value {
    let iso = |ms: Option<i64>| ms.and_then(to_iso8601);
    let mut tags = row.tags.clone();
    tags.sort();
    let mut out = json!({
        "id": row.id, "path": row.path, "title": row.title, "emoji": row.emoji,
        "folder": row.folder, "tags": tags, "created": iso(row.created_at),
        "modified": iso(row.modified_at), "wordCount": row.word_count,
        "properties": row.properties, "fileType": row.file_type,
    });
    match row.kind {
        None => out["cover"] = json!(row.cover),
        Some(kind) => {
            out["kind"] = json!(match kind {
                ItemKind::Note => "note",
                ItemKind::Task => "task",
                ItemKind::Inbox => "inbox",
            })
        }
    }
    out
}

/// One page of `scope`, as `folder-view:list-with-properties` builds it from the reads.
fn page(search: &Search, scope: &Value, limit: u32, offset: u32) -> Value {
    let (rows, total, has_more) = match scope["kind"].as_str() {
        Some("folder") => {
            let path = scope["path"].as_str().expect("path");
            let page = search
                .folder_rows(path, limit, offset)
                .expect("folder rows");
            (page.rows, page.total, page.has_more)
        }
        Some("tag") => {
            let tag = scope["tag"].as_str().expect("tag");
            let and_tags: Vec<String> = scope["andTags"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|tag| tag.as_str().expect("and tag").to_owned())
                .collect();
            let mut rows = search.tag_rows(tag, &and_tags).expect("tag rows");
            // A tag's rows carry no order: its query has none and the renderer sorts them.
            rows.sort_by(|a, b| a.id.cmp(&b.id));
            let total = rows.len();
            let rows: Vec<Row> = rows
                .into_iter()
                .skip(offset as usize)
                .take(limit as usize)
                .collect();
            let has_more = offset as usize + rows.len() < total;
            (rows, u32::try_from(total).expect("total"), has_more)
        }
        other => panic!("scope kind {other:?}"),
    };
    json!({
        "notes": rows.iter().map(row_json).collect::<Vec<_>>(),
        "total": total,
        "hasMore": has_more,
    })
}

#[test]
fn folder_view_parity_with_electron_for_folders_and_tags() {
    let fixture: Value =
        serde_json::from_str(include_str!("folder_view_parity.json")).expect("fixture json");
    let search = seeded();
    let listings = fixture["listings"].as_array().expect("listings");
    assert_eq!(listings.len(), 8);
    for listing in listings {
        let scope = &listing["scope"];
        let limit = u32::try_from(listing["limit"].as_u64().expect("limit")).expect("limit");
        let expected = listing["pages"].as_array().expect("pages");
        // Paged as the renderer pages: the next offset is the rows received so far.
        let mut offset = 0;
        let mut pages = Vec::new();
        loop {
            let got = page(&search, scope, limit, offset);
            let has_more = got["hasMore"] == json!(true);
            offset += u32::try_from(got["notes"].as_array().expect("notes").len()).expect("rows");
            pages.push(got);
            if !has_more || pages.len() > expected.len() {
                break;
            }
        }
        assert_eq!(pages.len(), expected.len(), "pages of {scope} by {limit}");
        for (at, (mut got, want)) in pages.into_iter().zip(expected).enumerate() {
            let want = &want["response"];
            if want["hasMore"] == json!(true) && scope["kind"] == "folder" {
                got["total"] = want["total"].clone();
            }
            assert_eq!(&got, want, "page {at} of {scope} by {limit}");
        }
    }
}
