//! Regression and differential parity tests for read-only search, snippet
//! extraction, `find_plain_mentions`, and `note_links` backlink queries.
//!
//! Counts SQLite statements, query plans, fullscan steps, and scanned tokens
//! rather than wall-clock time so every bound is deterministic across machines.

use std::cell::RefCell;
use std::collections::HashSet;

use memry_core::api::search::BacklinkOrder;
use memry_core::api::vault::Vault;
use memry_core::domain::journal_ops::links;
use memry_core::domain::notes::names::name_key;
use memry_core::domain::search::grouped::{self, GroupedQuery};
use memry_core::domain::search::{self, SearchFilter, SearchType, snippet_tokens_scanned};
use memry_core::domain::tags;
use memry_core::domain::unlinked_mentions::{
    MIN_MENTION_NAME_LENGTH, PlainMention, find_plain_mentions,
};
use memry_core::domain::wiki_target;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
use memry_core::storage::open_data;
use memry_test_kit::proptest_config;
use proptest::prelude::*;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};

const NOW: i64 = 1_760_000_000_000;

fn databases() -> (Connection, Connection) {
    let mut data = Connection::open_in_memory().expect("data.db");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data migrations");
    let mut index = Connection::open_in_memory().expect("index.db");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("index migrations");
    (data, index)
}

thread_local! {
    static INDEX_STMTS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    static FULLSCAN_STEPS: RefCell<i64> = const { RefCell::new(0) };
}

fn trace_cb(event: TraceEvent<'_>) {
    match event {
        TraceEvent::Stmt(_, sql) if !sql.starts_with("-- ") => {
            INDEX_STMTS.with(|s| s.borrow_mut().push(sql.to_owned()));
        }
        TraceEvent::Profile(stmt, _) => {
            let steps = i64::from(stmt.get_status(StatementStatus::FullscanStep));
            FULLSCAN_STEPS.with(|f| *f.borrow_mut() += steps);
        }
        _ => {}
    }
}

fn trace_index<T>(index: &Connection, f: impl FnOnce() -> T) -> (T, Vec<String>, i64) {
    INDEX_STMTS.with(|s| s.borrow_mut().clear());
    FULLSCAN_STEPS.with(|c| *c.borrow_mut() = 0);
    index.trace_v2(
        TraceEventCodes::SQLITE_TRACE_STMT | TraceEventCodes::SQLITE_TRACE_PROFILE,
        Some(trace_cb),
    );
    let out = f();
    index.trace_v2(TraceEventCodes::empty(), None);
    let stmts = INDEX_STMTS.with(|s| s.take());
    let fullscans = FULLSCAN_STEPS.with(|c| *c.borrow());
    (out, stmts, fullscans)
}

fn eqp(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EQP");
    stmt.query_map([], |row| row.get::<_, String>(3))
        .expect("query EQP")
        .map(|r| r.expect("row"))
        .collect()
}

/// Reference implementation matching the original per-character `tags::fold`
/// algorithm for differential parity verification.
fn js_trim(raw: &str) -> &str {
    raw.trim_matches(|c: char| c != '\u{0085}' && (c.is_whitespace() || c == '\u{FEFF}'))
}

fn reference_find_plain_mentions(text: &str, names: &[String]) -> Vec<PlainMention> {
    let is_word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
    let mut seen = HashSet::new();
    let mut folded: Vec<Vec<String>> = Vec::new();
    for name in names {
        let chars: Vec<String> = js_trim(name)
            .chars()
            .map(|c| tags::fold(c.encode_utf8(&mut [0; 4])))
            .collect();
        if chars.len() < MIN_MENTION_NAME_LENGTH || !seen.insert(chars.concat()) {
            continue;
        }
        folded.push(chars);
    }
    if folded.is_empty() {
        return Vec::new();
    }
    folded.sort_by_key(|chars| std::cmp::Reverse(chars.len()));

    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let folded_text: Vec<String> = chars
        .iter()
        .map(|(_, c)| tags::fold(c.encode_utf8(&mut [0; 4])))
        .collect();
    let offset = |at: usize| chars.get(at).map_or(text.len(), |(byte, _)| *byte);
    let char_at = |at: usize| chars.get(at).map(|(_, c)| *c);

    let mut out = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let preceded = at > 0 && is_word(char_at(at - 1));
        let name = (!preceded)
            .then(|| {
                folded.iter().find(|name| {
                    name.iter()
                        .enumerate()
                        .all(|(k, c)| folded_text.get(at + k) == Some(c))
                        && !is_word(char_at(at + name.len()))
                })
            })
            .flatten();
        let Some(name) = name else {
            at += 1;
            continue;
        };
        let (start, end) = (offset(at), offset(at + name.len()));
        out.push(PlainMention {
            start,
            end,
            text: text[start..end].to_owned(),
        });
        at += name.len();
    }
    out
}

#[test]
fn backlinks_and_links_to_use_indexes_without_scanning_note_links() {
    let dir = crate::support::scratch_dir("backlinks-eqp");
    let vault = Vault::open("v".to_owned(), dir.path().display().to_string()).expect("open");
    let search = vault.search(None).expect("search");
    let data = open_data(&dir.path().join("data.db")).expect("data");
    let index = search.index_handle();

    data.call_blocking(|d| {
        let tx = d.transaction().unwrap();
        for i in 0..200 {
            tx.execute(
                "INSERT INTO notes (id, title, folder_path, file_type, created_at, modified_at)
                 VALUES (?1, ?2, ?3, 'markdown', ?4, ?4)",
                params![
                    format!("n{i}"),
                    format!("Note {i}"),
                    format!("f{}", i % 5),
                    NOW + i as i64
                ],
            )
            .unwrap();
        }
        tx.execute(
            "INSERT INTO journal_entries (id, date, created_at, modified_at)
             VALUES ('j2026-04-16', '2026-04-16', ?1, ?1)",
            params![NOW],
        )
        .unwrap();
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();

    index
        .call_blocking(|idx| {
            let tx = idx.transaction().unwrap();
            for i in 0..5_000usize {
                let src = format!("n{}", i % 200);
                let tgt = format!("Target {i}");
                tx.execute(
                    "INSERT OR IGNORE INTO note_links (source_id, target_id, target_title, target_key)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![src, format!("t{i}"), tgt, name_key(&tgt)],
                )
                .unwrap();
            }
            // Resolved link, case-variant unresolved title link, and path-form unresolved link to n1.
            tx.execute(
                "INSERT OR IGNORE INTO note_links (source_id, target_id, target_title, target_key)
                 VALUES ('n2', 'n1', 'Note 1', ?1),
                        ('n3', NULL, 'note 1', ?1),
                        ('n4', NULL, 'f1/Note 1.md', ?2),
                        ('n5', 'j2026-04-16', '2026-04-16', ?3),
                        ('n6', NULL, 'j2026-04-16', ?4)",
                params![
                    name_key("Note 1"),
                    name_key("f1/Note 1.md"),
                    name_key("2026-04-16"),
                    name_key("j2026-04-16"),
                ],
            )
            .unwrap();
            tx.commit().unwrap();
            Ok(())
        })
        .unwrap();

    // Verify EXPLAIN QUERY PLAN for both UNION queries has zero `SCAN note_links`.
    index
        .read_blocking(|idx| {
            let backlinks_plan = eqp(
                idx,
                "SELECT source_id, target_title FROM note_links WHERE target_id = 'n1' \
                 UNION \
                 SELECT source_id, target_title FROM note_links \
                 WHERE target_key IN (SELECT value FROM json_each('[\"note 1\",\"f1/note 1.md\"]')) \
                   AND (target_title = 'Note 1' COLLATE NOCASE \
                        OR lower(target_title) IN (SELECT value FROM json_each('[\"f1/note 1.md\"]')))",
            );
            assert!(
                !backlinks_plan.iter().any(|line| line.contains("SCAN note_links")),
                "backlinks plan must not scan note_links: {backlinks_plan:?}"
            );
            assert!(
                backlinks_plan
                    .iter()
                    .any(|line| line.contains("note_links_target_id"))
                    && backlinks_plan
                        .iter()
                        .any(|line| line.contains("note_links_target_key")),
                "backlinks plan must use both indexes: {backlinks_plan:?}"
            );

            let links_to_plan = eqp(
                idx,
                "SELECT source_id, target_id, target_title FROM note_links WHERE target_id = 'j2026-04-16' \
                 UNION \
                 SELECT source_id, target_id, target_title FROM note_links \
                 WHERE target_key IN (SELECT value FROM json_each('[\"2026-04-16\",\"j2026-04-16\"]')) \
                   AND (target_title = '2026-04-16' OR target_title = 'j2026-04-16')",
            );
            assert!(
                !links_to_plan.iter().any(|line| line.contains("SCAN note_links")),
                "links_to plan must not scan note_links: {links_to_plan:?}"
            );
            Ok(())
        })
        .unwrap();

    // Verify zero fullscan steps and exact output parity for links_to & backlinks.
    data.read_blocking(|d| {
        index.read_blocking(|idx| {
            let (rows, _, fullscans) = trace_index(idx, || {
                links::backlinks(d, idx, "n1", BacklinkOrder::Title).expect("links_to n1")
            });
            assert_eq!(fullscans, 0, "links_to must not full-scan note_links");
            assert_eq!(
                rows.iter()
                    .map(|r| r.source_id.as_str())
                    .collect::<Vec<_>>(),
                vec!["n2"]
            );

            let (jrows, _, jfullscans) = trace_index(idx, || {
                links::backlinks(d, idx, "j2026-04-16", BacklinkOrder::Title).expect("links_to day")
            });
            assert_eq!(jfullscans, 0, "links_to day must not full-scan note_links");
            assert_eq!(
                jrows
                    .iter()
                    .map(|r| r.source_id.as_str())
                    .collect::<Vec<_>>(),
                vec!["n5", "n6"]
            );

            // Differential parity check for note backlinks (including path & case-variant).
            let path_keys = wiki_target::path_link_keys(Some("f1"), "Note 1");
            let mut legacy: Vec<(String, String)> = idx
                .prepare(
                    "SELECT source_id, target_title FROM note_links \
                     WHERE target_id = ?1 OR target_title = ?2 COLLATE NOCASE \
                       OR lower(target_title) IN (SELECT value FROM json_each(?3))",
                )
                .unwrap()
                .query_map(
                    params!["n1", "Note 1", serde_json::to_string(&path_keys).unwrap()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap()
                .map(|r| r.unwrap())
                .collect();
            legacy.sort();
            let actual: Vec<(String, String)> = search
                .backlinks("n1".to_owned(), BacklinkOrder::Title)
                .expect("backlinks")
                .into_iter()
                .map(|b| (b.source_id, b.target_title))
                .collect();
            let mut actual_sorted = actual;
            actual_sorted.sort();
            assert_eq!(actual_sorted, legacy);
            Ok(())
        })
    })
    .unwrap();
}

#[test]
fn search_uses_bounded_rust_snippets_single_pass_and_skips_note_rowids_for_journals() {
    let (mut data, mut index) = databases();
    let tx = data.transaction().unwrap();
    for i in 0..800usize {
        tx.execute(
            "INSERT INTO notes (id, title, folder_path, file_type, created_at, modified_at)
             VALUES (?1, ?2, 'f0', 'markdown', ?3, ?3)",
            params![format!("n{i}"), format!("Note {i}"), NOW + i as i64],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('note', ?1, ?2, 'present', ?3)",
            params![format!("n{i}"), format!(r#"{{"title":"Note {i}"}}"#), NOW],
        )
        .unwrap();
    }
    for i in 0..20usize {
        let date = format!("2026-01-{:02}", i + 1);
        let id = format!("j{date}");
        tx.execute(
            "INSERT INTO journal_entries (id, date, created_at, modified_at) VALUES (?1, ?2, ?3, ?3)",
            params![id, date, NOW + i as i64],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('journal', ?1, ?2, 'present', ?3)",
            params![id, format!(r#"{{"date":"{date}"}}"#), NOW],
        )
        .unwrap();
    }
    tx.commit().unwrap();

    let huge_pdf = format!(
        "{} pdf_tail_needle end.",
        "Quarterly architecture specification covering storage engines and indexing. "
            .repeat(20_000)
    );
    let tx = index.transaction().unwrap();
    for i in 0..800usize {
        let content = if i == 0 {
            huge_pdf.as_str()
        } else {
            "Paragraph shared across every note in the vault."
        };
        tx.execute(
            "INSERT INTO fts_notes (id, title, content, tags) VALUES (?1, ?2, ?3, 'engineering')",
            params![format!("n{i}"), format!("Note {i}"), content],
        )
        .unwrap();
    }
    for i in 0..20usize {
        let date = format!("2026-01-{:02}", i + 1);
        tx.execute(
            "INSERT INTO fts_notes (id, title, content, tags) VALUES (?1, ?2, ?3, '')",
            params![
                format!("j{date}"),
                date,
                "Paragraph shared across every journal entry with much longer trailing filler text so journals sort behind notes."
            ],
        )
        .unwrap();
    }
    tx.commit().unwrap();

    // 1. Huge PDF match: zero `snippet(` or `+rowid`, single `bm25`, bounded tokens scanned.
    let before_tokens = snippet_tokens_scanned();
    let (groups, stmts, _) = trace_index(&index, || {
        search::search(&data, &index, "engineering", &SearchFilter::default(), 10).expect("search")
    });
    let scanned = snippet_tokens_scanned() - before_tokens;
    assert!(!groups.notes.is_empty());
    assert!(
        !stmts
            .iter()
            .any(|s| s.contains("snippet(") || s.contains("+rowid")),
        "must not execute FTS5 snippet() or +rowid re-walk: {stmts:?}"
    );
    let bm25_count = stmts
        .iter()
        .filter(|s| s.contains("bm25(fts_notes") && s.contains("ORDER BY"))
        .count();
    assert_eq!(
        bm25_count, 1,
        "Note+Journal must share one bm25(fts_notes) pass"
    );
    assert!(
        scanned <= 400,
        "expected bounded token scan across 10 kept hits including 1.5MB PDF, scanned {scanned}"
    );

    // 2. 100%-match query where 800 notes rank ahead of journals: bounded `id = ?1` seeks.
    let (resp, stmts, _) = trace_index(&index, || {
        grouped::search_all(
            &data,
            &index,
            &GroupedQuery {
                text: "paragraph".to_owned(),
                limit: 10,
                ..GroupedQuery::default()
            },
            &[],
        )
    });
    assert_eq!(resp.total_count, 20);
    let row_seeks = stmts
        .iter()
        .filter(|s| s.contains("SELECT c0, c1 FROM fts_notes_content WHERE id = ?1"))
        .count();
    assert!(
        row_seeks <= 128,
        "journal skip should precompute journal rowids after 64 skips instead of 800 seeks, got {row_seeks}"
    );

    // 3. Typo / 0-hit query: `fts_notes_content` title scan runs once (not twice for Note+Journal).
    let (_, stmts, _) = trace_index(&index, || {
        grouped::search_all(
            &data,
            &index,
            &GroupedQuery {
                text: "enginerng".to_owned(),
                limit: 10,
                ..GroupedQuery::default()
            },
            &[],
        )
    });
    let title_scans = stmts
        .iter()
        .filter(|s| s.as_str() == "SELECT c0, c1 FROM fts_notes_content")
        .count();
    assert_eq!(
        title_scans, 1,
        "Note+Journal fuzzy fallback must scan fts_notes_content once, got {title_scans}"
    );
}

#[test]
fn grouped_search_returns_both_groups_when_journal_precedes_note() {
    let (mut data, mut index) = databases();
    let tx = data.transaction().unwrap();
    tx.execute(
        "INSERT INTO notes (id, title, folder_path, file_type, created_at, modified_at)
         VALUES ('n1', 'Quartz note', 'f0', 'markdown', ?1, ?1)",
        params![NOW],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
         VALUES ('note', 'n1', '{\"title\":\"Quartz note\"}', 'present', ?1)",
        params![NOW],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO journal_entries (id, date, created_at, modified_at)
         VALUES ('j2026-04-16', '2026-04-16', ?1, ?1)",
        params![NOW],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
         VALUES ('journal', 'j2026-04-16', '{\"date\":\"2026-04-16\"}', 'present', ?1)",
        params![NOW],
    )
    .unwrap();
    tx.commit().unwrap();

    let tx = index.transaction().unwrap();
    tx.execute(
        "INSERT INTO fts_notes (id, title, content, tags)
         VALUES ('n1', 'Quartz note', 'quartz in note body', ''),
                ('j2026-04-16', '2026-04-16', 'quartz in journal body', '')",
        [],
    )
    .unwrap();
    tx.commit().unwrap();

    let resp = grouped::search_all(
        &data,
        &index,
        &GroupedQuery {
            text: "quartz".to_owned(),
            filter: SearchFilter {
                types: vec![SearchType::Journal, SearchType::Note],
                ..SearchFilter::default()
            },
            limit: 10,
            ..GroupedQuery::default()
        },
        &[],
    );
    let kinds: Vec<SearchType> = resp.groups.iter().map(|g| g.kind).collect();
    assert_eq!(kinds, vec![SearchType::Journal, SearchType::Note]);
    assert_eq!(resp.groups[0].results.len(), 1);
    assert_eq!(resp.groups[0].results[0].id, "j2026-04-16");
    assert_eq!(resp.groups[1].results.len(), 1);
    assert_eq!(resp.groups[1].results[0].id, "n1");
}

#[test]
fn find_plain_mentions_matches_reference_on_unicode_edge_cases() {
    let cases: &[(&str, &[&str])] = &[
        (
            "İstanbul ve istanbul ve İSTANBUL ve ıstanbul",
            &["İstanbul", "istanbul"],
        ),
        ("Şifre şifre ŞİFRE şifreler", &["Şifre"]),
        ("ΟΔΥΣΣΕΥΣ οδυσσευς οδυσσευσ", &["οδυσσευς", "ΟΔΥΣΣΕΥΣ"]),
        ("Straße strasse STRASSE ẞ", &["Straße", "STRASSE"]),
        ("Kelvin Kelvin kelvin", &["Kelvin"]),
        ("i\u{0307}stanbul istanbul", &["istanbul"]),
        ("日本語テストと日本語", &["日本語"]),
        (
            "Check @foo and --- and (abc) and _foo_ and foo_bar",
            &["@foo", "---", "(abc)", "foo"],
        ),
        (
            "Project Alpha Beta and Project Alpha",
            &["Project", "Project Alpha", "Project Alpha Beta"],
        ),
        ("AlphaAlpha Alpha Alpha!", &["Alpha", "Alpha!"]),
    ];
    for (text, names) in cases {
        let names: Vec<String> = names.iter().map(|s| (*s).to_owned()).collect();
        assert_eq!(
            find_plain_mentions(text, &names),
            reference_find_plain_mentions(text, &names),
            "mismatch on text={text:?} names={names:?}"
        );
    }
}

proptest! {
    #![proptest_config(proptest_config(128))]

    #[test]
    fn find_plain_mentions_matches_reference_on_random_unicode(
        text in "[a-zA-Z0-9_ İıŞşğüöçΣσςßK日語\\-!@#()\\s]{0,120}",
        names in prop::collection::vec("[a-zA-Z0-9_ İıŞşΣσςßK日語\\-!@\\s]{1,16}", 0..6),
    ) {
        prop_assert_eq!(
            find_plain_mentions(&text, &names),
            reference_find_plain_mentions(&text, &names)
        );
    }
}
