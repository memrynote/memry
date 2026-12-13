//! What the app shows while it idles. `home` is what a fresh profile opens on. `note` restores one
//! note of the vault in the active tab, the way a launch after a session with that note open does:
//! the tab state lives in the web view's localStorage under `memry_tab_state:<vault>`
//! (`apps/desktop-tauri/src/renderer/src/contexts/tabs/persistence/types.ts`), which no file of a
//! fresh profile holds. The Tauri app gets it through the Step 37 import file
//! `electron-localstorage.json`, which its main window applies before the page runs
//! (`src-tauri/src/migration/local_storage.rs`); Electron gets it over CDP ([`super::electron`]).

use std::fs;
use std::path::{Path, PathBuf};

use memry_desktop::electron_import::app_state::LOCAL_STORAGE_FILE;
use memry_desktop::electron_import::local_storage::PACKAGED_ORIGIN;
use memry_desktop::electron_import::vault_db::CORE_DIR;
use serde_json::{Map, Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scenario {
    Home,
    Note,
}

impl Scenario {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "home" => Ok(Self::Home),
            "note" => Ok(Self::Note),
            other => Err(format!("--scenario must be home or note, not {other:?}")),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Home => "home",
            Self::Note => "note",
        }
    }
}

/// The note the `note` scenario opens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteTab {
    pub id: String,
    pub title: String,
}

/// The title of the first markdown note of `vault` by path, outside the journal and the dot
/// folders: its file name, as the bench notes carry no frontmatter title.
pub fn first_note_title(vault: &Path) -> Result<String, String> {
    fn walk(dir: &Path, top: bool) -> Option<String> {
        let mut entries: Vec<PathBuf> = fs::read_dir(dir)
            .ok()?
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .filter(|path| {
                let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
                !name.is_some_and(|n| n.starts_with('.') || (top && n == "journal"))
            })
            .collect();
        entries.sort();
        entries.into_iter().find_map(|path| {
            if path.is_dir() {
                return walk(&path, false);
            }
            (path.extension()? == "md")
                .then(|| path.file_stem().map(|s| s.to_string_lossy().into_owned()))?
        })
    }
    walk(vault, true).ok_or(format!("no markdown note in {}", vault.display()))
}

/// The id the app gave the note titled `title`, from its `data.db`: the Tauri app's `notes` in
/// `.memry/core` (`memry_desktop::session::open::core_dir`), Electron's `note_metadata` in
/// `.memry`. None until the app has indexed the note: a bench note has no id in its frontmatter.
pub fn note_id(vault: &Path, title: &str, electron: bool) -> Option<String> {
    let (db, sql) = if electron {
        (
            vault.join(".memry/data.db"),
            "SELECT id FROM note_metadata WHERE title = ?1 ORDER BY id LIMIT 1",
        )
    } else {
        (
            vault.join(".memry").join(CORE_DIR).join("data.db"),
            "SELECT id FROM notes WHERE title = ?1 AND deleted_at IS NULL ORDER BY id LIMIT 1",
        )
    };
    rusqlite::Connection::open_with_flags(db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .ok()?
        .query_row(sql, [title], |row| row.get(0))
        .ok()
}

/// A `PersistedTabState` (version 2) with `note` the only, active tab.
pub fn tab_state(note: &NoteTab, saved_at_ms: i64) -> Value {
    json!({
        "version": 2,
        "tabGroups": {
            "group-1": {
                "id": "group-1",
                "tabs": [{
                    "id": format!("tab-{}", note.id),
                    "type": "note",
                    "title": note.title,
                    "icon": "file-text",
                    "path": format!("/note/{}", note.id),
                    "entityId": note.id,
                    "isPinned": false,
                }],
                "activeTabId": format!("tab-{}", note.id),
            }
        },
        "layout": { "type": "leaf", "tabGroupId": "group-1" },
        "activeGroupId": "group-1",
        "settings": { "restoreSessionOnStart": true, "tabCloseButton": "hover" },
        "savedAt": saved_at_ms,
    })
}

/// The localStorage entries that restore `note` in `vault`: one per spelling of the vault path,
/// the configured one and the canonical one, since the key holds the path the app opened.
pub fn entries(vault: &Path, note: &NoteTab, saved_at_ms: i64) -> Map<String, Value> {
    let state = Value::String(tab_state(note, saved_at_ms).to_string());
    let mut paths = vec![vault.to_path_buf()];
    paths.extend(fs::canonicalize(vault).ok().filter(|real| real != vault));
    paths
        .into_iter()
        .map(|path| {
            (
                format!("memry_tab_state:{}", path.to_string_lossy()),
                state.clone(),
            )
        })
        .collect()
}

/// Writes the pending import file into the Tauri data dir.
pub fn write_pending(data_dir: &Path, entries: &Map<String, Value>) -> std::io::Result<()> {
    let body = json!({
        "version": 1,
        "origin": PACKAGED_ORIGIN,
        "pending": true,
        "entries": entries,
    });
    fs::write(data_dir.join(LOCAL_STORAGE_FILE), body.to_string())
}

/// The line the Tauri renderer logs once per launch (`launch-marks.ts` `reportLaunchMarks`):
/// when the restored note turned readable, or 8 s after `load` with `noteReadableMs: null`.
pub const MARKS_LINE: &str = "renderer launch marks ";

/// The verdict of a Tauri `main.log` on the `note` scenario: none before the marks line; an
/// error when the launch restored no readable note, so the run is never labelled `note`.
pub fn note_readable(log: &str) -> Option<Result<(), String>> {
    let marks = log.lines().find_map(|line| line.split_once(MARKS_LINE))?.1;
    let marks: Value = serde_json::from_str(marks.trim()).unwrap_or(Value::Null);
    Some(if marks["noteReadableMs"].is_number() {
        Ok(())
    } else {
        Err(format!(
            "the note tab was not restored: renderer launch marks {marks} has no noteReadableMs"
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_scenario_flag_takes_home_or_note() {
        assert_eq!(Scenario::parse("home"), Ok(Scenario::Home));
        assert_eq!(Scenario::parse("note"), Ok(Scenario::Note));
        assert!(Scenario::parse("Note").is_err());
    }

    #[test]
    fn the_first_note_by_path_outside_the_journal_is_opened() {
        let vault = tempfile::tempdir().expect("vault");
        let write = |rel: &str| {
            let path = vault.path().join(rel);
            fs::create_dir_all(path.parent().expect("parent")).expect("folder");
            fs::write(path, "---\ntags: [x]\n---\nbody\n").expect("note");
        };
        write(".memry/a.md");
        write("journal/2026-01-01.md");
        write("k/notes.txt");
        write("m/Second.md");
        write("k/First note.md");
        assert_eq!(first_note_title(vault.path()).as_deref(), Ok("First note"));
        fs::remove_file(vault.path().join("k/First note.md")).expect("removed");
        fs::remove_file(vault.path().join("m/Second.md")).expect("removed");
        assert!(first_note_title(vault.path()).is_err_and(|e| e.contains("no markdown note")));
    }

    #[test]
    fn the_id_comes_from_each_app_s_own_database() {
        let vault = tempfile::tempdir().expect("vault");
        fs::create_dir_all(vault.path().join(".memry/core")).expect(".memry/core");
        assert_eq!(note_id(vault.path(), "One", false), None, "no database yet");
        let electron = rusqlite::Connection::open(vault.path().join(".memry/data.db")).expect("db");
        electron
            .execute_batch(
                "CREATE TABLE note_metadata (id TEXT PRIMARY KEY, path TEXT, title TEXT);
                 INSERT INTO note_metadata VALUES ('e1', 'a/One.md', 'One');",
            )
            .expect("electron table");
        let tauri =
            rusqlite::Connection::open(vault.path().join(".memry/core/data.db")).expect("db");
        tauri
            .execute_batch(
                "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT, deleted_at INTEGER);
                 INSERT INTO notes VALUES ('t0', 'One', 5), ('t1', 'One', NULL);",
            )
            .expect("tauri table");
        assert_eq!(note_id(vault.path(), "One", true).as_deref(), Some("e1"));
        assert_eq!(note_id(vault.path(), "One", false).as_deref(), Some("t1"));
        assert_eq!(note_id(vault.path(), "Two", false), None);
    }

    #[test]
    fn the_pending_file_restores_the_note_under_the_vault_key() {
        let data = tempfile::tempdir().expect("data");
        let vault = data.path().join("vault");
        fs::create_dir_all(&vault).expect("vault");
        let note = NoteTab {
            id: "n1".into(),
            title: "One".into(),
        };
        let entries = entries(&vault, &note, 7);
        write_pending(data.path(), &entries).expect("written");

        let file: Value =
            serde_json::from_slice(&fs::read(data.path().join(LOCAL_STORAGE_FILE)).expect("file"))
                .expect("json");
        assert_eq!(
            (&file["version"], &file["origin"], &file["pending"]),
            (&json!(1), &json!("file://"), &json!(true))
        );
        let key = format!("memry_tab_state:{}", vault.to_string_lossy());
        let state: Value =
            serde_json::from_str(file["entries"][&key].as_str().expect("a string value"))
                .expect("tab json");
        let group = &state["tabGroups"][state["activeGroupId"].as_str().expect("group")];
        let active = &group["tabs"][0];
        assert_eq!(active["id"], group["activeTabId"]);
        assert_eq!(
            (&active["type"], &active["entityId"], &active["path"]),
            (&json!("note"), &json!("n1"), &json!("/note/n1"))
        );
    }

    #[test]
    fn only_a_launch_whose_restored_note_turned_readable_passes() {
        let line = |marks: &str| {
            format!("2026-12-13 13:18:02.599 [info] [Startup] renderer launch marks {marks}\n")
        };
        assert_eq!(note_readable("launch mark vault_open_ready at 1\n"), None);
        assert_eq!(
            note_readable(&line(r#"{"fcpMs":439.0,"noteReadableMs":715.0}"#)),
            Some(Ok(()))
        );
        for failed in [
            r#"{"fcpMs":439.0,"noteReadableMs":null}"#,
            r#"{"fcpMs":439.0}"#,
            "{",
        ] {
            assert!(
                note_readable(&line(failed)).is_some_and(|verdict| verdict.is_err()),
                "{failed}"
            );
        }
    }
}
