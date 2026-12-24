//! The macOS Calendar bridge (#3546 29h) against a fake helper: a shell script that speaks the
//! helper's line protocol and records each start and request, so the bridge runs on every Unix
//! leg without EventKit or a permission prompt. The real helper's prompt is a live check on a
//! signed build.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::Duration;

use memry_desktop::calendar_providers::eventkit::{
    AccessError, AuthorizationStatus, Bridge, BridgeError, EventKit, Load, REQUEST_TIMEOUT,
};

struct Fake {
    dir: tempfile::TempDir,
    helper: PathBuf,
}

impl Fake {
    /// A helper whose `case "$method"` arms are `cases`; `$id` is the request id.
    fn new(cases: &str) -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let helper = dir.path().join("memry-eventkit");
        let script = format!(
            r#"#!/bin/sh
dir="$(dirname "$0")"
echo start >> "$dir/starts"
printf '%s\n' '{{"event":"ready","protocol":1}}'
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$dir/requests"
  id=$(printf '%s' "$line" | sed -n 's/^{{"id":\([0-9]*\),.*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([A-Za-z]*\)".*/\1/p')
  case "$method" in
{cases}
  esac
done
"#
        );
        std::fs::write(&helper, script).expect("write the fake helper");
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        Self { dir, helper }
    }

    fn bridge(&self) -> Bridge {
        Bridge::new(self.helper.clone(), REQUEST_TIMEOUT)
    }

    fn read(&self, name: &str) -> Vec<String> {
        std::fs::read_to_string(self.dir.path().join(name))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    fn starts(&self) -> usize {
        self.read("starts").len()
    }
}

fn answer(method: &str, json: &str) -> String {
    format!("    {method}) printf '{{\"id\":%s,{json}}}\\n' \"$id\" ;;\n")
}

#[tokio::test]
async fn statuses_parse_and_an_unknown_answer_reads_as_denied() {
    for (raw, status) in [
        ("not_determined", AuthorizationStatus::NotDetermined),
        ("restricted", AuthorizationStatus::Restricted),
        ("denied", AuthorizationStatus::Denied),
        ("write_only", AuthorizationStatus::WriteOnly),
        ("full_access", AuthorizationStatus::FullAccess),
        ("authorized_someday", AuthorizationStatus::Denied),
    ] {
        let fake = Fake::new(&answer(
            "authorizationStatus",
            &format!(r#""result":"{raw}""#),
        ));
        assert_eq!(
            fake.bridge().authorization_status().await,
            Ok(status),
            "{raw}"
        );
    }
}

#[tokio::test]
async fn requests_carry_id_method_and_params_one_line_each() {
    let fake = Fake::new(
        &(answer("authorizationStatus", r#""result":"full_access""#)
            + &answer("listEvents", r#""result":[]"#)),
    );
    let bridge = fake.bridge();
    bridge.authorization_status().await.unwrap();
    let ids = ["cal-1".to_owned()];
    let events = bridge
        .list_events(&ids, "2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z")
        .await
        .unwrap();
    assert!(events.is_empty());
    assert_eq!(
        fake.read("requests"),
        [
            r#"{"id":1,"method":"authorizationStatus","params":{}}"#,
            r#"{"id":2,"method":"listEvents","params":{"calendarIds":["cal-1"],"start":"2026-01-01T00:00:00.000Z","end":"2026-02-01T00:00:00.000Z"}}"#,
        ]
    );
}

#[tokio::test]
async fn no_calendar_ids_ask_the_helper_nothing() {
    let fake = Fake::new("");
    assert_eq!(
        fake.bridge().list_events(&[], "a", "b").await,
        Ok(Vec::new())
    );
    assert_eq!(fake.starts(), 0);
}

#[tokio::test]
async fn calendars_and_events_map_like_electron() {
    let calendars = r##""result":[{"id":"c1","title":"Work","color":"#ff0000","type":"caldav","allowsModifications":true,"sourceId":"s1","sourceTitle":"iCloud","sourceType":"caldav"},{"id":"c2","title":""},{"title":"no id"},"junk"]"##;
    let events = r#""result":[{"calendarId":"c1","eventId":"e1","title":"Standup","isAllDay":false,"start":"2026-01-05T09:00:00.000Z","end":"2026-01-05T09:15:00.000Z","timeZone":"Europe/Istanbul","status":"tentative","isRecurring":true,"alarmMinutes":[10,"x",-5],"attendees":[{"name":"A","email":"a@example.com","status":"accepted","role":"required","type":"person","isCurrentUser":true},7],"organizer":{"name":"B"},"recurrenceRule":"FREQ=DAILY"},{"calendarId":"c1","status":"weird"},{"title":"orphan"}]"#;
    let fake = Fake::new(&(answer("listCalendars", calendars) + &answer("listEvents", events)));
    let bridge = fake.bridge();

    let calendars = bridge.list_calendars().await.unwrap();
    assert_eq!(calendars.len(), 2, "an entry without an id is dropped");
    assert_eq!(calendars[0].title, "Work");
    assert_eq!(calendars[0].color.as_deref(), Some("#ff0000"));
    assert!(calendars[0].allows_modifications);
    assert_eq!(
        calendars[1].title, "c2",
        "an empty title falls back to the id"
    );
    assert_eq!(calendars[1].r#type, "unknown");
    assert!(!calendars[1].allows_modifications);

    let events = bridge
        .list_events(&["c1".to_owned()], "a", "b")
        .await
        .unwrap();
    assert_eq!(events.len(), 2, "an event without a calendar id is dropped");
    let standup = &events[0];
    assert_eq!(standup.title, "Standup");
    assert_eq!(standup.status, "tentative");
    assert!(standup.is_recurring);
    assert_eq!(standup.alarm_minutes, [10.0, -5.0]);
    assert_eq!(standup.attendees.len(), 1);
    assert_eq!(standup.attendees[0].email.as_deref(), Some("a@example.com"));
    assert!(standup.attendees[0].is_current_user);
    let organizer = standup.organizer.as_ref().unwrap();
    assert_eq!(organizer.name.as_deref(), Some("B"));
    assert_eq!(
        (organizer.status.as_str(), organizer.role.as_str()),
        ("pending", "unknown")
    );
    assert_eq!(standup.recurrence_rule.as_deref(), Some("FREQ=DAILY"));
    let bare = &events[1];
    assert_eq!(
        (
            bare.title.as_str(),
            bare.status.as_str(),
            bare.availability.as_str()
        ),
        ("", "none", "not_supported")
    );
    assert!(bare.organizer.is_none());
}

#[tokio::test]
async fn a_helper_error_keeps_its_code_and_message() {
    let fake = Fake::new(
        &(answer(
            "listCalendars",
            r#""error":{"code":"not_authorized","message":"denied"}"#,
        ) + &answer("listEvents", r#""error":{"message":"odd"}"#)),
    );
    let bridge = fake.bridge();
    let error = bridge.list_calendars().await.unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.message.as_str()),
        ("not_authorized", "denied")
    );
    let error = bridge
        .list_events(&["c".to_owned()], "a", "b")
        .await
        .unwrap_err();
    assert_eq!(error.code, "helper_error");
}

#[tokio::test]
async fn unreadable_lines_are_skipped_and_changed_reaches_subscribers() {
    let fake = Fake::new(
        "    authorizationStatus) echo 'not json'; echo '{\"event\":\"changed\"}'; printf '{\"id\":%s,\"result\":\"full_access\"}\\n' \"$id\" ;;\n",
    );
    let bridge = fake.bridge();
    let mut changed = bridge.subscribe_changed().await;
    assert_eq!(
        fake_starts_after(&fake, &bridge).await,
        1,
        "subscribing started the helper"
    );
    // Lines are read in order, so the change was delivered before the reply.
    assert!(changed.try_recv().is_ok());
}

async fn fake_starts_after(fake: &Fake, bridge: &Bridge) -> usize {
    assert_eq!(
        bridge.authorization_status().await,
        Ok(AuthorizationStatus::FullAccess)
    );
    fake.starts()
}

#[tokio::test]
async fn an_exit_fails_the_call_in_flight_and_the_next_call_respawns() {
    let fake = Fake::new(
        &("    listCalendars) exit 3 ;;\n".to_owned()
            + &answer("authorizationStatus", r#""result":"denied""#)),
    );
    let bridge = fake.bridge();
    let error = bridge.list_calendars().await.unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.message.as_str()),
        ("helper_exited", "code 3")
    );
    assert_eq!(
        bridge.authorization_status().await,
        Ok(AuthorizationStatus::Denied)
    );
    assert_eq!(fake.starts(), 2);
}

#[tokio::test]
async fn only_the_permission_request_outlasts_the_timeout() {
    let fake = Fake::new(
        "    authorizationStatus) sleep 1; printf '{\"id\":%s,\"result\":\"denied\"}\\n' \"$id\" ;;\n    requestFullAccess) sleep 1; printf '{\"id\":%s,\"result\":\"full_access\"}\\n' \"$id\" ;;\n",
    );
    let bridge = Bridge::new(fake.helper.clone(), Duration::from_millis(100));
    let error = bridge.authorization_status().await.unwrap_err();
    assert_eq!(
        error,
        BridgeError {
            code: "timeout".to_owned(),
            message: "authorizationStatus".to_owned()
        }
    );
    // The user may leave the dialog open for as long as they like.
    assert_eq!(
        bridge.request_full_access().await,
        Ok(AuthorizationStatus::FullAccess)
    );
}

#[tokio::test]
async fn a_missing_helper_is_unavailable_and_a_disposed_bridge_refuses() {
    let fake = Fake::new(&answer("authorizationStatus", r#""result":"denied""#));
    let missing = Bridge::new(fake.dir.path().join("nope"), REQUEST_TIMEOUT);
    assert_eq!(
        missing.authorization_status().await.unwrap_err().code,
        "helper_unavailable"
    );

    let bridge = fake.bridge();
    bridge.authorization_status().await.unwrap();
    bridge.dispose().await;
    assert_eq!(
        bridge.authorization_status().await.unwrap_err().code,
        "disposed"
    );
    assert_eq!(fake.starts(), 1);
}

#[tokio::test]
async fn dispose_stops_the_helper() {
    let fake = Fake::new(
        "    authorizationStatus) echo $$ > \"$dir/pid\"; printf '{\"id\":%s,\"result\":\"denied\"}\\n' \"$id\" ;;\n",
    );
    let bridge = fake.bridge();
    bridge.authorization_status().await.unwrap();
    let pid = fake.read("pid").concat();
    assert!(running(&pid), "the helper runs before dispose");

    bridge.dispose().await;
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while running(&pid) {
        assert!(
            std::time::Instant::now() < deadline,
            "the helper {pid} outlived dispose"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A zombie has stopped; only its parent has yet to reap it.
fn running(pid: &str) -> bool {
    let ps = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", pid])
        .output()
        .expect("run ps");
    let stat = String::from_utf8_lossy(&ps.stdout);
    !stat.trim().is_empty() && !stat.trim_start().starts_with('Z')
}

#[tokio::test]
async fn off_macos_nothing_is_spawned_and_access_is_unsupported_platform() {
    let fake = Fake::new(&answer("authorizationStatus", r#""result":"full_access""#));
    for os in ["windows", "linux"] {
        let eventkit = EventKit::new(os, fake.helper.clone());
        assert!(matches!(eventkit.load().await, Load::UnsupportedPlatform));
        assert_eq!(
            eventkit.request_access().await,
            Err(AccessError::UnsupportedPlatform)
        );
        assert_eq!(
            AccessError::UnsupportedPlatform.as_str(),
            "unsupported_platform"
        );
    }
    assert_eq!(fake.starts(), 0);
}

#[tokio::test]
async fn a_missing_helper_on_macos_is_unavailable_until_it_appears() {
    let fake = Fake::new(&answer("authorizationStatus", r#""result":"full_access""#));
    let later = fake.dir.path().join("bin").join("memry-eventkit");
    let eventkit = EventKit::new("macos", later.clone());
    assert_eq!(
        eventkit.request_access().await,
        Err(AccessError::Unavailable)
    );
    std::fs::create_dir_all(later.parent().unwrap()).unwrap();
    std::fs::copy(&fake.helper, &later).unwrap();
    assert_eq!(
        eventkit.request_access().await,
        Ok(AuthorizationStatus::FullAccess)
    );
}

#[tokio::test]
async fn access_prompts_only_when_never_answered() {
    let undecided = Fake::new(
        &(answer("authorizationStatus", r#""result":"not_determined""#)
            + &answer("requestFullAccess", r#""result":"denied""#)),
    );
    let eventkit = EventKit::new("macos", undecided.helper.clone());
    assert_eq!(
        eventkit.request_access().await,
        Ok(AuthorizationStatus::Denied)
    );
    assert_eq!(
        methods(&undecided),
        ["authorizationStatus", "requestFullAccess"]
    );

    for answered in ["denied", "restricted", "write_only", "full_access"] {
        // The prompt arm answers too, so a call past the guard fails here instead of hanging.
        let fake = Fake::new(
            &(answer("authorizationStatus", &format!(r#""result":"{answered}""#))
                + &answer("requestFullAccess", &format!(r#""result":"{answered}""#))),
        );
        let eventkit = EventKit::new("macos", fake.helper.clone());
        assert!(eventkit.request_access().await.is_ok());
        assert_eq!(methods(&fake), ["authorizationStatus"], "{answered}");
    }
}

#[tokio::test]
async fn access_failures_map_to_the_panel_codes() {
    let refused = Fake::new(&answer(
        "authorizationStatus",
        r#""error":{"code":"not_authorized","message":"x"}"#,
    ));
    let eventkit = EventKit::new("macos", refused.helper.clone());
    assert_eq!(
        eventkit.request_access().await,
        Err(AccessError::PermissionDenied)
    );

    let crashed = Fake::new("    authorizationStatus) exit 1 ;;\n");
    let eventkit = EventKit::new("macos", crashed.helper.clone());
    assert_eq!(
        eventkit.request_access().await,
        Err(AccessError::Unavailable)
    );

    let odd = Fake::new(&answer(
        "authorizationStatus",
        r#""error":{"code":"internal","message":"x"}"#,
    ));
    let eventkit = EventKit::new("macos", odd.helper.clone());
    assert_eq!(eventkit.request_access().await, Err(AccessError::Failed));
    assert_eq!(AccessError::Failed.as_str(), "sync_failed");
}

fn methods(fake: &Fake) -> Vec<String> {
    fake.read("requests")
        .iter()
        .map(|line| {
            let value: serde_json::Value = serde_json::from_str(line).unwrap();
            value["method"].as_str().unwrap().to_owned()
        })
        .collect()
}

#[test]
fn the_helper_sits_beside_the_app_binary() {
    assert_eq!(
        EventKit::beside(std::path::Path::new(
            "/Applications/MemryNote.app/Contents/MacOS/MemryNote"
        )),
        PathBuf::from("/Applications/MemryNote.app/Contents/MacOS/memry-eventkit")
    );
}

// The "This Mac" provider over a real vault (`eventkit-provider.test.ts`): the fake helper answers
// from files the test rewrites, and every row lands in the core's device-local store.

mod mirror {
    use std::sync::Arc;

    use memry_core::api::calendar::VaultCalendar;
    use memry_core::domain::calendar_items::device_sources::DeviceSource;
    use memry_core::seams::secure_store::SecureStore;
    use memry_desktop::calendar_providers::caldav_discover::ConnectCode;
    use memry_desktop::calendar_providers::eventkit::EventKit;
    use memry_desktop::calendar_providers::eventkit::apple::AppleCalendar;
    use memry_desktop::calendar_providers::eventkit::mirror::{ACCOUNT_SOURCE_ID, PROVIDER};
    use memry_desktop::calendar_providers::provider_status::ReconnectReason;
    use memry_desktop::registry::{AppConfig, VaultRegistry};
    use memry_desktop::session::{OpenSource, OpenVault, Session};

    use super::Fake;
    use crate::device_key::with_device_key;

    const CASES: &str = r#"    authorizationStatus) printf '{"id":%s,"result":"%s"}\n' "$id" "$(cat "$dir/status")" ;;
    requestFullAccess) cat "$dir/grant" > "$dir/status"; printf '{"id":%s,"result":"%s"}\n' "$id" "$(cat "$dir/status")" ;;
    listCalendars) [ -f "$dir/slow" ] && sleep 2; printf '{"id":%s,"result":%s}\n' "$id" "$(cat "$dir/calendars")" ;;
    listEvents) [ -f "$dir/crash" ] && exit 1; printf '{"id":%s,"result":%s}\n' "$id" "$(cat "$dir/events")" ;;
"#;
    const WORK: &str = "apple-eventkit:cal-work";
    const HOME: &str = "apple-eventkit:cal-home";

    struct Rig {
        _dir: tempfile::TempDir,
        fake: Fake,
        open: OpenVault,
        store: Arc<dyn SecureStore>,
        apple: Arc<AppleCalendar>,
    }

    impl Rig {
        async fn new(os: &'static str) -> Self {
            Self::build(os, false).await
        }

        /// macOS, with no helper beside the app.
        async fn missing_helper() -> Self {
            Self::build("macos", true).await
        }

        async fn build(os: &'static str, missing: bool) -> Self {
            let fake = Fake::new(CASES);
            let helper = if missing {
                fake.dir.path().join("absent").join("memry-eventkit")
            } else {
                fake.helper.clone()
            };
            let rig_dir = tempfile::tempdir().unwrap();
            std::fs::create_dir_all(rig_dir.path().join("app")).unwrap();
            let vault = rig_dir.path().join("vault");
            std::fs::create_dir_all(&vault).unwrap();
            let config = AppConfig::load(rig_dir.path().join("app").join("memry-config.json"));
            let session = Session::new(VaultRegistry::new(Arc::new(config)));
            let open = tokio::task::spawn_blocking(move || {
                session.open(&vault, OpenSource::Select).unwrap().vault
            })
            .await
            .unwrap();
            let store = with_device_key();
            let apple = AppleCalendar::new(
                Arc::new(EventKit::new(os, helper)),
                store.clone(),
                Arc::new(|_| {}),
                tokio::runtime::Handle::current(),
            );
            let rig = Self {
                _dir: rig_dir,
                fake,
                open,
                store,
                apple,
            };
            rig.set("status", "full_access");
            rig.set("grant", "full_access");
            rig.set(
                "calendars",
                r##"[{"id":"cal-work","title":"Work","color":"#ff0000","type":"caldav","sourceTitle":"iCloud"},{"id":"cal-home","title":"Home","type":"local"}]"##,
            );
            rig.set_events(&[("cal-work", "standup"), ("cal-home", "dinner")]);
            rig
        }

        fn set(&self, name: &str, value: &str) {
            std::fs::write(self.fake.dir.path().join(name), value).unwrap();
        }

        /// One timed event today per `(calendar, external id)`, plus a cancelled one.
        fn set_events(&self, events: &[(&str, &str)]) {
            let day = chrono::Utc::now().format("%Y-%m-%d");
            let mut list: Vec<String> = events
                .iter()
                .map(|(calendar, id)| {
                    format!(
                        r#"{{"calendarId":"{calendar}","externalId":"{id}","title":"{id}","start":"{day}T09:00:00.000Z","end":"{day}T09:30:00.000Z","status":"confirmed","alarmMinutes":[10]}}"#
                    )
                })
                .collect();
            list.push(format!(
                r#"{{"calendarId":"cal-work","externalId":"gone","title":"x","start":"{day}T10:00:00.000Z","status":"canceled"}}"#
            ));
            self.set("events", &format!("[{}]", list.join(",")));
        }

        fn calendar(&self) -> Arc<VaultCalendar> {
            self.open.vault.calendar(self.store.clone()).unwrap()
        }

        async fn rows(&self) -> Vec<DeviceSource> {
            let calendar = self.calendar();
            tokio::task::spawn_blocking(move || {
                calendar.device_sources(PROVIDER.to_owned()).unwrap()
            })
            .await
            .unwrap()
        }

        async fn row(&self, id: &str) -> Option<DeviceSource> {
            self.rows().await.into_iter().find(|row| row.id == id)
        }

        async fn count(&self, sql: &'static str) -> i64 {
            let db = self.open.vault.db_handle();
            tokio::task::spawn_blocking(move || {
                db.call_blocking(move |conn| Ok(conn.query_row(sql, [], |r| r.get(0)).unwrap()))
                    .unwrap()
            })
            .await
            .unwrap()
        }

        async fn events(&self, source: &'static str) -> i64 {
            let sql: &'static str = match source {
                WORK => {
                    "SELECT COUNT(*) FROM calendar_local_events WHERE source_id = 'apple-eventkit:cal-work'"
                }
                HOME => {
                    "SELECT COUNT(*) FROM calendar_local_events WHERE source_id = 'apple-eventkit:cal-home'"
                }
                _ => "SELECT COUNT(*) FROM calendar_local_events",
            };
            self.count(sql).await
        }

        /// Rows queued for any device, or written to the synced store.
        async fn shared(&self) -> (i64, i64) {
            (
                self.count("SELECT COUNT(*) FROM outbox").await,
                self.count("SELECT COUNT(*) FROM sync_items").await,
            )
        }

        async fn select(&self, id: &str, selected: bool) {
            let (calendar, id) = (self.calendar(), id.to_owned());
            tokio::task::spawn_blocking(move || {
                calendar.set_source_selected(id, selected).unwrap()
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn connect_and_refresh_mirror_calendars_and_events_on_this_device_only() {
        let rig = Rig::new("macos").await;
        let before = rig.shared().await;

        assert_eq!(rig.apple.connect(&rig.open).await.unwrap(), None);
        let ids: Vec<String> = rig.rows().await.into_iter().map(|row| row.id).collect();
        assert_eq!(ids, [ACCOUNT_SOURCE_ID, HOME, WORK]);
        let work = rig.row(WORK).await.unwrap();
        assert_eq!(
            (work.title.as_str(), work.color.as_deref(), work.is_selected),
            ("Work", Some("#ff0000"), true)
        );
        assert_eq!(work.sync_status, "ok", "the read is recorded");
        assert_eq!(
            (rig.events(WORK).await, rig.events(HOME).await),
            (1, 1),
            "the cancelled one is dropped"
        );
        let status = rig.apple.status(&rig.open).await.unwrap();
        assert!(status.connected && status.has_local_auth);
        assert_eq!((status.calendars.total, status.calendars.selected), (2, 2));
        assert!(status.last_synced_at.is_some());

        // Calendar.app drops Home and an event moves on: a refresh follows both.
        rig.set(
            "calendars",
            r#"[{"id":"cal-work","title":"Work renamed","type":"caldav"}]"#,
        );
        rig.set_events(&[("cal-work", "retro"), ("cal-work", "planning")]);
        assert_eq!(rig.apple.refresh(&rig.open).await.unwrap(), None);
        assert!(
            rig.row(HOME).await.is_none(),
            "a calendar gone from Calendar.app leaves"
        );
        assert_eq!(rig.row(WORK).await.unwrap().title, "Work renamed");
        assert_eq!((rig.events(WORK).await, rig.events("all").await), (2, 2));

        assert_eq!(rig.shared().await, before, "nothing is queued or synced");
    }

    #[tokio::test]
    async fn disconnect_removes_every_row_and_event_from_this_device() {
        let rig = Rig::new("macos").await;
        let before = rig.shared().await;
        assert_eq!(rig.apple.connect(&rig.open).await.unwrap(), None);
        assert_eq!(rig.events("all").await, 2);

        rig.apple.disconnect(&rig.open).await.unwrap();
        assert!(rig.rows().await.is_empty());
        assert_eq!(rig.events("all").await, 0);
        assert!(!rig.apple.status(&rig.open).await.unwrap().connected);
        // A refresh after a disconnect has nothing to read and writes nothing.
        assert_eq!(rig.apple.refresh(&rig.open).await.unwrap(), None);
        assert!(rig.rows().await.is_empty());
        assert_eq!(rig.shared().await, before);
    }

    #[tokio::test]
    async fn a_first_connect_without_read_access_saves_nothing_and_answers_why() {
        for (status, grant, code) in [
            ("denied", "denied", ConnectCode::PermissionDenied),
            (
                "restricted",
                "restricted",
                ConnectCode::PermissionRestricted,
            ),
            ("write_only", "write_only", ConnectCode::PermissionWriteOnly),
            // Never answered: the dialog shows, and its answer stands.
            ("not_determined", "denied", ConnectCode::PermissionDenied),
        ] {
            let rig = Rig::new("macos").await;
            rig.set("status", status);
            rig.set("grant", grant);
            let answer = rig.apple.connect(&rig.open).await.unwrap();
            assert_eq!(answer.as_deref(), Some(code.as_str()), "{status}");
            assert_eq!(ConnectCode::from_eventkit(code.as_str()), code);
            assert!(rig.rows().await.is_empty(), "{status}");
        }
        let undecided = Rig::new("macos").await;
        undecided.set("status", "not_determined");
        assert_eq!(
            undecided.apple.connect(&undecided.open).await.unwrap(),
            None
        );
        assert_eq!(
            undecided.events("all").await,
            2,
            "a granted dialog connects"
        );
    }

    #[tokio::test]
    async fn a_revoke_purges_the_mirror_and_keeps_the_calendars_and_choices() {
        let rig = Rig::new("macos").await;
        let before = rig.shared().await;
        rig.apple.connect(&rig.open).await.unwrap();
        rig.select(HOME, false).await;

        rig.set("status", "denied");
        assert_eq!(
            rig.apple.refresh(&rig.open).await.unwrap().as_deref(),
            Some("permission_denied")
        );
        assert_eq!(rig.events("all").await, 0);
        assert!(
            !rig.row(HOME).await.unwrap().is_selected,
            "the choice stays"
        );
        let account = rig.row(ACCOUNT_SOURCE_ID).await.unwrap();
        assert_eq!(account.last_error.as_deref(), Some("permission_denied"));
        let status = rig.apple.status(&rig.open).await.unwrap();
        assert_eq!(
            status.accounts[0].reconnect_reason,
            Some(ReconnectReason::Rejected)
        );
        assert!(!status.has_local_auth);

        // Access back in System Settings: the runner's check reads the window again.
        rig.set("status", "full_access");
        rig.apple.tick(&rig.open).await.unwrap();
        assert_eq!((rig.events(WORK).await, rig.events(HOME).await), (1, 0));
        assert_eq!(rig.row(ACCOUNT_SOURCE_ID).await.unwrap().last_error, None);

        // A revoke the runner's check sees purges too.
        rig.set("status", "write_only");
        rig.apple.tick(&rig.open).await.unwrap();
        assert_eq!(rig.events("all").await, 0);
        assert_eq!(
            rig.row(ACCOUNT_SOURCE_ID)
                .await
                .unwrap()
                .last_error
                .as_deref(),
            Some("permission_write_only")
        );
        assert_eq!(rig.shared().await, before);
    }

    #[tokio::test]
    async fn hide_drops_a_calendars_events_and_show_reads_them_again() {
        let rig = Rig::new("macos").await;
        let before = rig.shared().await;
        rig.apple.connect(&rig.open).await.unwrap();

        rig.select(WORK, false).await;
        assert_eq!(rig.events(WORK).await, 0);
        rig.apple.refresh(&rig.open).await.unwrap();
        assert_eq!(
            (rig.events(WORK).await, rig.events(HOME).await),
            (0, 1),
            "a hidden calendar is not read"
        );
        assert_eq!(
            rig.apple
                .status(&rig.open)
                .await
                .unwrap()
                .calendars
                .selected,
            1
        );

        rig.select(WORK, true).await;
        assert_eq!(rig.apple.sync_source(&rig.open, WORK).await, None);
        assert_eq!(rig.events(WORK).await, 1);
        assert_eq!(rig.shared().await, before);
    }

    #[tokio::test]
    async fn a_calendar_of_a_directly_connected_account_starts_hidden() {
        let rig = Rig::new("macos").await;
        rig.set(
            "calendars",
            r#"[{"id":"cal-work","title":"Work","type":"caldav","sourceTitle":"iCloud"}]"#,
        );
        // An iCloud CalDAV account connected directly in Memry, as its synced source row.
        let db = rig.open.vault.db_handle();
        tokio::task::spawn_blocking(move || {
            db.call_blocking(|conn| {
                conn.execute(
                    "INSERT INTO calendar_sources (id, provider, kind, account_id, remote_id, title,
                       is_primary, is_selected, is_memry_managed, sync_status, metadata,
                       created_at, modified_at)
                     VALUES ('caldav-account:x', 'caldav', 'account', 'x', 'x', 'me@icloud.com',
                       0, 1, 0, 'ok', '{\"preset\":\"icloud\"}', 0, 0)",
                    [],
                )
                .unwrap();
                Ok(())
            })
            .unwrap();
        })
        .await
        .unwrap();
        rig.apple.connect(&rig.open).await.unwrap();
        let work = rig.row(WORK).await.unwrap();
        assert!(!work.is_selected);
        assert!(
            work.metadata_json
                .unwrap()
                .contains(r#""connectedVia":"caldav""#)
        );
        assert_eq!(rig.events(WORK).await, 0);
    }

    #[tokio::test]
    async fn off_macos_connect_refuses_and_nothing_is_spawned_or_saved() {
        for os in ["windows", "linux"] {
            let rig = Rig::new(os).await;
            assert_eq!(
                rig.apple.connect(&rig.open).await.unwrap().as_deref(),
                Some(ConnectCode::UnsupportedPlatform.as_str())
            );
            assert_eq!(rig.apple.refresh(&rig.open).await.unwrap(), None);
            assert!(rig.rows().await.is_empty());
            assert_eq!(rig.fake.starts(), 0, "{os}");
        }
    }

    fn calls(rig: &Rig, method: &str) -> usize {
        rig.fake
            .read("requests")
            .iter()
            .filter(|line| line.contains(&format!(r#""method":"{method}""#)))
            .count()
    }

    #[tokio::test]
    async fn a_vault_reopen_reads_the_window_at_once_instead_of_after_fifteen_minutes() {
        let rig = Rig::new("macos").await;
        rig.apple.connect(&rig.open).await.unwrap();
        assert_eq!(rig.events(WORK).await, 1);

        // The vault closes; Calendar.app changes while it is closed; it opens again.
        rig.apple.stop();
        rig.set_events(&[("cal-work", "retro"), ("cal-work", "planning")]);
        rig.apple.tick(&rig.open).await.unwrap();
        assert_eq!(
            (rig.events(WORK).await, rig.events(HOME).await),
            (2, 0),
            "the reopened vault shows what Calendar.app has now"
        );
    }

    #[tokio::test]
    async fn a_reconnect_without_access_drops_the_mirror_and_keeps_the_calendars() {
        let rig = Rig::new("macos").await;
        rig.apple.connect(&rig.open).await.unwrap();
        rig.set("status", "denied");
        assert_eq!(
            rig.apple.connect(&rig.open).await.unwrap().as_deref(),
            Some("permission_denied")
        );
        assert_eq!(rig.events("all").await, 0);
        assert_eq!(rig.rows().await.len(), 3);
        assert_eq!(
            rig.row(ACCOUNT_SOURCE_ID)
                .await
                .unwrap()
                .last_error
                .as_deref(),
            Some("permission_denied")
        );
    }

    #[tokio::test]
    async fn a_disconnect_during_a_pass_leaves_nothing_behind() {
        let rig = Rig::new("macos").await;
        let before = rig.shared().await;
        rig.apple.connect(&rig.open).await.unwrap();
        rig.set("slow", "1");
        let (apple, open) = (rig.apple.clone(), rig.open.clone());
        let pass = tokio::spawn(async move { apple.refresh(&open).await });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while calls(&rig, "listCalendars") < 2 {
            assert!(
                std::time::Instant::now() < deadline,
                "the pass never reached the helper"
            );
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }

        rig.apple.disconnect(&rig.open).await.unwrap();
        pass.await.unwrap().unwrap();
        assert!(rig.rows().await.is_empty());
        assert_eq!(rig.events("all").await, 0);
        assert_eq!(rig.shared().await, before);
    }

    #[tokio::test]
    async fn after_a_disconnect_nothing_touches_the_helper_again() {
        let rig = Rig::new("macos").await;
        rig.apple.connect(&rig.open).await.unwrap();
        rig.apple.disconnect(&rig.open).await.unwrap();
        let (starts, requests) = (rig.fake.starts(), rig.fake.read("requests").len());

        rig.apple.tick(&rig.open).await.unwrap();
        assert_eq!(rig.apple.refresh(&rig.open).await.unwrap(), None);
        assert_eq!(rig.apple.sync_source(&rig.open, WORK).await, None);
        assert_eq!(rig.fake.starts(), starts);
        assert_eq!(rig.fake.read("requests").len(), requests);
        assert!(rig.rows().await.is_empty());
    }

    #[tokio::test]
    async fn connect_with_the_helper_missing_answers_unavailable_and_saves_nothing() {
        let rig = Rig::missing_helper().await;
        assert_eq!(
            rig.apple.connect(&rig.open).await.unwrap().as_deref(),
            Some(ConnectCode::Unavailable.as_str())
        );
        assert!(rig.rows().await.is_empty());
        assert_eq!(rig.fake.starts(), 0);
    }

    #[tokio::test]
    async fn a_helper_crash_mid_pass_keeps_the_mirror_and_the_permission() {
        let rig = Rig::new("macos").await;
        let before = rig.shared().await;
        rig.apple.connect(&rig.open).await.unwrap();
        rig.set("crash", "1");
        rig.set_events(&[("cal-work", "retro")]);

        assert_eq!(
            rig.apple.refresh(&rig.open).await.unwrap().as_deref(),
            Some("unavailable")
        );
        let account = rig.row(ACCOUNT_SOURCE_ID).await.unwrap();
        assert_eq!(
            (account.sync_status.as_str(), account.last_error.as_deref()),
            ("error", Some("unavailable"))
        );
        assert!(
            account
                .metadata_json
                .unwrap()
                .contains(r#""permission":"full_access""#)
        );
        assert_eq!(rig.rows().await.len(), 3, "the calendars stay");
        assert_eq!(
            (rig.events(WORK).await, rig.events(HOME).await),
            (1, 1),
            "the mirror stays"
        );
        let status = rig.apple.status(&rig.open).await.unwrap();
        assert_eq!(
            status.accounts[0].last_error.as_deref(),
            Some("unavailable")
        );

        // The helper comes back: the next pass clears the error and reads the window.
        std::fs::remove_file(rig.fake.dir.path().join("crash")).unwrap();
        assert_eq!(rig.apple.refresh(&rig.open).await.unwrap(), None);
        assert_eq!(rig.row(ACCOUNT_SOURCE_ID).await.unwrap().last_error, None);
        assert_eq!((rig.events(WORK).await, rig.events(HOME).await), (1, 0));
        assert_eq!(rig.shared().await, before);
    }
}
