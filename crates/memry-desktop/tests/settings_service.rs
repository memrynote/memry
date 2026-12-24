//! The settings service against a real session and vault: reads fall back to defaults without
//! a vault, a write splits between the local row and the synced item, the vault's `config.json`
//! mirrors portable fields, and opening a vault seeds from its preferences once.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::SecureStoreError;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::{
    DEADLINE, DeviceIdentityStore, KeyringStore, SERVICE, Store, StoreFactory,
};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::settings::{SettingsError, SettingsService};
use memry_desktop::startup_values;
use memry_desktop::vault::config;
use serde_json::{Map, Value, json};

use crate::vault_app_move_open::logged;

/// The device key the settings clocks need; the keychain's own rules are tested with the store.
#[derive(Default)]
struct MemoryStore(Mutex<HashMap<SecureStoreKey, Vec<u8>>>);

impl SecureStore for MemoryStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self.0.lock().unwrap().get(&key).cloned())
    }

    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().insert(key, value);
        Ok(())
    }

    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().remove(&key);
        Ok(())
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().clear();
        Ok(())
    }
}

pub(crate) struct World {
    dir: tempfile::TempDir,
    session: Session,
    pub(crate) service: SettingsService,
    config: Arc<AppConfig>,
}

pub(crate) fn world() -> World {
    let dir = tempfile::tempdir().expect("tmp");
    let app = dir.path().join("app");
    std::fs::create_dir_all(&app).expect("app dir");
    let config = Arc::new(AppConfig::load(app.join("memry-config.json")));
    let session = Session::new(VaultRegistry::new(config.clone()));
    let service = SettingsService::new(Arc::new(MemoryStore::default()), config.clone());
    World {
        dir,
        session,
        service,
        config,
    }
}

impl World {
    fn vault(&self, name: &str) -> PathBuf {
        let path = self.dir.path().join(name);
        std::fs::create_dir_all(&path).expect("vault dir");
        path
    }

    pub(crate) fn open(&self, name: &str) -> memry_desktop::session::OpenVault {
        self.session
            .open(&self.vault(name), OpenSource::Select)
            .expect("open")
            .vault
    }
}

pub(crate) fn patch(value: Value) -> Map<String, Value> {
    value.as_object().cloned().expect("object")
}

#[test]
fn without_a_vault_a_read_is_the_defaults_and_a_write_says_so() {
    let w = world();
    let read = w.service.read_group(None, "general").expect("defaults");
    assert_eq!(read.value["theme"], "white");
    assert!(matches!(
        w.service
            .write_group(None, "general", patch(json!({"theme": "dark"}))),
        Err(SettingsError::NoVault)
    ));
    assert!(matches!(
        w.service.read_group(None, "nope"),
        Err(SettingsError::Invalid(_))
    ));
}

#[test]
fn a_write_round_trips_mirrors_the_portable_fields_and_caches_the_startup_theme() {
    let w = world();
    let vault = w.open("v1");
    let change = w
        .service
        .write_group(
            Some(&vault),
            "general",
            patch(json!({"theme": "dark", "zoomFactor": 1.4})),
        )
        .expect("write");
    assert_eq!(change.fields, ["theme", "zoomFactor"]);
    let read = w.service.read_group(Some(&vault), "general").expect("read");
    assert_eq!(
        (
            read.value["theme"].as_str(),
            read.value["zoomFactor"].as_f64()
        ),
        (Some("dark"), Some(1.4))
    );

    let on_disk: Value = serde_json::from_slice(
        &std::fs::read(config::config_path(&vault.path)).expect("config.json"),
    )
    .expect("json");
    assert_eq!(on_disk["preferences"]["theme"], "dark");
    assert!(
        on_disk["preferences"].get("zoomFactor").is_none(),
        "zoom describes this machine"
    );
    assert_eq!(startup_values::read(&w.config, None).theme, "dark");

    assert!(matches!(
        w.service
            .write_group(Some(&vault), "general", patch(json!({"fontSizePx": 99}))),
        Err(SettingsError::Invalid(_))
    ));
    assert_eq!(
        w.service
            .read_group(Some(&vault), "general")
            .expect("read")
            .value["fontSizePx"],
        16
    );
}

#[test]
fn opening_a_vault_with_stored_preferences_seeds_the_settings_once() {
    let w = world();
    let path = w.vault("v2");
    std::fs::create_dir_all(path.join(".memry")).expect("mkdir");
    std::fs::write(
        config::config_path(&path),
        r#"{"preferences":{"theme":"light","fontSize":"large","editor":{"width":"full"}}}"#,
    )
    .expect("seed");
    let vault = w
        .session
        .open(&path, OpenSource::Select)
        .expect("open")
        .vault;
    w.service.on_open(&vault).expect("seed");
    let general = w
        .service
        .read_group(Some(&vault), "general")
        .expect("read")
        .value;
    assert_eq!(
        (general["theme"].as_str(), general["fontSizePx"].as_i64()),
        (Some("light"), Some(20))
    );
    assert_eq!(
        w.service
            .read_group(Some(&vault), "editor")
            .expect("read")
            .value["width"],
        "full"
    );

    // A choice made since is not overwritten by a second open.
    w.service
        .write_group(Some(&vault), "general", patch(json!({"theme": "dark"})))
        .expect("write");
    w.service.on_open(&vault).expect("again");
    assert_eq!(
        w.service
            .read_group(Some(&vault), "general")
            .expect("read")
            .value["theme"],
        "dark"
    );
}

#[test]
fn native_unmarked_preferences_are_not_electron_defaults() {
    let w = world();
    let vault = w.open("native");
    std::fs::write(
        config::config_path(&vault.path),
        r#"{"preferences":{"openPagesInNewTab":true}}"#,
    )
    .unwrap();
    vault
        .vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO local_settings (key, value, updated_at) VALUES ('features', ?1, 1)",
                [r#"{"spatialCanvas":false}"#],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    w.service.on_open(&vault).unwrap();
    for (path, value) in [
        ("general.openPagesInNewTab", true),
        ("features.spatialCanvas", false),
    ] {
        assert_eq!(
            w.service.get_path(&vault, path).unwrap(),
            Some(json!(value))
        );
    }
    for key in [
        "general.openPagesInNewTabDefaultFlipped",
        "features.spatialCanvasPromoted",
    ] {
        assert_eq!(w.service.get_local_text(Some(&vault), key).unwrap(), None);
    }
}

#[test]
fn flat_local_keys_and_resets() {
    let w = world();
    let vault = w.open("v3");
    assert_eq!(
        w.service
            .get_local(Some(&vault), "tagSearches")
            .expect("get"),
        None
    );
    w.service
        .set_local(Some(&vault), "tagSearches", &json!([{"id": "t"}]))
        .expect("set");
    assert_eq!(
        w.service
            .get_local(Some(&vault), "tagSearches")
            .expect("get"),
        Some(json!([{"id": "t"}]))
    );
    w.service
        .write_group(
            Some(&vault),
            "keyboard",
            patch(json!({"overrides": {"a": "b"}})),
        )
        .expect("write");
    w.service
        .reset_group(Some(&vault), "keyboard")
        .expect("reset");
    assert_eq!(
        w.service
            .read_group(Some(&vault), "keyboard")
            .expect("read")
            .value["overrides"],
        json!({})
    );
}

/// A flat key that will not parse reads as absent and is logged once per process; the row stays
/// until the next write replaces it.
#[test]
fn an_unparseable_flat_key_is_logged_once_and_kept_until_written() {
    let w = world();
    let vault = w.open("v-corrupt");
    w.service
        .set_local_text(Some(&vault), "tagSearches", "[{\"id\"")
        .expect("seed");
    let read = || {
        w.service
            .get_local(Some(&vault), "tagSearches")
            .expect("get")
    };
    let mut value = Some(json!("unread"));
    let log = logged(tracing::Level::WARN, || value = read());
    assert_eq!(value, None);
    assert!(
        log.contains("settings_local_unreadable_tagSearches"),
        "{log}"
    );
    let text = || {
        w.service
            .get_local_text(Some(&vault), "tagSearches")
            .expect("text")
    };
    assert_eq!(text().as_deref(), Some("[{\"id\""), "the row stays");
    assert_eq!(logged(tracing::Level::WARN, || value = read()), "");
    assert_eq!(value, None);

    w.service
        .set_local(Some(&vault), "tagSearches", &json!([{"id": "t"}]))
        .expect("write");
    assert_eq!(read(), Some(json!([{"id": "t"}])));
}

/// The OS credential store, as keyring-core's in-memory mock.
struct Mock(Store);

impl StoreFactory for Mock {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

#[test]
fn a_missing_device_identity_is_its_own_error_for_reads_and_writes() {
    // The real identity store over the real keychain worker: the key is minted and moved into
    // the keychain, then the keychain item disappears (the user deleted it, or a keychain reset).
    let w = world();
    let vault = w.open("v");
    let credentials: Store = keyring_core::mock::Store::new().unwrap();
    let keychain = Arc::new(KeyringStore::with_factory(
        Mock(credentials.clone()),
        None,
        DEADLINE,
    ));
    let profile = tempfile::tempdir().unwrap();
    let identity = |keychain: &Arc<KeyringStore>| {
        SettingsService::new(
            Arc::new(DeviceIdentityStore::with_probe(
                keychain,
                profile.path(),
                || false,
            )),
            w.config.clone(),
        )
    };
    identity(&keychain)
        .read_group(Some(&vault), "general")
        .expect("the first read mints the device key");
    credentials
        .build(SERVICE, "device-signing-key", None)
        .unwrap()
        .delete_credential()
        .expect("the key was in the keychain");

    let service = identity(&keychain);
    assert!(matches!(
        service.read_group(Some(&vault), "general"),
        Err(SettingsError::DeviceIdentityMissing)
    ));
    assert!(matches!(
        service.write_group(Some(&vault), "general", patch(json!({"theme": "dark"}))),
        Err(SettingsError::DeviceIdentityMissing)
    ));
}

/// The inline AI group may still hold a plaintext key (Electron's rows): only its owner,
/// `ai::settings::InlineAiStore`, reads or writes it.
#[test]
fn the_inline_ai_group_is_closed_to_the_generic_reads_and_writes() {
    let w = world();
    let vault = w.open("v");
    assert!(matches!(
        w.service.read_group(Some(&vault), "ai-inline"),
        Err(SettingsError::Invalid(_))
    ));
    assert!(matches!(
        w.service.read_group(None, "ai-inline"),
        Err(SettingsError::Invalid(_))
    ));
    assert!(matches!(
        w.service.get_path(&vault, "ai-inline.apiKey"),
        Err(SettingsError::Invalid(_))
    ));
    assert!(matches!(
        w.service
            .write_group(Some(&vault), "ai-inline", patch(json!({"apiKey": "sk"}))),
        Err(SettingsError::Invalid(_))
    ));
    assert!(matches!(
        w.service.reset_group(Some(&vault), "ai-inline"),
        Err(SettingsError::Invalid(_))
    ));
}

/// On this day's two device-local settings (#4411), with Electron's keys and defaults
/// (`journal.showOnThisDay` true, `journal.allYearsView` false), so a profile carried over keeps
/// them.
#[test]
fn the_past_years_settings_read_electrons_defaults_and_round_trip() {
    let w = world();
    let vault = w.open("v-journal");
    let journal = |service: &SettingsService| {
        let value = service
            .read_group(Some(&vault), "journal")
            .expect("read")
            .value;
        (
            value["showOnThisDay"].clone(),
            value["allYearsView"].clone(),
        )
    };
    assert_eq!(journal(&w.service), (json!(true), json!(false)));

    w.service
        .write_group(
            Some(&vault),
            "journal",
            patch(json!({"showOnThisDay": false, "allYearsView": true})),
        )
        .expect("write");
    let fresh = SettingsService::new(Arc::new(MemoryStore::default()), w.config.clone());
    assert_eq!(journal(&fresh), (json!(false), json!(true)));
}
