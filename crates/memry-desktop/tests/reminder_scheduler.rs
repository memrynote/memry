//! The reminder scheduler (Step 21f, #3538) over a real `data.db`, with a fake clock and a
//! paused tokio clock. Desktop is the reference: `startReminderScheduler`,
//! `processDueReminders` and `showDesktopNotification` (`apps/desktop/src/main/lib/reminders.ts`).

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use memry_core::domain::calendar_items::alerts::CalendarEventAlert;
use memry_core::domain::calendar_items::write::{NewEvent, create_event};
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::domain::reminders::{DueReminder, Reminder};
use memry_core::domain::settings;
use memry_core::storage::repositories::instants;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{Db, open_data};
use memry_desktop::tasks::reminders::{
    self, ReminderScheduler, ReminderSink, TICK, TickReport, calendar_alert_notice_text,
    notice_text, test_reminder_notice_text,
};
use serde_json::json;
use tokio::sync::mpsc;

fn ms(iso: &str) -> i64 {
    instants::to_epoch_ms(iso).expect("an ISO instant")
}

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-reminders-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn seed(db: &Db, id: &str, remind_at: &str) {
    let (id, remind_at) = (id.to_owned(), remind_at.to_owned());
    db.call_blocking(move |conn| {
        let payload = json!({
            "targetType": "journal",
            "targetId": "2026-03-20",
            "remindAt": remind_at,
            "status": "pending",
            "clock": {"device-b": 1},
        });
        sync_items::apply_remote(
            conn,
            &InboundRecord {
                item_type: "reminder".to_owned(),
                item_id: id,
                payload_json: payload.to_string(),
                server_cursor: Some(1),
                signer_device_id: Some("device-b".to_owned()),
                updated_at: 0,
                deleted_at: None,
            },
            0,
        )?;
        Ok(())
    })
    .expect("seed a reminder");
}

fn inbox_count(db: &Db) -> i64 {
    db.call_blocking(|conn| {
        Ok(conn
            .query_row(
                "SELECT count(*) FROM sync_items WHERE item_type = 'inbox'",
                [],
                |row| row.get(0),
            )
            .expect("count"))
    })
    .expect("count inbox items")
}

struct Channel(mpsc::UnboundedSender<TickReport>);

impl ReminderSink for Channel {
    fn report(&self, report: &TickReport) {
        let _ = self.0.send(report.clone());
    }
}

fn fired_ids(report: &TickReport) -> Vec<&str> {
    report
        .fired
        .iter()
        .map(|due| due.reminder.id.as_str())
        .collect()
}

#[tokio::test(start_paused = true)]
async fn the_scheduler_fires_missed_reminders_at_open_then_each_minute_and_never_twice() {
    let db = open("loop");
    seed(&db, "rem_missed", "2026-03-20T08:00:00.000Z");
    seed(&db, "rem_next", "2026-03-20T09:00:30.000Z");
    let now = Arc::new(AtomicI64::new(ms("2026-03-20T09:00:00Z")));
    let clock = now.clone();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let scheduler = ReminderScheduler::new(
        tokio::runtime::Handle::current(),
        Arc::new(Channel(tx)),
        Arc::new(move || clock.load(Ordering::SeqCst)),
    );

    // Open: the reminder missed while the app was closed fires at once, the badge counts one.
    // The paused clock auto-advances while the test waits, so "at once" is the clock not moving.
    let opened = tokio::time::Instant::now();
    scheduler.start(db.clone());
    let first = rx.recv().await.expect("the open tick");
    assert_eq!(
        tokio::time::Instant::now(),
        opened,
        "the open tick runs at open, not a period later"
    );
    assert_eq!(fired_ids(&first), ["rem_missed"]);
    assert_eq!(first.pending, 1);

    // A minute later the next one is due.
    now.store(ms("2026-03-20T09:01:00Z"), Ordering::SeqCst);
    tokio::time::advance(TICK).await;
    let second = rx.recv().await.expect("the minute tick");
    assert_eq!(fired_ids(&second), ["rem_next"]);
    assert_eq!(second.pending, 0);

    // Closed: no tick runs.
    scheduler.stop();
    tokio::time::advance(TICK * 5).await;
    assert!(
        rx.try_recv().is_err(),
        "a stopped scheduler reports nothing"
    );

    // Restart: the open tick fires nothing again and sets the badge to zero.
    scheduler.start(db.clone());
    let reopened = rx.recv().await.expect("the open tick after a restart");
    assert!(reopened.fired.is_empty());
    assert_eq!(reopened.pending, 0);
    scheduler.stop();
    assert_eq!(inbox_count(&db), 2, "one inbox item per reminder");
}

#[test]
fn an_idle_tick_reports_zero_and_files_nothing() {
    let db = open("idle");
    let report = reminders::tick(&db, ms("2026-03-20T09:00:00Z")).expect("tick");
    assert_eq!(
        report,
        TickReport {
            fired: Vec::new(),
            repeated: Vec::new(),
            calendar_alerts: Vec::new(),
            pending: 0,
            notifications_enabled: true,
        }
    );
    // A future reminder is pending but not due.
    seed(&db, "rem_future", "2026-03-21T09:00:00.000Z");
    let report = reminders::tick(&db, ms("2026-03-20T09:00:00Z")).expect("tick");
    assert!(report.fired.is_empty());
    assert_eq!(report.pending, 1);
    assert_eq!(inbox_count(&db), 0);
}

fn due(
    target_type: &str,
    title: Option<&str>,
    note: Option<&str>,
    highlight: Option<&str>,
) -> DueReminder {
    DueReminder {
        reminder: Reminder {
            id: "rem_x".to_owned(),
            target_type: target_type.to_owned(),
            target_id: "target".to_owned(),
            remind_at: "2026-03-20T09:00:00.000Z".to_owned(),
            title: title.map(str::to_owned),
            note: note.map(str::to_owned),
            highlight_text: highlight.map(str::to_owned),
            status: "pending".to_owned(),
            dismissed_at: None,
            snoozed_until: None,
            anchor_id: None,
            highlight_start: None,
            highlight_end: None,
            created_at_ms: None,
            modified_at_ms: None,
            fired_at_ms: None,
            triggered_at_ms: None,
        },
        fire_at: "2026-03-20T09:00:00.000Z".to_owned(),
        fire_at_ms: 0,
        target_title: None,
        target_exists: false,
        target_completed: false,
        target_due_date: None,
        target_due_time: None,
        target_project: None,
    }
}

#[test]
fn notification_text_follows_show_desktop_notification() {
    assert_eq!(
        notice_text(
            "en",
            &due("task", Some("Pay rent"), Some("before noon"), None)
        ),
        ("\u{1F514} Pay rent".to_owned(), "before noon".to_owned())
    );
    // The target's name leads; the reminder's own title moves to the body (#7200).
    let titled = DueReminder {
        target_title: Some("Pay rent".to_owned()),
        ..due("task", Some("Heads up"), Some("before noon"), None)
    };
    assert_eq!(
        notice_text("en", &titled),
        (
            "\u{1F514} Pay rent".to_owned(),
            "Heads up\nbefore noon".to_owned()
        )
    );
    // A task's due date and project lead the body (#7200).
    let scheduled = DueReminder {
        target_title: Some("Pay rent".to_owned()),
        target_due_date: Some("2026-12-08".to_owned()),
        target_due_time: Some("14:00".to_owned()),
        target_project: Some("Home".to_owned()),
        ..due("task", Some("Heads up"), None, None)
    };
    assert_eq!(
        notice_text("en", &scheduled).1,
        "Due Tue, Dec 8, 2:00 PM \u{b7} Home\nHeads up"
    );
    let undated = DueReminder {
        target_title: Some("Pay rent".to_owned()),
        target_project: Some("Home".to_owned()),
        ..due("task", None, None, None)
    };
    assert_eq!(notice_text("en", &undated).1, "Home");
    let untitled = DueReminder {
        target_title: Some("Pay rent".to_owned()),
        ..due("task", None, None, None)
    };
    assert_eq!(
        notice_text("en", &untitled),
        ("\u{1F514} Pay rent".to_owned(), "Task reminder".to_owned())
    );
    assert_eq!(
        notice_text("en", &due("task", None, None, None)),
        ("\u{1F514} Reminder".to_owned(), "Task reminder".to_owned())
    );
    assert_eq!(
        notice_text("en", &due("canvas", Some(""), Some(""), None)).1,
        "Reminder due"
    );
    let long = "x".repeat(120);
    assert_eq!(
        notice_text("en", &due("highlight", None, Some("ignored"), Some(&long))).1,
        format!("\"{}...\"", "x".repeat(100))
    );
    assert_eq!(
        notice_text("en", &due("highlight", None, None, Some("short"))).1,
        "\"short\""
    );
}

/// Two ticks racing on one database (a loop restarted while the old one still ran) file one
/// inbox item per reminder.
#[test]
fn two_ticks_at_the_same_instant_fire_once() {
    let db = open("race");
    seed(&db, "rem_once", "2026-03-20T08:00:00.000Z");
    let at = ms("2026-03-20T09:00:00Z");
    let results: Arc<Mutex<Vec<usize>>> = Arc::default();
    let threads: Vec<_> = (0..2)
        .map(|_| {
            let (db, results) = (db.clone(), results.clone());
            std::thread::spawn(move || {
                let report = reminders::tick(&db, at).expect("tick");
                results.lock().expect("lock").push(report.fired.len());
            })
        })
        .collect();
    for thread in threads {
        thread.join().expect("join");
    }
    let total: usize = results.lock().expect("lock").iter().sum();
    assert_eq!(total, 1);
    assert_eq!(inbox_count(&db), 1);
}

#[test]
fn tick_reads_reminder_settings_repeats_and_fires_calendar_alerts_with_zero_pending() {
    let db = open("settings-and-calendar");
    let created = ms("2026-03-20T08:00:00Z");
    seed(&db, "rem_1", "2026-03-20T09:00:00.000Z");
    db.call_blocking(move |conn| {
        settings::set(
            conn,
            "reminders.notificationsEnabled",
            json!(false),
            "device-a",
            created,
        )?;
        settings::set(
            conn,
            "reminders.repeatIntervalMinutes",
            json!(15),
            "device-a",
            created,
        )?;
        create_event(
            conn,
            &NewEvent {
                title: "Launch sync".to_owned(),
                location: Some("Zoom".to_owned()),
                start_at: "2026-03-20T10:00:00.000Z".to_owned(),
                end_at: Some("2026-03-20T10:30:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                reminders: Some(json!({
                    "useDefault": false,
                    "overrides": [{ "method": "popup", "minutes": 15 }]
                })),
                ..NewEvent::default()
            },
            "device-a",
            created,
        )?;
        Ok(())
    })
    .expect("seed settings and event");

    let zone = FixedZone(0);
    let first = reminders::tick_in_zone(&db, ms("2026-03-20T09:00:00Z"), &zone, "UTC", None)
        .expect("tick 1");
    assert!(!first.notifications_enabled);
    assert_eq!(fired_ids(&first), ["rem_1"]);
    assert!(first.repeated.is_empty());
    assert!(first.calendar_alerts.is_empty());

    // 15 minutes later: reminder repeats without creating another inbox item.
    let second = reminders::tick_in_zone(&db, ms("2026-03-20T09:15:00Z"), &zone, "UTC", None)
        .expect("tick 2");
    assert!(second.fired.is_empty());
    assert_eq!(second.repeated.len(), 1);
    assert_eq!(second.repeated[0].reminder.id, "rem_1");
    assert_eq!(inbox_count(&db), 1);

    // At 09:45 (with pending == 0): calendar event alert fires without creating an inbox item.
    let third = reminders::tick_in_zone(&db, ms("2026-03-20T09:45:00Z"), &zone, "UTC", None)
        .expect("tick 3");
    assert_eq!(third.pending, 0);
    assert_eq!(third.calendar_alerts.len(), 1);
    assert_eq!(third.calendar_alerts[0].title, "Launch sync");
    assert_eq!(inbox_count(&db), 1);
}

#[test]
fn calendar_alert_and_test_notice_text_format_cleanly() {
    let alert = CalendarEventAlert {
        alert_key: "event:e1:2026-03-20T10:00:00.000Z:15".to_owned(),
        source_type: "event".to_owned(),
        event_id: "e1".to_owned(),
        title: "Design review".to_owned(),
        start_at: "2026-03-20T10:00:00.000Z".to_owned(),
        end_at: Some("2026-03-20T11:00:00.000Z".to_owned()),
        is_all_day: false,
        location: Some("Room 4".to_owned()),
        minutes_before: 15,
        is_repeat: false,
    };
    let (title, body) = calendar_alert_notice_text("en", &alert);
    assert_eq!(title, "\u{1F514} Design review");
    assert!(body.contains("15 min"), "body={body}");
    assert!(body.contains("Room 4"), "body={body}");

    let (test_title, test_body) = test_reminder_notice_text("en");
    assert!(!test_title.is_empty());
    assert!(!test_body.is_empty());
}

#[test]
fn named_zone_cache_hits_on_repeated_ticks_and_matches_chrono_tz_across_dst() {
    use chrono::{Offset, TimeZone as _};
    use memry_core::domain::calendar_items::zone::LocalZone;
    use memry_desktop::tasks::zone_cache;

    let db = open("tz-cache-dst");
    let zones = [
        (
            "America/New_York",
            "2026-03-08T07:00:00.000Z",
            "2026-11-01T06:00:00.000Z",
        ),
        (
            "Europe/Berlin",
            "2026-03-29T01:00:00.000Z",
            "2026-10-25T01:00:00.000Z",
        ),
        (
            "Australia/Sydney",
            "2026-04-04T16:00:00.000Z",
            "2026-10-03T16:00:00.000Z",
        ),
        (
            "Pacific/Chatham",
            "2025-09-27T14:00:00.000Z",
            "2026-04-04T14:00:00.000Z",
        ),
        (
            "Asia/Tokyo",
            "2026-06-01T00:00:00.000Z",
            "2026-12-01T00:00:00.000Z",
        ),
    ];
    let created = ms("2025-01-01T00:00:00.000Z");
    db.call_blocking(move |conn| {
        for (idx, (tz, _, _)) in zones.iter().enumerate() {
            create_event(
                conn,
                &NewEvent {
                    title: format!("Recurring {idx}"),
                    start_at: "2025-01-06T09:00:00.000Z".to_owned(),
                    end_at: Some("2025-01-06T10:00:00.000Z".to_owned()),
                    timezone: (*tz).to_owned(),
                    recurrence_rule: Some(json!({ "rrule": "FREQ=WEEKLY" })),
                    reminders: Some(json!({
                        "useDefault": false,
                        "overrides": [{ "method": "popup", "minutes": 10 }]
                    })),
                    ..NewEvent::default()
                },
                "device-a",
                created,
            )?;
        }
        Ok(())
    })
    .expect("seed recurring series");

    let tick_at = ms("2026-03-08T04:00:00.000Z");
    let zone = FixedZone(0);
    // Warm up once, then verify the next minute tick hits the cache with zero misses.
    reminders::tick_in_zone(&db, tick_at, &zone, "UTC", None).expect("tick 1");
    let (hits_before, misses_before) = zone_cache::cache_stats();
    reminders::tick_in_zone(&db, tick_at + 60_000, &zone, "UTC", None).expect("tick 2");
    let (hits_after, misses_after) = zone_cache::cache_stats();
    assert_eq!(
        misses_after, misses_before,
        "repeated minute tick must not rebuild cached TZ tables"
    );
    assert!(
        hits_after >= hits_before + zones.len(),
        "expected >= {} cache hits, got {}",
        zones.len(),
        hits_after - hits_before
    );

    // Verify exact millisecond offset equivalence with chrono_tz across spring-forward & fall-back.
    let until = ms("2027-06-01T00:00:00.000Z");
    for (name, spring_iso, autumn_iso) in zones {
        let cached = zone_cache::cached_zone_from_epoch(name, until).expect("cached zone");
        let tz: chrono_tz::Tz = name.parse().expect("chrono_tz");
        for pivot in [ms(spring_iso), ms(autumn_iso)] {
            for delta in [-86_400_000_i64, -3_600_000, -1, 0, 1, 3_600_000, 86_400_000] {
                let sample = pivot + delta;
                let expected = tz.timestamp_millis_opt(sample).single().map_or(0, |at| {
                    i64::from(at.offset().fix().local_minus_utc()) * 1000
                });
                assert_eq!(
                    cached.offset_ms(sample),
                    expected,
                    "offset mismatch for {name} at {sample}"
                );
            }
        }
    }
}

#[test]
fn idle_tick_completes_on_read_pool_without_blocking_on_writer_lock() {
    let db = open("idle-read-pool");
    seed(&db, "rem_future", "2026-12-20T09:00:00.000Z");
    let (writer_locked_tx, writer_locked_rx) = std::sync::mpsc::channel();
    let (tick_done_tx, tick_done_rx) = std::sync::mpsc::channel();

    let writer_db = db.clone();
    let holder = std::thread::spawn(move || {
        writer_db
            .call_blocking(move |conn| {
                let tx = conn.unchecked_transaction().expect("tx");
                writer_locked_tx.send(()).expect("signal locked");
                tick_done_rx
                    .recv_timeout(std::time::Duration::from_secs(10))
                    .expect("idle tick must complete without waiting on writer lock");
                tx.commit().expect("commit");
                Ok(())
            })
            .expect("writer hold");
    });

    writer_locked_rx.recv().expect("writer locked");
    let report = reminders::tick_in_zone(
        &db,
        ms("2026-03-20T09:00:00.000Z"),
        &FixedZone(0),
        "UTC",
        None,
    )
    .expect("idle tick");
    tick_done_tx.send(()).expect("release writer");
    holder.join().expect("join writer");

    assert!(report.fired.is_empty());
    assert!(report.repeated.is_empty());
    assert!(report.calendar_alerts.is_empty());
    assert_eq!(report.pending, 1);
}
