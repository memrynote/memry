//! "Re-import from this folder" (#6138, Kaan 30 Nov). A build before #6147 opened a copied or
//! file-synced Electron vault on a machine with no Electron profile by creating an empty core over
//! Electron's `.memry/data.db`. That core is tagged `electron` and mints no note id, and every
//! later import rates it `NativeFirst`, so the vault shows no notes for good. [`offers_reimport`]
//! finds exactly that state, the open raises [`VaultNotice::ElectronNotImported`] for it, and
//! the user's click runs [`reimport_vault`]. Both run only while the empty core holds no row the
//! user made there and nothing queued for the server ([`held_rows`]): moving the core aside
//! would hide those, so such a vault is told why it cannot be re-imported instead.
//!
//! The re-import reads only the folder: Electron's `data.db` and `index.db` and the vault files,
//! as Step 36 imports any vault (`vault_db::stage_vault_import`). No Electron profile is needed
//! and none is read: the Yjs store and `memry-config.json` live in the profile of the machine
//! that last ran Electron. So every note keeps its Electron id, and each body the server holds is
//! owed a pull rather than seeded from its file (`put_unfolded_body_debts`).
//!
//! The empty core is moved aside whole, to `.memry/core-empty-electron` (or `-<n>`), and kept.
//! Electron's files and the vault files are never written. Crash safety rests on Step 36's
//! commit point, the `core/data.db` rename. A crash before it leaves an aside core and no
//! `core/data.db`, and the next open finishes the import ([`resume_interrupted`], run by
//! `migrate_vault`). A failure puts the empty core back, so the vault opens as it was and the
//! notice offers the re-import again.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, PoisonError};

use memry_core::domain::notes::identity::{ELECTRON_IMPORT_META_KEY, VAULT_ORIGIN_META_KEY};
use memry_core::domain::projects::{INBOX_ID, ITEM_TYPE as PROJECT_TYPE, inbox_is_seed};
use memry_core::domain::settings::SETTINGS_ITEM_TYPE;
use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::import::{DATA_FILE, INDEX_FILE};
use memry_core::storage::recovery::marker_path;
use rusqlite::{Connection, OpenFlags, OptionalExtension as _};

use super::vault::create_core_dir;
use super::{IMPORT_LOCK, RunError, electron_profile, probe};
use crate::electron_import::vault_db::{
    CORE_DIR, StageOutcome, VaultImportInput, VaultKeySource, stage_vault_import,
};
use crate::electron_import::vault_evidence::electron_vault_uuid;
use crate::electron_import::{ImportError, ProfileEnv, ProfileLock, read_vault_evidence};
use crate::session::{OpenStage, Session};
use crate::vault::fs_atomic::sync_dir;
use crate::vault::init::{CountLimits, count_markdown_files};
use crate::vault::notices::{VaultNotice, VaultNotices};

/// Where the replaced empty core goes, under `<vault>/.memry/`.
const RETIRED_DIR: &str = "core-empty-electron";

/// Tables of the core that hold no row the user made, each for its reason. Every other table
/// of the core's schema counts ([`held_rows`] reads them from `sqlite_master`), so a table a
/// later migration adds stops the re-import until it is named here.
/// - `meta`: the core's own keys, its origin among them.
/// - `sync_cursors`, `sync_history`: where this device's pull stands and the log of its passes.
/// - `settings`, `settings_field_clocks`, `local_settings`: preferences. Every open copies the
///   folder's `.memry/config.json` preferences into them (`SettingsService::on_open`), and the
///   import carries Electron's own.
const NOT_USER_DATA: [&str; 6] = [
    "meta",
    "sync_cursors",
    "sync_history",
    "settings",
    "settings_field_clocks",
    "local_settings",
];

/// The rows of a counted table that are not the user's: the preferences' records
/// ([`NOT_USER_DATA`]), and the Inbox every open seeds (`projects::ensure_inbox`, queued once a
/// sync pass gives it a clock) while `inbox_seed` says it is still that seed
/// ([`inbox_is_seed`]). An Inbox the user renamed or gave other statuses counts.
fn seeded(table: &str, inbox_seed: bool) -> String {
    match table {
        "projects" if inbox_seed => format!("id = '{INBOX_ID}'"),
        "project_statuses" if inbox_seed => format!("project_id = '{INBOX_ID}'"),
        "outbox" | "sync_items" if inbox_seed => format!(
            "(item_type = '{PROJECT_TYPE}' AND item_id = '{INBOX_ID}') \
             OR item_type = '{SETTINGS_ITEM_TYPE}'"
        ),
        "outbox" | "sync_items" => format!("item_type = '{SETTINGS_ITEM_TYPE}'"),
        _ => "0".to_owned(),
    }
}

/// Whether the user is offered the re-import of `vault`: it is in the #6138 state ([`stranded`])
/// and its empty core holds nothing the user made ([`held_rows`]). A core that cannot be read
/// is not offered, and is logged.
pub fn offers_reimport(vault: &Path) -> bool {
    match stranded(vault) {
        Ok(held) => held.is_some_and(|held| held.is_empty()),
        Err(error) => {
            tracing::warn!(%error, "could not tell whether the vault's core is an empty Electron one");
            false
        }
    }
}

/// What the open of `vault` finds of the #6138 state: `None` when the vault is not in it, else
/// the rows its empty core holds by table ([`held_rows`]), none when it can be re-imported.
/// In that state: Electron's `.memry/data.db` is there; the core's `data.db` is a regular file
/// with no recovery under way; it was created over Electron's database (`vault.origin.v1 =
/// electron`) and no import wrote it (no `electron_import.v1`); and the vault holds at least one
/// markdown file. A native vault, an imported one, and an Electron vault with no notes to bring
/// are never in it.
fn stranded(vault: &Path) -> Result<Option<Vec<(String, u64)>>, ImportError> {
    let memry = vault.join(".memry");
    let data = memry.join(CORE_DIR).join(DATA_FILE);
    if !memry.join("data.db").is_file()
        || !fs::symlink_metadata(&data).is_ok_and(|m| m.is_file())
        || marker_path(&data).exists()
    {
        return Ok(None);
    }
    let conn = read_only(&data)?;
    let meta = |key: &str| -> Result<Option<String>, ImportError> {
        conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()
        .map_err(sqlite)
    };
    if meta(VAULT_ORIGIN_META_KEY)?.as_deref() != Some("electron")
        || meta(ELECTRON_IMPORT_META_KEY)?.is_some()
    {
        return Ok(None);
    }
    let held = held_rows(&conn)?;
    Ok((count_markdown_files(vault, &[], CountLimits::DEFAULT).count > 0).then_some(held))
}

/// The rows of the core the user made or queued, by table, tables with none left out: every
/// table but [`NOT_USER_DATA`], less the [`seeded`] rows. The outbox is one of them, so a
/// record queued for the server counts, signed in or not.
fn held_rows(conn: &Connection) -> Result<Vec<(String, u64)>, ImportError> {
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
        .and_then(|mut stmt| stmt.query_map([], |row| row.get(0))?.collect())
        .map_err(sqlite)?;
    let inbox_seed = inbox_is_seed(conn).map_err(|e| ImportError::Sqlite(e.to_string()))?;
    let mut held = Vec::new();
    for table in tables {
        if NOT_USER_DATA.contains(&table.as_str()) {
            continue;
        }
        let sql = format!(
            "SELECT COUNT(*) FROM \"{}\" WHERE NOT ({})",
            table.replace('"', "\"\""),
            seeded(&table, inbox_seed)
        );
        let rows: i64 = conn.query_row(&sql, [], |row| row.get(0)).map_err(sqlite)?;
        if rows > 0 {
            held.push((table, u64::try_from(rows).unwrap_or(u64::MAX)));
        }
    }
    Ok(held)
}

/// Replaces the empty core of `vault` (closed) with an import of its Electron data, as the
/// user's click on [`VaultNotice::ElectronNotImported`] asks. Runs again after a crash, finishing
/// the import ([`resume_interrupted`]), and answers `Ok` for a vault a run already imported.
/// Refuses a vault not in the #6138 state ([`RunError::ReimportUnavailable`]), and one whose
/// empty core holds rows the user made or queued ([`RunError::CoreHoldsData`]), changing
/// nothing: the notice was raised at the open, and the core may have changed since.
/// On a failure the empty core is put back. `env` is the launch's profile env: an Electron
/// profile there is only probed, so a running Electron is not read under. `keychain`'s master
/// key opens the vault's canvas library rows ([`VaultKeySource`]); without one a vault holding
/// such rows is not re-imported.
pub fn reimport_vault(
    env: Option<&ProfileEnv>,
    keychain: Option<&dyn SecureStore>,
    vault: &Path,
    now_ms: i64,
) -> Result<(), RunError> {
    let _one = IMPORT_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let memry = vault.join(".memry");
    let data = memry.join(CORE_DIR).join(DATA_FILE);
    let retired = match interrupted(vault) {
        Some(retired) => retired,
        None if imported(&data)? => return Ok(()),
        None => {
            let Some(held) = stranded(vault)? else {
                return Err(RunError::ReimportUnavailable);
            };
            if !held.is_empty() {
                tracing::error!(
                    ?held,
                    "the empty core holds the user's rows; not re-imported"
                );
                let rows = held.iter().map(|(_, rows)| rows).sum();
                return Err(RunError::CoreHoldsData { rows });
            }
            retire(&memry)?
        }
    };
    let imported = import(env, keychain, vault, now_ms);
    if let Err(error) = &imported {
        tracing::error!(check = %error.check(), "the re-import failed; the empty core goes back");
        if let Err(restore) = put_back(&memry, &retired) {
            tracing::error!(%restore, "the empty core could not be put back");
        }
    }
    imported
}

/// Finishes a re-import a crash cut off, before the open creates a core: the vault holds an
/// aside empty core and no `core/data.db`. Called by `migrate_vault` on every open, cheap when
/// there is none. A failure that put the empty core back lets the open go on (the notice offers
/// the re-import again); one that could not is the open's error.
pub(super) fn resume_interrupted(
    env: &ProfileEnv,
    keychain: Option<&dyn SecureStore>,
    vault: &Path,
    now_ms: i64,
) -> Result<(), RunError> {
    if interrupted(vault).is_none() {
        return Ok(());
    }
    match reimport_vault(Some(env), keychain, vault, now_ms) {
        Ok(()) => Ok(()),
        Err(_) if interrupted(vault).is_none() => Ok(()),
        Err(error) => Err(error),
    }
}

/// Raises [`VaultNotice::ElectronNotImported`] on each open of a vault in the #6138 state
/// ([`stranded`]), with `created_here` when its empty core holds rows the user made or queued
/// (logged by table), so the notice offers no re-import. Register it after
/// [`VaultNotices::register`], which opens the board at this stage.
pub fn register_notice(notices: &Arc<VaultNotices>, session: &Session) {
    let notices = notices.clone();
    session.on_open(
        "electron-reimport-notice",
        OpenStage::Settings,
        Arc::new(move |vault| {
            let held = match stranded(&vault.path) {
                Ok(Some(held)) => held,
                Ok(None) => return Ok(()),
                Err(error) => {
                    tracing::warn!(%error, "could not tell whether the vault's core is an empty Electron one");
                    return Ok(());
                }
            };
            let created_here = !held.is_empty();
            let notice = VaultNotice::ElectronNotImported { created_here };
            if notices.raise(&vault.path, notice) {
                if created_here {
                    tracing::warn!(?held, "the vault's core is the empty one beside Electron's data (#6138) and holds the user's rows; no re-import");
                } else {
                    tracing::warn!("the vault's core is empty beside Electron's data (#6138)");
                }
            }
            Ok(())
        }),
    );
}

/// The aside core of a re-import a crash cut off: Electron's `data.db` is there, `core/data.db`
/// is not (and no recovery moved it), and an aside core is.
fn interrupted(vault: &Path) -> Option<PathBuf> {
    let memry = vault.join(".memry");
    let data = memry.join(CORE_DIR).join(DATA_FILE);
    if !memry.join("data.db").is_file()
        || fs::symlink_metadata(&data).is_ok()
        || marker_path(&data).exists()
    {
        return None;
    }
    retired_dirs(&memry).pop()
}

/// The aside cores holding a `data.db`, oldest first. [`retire`] takes the first free name, so
/// the names run without a gap.
fn retired_dirs(memry: &Path) -> Vec<PathBuf> {
    (0..)
        .map(|n| retired_name(memry, n))
        .take_while(|dir| fs::symlink_metadata(dir).is_ok())
        .filter(|dir| dir.join(DATA_FILE).is_file())
        .collect()
}

fn retired_name(memry: &Path, n: usize) -> PathBuf {
    match n {
        0 => memry.join(RETIRED_DIR),
        n => memry.join(format!("{RETIRED_DIR}-{n}")),
    }
}

fn imported(data: &Path) -> Result<bool, ImportError> {
    if !fs::symlink_metadata(data).is_ok_and(|m| m.is_file()) {
        return Ok(false);
    }
    Ok(memry_core::storage::import::read_marker(data)?.is_some())
}

/// Moves `core/` aside whole, to the first free [`retired_name`].
fn retire(memry: &Path) -> Result<PathBuf, ImportError> {
    let core = memry.join(CORE_DIR);
    let to = (0..)
        .map(|n| retired_name(memry, n))
        .find(|dir| fs::symlink_metadata(dir).is_err())
        .unwrap_or_else(|| unreachable!());
    fs::rename(&core, &to).map_err(|e| ImportError::io(&core, e))?;
    sync_dir(memry);
    Ok(to)
}

/// The folder's import, as Step 36 stages and installs any vault, under the vault's Electron
/// uuid (else a minted one: nothing is committed before the install, so a rerun may mint
/// another).
fn import(
    env: Option<&ProfileEnv>,
    keychain: Option<&dyn SecureStore>,
    vault: &Path,
    now_ms: i64,
) -> Result<(), RunError> {
    let fail = |source| RunError::Vault {
        vault: vault.to_string_lossy().into_owned(),
        source,
    };
    let lock = match env.map(electron_profile).transpose()?.flatten() {
        Some(profile) => probe(&profile)?,
        None => ProfileLock::none(),
    };
    let memry = vault.join(".memry");
    let scratch = tempfile::tempdir_in(&memry).map_err(|e| fail(ImportError::io(&memry, e)))?;
    let evidence = read_vault_evidence(vault, scratch.path())
        .map_err(fail)?
        .unwrap_or_default();
    drop(scratch);
    let vault_id = electron_vault_uuid(evidence.vault_id.as_deref(), None)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let input = VaultImportInput {
        electron_closed: &lock,
        vault_dir: vault.to_path_buf(),
        vault_id,
        electron_data_db: memry.join("data.db"),
        electron_index_db: memry.join("index.db"),
        docs: Vec::new(),
        extra_owed_docs: Vec::new(),
        // The folder's Yjs store is in the profile of the machine that ran Electron.
        unread_docs: None,
        pending_notes: Vec::new(),
        vault_key: keychain.map_or(VaultKeySource::Unavailable, VaultKeySource::Keychain),
        // In `memry-config.json`, in the profile of the machine that ran Electron.
        electron_device_id: None,
        now_ms,
        progress: None,
    };
    match stage_vault_import(input).map_err(fail)? {
        StageOutcome::Staged(staged) => {
            create_core_dir(&memry).map_err(fail)?;
            staged.install().map_err(fail)
        }
        StageOutcome::AlreadyImported => Ok(()),
        StageOutcome::NativeFirst => Err(fail(ImportError::CoreFileExists(
            memry.join(CORE_DIR).join(DATA_FILE),
        ))),
    }
}

/// Puts the aside core back as `core/`, unless a `core/data.db` is there. What a cut-off
/// install left in `core/` without a `data.db` is its index, which is rebuildable, so it goes.
fn put_back(memry: &Path, retired: &Path) -> Result<(), ImportError> {
    let core = memry.join(CORE_DIR);
    if fs::symlink_metadata(core.join(DATA_FILE)).is_ok() {
        return Ok(());
    }
    let index = core.join(INDEX_FILE);
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut name = index.clone().into_os_string();
        name.push(suffix);
        match fs::remove_file(&name) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(ImportError::io(Path::new(&name), e)),
        }
    }
    match fs::remove_dir(&core) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(ImportError::io(&core, e)),
    }
    fs::rename(retired, &core).map_err(|e| ImportError::io(&core, e))?;
    sync_dir(memry);
    Ok(())
}

fn read_only(data: &Path) -> Result<Connection, ImportError> {
    Connection::open_with_flags(
        data,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(sqlite)
}

fn sqlite(error: rusqlite::Error) -> ImportError {
    ImportError::Sqlite(error.to_string())
}
