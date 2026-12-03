//! Flat local keys stored as bare text, the way Electron's `setSetting` writes them.

use serde_json::json;

use super::failed;
use super::tests::open;

/// Electron's bare `ai.summarizeAgent` text is not JSON: the text accessors read and write it as
/// stored, where the JSON read sees nothing and leaves the row alone.
#[test]
fn local_text_reads_and_writes_electrons_bare_rows() {
    let (app, _dir) = open("ai-agent-text");
    assert_eq!(app.get_local_text("ai.summarizeAgent").expect("read"), None);
    app.db
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO local_settings (key, value, updated_at) VALUES ('ai.summarizeAgent', 'codex_cli', 0)",
                [],
            )
            .map_err(failed)
        })
        .expect("seed");
    assert_eq!(
        app.get_local_text("ai.summarizeAgent")
            .expect("read")
            .as_deref(),
        Some("codex_cli")
    );
    assert_eq!(
        app.get_local("ai.summarizeAgent").expect("read").value,
        None
    );
    assert_eq!(
        app.get_local_text("ai.summarizeAgent")
            .expect("read")
            .as_deref(),
        Some("codex_cli"),
        "the JSON read keeps the bare row"
    );

    app.set_local_text("ai.summarizeAgent", "local_openai_compatible")
        .expect("write");
    let stored: String = app
        .db
        .read_blocking(|conn| {
            conn.query_row(
                "SELECT value FROM local_settings WHERE key = 'ai.summarizeAgent'",
                [],
                |row| row.get(0),
            )
            .map_err(failed)
        })
        .expect("row");
    assert_eq!(stored, "local_openai_compatible");
    assert!(app.set_local_text("bad key", "x").is_err());
}

/// A flat JSON key that will not parse reads as absent and says so on every read. The row stays:
/// an imported row the reader does not know must never be lost, and the next write replaces it.
#[test]
fn an_unparseable_flat_key_reads_as_absent_and_stays_until_written() {
    let (app, _dir) = open("local-corrupt");
    app.set_local_text("tagSearches", "[{\"id\"").expect("seed");
    for _ in 0..2 {
        let read = app.get_local("tagSearches").expect("read");
        assert_eq!((read.value, read.unreadable), (None, true));
        assert_eq!(
            app.get_local_text("tagSearches").expect("text").as_deref(),
            Some("[{\"id\""),
            "the row stays"
        );
    }
    app.set_local("tagSearches", &json!([{"id": "a"}]))
        .expect("write");
    let read = app.get_local("tagSearches").expect("read");
    assert_eq!(
        (read.value, read.unreadable),
        (Some(json!([{"id": "a"}])), false)
    );
}
