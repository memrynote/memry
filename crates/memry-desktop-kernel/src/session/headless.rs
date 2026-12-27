//! The open of a process that is not the app: the command line (Step 35, #3552).
//!
//! The app's open ([`super::Session`]) is the vault's one owner in its process: it sweeps
//! interrupted folder moves, shows kept copies, records the open in the registry, opens the
//! index (rebuilding a damaged one), recovers a damaged `data.db` and starts the watcher and the
//! open hooks. A second process doing any of that would act under a running app (put back a
//! folder the app is moving, rebuild the index it searches, salvage a database it is
//! salvaging), so this open does only what reading and writing the core needs: the core
//! databases, migrated, and the vault's origin. A damaged `data.db` it leaves as found for the
//! app's Repair.
//!
//! Beside Electron's `.memry/data.db` it opens the core only where the core may mint note ids
//! ([`mints_beside_electron`]: the import brought Electron's data over, or the core was created
//! for a vault that was not Electron's), the rule `Session::open` and the note identity follow.
//! It decides that over a read-only connection before any migration runs, and never creates
//! the core there.

use std::path::Path;
use std::sync::Arc;

use memry_core::api::auth::LocalDevice;
use memry_core::api::errors::StorageError;
use memry_core::api::vault::Vault;
use memry_core::domain::notes::identity::{VAULT_ORIGIN_META_KEY, mints_beside_electron};
use memry_core::storage::OpenOptions;
use memry_core::storage::recovery::marker_path;
use memry_core::sync::attachments::queue::VaultFiles;
use rusqlite::{Connection, OpenFlags, OptionalExtension as _};

use super::open::{core_dir, prepare_core_dir, record_origin};
use super::{OpenVault, SessionError};
use crate::sync::attachments::vault_files::DesktopVaultFiles;
use crate::sync::first_sync_running::FirstSyncRunning;
use crate::vault::device::Device;

/// What [`open_headless`] found. Every variant but `Opened` created and changed nothing.
pub enum HeadlessOpen {
    Opened(Vault),
    /// Electron's `.memry/data.db` is there and the import has not brought it into the core:
    /// no core yet, or a core with nothing recorded. The app's next open imports it.
    NotMigrated,
    /// The app created the core over Electron's `data.db` and the import left it there
    /// (`vault.origin.v1` is `electron`): the core mints no note id, and opening the app does
    /// not change that.
    OverElectron,
    /// A recovery of the core's `data.db` is under way or was interrupted: the app finishes it.
    Recovering,
    /// `data.db` is damaged: it is left as found, and the app's Repair is the way out.
    Damaged,
}

/// Opens the vault at `path` (an existing folder) for the command line. A folder with no
/// `.memry` is initialised as the app initialises it. `data.db` is opened with
/// `report_corrupt: true` and `verify_integrity: false`: the read-only schema probe still
/// catches a corrupt header/schema and a pending recovery without scanning every page via
/// `PRAGMA quick_check(1)` on every CLI command, leaving a damaged file byte-for-byte as found
/// for the app's Repair and never running `quarantine_and_rebuild` from the CLI. Any mid-file
/// corruption hit during a query surfaces reactively as `SQLITE_CORRUPT`.
pub fn open_headless(path: &Path) -> Result<HeadlessOpen, SessionError> {
    let data_db = core_dir(path).join("data.db");
    if marker_path(&data_db).exists() {
        return Ok(HeadlessOpen::Recovering);
    }
    if unimported_electron(path) {
        return Ok(HeadlessOpen::NotMigrated);
    }
    if path.join(".memry").join("data.db").is_file() {
        match beside_electron(&data_db) {
            Ok(Beside::Mints) => {}
            Ok(Beside::Unrecorded) => return Ok(HeadlessOpen::NotMigrated),
            Ok(Beside::OverElectron) => return Ok(HeadlessOpen::OverElectron),
            Err(error) if error.is_corrupt() => return Ok(HeadlessOpen::Damaged),
            Err(error) => return Err(error.into()),
        }
    }
    let core = prepare_core_dir(path, None)?;
    let vault = match Vault::open_with(
        core.to_string_lossy().into_owned(),
        OpenOptions {
            verify_integrity: false,
            report_corrupt: true,
            trust_clean_close: false,
        },
    ) {
        Err(StorageError::Corrupt { .. }) => return Ok(HeadlessOpen::Damaged),
        opened => opened?,
    };
    // As the app's open: a core that cannot record it was opened does not open, or a rerun of
    // the Electron import could take it for one no app opened and replace it.
    match record_origin(path, &vault) {
        Err(error) if error.is_corrupt() => return Ok(HeadlessOpen::Damaged),
        recorded => recorded?,
    }
    Ok(HeadlessOpen::Opened(vault))
}

/// A vault the command line opened for the app's domain owners (tasks, inbox, calendar, ...):
/// the [`OpenVault`] they take, and the device their writes tick clocks under, the public half
/// of the app's device key read from `device-id.pub`. An owner that takes a
/// [`crate::vault::device::Device`] gets [`HeadlessDomain::device`]. The process holds no key,
/// so no path can sign and no document editor can be built.
pub struct HeadlessDomain {
    pub open: OpenVault,
    pub local_device: LocalDevice,
}

impl HeadlessDomain {
    /// The device as the owners that route through [`Device`] take it.
    pub fn device(&self) -> Device {
        Device::Public(self.local_device.clone())
    }
}

/// What [`open_headless_domain`] found.
pub enum HeadlessDomainOpen {
    Opened(HeadlessDomain),
    /// [`open_headless`]'s answer when it opened nothing; nothing was created or changed.
    Refused(HeadlessOpen),
}

/// [`open_headless`] as an [`OpenVault`] under `device`, with no tier: no watcher, no consumer,
/// no write-back and no row lane, so it serves the owners that never touch a note's rows or
/// file. A note or folder write goes through [`super::open_headless_writer`], which builds its
/// tier on this open. The search index is opened keeping its file, since the app may hold it
/// open, and keeps `fts_tasks` in step with this process's task writes as the app's search does
/// ([`memry_core::api::vault::Vault::search_keeping_index_following_tasks`]).
pub fn open_headless_domain(
    path: &Path,
    device: LocalDevice,
) -> Result<HeadlessDomainOpen, SessionError> {
    let vault = match open_headless(path)? {
        HeadlessOpen::Opened(vault) => Arc::new(vault),
        refused => return Ok(HeadlessDomainOpen::Refused(refused)),
    };
    let files: Arc<dyn VaultFiles> = Arc::new(DesktopVaultFiles::new(path.to_path_buf()));
    let search = vault.search_keeping_index_following_tasks(Some(files))?;
    let open = OpenVault {
        path: path.to_path_buf(),
        vault_id: vault.id(),
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        vault,
        search,
        first_sync: FirstSyncRunning::default(),
    };
    Ok(HeadlessDomainOpen::Opened(HeadlessDomain {
        open,
        local_device: device,
    }))
}

/// Electron's `.memry/data.db` with no core beside it: no import has brought the vault over.
/// The command line refuses it ([`HeadlessOpen::NotMigrated`]), and so does the app's open on a
/// machine with nothing to import it from (`migrate_vault`, #6138).
pub fn unimported_electron(path: &Path) -> bool {
    path.join(".memry").join("data.db").is_file() && !core_dir(path).join("data.db").is_file()
}

enum Beside {
    Mints,
    Unrecorded,
    OverElectron,
}

/// What the core beside Electron's database records, read over a read-only connection: no
/// migration, recovery or write runs before the answer.
fn beside_electron(data_db: &Path) -> Result<Beside, StorageError> {
    let failed = |error: rusqlite::Error| StorageError::Failed {
        what: format!("could not read {}: {error}", data_db.display()),
    };
    let conn = Connection::open_with_flags(
        data_db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(failed)?;
    if mints_beside_electron(&conn)? {
        return Ok(Beside::Mints);
    }
    let origin: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            [VAULT_ORIGIN_META_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(match origin.as_deref() {
        Some("electron") => Beside::OverElectron,
        _ => Beside::Unrecorded,
    })
}
