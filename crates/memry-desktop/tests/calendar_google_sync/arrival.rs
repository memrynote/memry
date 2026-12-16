//! A Google account whose rows reach the open vault by sync after its token (#7378): a linked
//! device's runner found neither at open and ended; the page that applies the account's
//! `calendar_source` rows starts it, and its first pass reaches Google.

use memry_desktop::sync::events::{ItemOperation, PulledItem, SyncEvent};

use super::*;

const CALENDAR_LIST: &str = "/calendar/v3/users/me/calendarList";

fn pulled(item_type: &str) -> SyncEvent {
    SyncEvent::Pulled(vec![PulledItem {
        item_type: item_type.to_owned(),
        item_id: "google:me@example.com".to_owned(),
        operation: ItemOperation::Create,
    }])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pulled_google_account_starts_the_runner_its_open_found_without_one() {
    let rig = Rig::new().await;
    let runner = rig.runner(Duration::from_secs(3600));
    let open = rig.open("vault").await;
    // The link stored the token; the account's rows have not synced yet.
    rig.fake.auth.store(EMAIL, "acc-1", "ref-1").await.unwrap();
    runner.start(&open);
    eventually(|| !runner.is_running()).await;

    // The pull applies the account's rows, as the approver wrote them.
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    tokio::task::spawn_blocking(move || {
        let primary = CalendarGoogleCalendar {
            id: EMAIL.to_owned(),
            title: "Mine".to_owned(),
            timezone: Some("Europe/Istanbul".to_owned()),
            color: None,
            is_primary: true,
            access_role: None,
        };
        calendar.google_connect(EMAIL.into(), None, primary, Vec::new(), "UTC".into())
    })
    .await
    .unwrap()
    .unwrap();
    runner.sync_applied(&pulled("note"));
    assert!(
        !runner.is_running(),
        "a page with no calendar source starts nothing"
    );

    runner.sync_applied(&pulled("calendar_source"));
    eventually(|| !rig.fake.seen(CALENDAR_LIST).is_empty()).await;
    assert!(runner.is_running(), "it polls on");
}
