//! `calendar:list-providers`, `get-provider-status`, `list-provider-calendars` and
//! `set-default-provider-calendar` (`calendar-handlers.ts:451-532`) through the IPC the generated
//! bindings call, on a mock app over a real vault: Electron's shapes and order, the writable
//! CalDAV calendars, and the default write target in settings. The keychain is a fake; Google is
//! never reached (its live list is `calendar_google_connect.rs` in memry-desktop).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::{SecureStoreError, StorageError};
use memry_core::storage::repositories::sync_items::InboundRecord;
use memry_core::sync::apply::apply_inbound;
use memry_desktop::calendar_providers::caldav_accounts::CaldavAccounts;
use memry_desktop::calendar_providers::caldav_sync::AUTH_FAILURES_KEY;
use memry_desktop::calendar_providers::caldav_transport::{CaldavHttp, TIMEOUT};
use memry_desktop::calendar_providers::credentials::{ProviderCredentials, SecretKind};
use memry_desktop::calendar_providers::eventkit::EventKit;
use memry_desktop::calendar_providers::eventkit::apple::AppleCalendar;
use memry_desktop::calendar_providers::google::auth::{GoogleAuth, GoogleClientConfig};
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_desktop::session::OpenVault;
use memry_desktop::settings::SettingsService;
use serde_json::{Value, json};
use tauri::Manager;
use tauri::test::MockRuntime;
use tauri_specta::{ErrorHandlingMode, collect_commands};

use crate::support::Mocked;

#[derive(Default)]
struct Secrets(Mutex<HashMap<(String, String), Vec<u8>>>);

impl GenericSecrets for Secrets {
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Vec<u8>>, SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        Ok(self.0.lock().unwrap().get(&key).cloned())
    }

    fn set_secret(
        &self,
        service: &str,
        account: &str,
        value: &[u8],
    ) -> Result<(), SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        self.0.lock().unwrap().insert(key, value.to_vec());
        Ok(())
    }

    fn delete_secret(&self, service: &str, account: &str) -> Result<(), SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        self.0.lock().unwrap().remove(&key);
        Ok(())
    }
}

struct Lists {
    mocked: Mocked,
    secrets: Arc<Secrets>,
    settings: SettingsService,
    _dir: tempfile::TempDir,
}

impl Lists {
    fn call(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        self.mocked.invoke(cmd, args)
    }

    fn ok(&self, cmd: &str, args: Value) -> Value {
        self.call(cmd, args)
            .unwrap_or_else(|error| panic!("{cmd} threw {error}"))
    }

    fn open(&self) -> OpenVault {
        self.mocked.session().current().unwrap()
    }

    fn password(&self, account: &str) {
        ProviderCredentials::new(self.secrets.clone(), None)
            .set(
                "caldav",
                account,
                SecretKind::Password,
                Some("app-password"),
            )
            .unwrap();
    }

    fn setting(&self, path: &str) -> Option<Value> {
        self.settings.get_path(&self.open(), path).unwrap()
    }

    /// Applies synced `calendar_source` records, as a pull would.
    fn apply(&self, sources: Vec<Value>) {
        let records: Vec<InboundRecord> = sources
            .into_iter()
            .map(|payload| InboundRecord {
                item_type: "calendar_source".to_owned(),
                item_id: payload["id"].as_str().unwrap().to_owned(),
                payload_json: payload.to_string(),
                server_cursor: None,
                signer_device_id: None,
                updated_at: 0,
                deleted_at: None,
            })
            .collect();
        self.open()
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                for record in &records {
                    apply_inbound(conn, record, 1)?;
                }
                Ok::<_, StorageError>(())
            })
            .unwrap();
    }
}

fn lists() -> Lists {
    // As `registry/calendar.rs` lists them, with the app's error handling.
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::calendar_provider_lists::calendar_get_provider_status::<MockRuntime>,
            memry_tauri::commands::calendar_provider_lists::calendar_list_provider_calendars::<MockRuntime>,
            memry_tauri::commands::calendar_provider_lists::calendar_list_providers,
            memry_tauri::commands::calendar_provider_lists::calendar_set_default_provider_calendar::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let dir = tempfile::tempdir().unwrap();
    let store = mocked.store.clone();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let settings = SettingsService::new(store.clone(), config);
    let secrets = Arc::new(Secrets::default());
    let app = mocked.webview.app_handle().clone();
    app.manage(settings.clone());
    app.manage(Arc::new(CaldavAccounts::new(
        CaldavHttp::new(memry_desktop::http::builder(), TIMEOUT).unwrap(),
        ProviderCredentials::new(secrets.clone(), None),
        store.clone(),
        Arc::new(|_| {}),
    )));
    let auth = GoogleAuth::new(
        GoogleClientConfig {
            client_id: Some("cid.apps.googleusercontent.com".into()),
            client_secret: None,
        },
        memry_desktop::http::client(),
        Arc::new(ProviderCredentials::new(secrets.clone(), None)),
    );
    // macOS Calendar over a helper that is not there: status reads the saved rows only.
    app.manage(AppleCalendar::new(
        Arc::new(EventKit::new(
            std::env::consts::OS,
            dir.path().join("memry-eventkit"),
        )),
        store.clone(),
        Arc::new(|_| {}),
        tauri::async_runtime::handle().inner().clone(),
    ));
    app.manage(Arc::new(GoogleAccounts::new(auth, store)));
    Lists {
        mocked,
        secrets,
        settings,
        _dir: dir,
    }
}

fn source(id: &str, kind: &str, account: &str, title: &str, selected: bool) -> Value {
    json!({
        "id": id, "provider": "caldav", "kind": kind, "accountId": account,
        "remoteId": format!("https://dav.example/{id}/"), "title": title,
        "timezone": "Europe/Istanbul", "color": "#112233",
        "isSelected": selected, "isPrimary": false, "isMemryManaged": false,
        "clock": { "desktop": 1 },
        "metadata": { "serverUrl": "https://dav.example/", "username": account },
        "createdAt": "2026-09-01T08:00:00.000Z", "modifiedAt": "2026-09-01T08:00:00.000Z"
    })
}

/// Two accounts: `alice` with this device's password, `bob` without one. Each has a shown and a
/// hidden calendar.
fn two_accounts(lists: &Lists) {
    lists.apply(vec![
        source("a", "account", "alice", "alice", false),
        source("a-work", "calendar", "alice", "Work", true),
        source("a-home", "calendar", "alice", "Home", true),
        source("a-old", "calendar", "alice", "Archive", false),
        source("b", "account", "bob", "bob", false),
        source("b-team", "calendar", "bob", "Team", true),
    ]);
    lists.password("alice");
}

fn google() -> Value {
    json!({
        "supportsWrite": true, "supportsCreateCalendar": true, "supportsPush": true,
        "supportsMultiAccount": true, "requiresMemryAccount": false,
        "mirrorScope": "synced", "sourceScope": "synced",
        "incrementalMode": "sync-token", "authFlow": "oauth2"
    })
}

fn caldav() -> Value {
    json!({
        "supportsWrite": true, "supportsCreateCalendar": false, "supportsPush": false,
        "supportsMultiAccount": true, "requiresMemryAccount": false,
        "mirrorScope": "synced", "sourceScope": "synced",
        "incrementalMode": "sync-collection", "authFlow": "basic", "pollIntervalMs": 900_000
    })
}

/// `PROVIDER_CAPABILITIES` in `registerBuiltinCalendarProviders` order; macOS Calendar only on
/// macOS (`platforms: ['darwin']`).
#[test]
fn the_providers_list_in_registration_order_with_their_capabilities() {
    let ics = json!({
        "supportsWrite": false, "supportsCreateCalendar": false, "supportsPush": false,
        "supportsMultiAccount": false, "requiresMemryAccount": false,
        "mirrorScope": "device", "sourceScope": "synced",
        "incrementalMode": "conditional-get", "authFlow": "url"
    });
    let mut providers = vec![
        json!({ "id": "google", "capabilities": google() }),
        json!({ "id": "ics", "capabilities": ics }),
        json!({ "id": "caldav", "capabilities": caldav() }),
    ];
    if cfg!(target_os = "macos") {
        providers.push(json!({ "id": "apple-eventkit", "capabilities": {
            "supportsWrite": false, "supportsCreateCalendar": false, "supportsPush": true,
            "supportsMultiAccount": false, "requiresMemryAccount": false,
            "mirrorScope": "device", "sourceScope": "device", "platforms": ["darwin"],
            "incrementalMode": "full", "authFlow": "os-permission"
        }}));
    }
    let lists = lists();
    assert_eq!(
        lists.ok("calendar_list_providers", json!({})),
        json!({ "providers": providers })
    );
}

#[test]
fn each_provider_answers_its_status_with_capabilities_on_request() {
    let lists = lists();
    two_accounts(&lists);
    let status = |provider: &str, capabilities: bool| {
        lists.ok(
            "calendar_get_provider_status",
            json!({ "input": { "provider": provider, "includeCapabilities": capabilities } }),
        )
    };

    let caldav_status = status("caldav", true);
    assert_eq!(caldav_status["capabilities"], caldav());
    assert_eq!(
        (&caldav_status["connected"], &caldav_status["hasLocalAuth"]),
        (&json!(true), &json!(true))
    );
    assert_eq!(
        caldav_status["calendars"],
        json!({ "total": 4, "selected": 3, "memryManaged": 0 })
    );
    let accounts: Vec<(&Value, &Value)> = caldav_status["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| (&a["accountId"], &a["status"]))
        .collect();
    assert_eq!(
        accounts,
        [
            (&json!("alice"), &json!("connected")),
            (&json!("bob"), &json!("reconnect_required"))
        ]
    );
    assert!(status("caldav", false).get("capabilities").is_none());

    let google_status = status("google", true);
    assert_eq!(google_status["capabilities"], google());
    assert_eq!(google_status["connected"], json!(false));
    assert_eq!(google_status["account"], Value::Null);

    // Electron's `getProvider` answers null for an unknown provider, and for macOS Calendar
    // anywhere but macOS: no capabilities, no local auth.
    let unknown = status("outlook", true);
    assert_eq!(
        unknown,
        json!({
            "provider": "outlook", "connected": false, "hasLocalAuth": false,
            "account": null, "accounts": [],
            "calendars": { "total": 0, "selected": 0, "memryManaged": 0 },
            "lastSyncedAt": null
        })
    );
    let eventkit = status("apple-eventkit", true);
    assert_eq!(
        (
            &eventkit["connected"],
            &eventkit["hasLocalAuth"],
            &eventkit["accounts"]
        ),
        (&json!(false), &json!(false), &json!([]))
    );
    assert_eq!(
        eventkit.get("capabilities").is_some(),
        cfg!(target_os = "macos")
    );
    assert!(
        lists
            .call(
                "calendar_get_provider_status",
                json!({ "input": { "provider": "" } })
            )
            .is_err()
    );
}

/// Electron's `accountReconnectReason` (`caldav-provider.ts:152-155`) and `buildAccountStatus`
/// (`provider/status.ts:28-37`): an account whose password the server refused reads
/// `reconnect_required` with `rejected` even though this device holds the password, and the
/// provider has no local auth (`hasCaldavLocalAuth`, `caldav-accounts.ts:152-155`).
#[test]
fn a_caldav_account_the_server_refused_reads_reconnect_required_rejected() {
    let lists = lists();
    two_accounts(&lists);
    let open = lists.open();
    lists
        .settings
        .set_local(Some(&open), AUTH_FAILURES_KEY, &json!({ "alice": true }))
        .unwrap();

    let status = lists.ok(
        "calendar_get_provider_status",
        json!({ "input": { "provider": "caldav" } }),
    );
    assert_eq!(status["hasLocalAuth"], json!(false));
    let accounts: Vec<(&Value, &Value, &Value)> = status["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| (&a["accountId"], &a["status"], &a["reconnectReason"]))
        .collect();
    assert_eq!(
        accounts,
        [
            (
                &json!("alice"),
                &json!("reconnect_required"),
                &json!("rejected")
            ),
            (
                &json!("bob"),
                &json!("reconnect_required"),
                &json!("missing")
            )
        ]
    );
}

#[test]
fn caldav_lists_the_shown_calendars_this_device_can_write_with_the_default() {
    let lists = lists();
    two_accounts(&lists);
    let listed = |provider: &str| {
        lists.ok(
            "calendar_list_provider_calendars",
            json!({ "input": { "provider": provider } }),
        )
    };
    let calendar = |id: &str, title: &str| {
        json!({
            "id": format!("https://dav.example/{id}/"), "title": title,
            "timezone": "Europe/Istanbul", "color": "#112233", "isPrimary": false
        })
    };
    assert_eq!(
        listed("caldav"),
        json!({
            "provider": "caldav",
            "calendars": [calendar("a-home", "Home"), calendar("a-work", "Work")],
            "primary": null, "currentDefaultId": null
        })
    );

    let set = |provider: &str, calendar: Value| {
        lists.ok(
            "calendar_set_default_provider_calendar",
            json!({ "input": { "provider": provider, "calendarId": calendar } }),
        )
    };
    assert_eq!(
        set("caldav", json!("https://dav.example/a-work/")),
        json!({ "success": true })
    );
    assert_eq!(
        listed("caldav")["currentDefaultId"],
        "https://dav.example/a-work/"
    );

    // The server refused alice's password: none of her calendars takes writes here.
    let open = lists.open();
    lists
        .settings
        .set_local(Some(&open), AUTH_FAILURES_KEY, &json!({ "alice": true }))
        .unwrap();
    assert_eq!(listed("caldav")["calendars"], json!([]));

    for provider in ["ics", "apple-eventkit", "outlook", "google"] {
        assert_eq!(
            listed(provider),
            json!({ "provider": provider, "calendars": [], "primary": null, "currentDefaultId": null }),
            "{provider}"
        );
    }
}

#[test]
fn the_default_target_is_written_as_electron_writes_it() {
    let lists = lists();
    two_accounts(&lists);
    let set = |provider: &str, calendar: Value| {
        lists.ok(
            "calendar_set_default_provider_calendar",
            json!({ "input": { "provider": provider, "calendarId": calendar } }),
        )
    };
    assert_eq!(
        set("ics", json!("x")),
        json!({ "success": false, "error": "Unsupported calendar provider: ics" })
    );

    // Google's picker with no cross-provider target: only `calendar.google`.
    assert_eq!(
        set("google", json!("work@group")),
        json!({ "success": true })
    );
    assert_eq!(
        lists.setting("calendar.google.defaultTargetCalendarId"),
        Some(json!("work@group"))
    );
    assert_eq!(
        lists.setting("calendar.google.onboardingCompleted"),
        Some(json!(true))
    );
    assert_eq!(lists.setting("calendar.defaultWriteTarget"), None);

    // A CalDAV default, then Google's picker moves it to Google; clearing Google clears it.
    set("caldav", json!("https://dav.example/a-work/"));
    let target = |provider: &str, remote: &str| {
        Some(json!({ "provider": provider, "remoteCalendarId": remote }))
    };
    assert_eq!(
        lists.setting("calendar.defaultWriteTarget"),
        target("caldav", "https://dav.example/a-work/")
    );
    set("google", json!("primary@group"));
    assert_eq!(
        lists.setting("calendar.defaultWriteTarget"),
        target("google", "primary@group")
    );
    // Clearing CalDAV's default leaves Google's.
    set("caldav", Value::Null);
    assert_eq!(
        lists.setting("calendar.defaultWriteTarget"),
        target("google", "primary@group")
    );
    set("google", Value::Null);
    assert_eq!(lists.setting("calendar.defaultWriteTarget"), None);
    assert_eq!(
        lists.setting("calendar.google.defaultTargetCalendarId"),
        Some(Value::Null)
    );

    set("caldav", json!("https://dav.example/a-home/"));
    set("caldav", Value::Null);
    assert_eq!(lists.setting("calendar.defaultWriteTarget"), None);
}
