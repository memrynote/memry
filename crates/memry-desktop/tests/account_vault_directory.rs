//! The account vault directory (#3536 A5), ported from `sync/vault-directory.test.ts`: the
//! cached list, self-registration of the vaults this account syncs, icon last writer wins and
//! deleting a vault from the account. Real `memry-config.json`, real vault folders, the scripted
//! server of `account_service`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use memry_core::api::crypto::{
    decrypt_vault_icon, decrypt_vault_name, encrypt_vault_icon, encrypt_vault_name,
};
use memry_core::api::vault::Vault;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::account::vault_directory::{REFRESH_THROTTLE, suggest_vault_folder};
use memry_desktop::account::{AccountError, AccountService, device};
use memry_desktop::registry::VaultRegistry;
use memry_desktop::registry::config::{AppConfig, ConfigError};
use memry_desktop::registry::vault_icon::{self, StoredVaultIcon};
use memry_desktop::session::{OpenSource, Session};
use serde_json::{Value, json};

use crate::account_service::{Keychain, MASTER, Script, access_token};

pub(crate) struct Fixture {
    pub(crate) dir: tempfile::TempDir,
    pub(crate) script: Arc<Script>,
    pub(crate) config: Arc<AppConfig>,
    pub(crate) registry: VaultRegistry,
    pub(crate) account: AccountService,
}

/// Signed in as user `u` with the master key.
pub(crate) fn fixture() -> Fixture {
    fixture_with(true)
}

fn fixture_with(signed_in: bool) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let keychain = Arc::new(Keychain::holding_keys(Some(MASTER)));
    if signed_in {
        keychain
            .set(
                SecureStoreKey::AccessToken,
                access_token("server-device").into_bytes(),
            )
            .unwrap();
        keychain
            .set(SecureStoreKey::RefreshToken, b"refresh".to_vec())
            .unwrap();
    }
    let script = Arc::new(Script::default());
    let account = AccountService::new(
        script.clone(),
        keychain,
        "https://sync.test".into(),
        device::descriptor("1.0.0"),
        config.clone(),
    )
    .unwrap();
    Fixture {
        registry: VaultRegistry::new(config.clone()),
        dir,
        script,
        config,
        account,
    }
}

impl Fixture {
    /// A registry entry with a real folder; `binding` is `(userId, mode)`.
    pub(crate) fn local(
        &self,
        name: &str,
        uuid: Option<&str>,
        binding: Option<(&str, &str)>,
    ) -> PathBuf {
        let path = self.dir.path().join(name.to_lowercase());
        std::fs::create_dir_all(path.join(".memry")).unwrap();
        let mut entry = json!({
            "path": path.to_string_lossy(), "name": name, "noteCount": 0, "taskCount": 0,
            "lastOpened": "", "isDefault": false,
        });
        if let Some(uuid) = uuid {
            entry["vaultUuid"] = json!(uuid);
        }
        if let Some((user, mode)) = binding {
            entry["accountBinding"] = json!({ "userId": user, "mode": mode });
            if let Some(id) = uuid {
                let core = path.join(".memry/core");
                std::fs::create_dir_all(&core).unwrap();
                let vault = Vault::open(id.into(), core.to_string_lossy().into_owned()).unwrap();
                vault.bind_server_vault(id).unwrap();
                vault
                    .set_account_binding(&entry["accountBinding"].to_string())
                    .unwrap();
            }
        }
        self.config
            .update(|c| {
                let list = c.entry("vaults").or_insert_with(|| json!([]));
                list.as_array_mut().unwrap().push(entry);
                Ok::<_, ConfigError>(())
            })
            .unwrap();
        path
    }

    /// Sets the entry's `accountName`, the account name its `name` last agreed with.
    fn agreed(&self, path: &Path, account_name: &str) {
        self.config
            .update(|c| {
                let entry = c["vaults"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|v| v["path"] == json!(path.to_string_lossy()))
                    .unwrap();
                entry["accountName"] = json!(account_name);
                Ok::<_, ConfigError>(())
            })
            .unwrap();
    }

    fn entry(&self, path: &Path) -> Value {
        self.config.read(|c| {
            c["vaults"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["path"] == json!(path.to_string_lossy()))
                .cloned()
                .unwrap()
        })
    }

    fn cache(&self) -> Value {
        self.config.read(|c| {
            c.get("sync")
                .and_then(|s| s.get("accountVaultsCache"))
                .cloned()
                .unwrap_or(Value::Null)
        })
    }

    fn posts(&self) -> Vec<Value> {
        self.requests("POST", "/sync/vaults")
    }

    fn requests(&self, method: &str, path: &str) -> Vec<Value> {
        self.script
            .requests()
            .into_iter()
            .filter(|(m, p, _)| m == method && p == path)
            .map(|(_, _, body)| body)
            .collect()
    }

    async fn refresh(&self) -> bool {
        self.account
            .refresh_vault_directory(&self.registry, true)
            .await
    }
}

pub(crate) fn server_vault(uuid: &str, name: Option<&str>, item_count: i64) -> Value {
    let mut row = json!({ "vaultUuid": uuid, "itemCount": item_count, "createdAt": 1000 });
    if let Some(name) = name {
        let sealed = encrypt_vault_name(&MASTER, uuid, name).unwrap();
        row["encryptedName"] = json!(sealed.ciphertext);
        row["nameNonce"] = json!(sealed.nonce);
    }
    row
}

fn with_icon(mut row: Value, icon: Option<&str>, at: i64) -> Value {
    let uuid = row["vaultUuid"].as_str().unwrap().to_owned();
    let sealed = icon.map(|i| encrypt_vault_icon(&MASTER, &uuid, i).unwrap());
    row["encryptedIcon"] = json!(sealed.as_ref().map(|s| &s.ciphertext));
    row["iconNonce"] = json!(sealed.as_ref().map(|s| &s.nonce));
    row["iconUpdatedAt"] = json!(at);
    row
}

fn icon(value: Option<&str>, updated_at: i64, pending_sync: bool) -> StoredVaultIcon {
    StoredVaultIcon {
        value: value.map(str::to_owned),
        updated_at,
        pending_sync,
    }
}

fn write_icon(vault: &Path, icon: &StoredVaultIcon) {
    std::fs::write(
        vault.join(".memry/config.json"),
        json!({ "vaultIcon": { "value": icon.value, "updatedAt": icon.updated_at, "pendingSync": icon.pending_sync } })
            .to_string(),
    )
    .unwrap();
}

#[tokio::test]
async fn fetches_the_list_decrypts_names_and_caches_it() {
    let f = fixture();
    f.script.answer(
        200,
        json!({ "vaults": [
            server_vault("uuid-a", Some("Alpha"), 12),
            { "vaultUuid": "uuid-x", "itemCount": 1, "createdAt": 1000, "encryptedName": "garbage", "nameNonce": "garbage" },
        ]}),
    );

    f.refresh().await;

    let cache = f.cache();
    assert!(cache["fetchedAt"].as_i64().unwrap() > 0);
    assert_eq!(
        cache["vaults"],
        json!([
            { "vaultUuid": "uuid-a", "name": "Alpha", "itemCount": 12, "createdAt": 1000 },
            { "vaultUuid": "uuid-x", "name": null, "itemCount": 1, "createdAt": 1000 },
        ])
    );
}

#[tokio::test]
async fn registers_bound_vaults_the_server_lacks_or_names_differently() {
    let f = fixture();
    f.local("Alpha", Some("uuid-a"), Some(("u", "sync")));
    // Renamed here: the entry last agreed with the account's "Old Name".
    let renamed = f.local("New Name", Some("uuid-b"), Some(("u", "sync")));
    f.agreed(&renamed, "Old Name");
    f.local("Same", Some("uuid-c"), Some(("u", "sync")));
    f.local("NoUuid", None, Some(("u", "sync")));
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-b", Some("Old Name"), 3), server_vault("uuid-c", Some("Same"), 3)] }),
    );
    f.script.answer(200, json!({ "success": true }));
    f.script.answer(200, json!({ "success": true }));

    f.refresh().await;

    let posted: Vec<_> = f
        .posts()
        .iter()
        .map(|b| b["vaultUuid"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(posted, ["uuid-a", "uuid-b"]);
    let body = &f.posts()[1];
    let sealed = (body["encryptedName"].as_str(), body["nameNonce"].as_str());
    let (Some(sealed), Some(nonce)) = sealed else {
        panic!("{body}")
    };
    assert_eq!(
        decrypt_vault_name(
            MASTER.to_vec(),
            "uuid-b".into(),
            sealed.into(),
            nonce.into()
        )
        .as_deref(),
        Some("New Name")
    );
    assert_eq!(
        f.entry(&renamed)["accountName"],
        "New Name",
        "agreed after the push"
    );
}

/// Another device renamed the vault: the entry still agrees with the old account name, so the
/// new one is adopted and nothing is pushed back, on this refresh or the next.
#[tokio::test]
async fn adopts_a_rename_made_on_another_device_and_pushes_nothing() {
    let f = fixture();
    let local = f.local("Old Name", Some("uuid-b"), Some(("u", "sync")));
    f.agreed(&local, "Old Name");
    let listed = json!({ "vaults": [server_vault("uuid-b", Some("New Name"), 3)] });
    // No registration is answered: a POST fails the test.
    f.script.answer(200, listed.clone());

    assert!(f.refresh().await, "the vault list changed");
    let entry = f.entry(&local);
    assert_eq!(
        (&entry["name"], &entry["accountName"]),
        (&json!("New Name"), &json!("New Name"))
    );

    f.script.answer(200, listed);
    assert!(!f.refresh().await);
    assert!(f.posts().is_empty(), "{:?}", f.posts());
}

/// An entry from an older build has no `accountName` and counts its name as agreed: an
/// Electron-style folder name that differs from the account's adopts the account's name
/// instead of fighting over it.
#[tokio::test]
async fn an_entry_without_an_agreed_name_adopts_the_account_name() {
    let f = fixture();
    let local = f.local("iphone", Some("uuid-p"), Some(("u", "sync")));
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-p", Some("iPhone"), 3)] }),
    );
    f.script.answer(200, json!({ "success": true }));

    f.refresh().await;

    assert!(f.posts().is_empty(), "{:?}", f.posts());
    let entry = f.entry(&local);
    assert_eq!(
        (&entry["name"], &entry["accountName"]),
        (&json!("iPhone"), &json!("iPhone"))
    );
}

/// An older entry that matches the account records the agreement and pushes nothing.
#[tokio::test]
async fn an_entry_without_an_agreed_name_that_matches_records_it() {
    let f = fixture();
    let local = f.local("Same", Some("uuid-c"), Some(("u", "sync")));
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-c", Some("Same"), 3)] }),
    );
    f.script.answer(200, json!({ "success": true }));

    assert!(!f.refresh().await);

    assert!(f.posts().is_empty(), "{:?}", f.posts());
    assert_eq!(f.entry(&local)["accountName"], "Same");
}

#[tokio::test]
async fn never_registers_a_vault_this_account_does_not_sync() {
    let f = fixture();
    f.local("Theirs", Some("uuid-theirs"), Some(("user-2", "sync")));
    f.local("Local", Some("uuid-local"), Some(("u", "local")));
    f.local("Legacy", Some("uuid-legacy"), None);
    let stale = f.local("Stale", Some("uuid-stale"), Some(("u", "sync")));
    let db = rusqlite::Connection::open(stale.join(".memry/core/data.db")).unwrap();
    db.execute(
        "UPDATE meta SET value='not json' WHERE key='sync.account-binding.v1'",
        [],
    )
    .unwrap();
    f.script.answer(200, json!({ "vaults": [] }));

    f.refresh().await;

    assert!(f.posts().is_empty());
}

/// A 402 (no plan, vault limit) skips that vault; the next one still registers.
#[tokio::test]
async fn a_payment_required_registration_is_tolerated() {
    let f = fixture();
    f.local("Alpha", Some("uuid-a"), Some(("u", "sync")));
    f.local("Beta", Some("uuid-b"), Some(("u", "sync")));
    f.script.answer(200, json!({ "vaults": [] }));
    f.script
        .answer(402, json!({ "error": "Active sync subscription required" }));
    f.script.answer(200, json!({ "success": true }));

    f.refresh().await;

    assert_eq!(f.posts().len(), 2);
    assert_eq!(f.cache()["vaults"], json!([]));
}

#[tokio::test(start_paused = true)]
async fn non_forced_refreshes_are_throttled() {
    let f = fixture();
    f.script.answer(200, json!({ "vaults": [] }));
    f.refresh().await;
    assert!(!f.account.refresh_vault_directory(&f.registry, false).await);
    assert_eq!(f.requests("GET", "/sync/vaults").len(), 1);

    f.script.answer(200, json!({ "vaults": [] }));
    f.refresh().await;
    assert_eq!(f.requests("GET", "/sync/vaults").len(), 2, "force skips it");

    tokio::time::advance(REFRESH_THROTTLE + Duration::from_secs(1)).await;
    f.script.answer(200, json!({ "vaults": [] }));
    f.account.refresh_vault_directory(&f.registry, false).await;
    assert_eq!(f.requests("GET", "/sync/vaults").len(), 3);
}

#[tokio::test]
async fn signed_out_is_a_silent_no_op() {
    let f = fixture_with(false);
    f.refresh().await;
    assert!(f.script.requests().is_empty());
    assert_eq!(f.cache(), Value::Null);
}

#[tokio::test]
async fn a_failed_read_keeps_the_last_cache() {
    let f = fixture();
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-a", Some("Alpha"), 1)] }),
    );
    f.refresh().await;
    f.script.answer(400, json!({ "error": "refused" }));
    f.refresh().await;
    assert_eq!(f.cache()["vaults"][0]["name"], "Alpha");
}

// --- icons ---------------------------------------------------------------------------------

fn synced(f: &Fixture) -> PathBuf {
    f.local("Alpha", Some("uuid-a"), Some(("u", "sync")))
}

#[tokio::test]
async fn pushes_a_pending_local_icon_the_account_lacks() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("icon:Book01Icon"), 500, true));
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-a", Some("Alpha"), 0)] }),
    );
    f.script.answer(200, json!({ "applied": true }));

    assert!(!f.refresh().await);

    let put = &f.requests("PUT", "/sync/vaults/uuid-a/icon")[0];
    assert_eq!(put["iconUpdatedAt"], 500);
    assert_eq!(
        decrypt_vault_icon(
            &MASTER,
            "uuid-a",
            put["encryptedIcon"].as_str().unwrap(),
            put["iconNonce"].as_str().unwrap()
        )
        .as_deref(),
        Some("icon:Book01Icon")
    );
    assert_eq!(
        vault_icon::read(&vault),
        Some(icon(Some("icon:Book01Icon"), 500, false))
    );
}

#[tokio::test]
async fn pushes_a_reset_as_an_empty_envelope() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(None, 200, true));
    f.script.answer(
        200,
        json!({ "vaults": [with_icon(server_vault("uuid-a", Some("Alpha"), 0), Some("🌿"), 100)] }),
    );
    f.script.answer(200, json!({ "applied": true }));

    f.refresh().await;

    assert_eq!(
        f.requests("PUT", "/sync/vaults/uuid-a/icon"),
        [json!({ "encryptedIcon": null, "iconNonce": null, "iconUpdatedAt": 200 })]
    );
}

#[tokio::test]
async fn a_failed_push_keeps_the_change_pending() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("🌿"), 500, true));
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-a", Some("Alpha"), 0)] }),
    );
    f.script.answer(404, json!({ "error": "not found" }));

    f.refresh().await;

    assert_eq!(vault_icon::read(&vault), Some(icon(Some("🌿"), 500, true)));
}

#[tokio::test]
async fn adopts_a_newer_account_icon_and_reports_it() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("🌿"), 500, true));
    f.script.answer(
        200,
        json!({ "vaults": [with_icon(server_vault("uuid-a", Some("Alpha"), 0), Some("icon:Leaf01Icon"), 900)] }),
    );

    assert!(f.refresh().await, "the windows hear of it");

    assert!(f.requests("PUT", "/sync/vaults/uuid-a/icon").is_empty());
    assert_eq!(
        vault_icon::read(&vault),
        Some(icon(Some("icon:Leaf01Icon"), 900, false))
    );
}

#[tokio::test]
async fn adopts_an_account_reset_over_an_older_local_icon() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("🌿"), 500, false));
    f.script.answer(
        200,
        json!({ "vaults": [with_icon(server_vault("uuid-a", Some("Alpha"), 0), None, 900)] }),
    );

    assert!(f.refresh().await);
    assert_eq!(vault_icon::read(&vault), Some(icon(None, 900, false)));
}

#[tokio::test]
async fn keeps_the_local_icon_when_the_account_copy_is_unusable() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("🌿"), 500, false));
    let mut garbage = server_vault("uuid-a", Some("Alpha"), 0);
    garbage["encryptedIcon"] = json!("garbage");
    garbage["iconNonce"] = json!("garbage");
    garbage["iconUpdatedAt"] = json!(900);
    // Opens, but is not an icon this build can draw (`VaultIconSchema`).
    let undrawable = with_icon(
        server_vault("uuid-a", Some("Alpha"), 0),
        Some("custom:x"),
        900,
    );
    for row in [garbage, undrawable] {
        f.script.answer(200, json!({ "vaults": [row] }));
        assert!(!f.refresh().await);
        assert_eq!(vault_icon::read(&vault), Some(icon(Some("🌿"), 500, false)));
    }
}

#[tokio::test]
async fn a_server_without_icons_and_an_unbound_vault_touch_nothing() {
    let f = fixture();
    let vault = synced(&f);
    let local = f.local("Kept", Some("uuid-k"), Some(("u", "local")));
    write_icon(&vault, &icon(Some("🌿"), 500, false));
    write_icon(&local, &icon(None, 500, true));
    f.script.answer(
        200,
        json!({ "vaults": [
            server_vault("uuid-a", Some("Alpha"), 0),
            with_icon(server_vault("uuid-k", Some("Kept"), 0), Some("🌿"), 900),
        ]}),
    );

    assert!(!f.refresh().await);
    assert!(f.script.requests().iter().all(|(m, _, _)| m == "GET"));
    assert_eq!(vault_icon::read(&local), Some(icon(None, 500, true)));
}

#[tokio::test]
async fn the_same_change_time_on_both_sides_clears_the_pending_flag() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("🌿"), 900, true));
    f.script.answer(
        200,
        json!({ "vaults": [with_icon(server_vault("uuid-a", Some("Alpha"), 0), Some("🌿"), 900)] }),
    );

    assert!(!f.refresh().await);
    assert_eq!(vault_icon::read(&vault), Some(icon(Some("🌿"), 900, false)));
}

/// `vault-directory.ts:173-179`: the user changes the icon while the push of the older change
/// is in flight. The account acknowledges the pushed change only, so the newer one stays
/// pending for the next refresh.
#[tokio::test]
async fn an_icon_change_during_the_push_stays_pending() {
    let f = fixture();
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("icon:Book01Icon"), 500, true));
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-a", Some("Alpha"), 0)] }),
    );
    let pushing = f.script.held_answer(200, json!({ "applied": true }));

    let changing = async {
        while f.requests("PUT", "/sync/vaults/uuid-a/icon").is_empty() {
            tokio::task::yield_now().await;
        }
        vault_icon::set(&f.registry, vault.to_str().unwrap(), Some("🌿"), 600).expect("set");
        pushing.notify_one();
    };
    tokio::join!(f.refresh(), changing);

    assert_eq!(
        f.requests("PUT", "/sync/vaults/uuid-a/icon")[0]["iconUpdatedAt"],
        500
    );
    assert_eq!(vault_icon::read(&vault), Some(icon(Some("🌿"), 600, true)));
}

// --- list ----------------------------------------------------------------------------------

#[tokio::test]
async fn the_list_joins_the_cache_with_local_copies_and_works_offline() {
    let f = fixture();
    let alpha = f.local("Alpha", Some("uuid-a"), Some(("u", "sync")));
    f.script.answer(
        200,
        json!({ "vaults": [server_vault("uuid-a", Some("Alpha"), 12), server_vault("uuid-b", Some("My Notes"), 4)] }),
    );
    f.refresh().await;
    let parent = f.dir.path().join("parent");

    // No answer is scripted: the list reads only the cache.
    let listed = f.account.list_account_vaults(&f.registry, &parent);

    assert_eq!(listed.len(), 2);
    assert_eq!(
        listed[0].local_path.as_deref(),
        Some(alpha.to_str().unwrap())
    );
    assert_eq!(
        (listed[0].item_count, listed[0].created_at),
        (12, Some(1000))
    );
    assert_eq!(listed[1].local_path, None);
    assert_eq!(listed[1].name.as_deref(), Some("My Notes"));
    assert_eq!(
        listed[1].suggested_path,
        parent.join("my-notes").to_string_lossy()
    );
}

#[tokio::test]
async fn the_list_is_empty_without_a_cache() {
    let f = fixture();
    assert!(
        f.account
            .list_account_vaults(&f.registry, f.dir.path())
            .is_empty()
    );
}

#[test]
fn suggested_folders_slugify_fall_back_and_avoid_collisions() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    assert_eq!(
        suggest_vault_folder("uuid-1234567890", Some("My Vault!"), p),
        p.join("my-vault")
    );
    assert_eq!(
        suggest_vault_folder("abcdefgh-rest", None, p),
        p.join("memry-vault-abcdefgh")
    );
    assert_eq!(
        suggest_vault_folder("abcdefgh-rest", Some("!!!"), p),
        p.join("memry-vault-abcdefgh")
    );
    assert_eq!(
        suggest_vault_folder("u", Some("  a - B_c  "), p),
        p.join("a---b_c")
    );
    std::fs::create_dir_all(p.join("work")).unwrap();
    std::fs::create_dir_all(p.join("work-2")).unwrap();
    assert_eq!(suggest_vault_folder("u", Some("Work"), p), p.join("work-3"));
}

/// The name of a link whose target is gone is taken, though the path does not resolve.
#[cfg(unix)]
#[test]
fn a_dangling_link_is_not_a_free_folder() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    std::os::unix::fs::symlink(p.join("gone"), p.join("work")).unwrap();
    assert_eq!(suggest_vault_folder("u", Some("Work"), p), p.join("work-2"));
}

// --- delete --------------------------------------------------------------------------------

pub(crate) fn with_session(f: &Fixture) -> Session {
    Session::new(VaultRegistry::new(f.config.clone()))
}

#[tokio::test]
async fn delete_removes_the_account_vault_and_the_entry_and_keeps_files() {
    let f = fixture();
    let other = f.local("Other", Some("uuid-o"), Some(("u", "sync")));
    std::fs::write(other.join("keep-me.md"), "# keep me\n").unwrap();
    let session = with_session(&f);
    f.script.answer(200, json!({ "success": true }));

    f.account
        .delete_account_vault(&session, "uuid-o")
        .await
        .unwrap();

    assert_eq!(f.requests("DELETE", "/sync/vaults/uuid-o").len(), 1);
    assert!(f.registry.stored().is_empty(), "it cannot register again");
    assert_eq!(
        std::fs::read_to_string(other.join("keep-me.md")).unwrap(),
        "# keep me\n"
    );
}

#[tokio::test]
async fn delete_of_a_cloud_only_vault_succeeds() {
    let f = fixture();
    let session = with_session(&f);
    f.script.answer(200, json!({ "success": true }));
    f.account
        .delete_account_vault(&session, "uuid-cloud")
        .await
        .unwrap();
    assert_eq!(f.requests("DELETE", "/sync/vaults/uuid-cloud").len(), 1);
}

#[tokio::test]
async fn delete_refuses_the_open_vault() {
    let f = fixture();
    let path = f.dir.path().join("open");
    std::fs::create_dir_all(&path).unwrap();
    let session = with_session(&f);
    session.open(&path, OpenSource::Select).unwrap();
    let uuid = f.registry.stored()[0]
        .vault_uuid
        .clone()
        .expect("stamped at open");

    let error = f
        .account
        .delete_account_vault(&session, &uuid)
        .await
        .unwrap_err();

    assert!(matches!(error, AccountError::DeleteOpenVault), "{error}");
    assert!(f.script.requests().is_empty());
    assert_eq!(f.registry.stored().len(), 1);
}

#[tokio::test]
async fn delete_signed_out_is_refused() {
    let f = fixture_with(false);
    f.local("Other", Some("uuid-o"), None);
    let error = f
        .account
        .delete_account_vault(&with_session(&f), "uuid-o")
        .await
        .unwrap_err();
    assert!(matches!(error, AccountError::DeleteSignedOut), "{error}");
    assert_eq!(f.registry.stored().len(), 1);
}

#[tokio::test]
async fn a_failed_delete_keeps_the_local_entry() {
    let f = fixture();
    f.local("Other", Some("uuid-o"), Some(("u", "sync")));
    f.script.answer(400, json!({ "error": "refused" }));
    assert!(
        f.account
            .delete_account_vault(&with_session(&f), "uuid-o")
            .await
            .is_err()
    );
    assert_eq!(f.registry.stored().len(), 1);
}

/// #4783: a refresh that a sign-out overtakes while the list is on its way caches nothing, so
/// the next account never sees this one's vault names.
#[tokio::test]
async fn a_refresh_a_sign_out_overtakes_caches_nothing() {
    let f = fixture();
    let session = with_session(&f);
    let held = f.script.held_answer(
        200,
        json!({ "vaults": [server_vault("uuid-a", Some("Alpha"), 1)] }),
    );
    f.script.answer(200, json!({}));

    let signing_out = async {
        while f.script.count("/sync/vaults") == 0 {
            tokio::task::yield_now().await;
        }
        f.account.sign_out(&session).await.unwrap();
        held.notify_one();
    };
    tokio::join!(f.refresh(), signing_out);

    assert_eq!(f.cache(), Value::Null);
    assert!(
        f.account
            .list_account_vaults(&f.registry, f.dir.path())
            .is_empty()
    );
}

/// A delete while a refresh is registering waits for it, so the refresh never registers the
/// deleted vault again after the delete.
#[tokio::test]
async fn a_delete_during_a_refresh_is_never_undone_by_it() {
    let f = fixture();
    let session = with_session(&f);
    f.local("Alpha", Some("uuid-a"), Some(("u", "sync")));
    f.local("Beta", Some("uuid-b"), Some(("u", "sync")));
    f.script.answer(200, json!({ "vaults": [] }));
    let held = f.script.held_answer(200, json!({ "success": true }));
    f.script.answer(200, json!({ "success": true }));
    f.script.answer(200, json!({ "success": true }));

    let deleting = async {
        while f.posts().is_empty() {
            tokio::task::yield_now().await;
        }
        let (deleted, ()) =
            tokio::join!(f.account.delete_account_vault(&session, "uuid-b"), async {
                for _ in 0..20 {
                    tokio::task::yield_now().await;
                }
                held.notify_one();
            });
        deleted.unwrap();
    };
    tokio::join!(f.refresh(), deleting);

    let order: Vec<String> = f
        .script
        .requests()
        .into_iter()
        .filter(|(method, path, _)| path.starts_with("/sync/vaults") && method != "GET")
        .map(|(method, path, body)| match body["vaultUuid"].as_str() {
            Some(uuid) => format!("{method} {uuid}"),
            None => format!("{method} {path}"),
        })
        .collect();
    assert_eq!(
        order.last().map(String::as_str),
        Some("DELETE /sync/vaults/uuid-b"),
        "{order:?}"
    );
}

/// VERIFY-5060 P4: a refresh that starts while a sign-out waits on `/auth/logout` (the session
/// still reads `Registered`; offline, until the transport times out) caches nothing, so the
/// emptied config never gets this account's vault names back.
#[tokio::test]
async fn a_refresh_started_during_a_slow_logout_caches_nothing() {
    let f = fixture();
    let session = with_session(&f);
    let logout = f.script.held_answer(200, json!({}));
    let list = f.script.held_answer(
        200,
        json!({ "vaults": [server_vault("uuid-a", Some("Alpha"), 1)] }),
    );
    let signed_out = AtomicBool::new(false);
    let refreshed = AtomicBool::new(false);

    let signing_out = async {
        f.account.sign_out(&session).await.unwrap();
        signed_out.store(true, Ordering::SeqCst);
    };
    let racing = async {
        while f.script.count("/auth/logout") == 0 {
            tokio::task::yield_now().await;
        }
        let refreshing = async {
            f.refresh().await;
            refreshed.store(true, Ordering::SeqCst);
        };
        let releasing = async {
            while f.script.count("/sync/vaults") == 0 && !refreshed.load(Ordering::SeqCst) {
                tokio::task::yield_now().await;
            }
            logout.notify_one();
            while !signed_out.load(Ordering::SeqCst) {
                tokio::task::yield_now().await;
            }
            list.notify_one();
        };
        tokio::join!(refreshing, releasing);
    };
    tokio::join!(signing_out, racing);

    assert_eq!(f.cache(), Value::Null);
    assert_eq!(f.config.read(|c| c.get("sync").cloned()), Some(json!({})));
}

/// A sign-out that lands while a vault registers stops that vault's icon push too, and the
/// change stays pending.
#[tokio::test]
async fn a_sign_out_during_a_registration_pushes_no_icon() {
    let f = fixture();
    let session = with_session(&f);
    let vault = synced(&f);
    write_icon(&vault, &icon(Some("icon:Book01Icon"), 500, true));
    f.script.answer(200, json!({ "vaults": [] }));
    let registering = f.script.held_answer(200, json!({ "success": true }));
    f.script.answer(200, json!({}));
    f.script.answer(200, json!({ "applied": true }));

    let signing_out = async {
        while f.posts().is_empty() {
            tokio::task::yield_now().await;
        }
        f.account.sign_out(&session).await.unwrap();
        registering.notify_one();
    };
    tokio::join!(f.refresh(), signing_out);

    assert!(f.requests("PUT", "/sync/vaults/uuid-a/icon").is_empty());
    assert_eq!(
        vault_icon::read(&vault),
        Some(icon(Some("icon:Book01Icon"), 500, true))
    );
}
