//! Downloading an account vault (#3536 A5b), ported from `downloadRemoteVault`
//! (`sync/vault-directory.ts:266-318`): the registered copy opens instead of a second download,
//! else a folder named after the vault is made, bound to the account's vault id and registered
//! without closing the open vault. Real `memry-config.json`, real vault folders, a real session.

use std::path::Path;
use std::sync::Arc;

use memry_core::storage::repositories::sync_items::InboundRecord;
use memry_core::sync::apply::apply_inbound;
use memry_desktop::account::AccountError;
use memry_desktop::account::binding::{
    Applied, BindingMode, BindingState, StoredBinding, read_binding,
};
use memry_desktop::account::vault_directory::{DownloadTarget, suggest_vault_folder};
use memry_desktop::locale;
use memry_desktop::registry::config::ConfigError;
use memry_desktop::registry::vaults::AccountBinding;
use memry_desktop::session::{OpenSource, OpenStage, Session};
use memry_desktop::settings::SettingsService;
use memry_desktop::vault::config;
use serde_json::json;

use crate::account_service::Keychain;
use crate::account_vault_directory::{fixture, server_vault, with_session};

fn cache(f: &crate::account_vault_directory::Fixture, vaults: serde_json::Value) {
    f.config
        .update(|c| {
            c.insert(
                "sync".into(),
                json!({ "accountVaultsCache": { "fetchedAt": 1, "vaults": vaults } }),
            );
            Ok::<_, ConfigError>(())
        })
        .unwrap();
}

#[test]
fn a_download_makes_a_named_vault_bound_to_the_account_and_keeps_the_open_vault() {
    let f = fixture();
    cache(
        &f,
        json!([{ "vaultUuid": "uuid-work", "name": "Work Notes", "itemCount": 3 }]),
    );
    let open = f.dir.path().join("open");
    std::fs::create_dir_all(&open).unwrap();
    let session = with_session(&f);
    session.open(&open, OpenSource::Select).unwrap();
    let parent = f.dir.path().join("Memry");

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap();

    let folder = parent.join("work-notes");
    assert_eq!(target, DownloadTarget::Provisioned(folder.clone()));
    assert_eq!(
        session.current().unwrap().path,
        open,
        "the open vault stays"
    );
    let row = f
        .registry
        .get(&folder.to_string_lossy())
        .expect("registered");
    assert_eq!(row.vault_uuid.as_deref(), Some("uuid-work"));

    session.switch(&folder).unwrap();
    let opened = session.current().unwrap();
    assert_eq!(opened.path, folder);
    assert_eq!(
        opened.vault.server_vault_id().unwrap().as_deref(),
        Some("uuid-work")
    );
    let row = f.registry.get(&folder.to_string_lossy()).unwrap();
    assert_eq!(row.vault_uuid.as_deref(), Some("uuid-work"), "kept at open");
}

/// #7432: the folder of `iPhone` is `iphone`. Opening the download, binding it to the account
/// and refreshing the directory keeps the account's name: no registration goes to the server.
#[tokio::test]
async fn a_downloaded_vault_keeps_its_account_name_when_its_folder_name_differs() {
    let f = fixture();
    let listed = json!({ "vaults": [server_vault("uuid-phone", Some("iPhone"), 1)] });
    f.script.answer(200, listed.clone());
    f.account.refresh_vault_directory(&f.registry, true).await;
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-phone", &parent)
        .unwrap();
    let folder = parent.join("iphone");
    assert_eq!(target, DownloadTarget::Provisioned(folder.clone()));
    session.switch(&folder).unwrap();
    let path = folder.to_string_lossy();
    let open = session.current().unwrap();
    assert_eq!(
        f.account
            .apply_open_vault_binding(&open, &f.registry)
            .await
            .unwrap(),
        Applied::Start
    );
    assert_eq!(
        read_binding(&open.vault).unwrap(),
        Some(StoredBinding {
            user_id: "u".into(),
            mode: BindingMode::Sync,
        })
    );
    f.script.answer(200, listed);
    // No registration is answered: a POST fails the test.
    f.account.refresh_vault_directory(&f.registry, true).await;

    assert_eq!(f.registry.get(&path).unwrap().name, "iPhone");
    let registrations: Vec<_> = f
        .script
        .requests()
        .into_iter()
        .filter(|(method, path, _)| method == "POST" && path == "/sync/vaults")
        .collect();
    assert!(registrations.is_empty(), "{registrations:?}");

    // Renamed on another device: arrives here instead of being pushed back.
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-phone", Some("Phone"), 1)] }),
    );
    f.account.refresh_vault_directory(&f.registry, true).await;
    assert_eq!(f.registry.get(&path).unwrap().name, "Phone");
    assert_eq!(
        f.registry.get(&path).unwrap().account_name.as_deref(),
        Some("Phone")
    );
}

#[tokio::test]
async fn a_registry_only_binding_cannot_start_sync_or_rename_a_download() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-phone", "name": "iPhone" }]));
    let session = with_session(&f);
    let DownloadTarget::Provisioned(folder) = f
        .account
        .prepare_vault_download(&session, "uuid-phone", f.dir.path())
        .unwrap()
    else {
        panic!("expected a new download");
    };
    session.switch(&folder).unwrap();
    let path = folder.to_string_lossy();
    let open = session.current().unwrap();
    let db = rusqlite::Connection::open(folder.join(".memry/core/data.db")).unwrap();
    assert_eq!(
        db.execute("DELETE FROM meta WHERE key='sync.account-binding.v1'", [])
            .unwrap(),
        1
    );
    assert_eq!(
        f.registry.get(&path).unwrap().account_binding,
        Some(AccountBinding {
            user_id: "u".into(),
            mode: "sync".into(),
        })
    );
    assert_eq!(
        f.account
            .apply_open_vault_binding(&open, &f.registry)
            .await
            .unwrap(),
        Applied::Held(BindingState::Foreign)
    );

    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-phone", Some("Phone"), 1)] }),
    );
    f.account.refresh_vault_directory(&f.registry, true).await;
    let remote = f.account.list_account_vaults(&f.registry, f.dir.path());
    assert_eq!(remote[0].name.as_deref(), Some("Phone"));
    assert_eq!(f.registry.get(&path).unwrap().name, "iPhone");
    assert_eq!(read_binding(&open.vault).unwrap(), None);
}

/// The settings items this device has queued for the server.
fn queued_settings(session: &Session) -> i64 {
    session
        .current()
        .unwrap()
        .vault
        .db_handle()
        .call_blocking(|conn| {
            Ok(conn
                .query_row(
                    "SELECT COUNT(*) FROM outbox WHERE item_type = 'settings'",
                    [],
                    |row| row.get(0),
                )
                .unwrap())
        })
        .unwrap()
}

fn language(settings: &SettingsService, session: &Session) -> String {
    let open = session.current().unwrap();
    let general = settings.read_group(Some(&open), "general").unwrap().value;
    general["language"].as_str().unwrap().to_owned()
}

fn reopen(session: &Session, folder: &Path) {
    session.close();
    session.switch(folder).unwrap();
}

/// #7438: the app language picked on this device stays local, as in Electron's
/// `migrateSettingsToConfig` (`vault/settings-cache.ts:60-65`): it goes to the vault's
/// `config.json`, never into the synced settings, so opening a download queues no settings
/// item and the language the account holds arrives with the pull and stays.
#[test]
fn opening_a_downloaded_vault_keeps_the_app_language_out_of_its_synced_settings() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    locale::store(&f.config, "tr");
    let session = with_session(&f);
    let settings = SettingsService::new(Arc::new(Keychain::holding_keys(None)), f.config.clone());
    let hook = settings.clone();
    session.on_open(
        "settings",
        OpenStage::Settings,
        Arc::new(move |vault| hook.on_open(vault).map_err(|e| e.to_string())),
    );
    let parent = f.dir.path().join("Memry");
    let DownloadTarget::Provisioned(folder) = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap()
    else {
        panic!("provisioned");
    };

    session.switch(&folder).unwrap();
    assert_eq!(queued_settings(&session), 0, "the first open");
    assert_eq!(config::preferences_language(&folder).as_deref(), Some("tr"));
    // The second open reads that `config.json` back.
    reopen(&session, &folder);
    assert_eq!(queued_settings(&session), 0, "a later open");

    let record = InboundRecord {
        item_type: "settings".into(),
        item_id: "synced_settings".into(),
        payload_json: json!({
            "settings": { "general": { "language": "de" } },
            "fieldClocks": { "general.language": { "phone": 1 } },
        })
        .to_string(),
        server_cursor: Some(1),
        signer_device_id: Some("phone".into()),
        updated_at: 1,
        deleted_at: None,
    };
    let db = session.current().unwrap().vault.db_handle();
    db.call_blocking(move |conn| apply_inbound(conn, &record, 2).map(drop))
        .unwrap();
    assert_eq!(language(&settings, &session), "de");
    reopen(&session, &folder);
    assert_eq!(
        language(&settings, &session),
        "de",
        "the account's language"
    );
    assert_eq!(queued_settings(&session), 0);
}

#[test]
fn a_registered_copy_opens_instead_of_a_second_download() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    let local = f.local("Elsewhere", Some("uuid-work"), Some(("u", "sync")));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap();

    assert_eq!(target, DownloadTarget::Existing(local));
    assert!(!parent.exists(), "no second folder");
    assert_eq!(f.registry.stored().len(), 1);
}

#[test]
fn without_a_cached_name_the_folder_is_named_after_the_id() {
    let f = fixture();
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");

    let target = f
        .account
        .prepare_vault_download(&session, "abcdefgh-1234", &parent)
        .unwrap();

    assert_eq!(
        target,
        DownloadTarget::Provisioned(parent.join("memry-vault-abcdefgh"))
    );
}

/// The id names the folder when the vault has no name: one that is not an id would leave the
/// folder the user picked.
#[test]
fn an_id_that_is_not_one_is_refused_and_makes_nothing() {
    let f = fixture();
    let session = with_session(&f);
    let parent = f.dir.path().join("pick").join("Memry");

    for id in ["../../evil", "", "a/b", "uuid work"] {
        let error = f
            .account
            .prepare_vault_download(&session, id, &parent)
            .unwrap_err();
        assert!(
            matches!(error, AccountError::InvalidVaultId),
            "{id}: {error}"
        );
    }
    assert!(!f.dir.path().join("pick").exists());
    assert!(!f.dir.path().join("evil").exists());
    assert!(f.registry.stored().is_empty());
}

#[test]
fn a_folder_that_cannot_be_made_fails_and_registers_nothing() {
    let f = fixture();
    let session = with_session(&f);
    let parent = f.dir.path().join("a-file");
    std::fs::write(&parent, "not a folder").unwrap();

    let error = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap_err();

    assert!(matches!(error, AccountError::VaultDownload(_)), "{error}");
    assert!(f.registry.stored().is_empty());
    assert_eq!(std::fs::read_to_string(&parent).unwrap(), "not a folder");
}

/// A name of 300 characters would make a folder name past the 255-byte limit of APFS, NTFS and
/// ext4, and the download could never succeed.
#[test]
fn a_long_name_downloads_into_a_capped_folder() {
    let f = fixture();
    cache(
        &f,
        json!([{ "vaultUuid": "uuid-long", "name": "Quarterly planning ".repeat(16) }]),
    );
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-long", &parent)
        .unwrap();

    let DownloadTarget::Provisioned(folder) = target else {
        panic!("{target:?}");
    };
    let name = folder.file_name().unwrap().to_str().unwrap();
    assert!(name.len() <= 64, "{name}");
    assert!(name.starts_with("quarterly-planning-quarterly"), "{name}");
    assert!(!name.ends_with('-'), "{name}");
    assert!(folder.join(".memry/core/data.db").is_file());
}

/// Two clicks, or the switcher and onboarding at once: every download of one vault ends in the
/// same folder, the only one bound to it.
#[test]
fn concurrent_downloads_of_one_vault_make_one_folder() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");
    let start = std::sync::Barrier::new(8);

    let targets: Vec<DownloadTarget> = std::thread::scope(|scope| {
        let downloads: Vec<_> = (0..8)
            .map(|_| {
                scope.spawn(|| {
                    start.wait();
                    f.account
                        .prepare_vault_download(&session, "uuid-work", &parent)
                        .unwrap()
                })
            })
            .collect();
        downloads.into_iter().map(|d| d.join().unwrap()).collect()
    });

    let folder = parent.join("work");
    let made = targets
        .iter()
        .filter(|t| **t == DownloadTarget::Provisioned(folder.clone()))
        .count();
    assert_eq!(made, 1, "{targets:?}");
    assert!(
        targets
            .iter()
            .all(|t| *t == DownloadTarget::Provisioned(folder.clone())
                || *t == DownloadTarget::Existing(folder.clone())),
        "{targets:?}"
    );
    assert_eq!(std::fs::read_dir(&parent).unwrap().count(), 1);
    let bound: Vec<_> = f
        .registry
        .stored()
        .into_iter()
        .filter(|v| v.vault_uuid.as_deref() == Some("uuid-work"))
        .collect();
    assert_eq!(bound.len(), 1);
}

/// A folder of that name that is there when the download makes its own is someone else's: the
/// download takes the next free name and never binds, registers or writes into the existing one.
#[test]
fn an_existing_folder_is_left_alone_and_the_next_name_is_taken() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");
    let theirs = parent.join("work");
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::write(theirs.join("plan.md"), "mine").unwrap();

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap();

    let folder = parent.join("work-2");
    assert_eq!(target, DownloadTarget::Provisioned(folder.clone()));
    assert!(folder.join(".memry/core/data.db").is_file());
    let entries: Vec<_> = std::fs::read_dir(&theirs)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(entries, ["plan.md"]);
    assert!(f.registry.get(&theirs.to_string_lossy()).is_none());
}

/// A closed vault whose folder has the name is still held by a thread that overran its close:
/// the download takes the next name, as Electron does, instead of waiting for the thread and
/// failing with "restart the app".
#[test]
fn a_held_vault_folder_is_skipped_and_the_next_name_is_taken() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");
    let held = parent.join("work");
    std::fs::create_dir_all(&held).unwrap();
    session.open(&held, OpenSource::Select).unwrap();
    let _thread = session.current().unwrap().vault;
    session.close();

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap();

    let folder = parent.join("work-2");
    assert_eq!(target, DownloadTarget::Provisioned(folder.clone()));
    assert!(folder.join(".memry/core/data.db").is_file());
}

/// The held vault's folder was deleted: the name is free on disk but the vault is still held, so
/// the download takes the next name at once. No folder is made under the held name, so a crash
/// cannot leave an empty one behind, and a held name never aborts the download.
#[cfg(unix)]
#[test]
fn a_held_vault_whose_folder_is_gone_is_skipped_without_making_its_folder() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");
    let held = parent.join("work");
    std::fs::create_dir_all(&held).unwrap();
    session.open(&held, OpenSource::Select).unwrap();
    let _thread = session.current().unwrap().vault;
    session.close();
    std::fs::remove_dir_all(&held).unwrap();

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap();

    let folder = parent.join("work-2");
    assert_eq!(target, DownloadTarget::Provisioned(folder.clone()));
    assert!(folder.join(".memry/core/data.db").is_file());
    assert!(!held.exists());
}

/// The open vault's folder was deleted (unix keeps the open databases alive): its name is free on
/// disk, but making the downloaded vault there would point the still-open vault's path-based
/// writes, and its watcher's "vault is back" rescan, at the new vault. The download takes the
/// next name and the open vault's path stays empty.
#[cfg(unix)]
#[test]
fn the_open_vault_whose_folder_is_gone_keeps_its_name_from_a_download() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");
    let open = parent.join("work");
    std::fs::create_dir_all(&open).unwrap();
    session.open(&open, OpenSource::Select).unwrap();
    std::fs::remove_dir_all(&open).unwrap();

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap();

    let folder = parent.join("work-2");
    assert_eq!(target, DownloadTarget::Provisioned(folder.clone()));
    assert!(folder.join(".memry/core/data.db").is_file());
    assert!(!open.exists(), "the open vault's folder is not recreated");
    assert_eq!(
        session.current().unwrap().path,
        open,
        "the open vault stays"
    );
}

/// Windows refuses a folder named after a device (`CON`, `NUL`, `COM1`, ...): a vault named like one downloads into `<slug>-vault`, on every OS, so one name
/// maps to one folder everywhere.
#[test]
fn a_vault_named_like_a_windows_device_downloads_into_a_suffixed_folder() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-con", "name": "CON" }]));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-con", &parent)
        .unwrap();

    let folder = parent.join("con-vault");
    assert_eq!(target, DownloadTarget::Provisioned(folder.clone()));
    assert!(folder.join(".memry/core/data.db").is_file());

    // The slug turns `.` into `-`, so `aux.txt` is `aux-txt`, which Windows accepts.
    for (name, expected) in [
        ("nul", "nul-vault"),
        ("Com1", "com1-vault"),
        ("LPT9", "lpt9-vault"),
        ("prn ", "prn-vault"),
        ("aux.txt", "aux-txt"),
        ("Console", "console"),
        ("com", "com"),
        ("com10", "com10"),
        ("con-2", "con-2"),
        ("CONIN$", "conin"),
    ] {
        assert_eq!(
            suggest_vault_folder("u", Some(name), &parent),
            parent.join(expected),
            "{name}"
        );
    }
}

/// A link named like the vault whose target is gone still takes the name: `mkdir` refuses it, so
/// the download moves on to the next name instead of retrying the same one.
#[cfg(unix)]
#[test]
fn a_dangling_link_takes_the_name() {
    let f = fixture();
    cache(&f, json!([{ "vaultUuid": "uuid-work", "name": "Work" }]));
    let session = with_session(&f);
    let parent = f.dir.path().join("Memry");
    std::fs::create_dir_all(&parent).unwrap();
    let link = parent.join("work");
    std::os::unix::fs::symlink(f.dir.path().join("gone"), &link).unwrap();

    let target = f
        .account
        .prepare_vault_download(&session, "uuid-work", &parent)
        .unwrap();

    assert_eq!(target, DownloadTarget::Provisioned(parent.join("work-2")));
    assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
    assert!(!f.dir.path().join("gone").exists());
}
