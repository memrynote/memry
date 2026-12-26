//! Regression guards for calendar projection, search, and alert evaluation:
//! - exact `locale_compare` parity against the original reference algorithm,
//! - bounded SQL statement counts (no N+1 `series_push` or per-row queries),
//! - `Calendar::search` parity with `range() -> filter -> distance sort` including ties,
//! - read-only `alerts::has_due_alerts` and SQL window parity across DST & multi-day events.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};

use memry_core::api::calendar_records::{CalendarZone, CalendarZoneTransition};
use memry_core::domain::calendar_items::alerts::{
    AlertEvalOptions, dismiss_alert, has_due_alerts, process_due_alerts, snooze_alert,
};
use memry_core::domain::calendar_items::locale_compare;
use memry_core::domain::calendar_items::projection::{self, RangeInput};
use memry_core::domain::calendar_items::series_push;
use memry_core::domain::calendar_items::write::{NewEvent, create_event};
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::storage::repositories::instants;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{Db, open_data};
use rusqlite::params;
use rusqlite::trace::TraceEventCodes;
use serde_json::{Value, json};

static STMT_COUNT: AtomicUsize = AtomicUsize::new(0);

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-cal-perf-guard-{label}-"))
        .tempdir()
        .expect("scratch dir")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn ms(iso: &str) -> i64 {
    instants::to_epoch_ms(iso).expect("valid iso")
}

/// Exact original reference algorithm for `calendar_items::locale_compare`.
fn reference_locale_compare(left: &str, right: &str) -> Ordering {
    const PUNCTUATION: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    fn primary(c: char) -> (u8, u32) {
        if let Some(index) = PUNCTUATION.find(c) {
            (0, index as u32)
        } else if c.is_ascii_digit() {
            (1, c as u32)
        } else if c.is_alphabetic() {
            (2, c.to_lowercase().next().unwrap_or(c) as u32)
        } else {
            (3, c as u32)
        }
    }
    let keys = |s: &str| s.chars().map(primary).collect::<Vec<_>>();
    keys(left).cmp(&keys(right)).then_with(|| {
        let tertiary = |s: &str| s.chars().map(|c| c.is_uppercase()).collect::<Vec<_>>();
        tertiary(left).cmp(&tertiary(right))
    })
}

#[test]
fn locale_compare_matches_reference_across_iso_ascii_and_unicode() {
    // Exhaustive over all pairs of single ASCII characters.
    for a in 0u8..128 {
        let sa = [a];
        let sa = std::str::from_utf8(&sa).expect("ascii");
        for b in 0u8..128 {
            let sb = [b];
            let sb = std::str::from_utf8(&sb).expect("ascii");
            assert_eq!(
                locale_compare(sa, sb),
                reference_locale_compare(sa, sb),
                "ascii mismatch for {a} vs {b}"
            );
        }
    }

    let samples: Vec<String> = vec![
        "",
        "a",
        "A",
        "aB",
        "Ab",
        "AB",
        "ab",
        "a-",
        "A-",
        "a_",
        "2026-03-08T07:30:00.000Z",
        "2026-03-08T07:30:00Z",
        "2026-03-08T07:30:00+02:00",
        "2026-03-08T07:30:00-05:00",
        "2026-11-01T05:30:00.000Z",
        "2026-11-01T05:30:00.001Z",
        "event:ser-0001:2026-11-01T05:30:00.000Z",
        "event:ser-0001:2026-11-01T06:30:00.000Z",
        "note:n-1:due.date v2",
        "note-created:n-1",
        "task:t-1",
        "task:t-1:2026-11-01",
        "café",
        "cafe",
        "CAFÉ",
        "Café",
        "İstanbul",
        "istanbul",
        "München",
        "münchen",
        "MÜNCHEN",
        "Zübeyde",
        "📅 Meeting",
        "📅 meeting",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();

    // Deterministic pseudo-random strings mixing ASCII, punctuation, digits, and Unicode.
    let alphabet: Vec<char> = "aAbBzZ019-_:.+T/éÉüÜİi📅 ".chars().collect();
    let mut state: u64 = 0x5EED_CAFE_BABE_1234;
    let mut all = samples;
    for _ in 0..120 {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        let len = ((state >> 32) % 12) as usize;
        let mut s = String::with_capacity(len);
        for _ in 0..len {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1);
            s.push(alphabet[((state >> 33) as usize) % alphabet.len()]);
        }
        all.push(s);
    }

    for left in &all {
        for right in &all {
            assert_eq!(
                locale_compare(left, right),
                reference_locale_compare(left, right),
                "mismatch for {left:?} vs {right:?}"
            );
        }
    }
}

fn apply_remote(conn: &rusqlite::Connection, item_type: &str, id: &str, payload: &Value) {
    sync_items::apply_remote(
        conn,
        &InboundRecord {
            item_type: item_type.to_owned(),
            item_id: id.to_owned(),
            payload_json: payload.to_string(),
            server_cursor: Some(1),
            signer_device_id: Some("seed".to_owned()),
            updated_at: ms("2026-01-01T00:00:00.000Z"),
            deleted_at: None,
        },
        ms("2026-01-01T00:00:00.000Z"),
    )
    .expect("apply_remote");
}

#[test]
fn projection_range_avoids_n_plus_one_series_push_and_matches_per_series_routing() {
    let db = open("series-push-batch");
    let series_count = 60usize;
    db.call_blocking(move |conn| {
        apply_remote(
            conn,
            "calendar_source",
            "src-g",
            &json!({
                "id": "src-g", "provider": "google", "kind": "calendar",
                "remoteId": "google-cal", "title": "Google", "isSelected": true,
                "isMemryManaged": false, "clock": {"seed": 1},
                "createdAt": "2026-01-01T00:00:00.000Z", "modifiedAt": "2026-01-01T00:00:00.000Z"
            }),
        );
        apply_remote(
            conn,
            "calendar_source",
            "src-c",
            &json!({
                "id": "src-c", "provider": "caldav", "kind": "calendar",
                "remoteId": "caldav-cal", "title": "CalDAV", "isSelected": true,
                "isMemryManaged": false, "clock": {"seed": 1},
                "createdAt": "2026-01-01T00:00:00.000Z", "modifiedAt": "2026-01-01T00:00:00.000Z"
            }),
        );
        conn.execute(
            "INSERT INTO calendar_device_calendars (remote_id, provider) VALUES ('apple-cal', 'apple')",
            [],
        )
        .expect("insert device cal");

        for s in 0..series_count {
            let id = format!("ser-{s:03}");
            let mut payload = json!({
                "id": id,
                "title": format!("Series {s}"),
                "startAt": "2026-11-01T09:00:00.000Z",
                "endAt": "2026-11-01T10:00:00.000Z",
                "timezone": "UTC",
                "isAllDay": false,
                "recurrenceRule": { "rrule": "FREQ=WEEKLY" },
                "clock": {"seed": 1},
                "createdAt": "2026-01-01T00:00:00.000Z",
                "modifiedAt": "2026-01-01T00:00:00.000Z"
            });
            match s % 4 {
                0 => {
                    payload["targetCalendarId"] = json!("google-cal");
                }
                1 => {
                    payload["targetCalendarId"] = json!("caldav-cal");
                }
                2 => {
                    payload["targetCalendarId"] = json!("apple-cal");
                }
                _ => {}
            }
            apply_remote(conn, "calendar_event", &id, &payload);

            // Every 5th series has two live bindings: oldest is apple, newer is google.
            // `writes_to_provider` uses oldest binding -> must return false!
            if s % 5 == 0 {
                apply_remote(
                    conn,
                    "calendar_binding",
                    &format!("b-old-{s}"),
                    &json!({
                        "id": format!("b-old-{s}"), "sourceType": "event", "sourceId": id,
                        "provider": "apple", "remoteCalendarId": "apple-cal",
                        "remoteEventId": format!("r-old-{s}"), "ownershipMode": "memry_managed",
                        "writebackMode": "broad", "clock": {"seed": 1},
                        "createdAt": "2026-01-01T00:00:00.000Z", "modifiedAt": "2026-01-01T00:00:00.000Z"
                    }),
                );
                apply_remote(
                    conn,
                    "calendar_binding",
                    &format!("b-new-{s}"),
                    &json!({
                        "id": format!("b-new-{s}"), "sourceType": "event", "sourceId": id,
                        "provider": "google", "remoteCalendarId": "google-cal",
                        "remoteEventId": format!("r-new-{s}"), "ownershipMode": "memry_managed",
                        "writebackMode": "broad", "clock": {"seed": 1},
                        "createdAt": "2026-02-01T00:00:00.000Z", "modifiedAt": "2026-02-01T00:00:00.000Z"
                    }),
                );
            }
        }

        // Seed notes covering SQL JSON1 filtering edge cases:
        // normal property, dotted/spaced property, \u-escaped key, \/-escaped slash key,
        // non-string value, malformed JSON (including malformed JSON matching `instr`!),
        // and same-day created_at deduplication.
        let note_cases = [
            ("n-match", "Match", r#"{"due.date v2":"2026-11-10"}"#, ms("2026-11-10T08:00:00.000Z")),
            ("n-escaped", "Escaped", r#"{"\u0064ue.date v2":"2026-11-11"}"#, ms("2025-01-01T00:00:00.000Z")),
            ("n-slash", "SlashEscaped", r#"{"work\/due":"2026-11-12"}"#, ms("2025-01-01T00:00:00.000Z")),
            ("n-num", "NonString", r#"{"due.date v2":20261112}"#, ms("2025-01-01T00:00:00.000Z")),
            ("n-bad", "BadJson", r#"{not-json"#, ms("2025-01-01T00:00:00.000Z")),
            ("n-bad-instr", "BadJsonPassesInstr", r#"{"due.date v2": broken"#, ms("2025-01-01T00:00:00.000Z")),
            ("n-created", "CreatedOnly", r#"{"other":"2026-11-13"}"#, ms("2026-11-14T10:00:00.000Z")),
        ];
        for (id, title, props, created) in note_cases {
            conn.execute(
                "INSERT INTO notes (id, title, file_type, properties, created_at, modified_at)
                 VALUES (?1, ?2, 'markdown', ?3, ?4, ?4)",
                params![id, title, props, created],
            )
            .expect("insert note");
        }
        Ok(())
    })
    .expect("seed");

    let mut named = HashMap::new();
    named.insert(
        "UTC".to_owned(),
        CalendarZone {
            identifier: "UTC".to_owned(),
            base_offset_ms: 0,
            transitions: Vec::new(),
        },
    );
    let input = RangeInput {
        start_at: "2026-11-01T00:00:00.000Z".to_owned(),
        end_at: "2026-12-01T00:00:00.000Z".to_owned(),
        include_unselected_sources: false,
        include_completed_tasks: false,
        include_external: true,
        external_providers: None,
        enabled_property_names: vec!["due.date v2".to_owned(), "work/due".to_owned()],
        show_notes_by_created: true,
        local_timezone: "UTC".to_owned(),
        include_task_occurrences: false,
        now_ms: ms("2026-11-15T00:00:00.000Z"),
        event_zones: Some(named),
    };

    let (items, stmts) = db
        .read_blocking(move |conn| {
            STMT_COUNT.store(0, AtomicOrdering::SeqCst);
            conn.trace_v2(
                TraceEventCodes::SQLITE_TRACE_STMT,
                Some(|_| {
                    STMT_COUNT.fetch_add(1, AtomicOrdering::SeqCst);
                }),
            );
            let items = projection::range(conn, &FixedZone(0), &input)?;
            conn.trace_v2(TraceEventCodes::empty(), None);
            let stmts = STMT_COUNT.load(AtomicOrdering::SeqCst);

            // Verify every projected occurrence's writes_to_provider matches single-series routing.
            for item in &items {
                if let Some(occ) = &item.occurrence {
                    let expected = series_push::writes_to_provider(conn, &occ.series_id)?;
                    assert_eq!(
                        occ.writes_to_provider, expected,
                        "writes_to_provider mismatch on {}",
                        occ.series_id
                    );
                }
            }
            Ok((items, stmts))
        })
        .expect("range");

    // 60 recurring series would run >180 statements with N+1 `series_push::writes_to_provider`.
    assert!(
        stmts <= 25,
        "expected O(1) batched SQL queries for 60 recurring series, got {stmts}"
    );

    let note_ids: Vec<&str> = items
        .iter()
        .filter(|i| i.source_type == "note")
        .map(|i| i.projection_id.as_str())
        .collect();
    assert_eq!(
        note_ids,
        [
            "note:n-match:due.date v2",
            "note:n-escaped:due.date v2",
            "note:n-slash:work/due",
            "note-created:n-created",
        ]
    );
}

#[test]
fn calendar_search_matches_range_filter_and_tie_breaking_parity() {
    let db = open("search-parity");
    let now = ms("2026-11-10T12:00:00.000Z");
    db.call_blocking(move |conn| {
        // Symmetric ties around `now` (1 hour before vs 1 hour after) and exact same timestamp ties.
        for (id, title, desc, start) in [
            ("e-after", "Café Sync", Some("agenda"), "2026-11-10T13:00:00.000Z"),
            ("e-before", "CAFÉ sync", Some("agenda"), "2026-11-10T11:00:00.000Z"),
            ("e-tie-b", "Café B", Some("notes"), "2026-11-10T12:00:00.000Z"),
            ("e-tie-a", "Café A", Some("notes"), "2026-11-10T12:00:00.000Z"),
            (
                "e-long-desc",
                "Other",
                Some(&format!("{} hidden_tail_token", "x".repeat(285))),
                "2026-11-10T12:05:00.000Z",
            ),
            ("e-munchen", "München", Some("Café preview"), "2026-11-12T12:00:00.000Z"),
        ] {
            apply_remote(
                conn,
                "calendar_event",
                id,
                &json!({
                    "id": id, "title": title, "description": desc,
                    "startAt": start, "timezone": "UTC", "isAllDay": false,
                    "clock": {"seed": 1},
                    "createdAt": "2026-01-01T00:00:00.000Z", "modifiedAt": "2026-01-01T00:00:00.000Z"
                }),
            );
        }
        // Recurring series matching & non-matching
        apply_remote(
            conn,
            "calendar_event",
            "ser-hit",
            &json!({
                "id": "ser-hit", "title": "Weekly Café", "startAt": "2026-11-01T12:00:00.000Z",
                "timezone": "UTC", "isAllDay": false,
                "recurrenceRule": { "rrule": "FREQ=WEEKLY" },
                "clock": {"seed": 1},
                "createdAt": "2026-01-01T00:00:00.000Z", "modifiedAt": "2026-01-01T00:00:00.000Z"
            }),
        );
        apply_remote(
            conn,
            "calendar_event",
            "ser-miss",
            &json!({
                "id": "ser-miss", "title": "Unrelated Standup", "startAt": "2026-11-01T12:00:00.000Z",
                "timezone": "UTC", "isAllDay": false,
                "recurrenceRule": { "rrule": "FREQ=DAILY" },
                "clock": {"seed": 1},
                "createdAt": "2026-01-01T00:00:00.000Z", "modifiedAt": "2026-01-01T00:00:00.000Z"
            }),
        );
        // Note with property name matching query & same-day created_at
        conn.execute(
            "INSERT INTO notes (id, title, file_type, properties, created_at, modified_at)
             VALUES ('n-1', 'Plain note', 'markdown', '{\"café_prop\":\"2026-11-10\"}', ?1, ?1)",
            params![now],
        )
        .expect("insert note");
        Ok(())
    })
    .expect("seed");

    let mut named = HashMap::new();
    named.insert(
        "UTC".to_owned(),
        CalendarZone {
            identifier: "UTC".to_owned(),
            base_offset_ms: 0,
            transitions: Vec::new(),
        },
    );
    let input = RangeInput {
        start_at: "2026-11-01T00:00:00.000Z".to_owned(),
        end_at: "2026-12-01T00:00:00.000Z".to_owned(),
        include_unselected_sources: true,
        include_completed_tasks: false,
        include_external: true,
        external_providers: None,
        enabled_property_names: vec!["café_prop".to_owned()],
        show_notes_by_created: true,
        local_timezone: "UTC".to_owned(),
        include_task_occurrences: true,
        now_ms: now,
        event_zones: Some(named),
    };

    db.read_blocking(move |conn| {
        let all = projection::range(conn, &FixedZone(0), &input)?;
        for query in [
            "café",
            "SYNC",
            "hidden_tail_token",
            "plain",
            "café_prop",
            "münchen",
        ] {
            let needle = query.trim().to_lowercase();
            let mut expected: Vec<_> = all
                .iter()
                .filter(|item| {
                    item.title.to_lowercase().contains(&needle)
                        || item
                            .description_preview
                            .as_deref()
                            .is_some_and(|d| d.to_lowercase().contains(&needle))
                })
                .cloned()
                .collect();
            expected.sort_by_key(|item| {
                instants::to_epoch_ms(&item.start_at).map_or(i64::MAX, |t| (t - now).abs())
            });
            expected.truncate(20);

            let actual = projection::search(conn, &FixedZone(0), &input, query, now, 20)?;
            assert_eq!(actual, expected, "search parity failed for query {query:?}");
        }
        Ok(())
    })
    .expect("search parity");
}

#[test]
fn alerts_window_covers_multiday_and_extreme_tz_and_has_due_alerts_is_read_only() {
    let db = open("alerts-window-ro");
    let now = ms("2026-04-05T10:00:00.000Z");
    db.call_blocking(move |conn| {
        // Multi-day event started 10 days ago, still active until tomorrow.
        create_event(
            conn,
            &NewEvent {
                title: "Long conference".to_owned(),
                start_at: "2026-03-26T09:00:00.000Z".to_owned(),
                end_at: Some("2026-04-06T18:00:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                reminders: Some(json!({
                    "useDefault": false,
                    "overrides": [{ "method": "popup", "minutes": 15 }]
                })),
                ..NewEvent::default()
            },
            "dev-a",
            now - 10 * 86_400_000,
        )?;
        // Past event ended 5 days ago (must not trigger).
        create_event(
            conn,
            &NewEvent {
                title: "Old past event".to_owned(),
                start_at: "2026-03-30T09:00:00.000Z".to_owned(),
                end_at: Some("2026-03-30T10:00:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                reminders: Some(json!({
                    "useDefault": false,
                    "overrides": [{ "method": "popup", "minutes": 15 }]
                })),
                ..NewEvent::default()
            },
            "dev-a",
            now - 10 * 86_400_000,
        )?;
        Ok(())
    })
    .expect("seed");

    let chatham = CalendarZone {
        identifier: "Pacific/Chatham".to_owned(),
        base_offset_ms: 45_900_000,
        transitions: vec![CalendarZoneTransition {
            at_ms: 1_775_311_200_000,
            offset_ms: 45_900_000,
        }],
    };
    let named = HashMap::from([("Pacific/Chatham".to_owned(), chatham.clone())]);

    // Read-only pool check (query_only=ON) sees the active multi-day event alert.
    let chatham_r = chatham.clone();
    let named_r = named.clone();
    let due_ro = db
        .read_blocking(move |conn| {
            has_due_alerts(
                conn,
                &AlertEvalOptions {
                    now_ms: now,
                    default_event_reminder_minutes: None,
                    notify_external_events: false,
                    repeat_interval_ms: None,
                    zone: &chatham_r,
                    local_timezone: "Pacific/Chatham",
                    named_zones: &named_r,
                },
            )
        })
        .expect("read-only has_due_alerts");
    assert!(due_ro);

    // Fire it on writer, then verify read-only check returns false, snooze/dismiss toggle it cleanly.
    let chatham_w = chatham.clone();
    let named_w = named.clone();
    let key = db
        .call_blocking(move |conn| {
            let fired = process_due_alerts(
                conn,
                &AlertEvalOptions {
                    now_ms: now,
                    default_event_reminder_minutes: None,
                    notify_external_events: false,
                    repeat_interval_ms: None,
                    zone: &chatham_w,
                    local_timezone: "Pacific/Chatham",
                    named_zones: &named_w,
                },
            )?;
            assert_eq!(fired.len(), 1);
            assert_eq!(fired[0].title, "Long conference");
            let key = fired[0].alert_key.clone();
            snooze_alert(conn, &key, now + 300_000)?;
            Ok(key)
        })
        .expect("fire");

    let chatham_r2 = chatham.clone();
    let named_r2 = named.clone();
    let before_snooze = db
        .read_blocking(move |conn| {
            has_due_alerts(
                conn,
                &AlertEvalOptions {
                    now_ms: now + 60_000,
                    default_event_reminder_minutes: None,
                    notify_external_events: false,
                    repeat_interval_ms: None,
                    zone: &chatham_r2,
                    local_timezone: "Pacific/Chatham",
                    named_zones: &named_r2,
                },
            )
        })
        .expect("ro before snooze");
    assert!(!before_snooze);

    let chatham_r3 = chatham.clone();
    let named_r3 = named.clone();
    let at_snooze = db
        .read_blocking(move |conn| {
            has_due_alerts(
                conn,
                &AlertEvalOptions {
                    now_ms: now + 300_000,
                    default_event_reminder_minutes: None,
                    notify_external_events: false,
                    repeat_interval_ms: None,
                    zone: &chatham_r3,
                    local_timezone: "Pacific/Chatham",
                    named_zones: &named_r3,
                },
            )
        })
        .expect("ro at snooze");
    assert!(at_snooze);

    db.call_blocking(move |conn| dismiss_alert(conn, &key, now + 300_000))
        .expect("dismiss");
    let after_dismiss = db
        .read_blocking(move |conn| {
            has_due_alerts(
                conn,
                &AlertEvalOptions {
                    now_ms: now + 600_000,
                    default_event_reminder_minutes: None,
                    notify_external_events: false,
                    repeat_interval_ms: Some(60_000),
                    zone: &chatham,
                    local_timezone: "Pacific/Chatham",
                    named_zones: &named,
                },
            )
        })
        .expect("ro after dismiss");
    assert!(!after_dismiss);
}
