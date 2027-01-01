//! Which account a vault syncs with, and the sync state a sign-out ends (#3536 A4). Ported from
//! Electron's `sync/vault-account-binding.ts` and `sync/session-teardown.ts`.
//!
//! The binding is Electron's settings row `sync.account-binding.v1` (`{userId, mode}` JSON),
//! kept in the folder. Older desktops read a private scope as a foreign Cloud owner before
//! checking the UUID, even when the registry is missing.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::api::auth::{AuthSession, LocalDevice};
use crate::api::errors::{StorageError, SyncError};
use crate::domain::projects;
use crate::domain::reminders::fire::FIRE_ACTOR;
use crate::protocol::account_admin::segment;
use crate::storage::Db;
use crate::storage::nested_tx;

use super::clock::OFFLINE_CLOCK_DEVICE_ID;
use super::first_sync_store::{read_meta, write_meta};
use super::pause::META_SYNC_PAUSED;
use super::server_vault;

pub(crate) mod history;
pub(crate) use history::no_pending_work;

const REGISTERING: &str = "sync.private-registering.v1";
const PRIVATE: &str = "sync.private-binding.v1";
const LOCAL: &str = "vault.local-creation.v1";
const RESERVED: &str = "private:";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredBinding {
    pub user_id: String,
    pub mode: BindingMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BindingMode {
    Sync,
    Local,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum VaultEligibility {
    /// No private provenance. Only the legacy Cloud adoption flow may proceed.
    LegacyCloud,
    NeedsConsent,
    Current,
    Foreign,
    Uncertain,
    ReconciliationRequired,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PrivateBinding {
    pub(crate) scope: String,
    pub(crate) generation: String,
    pub(crate) vault_id: String,
    pub(crate) reconciling: Option<String>,
}

#[derive(Clone)]
pub(crate) enum Target {
    Cloud { owner: Option<String> },
    Private(PrivateBinding),
    Local(LocalDevice, Option<String>),
}

pub(crate) fn refused(what: &str) -> StorageError {
    StorageError::Invalid {
        what: what.to_owned(),
    }
}

impl Target {
    pub(crate) fn for_session(session: &AuthSession, id: &str) -> Result<Self, SyncError> {
        let user = session.account_user_id();
        let Some(server) = session.private_server() else {
            return Ok(Self::Cloud { owner: user });
        };
        let owner = user.ok_or(SyncError::Locked)?;
        session.registered_device_id()?;
        let key = zeroize::Zeroizing::new(session.master_key()?.ok_or(SyncError::Locked)?);
        let verifier = crate::crypto::keys::account_key_verifier(&key)?;
        let scope = serde_json::to_vec(&(&server.origin, &server.instance_id, owner, id, verifier))
            .expect("string tuple serializes");
        Ok(Self::Private(PrivateBinding {
            scope: hex::encode(Sha256::digest(scope)),
            generation: server.generation.clone(),
            vault_id: id.to_owned(),
            reconciling: None,
        }))
    }
}

impl PrivateBinding {
    pub(crate) fn guard(&self) -> StoredBinding {
        StoredBinding {
            user_id: format!("{RESERVED}{}", self.scope),
            mode: BindingMode::Sync,
        }
    }

    pub(crate) fn save(&self, conn: &Connection) -> Result<(), StorageError> {
        write_meta(
            conn,
            PRIVATE,
            &serde_json::to_string(self).expect("private binding serializes"),
        )
    }
}

pub fn stored(conn: &Connection) -> Result<Option<StoredBinding>, StorageError> {
    read(conn)?
        .map(|json| {
            serde_json::from_str::<StoredBinding>(&json)
                .ok()
                .filter(|b| !b.user_id.trim().is_empty())
                .ok_or_else(|| refused("The vault account binding is unreadable. Sync is paused."))
        })
        .transpose()
}

pub(crate) fn private(conn: &Connection) -> Result<Option<PrivateBinding>, StorageError> {
    let unknown: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM meta WHERE key GLOB 'sync.private-binding.*' AND key <> ?1)",
        [PRIVATE],
        |r| r.get(0),
    ).map_err(failed)?;
    if unknown {
        return Err(refused("This vault needs a newer version to sync."));
    }
    read_meta(conn, PRIVATE)?
        .map(|json| {
            serde_json::from_str::<PrivateBinding>(&json)
                .ok()
                .filter(|record| {
                    record.scope.len() == 64
                        && record.scope.bytes().all(|byte| byte.is_ascii_hexdigit())
                        && record.vault_id.len() <= 128
                        && segment(&record.vault_id).is_ok()
                        && !record.generation.is_empty()
                        && record
                            .reconciling
                            .as_ref()
                            .is_none_or(|generation| !generation.is_empty())
                })
                .ok_or_else(|| refused("The private vault binding is unreadable. Sync is paused."))
        })
        .transpose()
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Creation {
    folder: String,
    device: String,
    vault: String,
}

fn folder(db: &Db) -> Result<String, StorageError> {
    let path = db
        .path()
        .and_then(|p| p.canonicalize().ok())
        .ok_or_else(|| refused("The local vault path cannot be verified."))?;
    Ok(hex::encode(Sha256::digest(
        path.as_os_str().as_encoded_bytes(),
    )))
}

pub(crate) fn created(db: &Db, vault: String, device: String) -> Result<(), StorageError> {
    let creation = Creation {
        folder: folder(db)?,
        device,
        vault,
    };
    db.call_blocking(move |conn| {
        let tx = nested_tx::begin(conn).map_err(failed)?;
        crate::storage::vault_identity::record_creation(&tx, &creation.vault)?;
        tx.execute(
            "INSERT INTO meta(key, value) VALUES (?1, ?2)",
            params![
                LOCAL,
                serde_json::to_string(&creation).expect("creation serializes")
            ],
        )
        .map_err(failed)?;
        tx.commit().map_err(failed)
    })
}

pub(crate) fn decide(
    conn: &Connection,
    target: &Target,
    id: &str,
    db: &Db,
) -> Result<VaultEligibility, StorageError> {
    use VaultEligibility::*;
    if id.trim().is_empty() {
        return Ok(Uncertain);
    }
    let legacy = stored(conn)?;
    let bound = server_vault::bound(conn)?;
    if let Some(record) = private(conn)? {
        if legacy.as_ref() != Some(&record.guard()) || bound.as_ref() != Some(&record.vault_id) {
            return Ok(Uncertain);
        }
        if record.vault_id != id {
            return Ok(Foreign);
        }
        let want = match target {
            Target::Local(_, Some(scope)) if scope == &record.scope => {
                return Ok(Current);
            }
            Target::Private(want) => want,
            _ => return Ok(Foreign),
        };
        return Ok(if record.scope != want.scope {
            Foreign
        } else if record.generation != want.generation || record.reconciling.is_some() {
            ReconciliationRequired
        } else if read_meta(conn, REGISTERING)?.is_some() {
            NeedsConsent
        } else {
            Current
        });
    }
    if legacy
        .as_ref()
        .is_some_and(|b| b.user_id.starts_with(RESERVED))
    {
        return Ok(Uncertain);
    }
    if let Target::Cloud { owner } = target {
        return Ok(match legacy {
            Some(b) if b.mode == BindingMode::Sync && Some(&b.user_id) != owner.as_ref() => Foreign,
            Some(b) if b.mode == BindingMode::Local => Uncertain,
            _ if bound.as_deref().is_some_and(|v| v != id) => Foreign,
            _ if read_meta(conn, LOCAL)?.is_some() => Uncertain,
            // A server ID routes requests. It does not identify the account or origin,
            // even before the first pass or the first scan of offline files.
            None if bound.is_some() || history::missing_owner(conn)? => Uncertain,
            _ => LegacyCloud,
        });
    }
    if legacy.is_some() || bound.is_some() {
        return Ok(Foreign);
    }
    let Some(creation) =
        read_meta(conn, LOCAL)?.and_then(|s| serde_json::from_str::<Creation>(&s).ok())
    else {
        return Ok(Uncertain);
    };
    if creation.vault != id
        || creation.folder != folder(db)?
        || creation.device.is_empty()
        || matches!(target, Target::Local(device, _) if device.device_id() != creation.device)
        || history::prior_sync(conn)?
        || has_foreign_history(conn, &[creation.device])?
        || has_checkpoints(db)
    {
        return Ok(Uncertain);
    }
    Ok(NeedsConsent)
}

fn has_checkpoints(db: &Db) -> bool {
    let Some(dir) = db.path().and_then(|p| p.parent()) else {
        return true;
    };
    ["upload-resume", "images/.partial", "pack-spill"]
        .iter()
        .any(|name| dir.join(name).try_exists().unwrap_or(true))
}

pub(crate) fn authorized_vault(db: &Db, session: &AuthSession) -> Result<String, SyncError> {
    let id = db
        .call_blocking(|conn| server_vault::bound(conn))?
        .ok_or_else(|| StorageError::Failed {
            what: "this vault is bound to no server vault; bind it before syncing".into(),
        })?;
    authorize(db, session, &id)?;
    Ok(id)
}

pub(crate) fn authorize(db: &Db, session: &AuthSession, id: &str) -> Result<(), SyncError> {
    let target = Target::for_session(session, id)?;
    db.call_blocking(|c| match decide(c, &target, id, db)? {
        VaultEligibility::Current | VaultEligibility::LegacyCloud => Ok(()),
        VaultEligibility::ReconciliationRequired => {
            Err(refused("Reconcile this restored server before syncing."))
        }
        _ => Err(refused(
            "This vault cannot sync with this server or account.",
        )),
    })?;
    Ok(())
}

pub(crate) fn attach(db: &Db, session: &AuthSession, id: &str) -> Result<(), SyncError> {
    let target = Target::for_session(session, id)?;
    let Target::Private(want) = &target else {
        return Err(refused("Select a private server first.").into());
    };
    if id.len() > 128 || segment(id).is_err() {
        return Err(refused("Invalid server vault ID.").into());
    }
    db.call_blocking(|c| {
        let tx = nested_tx::begin(c).map_err(failed)?;
        match decide(&tx, &target, id, db)? {
            VaultEligibility::Current => return Ok(()),
            VaultEligibility::NeedsConsent => (),
            _ => return Err(refused("This vault cannot be attached to this server.")),
        }
        server_vault::bind(&tx, id)?;
        want.save(&tx)?;
        write_meta(&tx, REGISTERING, "1")?;
        let guard = serde_json::to_string(&want.guard()).expect("guard serializes");
        write_meta(&tx, META_ACCOUNT_BINDING, &guard)?;
        tx.execute("DELETE FROM meta WHERE key=?1", [LOCAL])
            .map_err(failed)?;
        tx.commit().map_err(failed)
    })?;
    session.remember_local_scope(id, &want.scope)
}

pub(crate) fn registered(db: &Db, session: &AuthSession, id: &str) -> Result<(), SyncError> {
    let Target::Private(want) = Target::for_session(session, id)? else {
        return Err(refused("Select a private server first.").into());
    };
    db.call_blocking(|conn| {
        let tx = nested_tx::begin(conn).map_err(failed)?;
        if private(&tx)?.as_ref() != Some(&want) {
            return Err(refused("The vault binding changed during registration."));
        }
        tx.execute("DELETE FROM meta WHERE key=?1", [REGISTERING])
            .map_err(failed)?;
        tx.commit().map_err(failed)
    })?;
    Ok(())
}

/// `VAULT_ACCOUNT_BINDING_SETTING` (`vault-account-binding.ts:39`).
pub const META_ACCOUNT_BINDING: &str = "sync.account-binding.v1";

pub fn read(conn: &Connection) -> Result<Option<String>, StorageError> {
    read_meta(conn, META_ACCOUNT_BINDING)
}

fn require_cloud(conn: &Connection) -> Result<(), StorageError> {
    if private(conn)?.is_some()
        || read_meta(conn, LOCAL)?.is_some()
        || stored(conn)?.is_some_and(|binding| binding.user_id.starts_with(RESERVED))
    {
        return Err(refused("This vault is not available for Cloud adoption."));
    }
    Ok(())
}

/// A closed folder's registry mirror is only a hint. Never create or migrate a
/// database while refreshing account names or icons.
pub fn matches_cloud_mirror(
    path: &std::path::Path,
    user: &str,
    id: &str,
) -> Result<bool, StorageError> {
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(failed)?;
    let tx = nested_tx::begin_read(&conn).map_err(failed)?;
    require_cloud(&tx)?;
    Ok(
        stored(&tx)?.is_some_and(|b| b.mode == BindingMode::Sync && b.user_id == user)
            && server_vault::bound(&tx)?.as_deref() == Some(id),
    )
}

pub(crate) fn bind_cloud_id(conn: &Connection, id: &str) -> Result<(), StorageError> {
    require_cloud(conn)?;
    server_vault::bind(conn, id)
}

/// A Cloud selection is one write: a crash must not leave a registered ID without its owner.
pub fn bind_cloud(conn: &Connection, id: &str, user: &str) -> Result<(), StorageError> {
    if user.trim().is_empty() || user.starts_with(RESERVED) {
        return Err(refused("A Cloud account is required."));
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    require_cloud(&tx)?;
    match stored(&tx)? {
        None if server_vault::bound(&tx)?.is_some() || history::missing_owner(&tx)? => {
            return Err(refused("This vault has no verified Cloud owner."));
        }
        Some(b) if b.user_id != user => {
            return Err(refused("This vault belongs to another account."));
        }
        _ => (),
    }
    server_vault::bind(&tx, id)?;
    let binding = StoredBinding {
        user_id: user.to_owned(),
        mode: BindingMode::Sync,
    };
    let json = serde_json::to_string(&binding).expect("binding serializes");
    write_meta(&tx, META_ACCOUNT_BINDING, &json)?;
    tx.commit().map_err(failed)
}

pub fn write(conn: &Connection, json: &str) -> Result<(), StorageError> {
    require_cloud(conn)?;
    write_meta(conn, META_ACCOUNT_BINDING, json)
}

/// Record queue entries only reference `sync_items`. Document updates carry their own
/// payload in the outbox. Only an untouched Inbox is automatic.
pub fn has_local_rows(conn: &Connection) -> Result<bool, StorageError> {
    let tx = nested_tx::begin_read(conn).map_err(failed)?;
    let seed = projects::inbox_is_seed(&tx)?;
    let found = tx
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM tasks) OR EXISTS (SELECT 1 FROM inbox_items)
                 OR EXISTS (SELECT 1 FROM outbox WHERE payload IS NOT NULL)
                 OR EXISTS (SELECT 1 FROM sync_items
                             WHERE NOT (?1 AND item_type = ?2 AND item_id = ?3))",
            params![seed, projects::ITEM_TYPE, projects::INBOX_ID],
            |row| row.get(0),
        )
        .map_err(failed)?;
    tx.commit().map_err(failed)?;
    Ok(found)
}

/// A synced record carries a clock tick from a device other than `own`, the offline
/// placeholder and the reminder-firing actor (`vaultHasForeignHistory`): someone else's
/// session wrote it. Every device stamps a firing's create with [`FIRE_ACTOR`], so it names
/// no session.
pub fn has_foreign_history(conn: &Connection, own: &[String]) -> Result<bool, StorageError> {
    let own = serde_json::to_string(own).map_err(|e| StorageError::Failed {
        what: e.to_string(),
    })?;
    conn.query_row(
        "SELECT 1 FROM sync_items s, json_each(s.clock) c
         WHERE s.clock IS NOT NULL AND json_valid(s.clock)
           AND c.key NOT IN (?2, ?3) AND c.key NOT IN (SELECT value FROM json_each(?1))
         LIMIT 1",
        params![own, OFFLINE_CLOCK_DEVICE_ID, FIRE_ACTOR],
        |_| Ok(()),
    )
    .optional()
    .map(|found| found.is_some())
    .map_err(failed)
}

/// What a sign-out ends in the vault (`session-teardown.ts:104-111`), in one transaction: the
/// pass history and the persisted pause. The outbox is kept whole, note bodies and records
/// alike: Electron drops queued records because its next sign-in re-seeds every local record,
/// and this core has no re-seed, so a dropped row would never reach the server. Cursors and the
/// server vault id are kept: the account binding stops another account from syncing this vault.
pub fn clear_session_state(conn: &Connection) -> Result<(), StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    tx.execute("DELETE FROM sync_history", []).map_err(failed)?;
    tx.execute("DELETE FROM meta WHERE key = ?1", params![META_SYNC_PAUSED])
        .map_err(failed)?;
    tx.commit().map_err(failed)
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::saved_filters;
    use crate::storage::{open_data, test_support::temp_dir};
    use crate::sync::outbox;

    fn db() -> (crate::storage::test_support::TempDir, crate::storage::Db) {
        let dir = temp_dir("account-binding");
        let db = open_data(&dir.path().join("data.db")).expect("open");
        (dir, db)
    }

    fn item(conn: &Connection, id: &str, clock: &str) {
        conn.execute(
            "INSERT INTO sync_items (item_type, item_id, payload_state, clock, updated_at)
             VALUES ('task', ?1, 'full', ?2, 0)",
            params![id, clock],
        )
        .unwrap();
    }

    #[test]
    fn only_the_untouched_inbox_is_automatic_even_when_queued() {
        let (_dir, db) = db();
        db.call_blocking(|conn| {
            assert!(!has_local_rows(conn)?);
            projects::ensure_inbox(conn, 1)?;
            assert!(!has_local_rows(conn)?);
            projects::seed_unclocked(conn, "me", 2)?;
            assert!(!has_local_rows(conn)?);
            let edit = projects::ProjectEdit {
                description: Some(Some("Trip ideas")),
                ..Default::default()
            };
            projects::update(conn, projects::INBOX_ID, &edit, "me", 3)?;
            assert!(has_local_rows(conn)?);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_saved_filter_counts_even_without_a_pending_push() {
        let (_dir, db) = db();
        db.call_blocking(|conn| {
            let filter = saved_filters::NewSavedFilter {
                id: None,
                name: "Trip ideas",
                config: &serde_json::json!({"filters": {}}),
                expression: None,
            };
            let written = saved_filters::create(conn, &filter, "me", 1)?;
            outbox::ack(conn, &[written.outbox_id().unwrap()])?;
            assert_eq!(outbox::depth(conn)?, 0);
            assert!(has_local_rows(conn)?);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn the_binding_round_trips_and_survives_a_reopen() {
        let dir = temp_dir("account-binding");
        let path = dir.path().join("data.db");
        let db = open_data(&path).unwrap();
        db.call_blocking(|conn| {
            assert_eq!(read(conn)?, None);
            write(conn, r#"{"userId":"u1","mode":"sync"}"#)
        })
        .unwrap();
        drop(db);
        let db = open_data(&path).unwrap();
        let json = db.call_blocking(|conn| read(conn)).unwrap();
        assert_eq!(json.as_deref(), Some(r#"{"userId":"u1","mode":"sync"}"#));
    }

    #[test]
    fn only_another_devices_tick_is_foreign_history() {
        let (_dir, db) = db();
        db.call_blocking(|conn| {
            let own = vec!["me-local".to_owned(), "me-server".to_owned()];
            assert!(!has_foreign_history(conn, &own)?);
            item(conn, "a", r#"{"me-local":3,"_offline":1}"#);
            item(conn, "b", r#"{"me-server":1}"#);
            item(conn, "r", r#"{"reminder-fire":1}"#);
            assert!(
                !has_foreign_history(conn, &own)?,
                "own, offline and firing ticks"
            );
            item(conn, "c", r#"{"me-local":1,"other":2}"#);
            assert!(has_foreign_history(conn, &own)?);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_sign_out_clears_history_and_pause_and_keeps_the_outbox_and_the_server_vault() {
        let (_dir, db) = db();
        db.call_blocking(|conn| {
            conn.execute_batch(
                "INSERT INTO sync_history (id, kind, item_count, created_at) VALUES ('h1', 'push', 1, 1);
                 INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES ('task', 't', 'upsert', 1);
                 INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES ('note', 'n', 'crdt', 1);",
            )
            .unwrap();
            write_meta(conn, META_SYNC_PAUSED, "1")?;
            super::super::server_vault::bind(conn, "vault-1")?;
            write(conn, r#"{"userId":"u1","mode":"sync"}"#)?;
            clear_session_state(conn)?;
            let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            assert_eq!(count("SELECT COUNT(*) FROM sync_history"), 0);
            assert_eq!(count("SELECT COUNT(*) FROM outbox"), 2, "every queued row stays");
            assert_eq!(read_meta(conn, META_SYNC_PAUSED)?, None);
            assert_eq!(super::super::server_vault::bound(conn)?.as_deref(), Some("vault-1"));
            assert!(read(conn)?.is_some(), "the binding stays with the folder");
            Ok(())
        })
        .unwrap();
    }
}
