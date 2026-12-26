//! `vault_update_journal_entry` through the MCP registry, the write gate and `DesktopToolHost`
//! over a real opened vault (Step 28, #3545): the approved card saves the day through the journal
//! owner as Electron's `journal.update` does (`tools/journal-handles.ts:61`): the body the card
//! previewed replaces the day's, a day with no file is made, the frontmatter keeps its keys, and
//! the reply is the stored day under its `j<date>` id. A call without the turn's grant, or with
//! a `mode` the tool does not take, writes nothing.

use memry_desktop::agent::runtime::PreviewKind;
use memry_desktop::agent::tools::preview::preview_diff;
use memry_desktop::journal::write::NewDay;
use serde_json::{Map, Value, json};

use crate::agent_write_notes::{App, CONVERSATION, app, keys, outcome};

const TOOL: &str = "vault_update_journal_entry";

/// The body the card previews for `args`.
fn previewed(app: &App, args: &Value) -> String {
    let open = app.e.session.current().unwrap();
    let preview = preview_diff(&open, &app.notes, TOOL, args).unwrap();
    preview.candidate
}

/// The day's file as it is on disk: its frontmatter block and its body.
fn day_file(app: &App, date: &str) -> (String, String) {
    let raw = std::fs::read_to_string(app.e.vault.join(format!("journal/{date}.md"))).unwrap();
    let body_start = match raw.starts_with("---\n") {
        true => raw[3..]
            .find("\n---\n")
            .map_or(0, |end| end + 3 + "\n---\n".len()),
        false => 0,
    };
    (raw[..body_start].to_owned(), raw[body_start..].to_owned())
}

fn seed_day(app: &App, date: &str, content: &str) {
    let open = app.e.session.current().unwrap();
    let properties = Map::from_iter([("mood".to_owned(), json!("calm"))]);
    let day = NewDay {
        date: date.into(),
        content: content.into(),
        tags: vec!["daily".into()],
        properties,
    };
    app.notes.create_day(&open, day).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn an_approved_update_saves_the_body_its_card_previewed() {
    let mut app = app();
    seed_day(&app, "2024-05-01", "Morning");
    seed_day(&app, "2024-05-02", "Noon");
    seed_day(&app, "2024-05-03", "Dusk");

    let cases = [
        json!({ "date": "2024-05-01", "content_markdown": "Evening 🌙" }),
        // Tags alone keep the day's body: the card previews it against itself.
        json!({ "date": "2024-05-02", "tags": ["daily", "work"] }),
        json!({
            "date": "2024-05-03",
            "content_markdown": "Night\n\n- one\n- two",
            "properties": { "mood": "calm", "energy": 3 },
        }),
    ];
    for args in cases {
        let date = args["date"].as_str().unwrap();
        let candidate = previewed(&app, &args);
        let (kind, reply) = app.approved(TOOL, args.clone()).await;
        assert_eq!(kind, PreviewKind::Body);
        let (frontmatter, body) = day_file(&app, date);
        assert_eq!(body.trim_end(), candidate, "{args}");
        assert!(frontmatter.contains("mood: calm"), "{frontmatter}");
        assert!(frontmatter.contains("daily"), "{frontmatter}");
        assert_eq!(
            keys(&reply),
            [
                "id",
                "date",
                "tags",
                "properties",
                "body_bytes",
                "body_sha256",
                "sources"
            ],
            "{reply}"
        );
        // Electron's ref names the day; the reply's `id` is not the day, so only `sources`.
        let href = format!("memry://journal/{date}");
        let source = json!({ "kind": "journal", "id": date, "title": date, "href": href });
        assert_eq!(reply["sources"], json!([source]));
        assert_eq!(reply["id"], json!(format!("j{date}")));
        assert_eq!(reply["body_bytes"], json!(body.len()));
    }
    assert_eq!(day_file(&app, "2024-05-01").1.trim_end(), "Evening 🌙");
    assert_eq!(day_file(&app, "2024-05-02").1.trim_end(), "Noon");
    let (frontmatter, _) = day_file(&app, "2024-05-02");
    assert!(frontmatter.contains("work"), "{frontmatter}");
    let (frontmatter, _) = day_file(&app, "2024-05-03");
    assert!(frontmatter.contains("energy: 3"), "{frontmatter}");
    let days = app.events.days.lock().unwrap().clone();
    assert_eq!(days, ["2024-05-01", "2024-05-02", "2024-05-03"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_approved_update_of_a_day_with_no_file_makes_it() {
    let mut app = app();
    let args = json!({ "date": "2024-06-10", "content_markdown": "First line\n\nSecond" });
    let candidate = previewed(&app, &args);
    assert!(!app.e.vault.join("journal/2024-06-10.md").exists());

    let (_, reply) = app.approved(TOOL, args).await;
    let (_, body) = day_file(&app, "2024-06-10");
    assert_eq!(body.trim_end(), candidate);
    assert_eq!(reply["id"], json!("j2024-06-10"));
    assert_eq!(reply["date"], json!("2024-06-10"));
    let days = app.events.days.lock().unwrap().clone();
    assert_eq!(days, ["2024-06-10"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_turns_grant_the_day_is_not_written() {
    let app = app();
    seed_day(&app, "2024-05-01", "Morning");
    let before = day_file(&app, "2024-05-01");

    for date in ["2024-05-01", "2024-07-01"] {
        let args = json!({ "date": date, "content_markdown": "Not yours" });
        let result = app.spawn(TOOL, args, "not-a-turn-grant").await.unwrap();
        let (code, _) = outcome(&result).unwrap_err();
        assert_eq!(code, "PERMISSION_DENIED");
    }
    assert_eq!(day_file(&app, "2024-05-01"), before);
    assert!(!app.e.vault.join("journal/2024-07-01.md").exists());
    assert!(app.events.days.lock().unwrap().is_empty());
}

/// Electron's tool has no `mode` (`tools/schemas.ts:437`): one the agent sends is refused with
/// its schema's message before any card, and nothing is written.
#[tokio::test(flavor = "multi_thread")]
async fn a_mode_is_not_an_argument_and_writes_nothing() {
    let app = app();
    seed_day(&app, "2024-05-01", "Morning");
    let before = day_file(&app, "2024-05-01");
    let grant = app.gate.mint_turn_write_grant(CONVERSATION);
    for mode in ["append", "prepend", "replace"] {
        let args = json!({ "date": "2024-05-01", "mode": mode, "content_markdown": "Later" });
        let result = app.spawn(TOOL, args, grant.secret()).await.unwrap();
        let (_, message) = outcome(&result).unwrap_err();
        assert!(message.contains("Unknown argument: mode."), "{message}");
    }
    assert_eq!(day_file(&app, "2024-05-01"), before);
    assert!(app.events.days.lock().unwrap().is_empty());
}
