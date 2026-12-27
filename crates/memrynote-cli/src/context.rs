//! The vault a command runs on (`createMemryApp` of `apps/cli/src/app-core/memry-app.ts`), and
//! the migration guard in front of it (#3552 Design, "Opening a vault", as amended on #3552).
//!
//! The command line never creates core databases beside Electron data the import has not
//! brought over, and never runs the app's recovery. App level, Step 37's trigger: the import
//! has not written its marker and the Electron profile holds `memry-config.json` or
//! `secure-secrets.json`. Vault level: [`memry_desktop::session::open_headless`] decides.
//! Either fails every command but the four registry ones.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use memry_core::api::auth::LocalDevice;
use memry_core::api::errors::StorageError;
use memry_core::api::search::Search;
use memry_core::api::vault::Vault;
use memry_core::domain::search::LinkChanges;
use memry_core::sync::attachments::queue::VaultFiles;
use memry_desktop::electron_import::profile::locate_profile;
use memry_desktop::notes::error::{NotesError, kept_is_retryable};
use memry_desktop::seams::secure_store::{DevicePublicError, read_device_public};
use memry_desktop::session::{
    HeadlessDomain, HeadlessDomainOpen, HeadlessOpen, HeadlessWriter, HeadlessWriterError,
    HeadlessWriterOpen, SessionError, open_headless, open_headless_domain, open_headless_writer,
};
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use memry_desktop::vault::config::{self, ConfigRead};

use crate::registry::normalize;
use crate::{CliDeps, CliError};

pub const NOT_MIGRATED: &str = "MemryNote has not finished updating your data. Open MemryNote once, then run this command again.";
pub const OVER_ELECTRON: &str = "This vault still holds data of the previous MemryNote that was never brought over, so the command line cannot use it. Use this vault in MemryNote.";
pub const RECOVERING: &str = "MemryNote is repairing this vault's database. Open MemryNote and let it finish, then run this command again.";
pub const DAMAGED: &str = "This vault's database is damaged. Open MemryNote and choose Repair, then run this command again.";
/// `device-id.pub` is missing: the app has not served this device's key on this profile yet.
/// The command line never makes a key (#3552 design section 3).
pub const NO_DEVICE: &str = "Open MemryNote once, then run this command again.";
/// The app held the vault's rows past [`memry_desktop::session::ROWS_WAIT`] (design section 2).
pub const BUSY: &str = "MemryNote is busy writing this vault. Try again in a moment.";
/// A note write the app's edit seam refused until the note's file and document agree
/// ([`kept_is_retryable`]): the file holds a change the app has not taken (an earlier write of
/// this process with the app closed, an outside edit), or the document one the file lacks.
pub const NOT_IN_STEP: &str = "MemryNote and this note's file are not in step yet. Open MemryNote, let it load the note, then run this command again.";
/// The vault's volume has no file locks, so the app beside this process could not see a write.
pub const UNLOCKABLE: &str = "This vault is on a drive that cannot lock files, so the command line cannot write its notes. Edit this vault's notes in MemryNote.";

/// Written last by the app's Electron import (Step 37, #3554) into its data folder.
pub const IMPORT_MARKER: &str = "electron-import.json";

/// An open vault. `path` is the vault as the command line named it (`vaultPath`), `root` the
/// folder it resolves to. A command that writes gets the open's handle beside it: the headless
/// writer ([`open_writer`]) or the domain open ([`open_domain`]), whose vault `vault` is.
pub struct VaultContext {
    pub path: String,
    pub root: PathBuf,
    pub vault: Arc<Vault>,
    /// The folder a relative path on the command line resolves against ([`CliDeps::cwd`]).
    pub cwd: PathBuf,
    /// The app data folder ([`CliDeps::data_dir`]), for what the app keeps beside the registry.
    pub data_dir: Option<PathBuf>,
}

impl VaultContext {
    /// The vault's search over its index as the app keeps it
    /// ([`Vault::search_keeping_index`]), which reads a note file the app has not fed through
    /// the app's vault-file rule ([`DesktopVaultFiles`]).
    pub fn search_keeping_index(&self) -> Result<Arc<Search>, StorageError> {
        let files: Arc<dyn VaultFiles> = Arc::new(DesktopVaultFiles::new(self.root.clone()));
        self.vault.search_keeping_index(Some(files))
    }
}

/// The app-level guard. A profile search that fails blocks: the data it could not look at may
/// be the user's.
pub fn check_app(deps: &CliDeps) -> Result<(), CliError> {
    let (Some(dir), Some(profile)) = (&deps.data_dir, &deps.electron_profile) else {
        return Ok(());
    };
    if dir.join(IMPORT_MARKER).exists() {
        return Ok(());
    }
    match locate_profile(profile) {
        Ok(Some(found)) if found.has_config || found.has_secure_store => Err(NOT_MIGRATED.into()),
        Ok(_) => Ok(()),
        Err(_) => Err(NOT_MIGRATED.into()),
    }
}

/// Opens the vault: creates the folder as `ensureVaultLayout`'s recursive `mkdir` does, warns
/// about an unusable config as it does, then the headless open.
pub fn open(vault: &str, deps: &CliDeps) -> Result<VaultContext, CliError> {
    let root = normalize(&deps.cwd.join(vault));
    create_dir(&root)?;
    warn_config(&root);
    match open_headless(&root).map_err(session_error)? {
        HeadlessOpen::Opened(opened) => Ok(VaultContext {
            path: vault.to_owned(),
            root,
            vault: Arc::new(opened),
            cwd: deps.cwd.clone(),
            data_dir: deps.data_dir.clone(),
        }),
        refused => Err(refusal(refused)),
    }
}

/// [`open`] for a command that writes: the device is read from `device-id.pub` in the app's
/// data folder before anything is created, then the vault opens through the headless writer,
/// which holds no key and builds no document editor.
pub fn open_writer(
    vault: &str,
    deps: &CliDeps,
) -> Result<(VaultContext, HeadlessWriter), CliError> {
    let device = local_device(deps)?;
    let root = normalize(&deps.cwd.join(vault));
    create_dir(&root)?;
    warn_config(&root);
    match open_headless_writer(&root, device) {
        Ok(HeadlessWriterOpen::Opened(writer)) => Ok((
            VaultContext {
                path: vault.to_owned(),
                root,
                vault: writer.open.vault.clone(),
                cwd: deps.cwd.clone(),
                data_dir: deps.data_dir.clone(),
            },
            writer,
        )),
        Ok(HeadlessWriterOpen::Refused(refused)) => Err(refusal(refused)),
        Err(HeadlessWriterError::Notes(error)) => Err(notes_error(error)),
        Err(HeadlessWriterError::Session(error)) => Err(session_error(error)),
    }
}

/// [`open`] for a command of a group the app's domain owners serve (tasks, inbox, calendar,
/// ...): the device is read from `device-id.pub` before anything is created, then the vault
/// opens as an `OpenVault` under it, with no tier and no key.
pub fn open_domain(
    vault: &str,
    deps: &CliDeps,
) -> Result<(VaultContext, HeadlessDomain), CliError> {
    let device = local_device(deps)?;
    let root = normalize(&deps.cwd.join(vault));
    create_dir(&root)?;
    warn_config(&root);
    match open_headless_domain(&root, device).map_err(session_error)? {
        HeadlessDomainOpen::Opened(domain) => Ok((
            VaultContext {
                path: vault.to_owned(),
                root,
                vault: domain.open.vault.clone(),
                cwd: deps.cwd.clone(),
                data_dir: deps.data_dir.clone(),
            },
            domain,
        )),
        HeadlessDomainOpen::Refused(refused) => Err(refusal(refused)),
    }
}

/// [`open_domain`] for read-only domain commands that only query `data.db` under the published
/// device identity (e.g. `tasks list|stats|today|overdue|tags`, `inbox list|stats|tags`,
/// `journal context|properties`) and never touch `index.db`. Checks `device-id.pub` before
/// creating anything, matching [`open_domain`]'s refusal semantics without opening `index.db`.
pub fn open_device(vault: &str, deps: &CliDeps) -> Result<(VaultContext, LocalDevice), CliError> {
    let device = local_device(deps)?;
    let vault = open(vault, deps)?;
    Ok((vault, device))
}

/// The device whose public half the app left in its data folder. Never makes one.
fn local_device(deps: &CliDeps) -> Result<LocalDevice, CliError> {
    let dir = deps.data_dir.as_ref().ok_or(NO_DEVICE)?;
    read_device_public(dir).map_err(|error| match error {
        DevicePublicError::Missing => NO_DEVICE.into(),
        DevicePublicError::Malformed => CliError(format!(
            "{} does not hold this device's key. Open MemryNote, which writes it again, then run this command again.",
            dir.join(memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE).display()
        )),
        DevicePublicError::Unreadable(error) => CliError(format!(
            "{} cannot be read ({error}). Let this user read it, then run this command again.",
            dir.join(memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE).display()
        )),
    })
}

/// The message of a note or folder operation's error: the lane's two refusals, and a note whose
/// file or document holds a change the app has not taken, in the command line's words; the rest
/// as the app words them.
pub fn notes_error(error: NotesError) -> CliError {
    match error {
        NotesError::Busy => BUSY.into(),
        NotesError::Unlockable => UNLOCKABLE.into(),
        NotesError::EditKept(kept) if kept_is_retryable(&kept) => NOT_IN_STEP.into(),
        NotesError::Storage(error) => storage_error(error),
        error => CliError(error.to_string()),
    }
}

/// The message of a core error: [`BUSY`] when the app held the database past its busy timeout,
/// [`DAMAGED`] when SQLite reports corruption (`SQLITE_CORRUPT*` / `SQLITE_NOTADB`), the rest
/// as core words it.
pub fn storage_error(error: StorageError) -> CliError {
    if error.is_busy() {
        BUSY.into()
    } else if error.is_corrupt() {
        DAMAGED.into()
    } else {
        CliError(error.to_string())
    }
}

/// The message of a session open error: maps corruption and busy storage errors to [`DAMAGED`]
/// and [`BUSY`] instead of raw SQLite strings.
pub fn session_error(error: SessionError) -> CliError {
    match error {
        SessionError::Corrupt { .. } => DAMAGED.into(),
        SessionError::Storage(error) => storage_error(error),
        error => CliError(error.to_string()),
    }
}

fn refusal(refused: HeadlessOpen) -> CliError {
    match refused {
        HeadlessOpen::Opened(_) => unreachable!("an opened vault is not a refusal"),
        HeadlessOpen::NotMigrated => NOT_MIGRATED.into(),
        HeadlessOpen::OverElectron => OVER_ELECTRON.into(),
        HeadlessOpen::Recovering => RECOVERING.into(),
        HeadlessOpen::Damaged => DAMAGED.into(),
    }
}

/// The warnings of `ensureVaultLayout` (`apps/cli/src/app-core/paths.ts:341-350`). They go
/// straight to the process's stderr as its `process.stderr.write` does, past the command's
/// output, and change neither stdout nor the exit code. A closed stderr is not an error.
fn warn_config(root: &Path) {
    let path = config::config_path(root);
    let warning = match config::read_checked(root) {
        ConfigRead::Missing => return,
        ConfigRead::Object(map) => match map.get("excludePatterns") {
            None | Some(serde_json::Value::Array(_)) => return,
            Some(_) => format!(
                "{} has an excludePatterns that is not a list; using the default patterns.",
                path.display()
            ),
        },
        ConfigRead::Unusable(reason) => format!(
            "{} cannot be read ({reason}); using default settings and leaving the file unchanged.",
            path.display()
        ),
    };
    let _ = writeln!(std::io::stderr().lock(), "Warning: {warning}");
}

/// The search pass after a write of the app's note operations, so the text this process wrote to
/// a file is findable before the app feeds it (#7697). The write has landed, so a pass that fails
/// changes neither stdout nor the exit code: the app's next pass, which every open owes, catches
/// up. A busy index is the app's pass running, which reaches this write; any other failure is a
/// warning on stderr, as [`warn_config`]'s.
///
/// The pass stops after [`INDEX_WRITTEN_FOR`]: a full pass owed (no `index.db`, a version bump, an
/// app pass cut short) can take a minute on a large vault, and the caller waits on this command.
/// The batches it committed stand, and the next pass (the app's, `vault reindex`, the next write)
/// goes on after them.
pub fn index_written(vault: &VaultContext) {
    let until = std::time::Instant::now() + INDEX_WRITTEN_FOR;
    index_written_until(vault, &|| std::time::Instant::now() >= until);
}

/// How long a write command spends on the search pass after it.
const INDEX_WRITTEN_FOR: std::time::Duration = std::time::Duration::from_secs(1);

fn index_written_until(vault: &VaultContext, stop: &dyn Fn() -> bool) {
    let indexed = (vault.search_keeping_index())
        .and_then(|search| search.reindex_until(stop, &mut LinkChanges::default()));
    if let Err(error) = indexed
        && !error.is_busy()
    {
        let _ = writeln!(
            std::io::stderr().lock(),
            "Warning: the search index was not updated ({error}); MemryNote updates it when it opens."
        );
    }
}

fn create_dir(root: &Path) -> Result<(), CliError> {
    std::fs::create_dir_all(root).map_err(|error| CliError(format!("{}: {error}", root.display())))
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;
    use memry_core::crypto::sodium;
    use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;

    use super::*;

    fn deps(dir: &Path) -> CliDeps {
        CliDeps {
            data_dir: Some(dir.join("appdata")),
            cwd: dir.to_path_buf(),
            home: None,
            electron_profile: None,
            version: String::new(),
        }
    }

    fn publish_device(dir: &Path) {
        let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
        std::fs::create_dir_all(dir.join("appdata")).unwrap();
        let text = format!("{}\n", STANDARD.encode(public));
        std::fs::write(dir.join("appdata").join(DEVICE_PUBLIC_FILE), text).unwrap();
    }

    /// The domain open reads the device before it creates anything, and never makes one.
    #[test]
    fn a_domain_open_without_device_id_pub_creates_nothing() {
        let dir = tempfile::tempdir().unwrap();

        let refused = open_domain("vault", &deps(dir.path())).err();

        assert_eq!(refused, Some(NO_DEVICE.into()));
        assert!(!dir.path().join("vault").exists());
    }

    /// A domain open runs under the device `device-id.pub` names.
    #[test]
    fn a_domain_open_writes_under_the_published_device() {
        let dir = tempfile::tempdir().unwrap();
        publish_device(dir.path());

        let (vault, domain) = open_domain("vault", &deps(dir.path())).unwrap();

        let published = read_device_public(&dir.path().join("appdata")).unwrap();
        assert_eq!(domain.local_device.device_id(), published.device_id());
        assert!(Arc::ptr_eq(&vault.vault, &domain.open.vault));
        assert!(!vault.vault.has_editor());
    }

    struct Quiet;

    impl crate::CliIo for Quiet {
        fn out(&mut self, _: &str) {}
        fn err(&mut self, _: &str) {}
    }

    /// The pass after a write ends when its deadline says so, even when a full pass is owed
    /// (no `index.db`): the write stands and the next pass is the full one, which indexes the
    /// note. A pass that runs out does the full pass, and the next one is incremental.
    #[test]
    fn the_pass_after_a_write_stops_at_its_deadline_and_leaves_the_rest_to_the_next_pass() {
        let dir = tempfile::tempdir().unwrap();
        publish_device(dir.path());
        let deps = deps(dir.path());
        let args: Vec<String> = [
            "--vault",
            "vault",
            "notes",
            "create",
            "Stopped",
            "--content",
            "x",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(crate::run_cli(&args, &mut Quiet, &deps), 0);
        // Drops `index.db` while no vault is open (an open holds it, and Windows deletes no file
        // a process holds), then opens the writer, runs the pass after a write until `stop`,
        // and answers what the next pass did.
        let pass_then_next = |stop: &dyn Fn() -> bool| {
            for name in ["index.db", "index.db-wal", "index.db-shm"] {
                match std::fs::remove_file(dir.path().join("vault/.memry/core").join(name)) {
                    Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                        panic!("{name}: {error}")
                    }
                    _ => {}
                }
            }
            let (vault, _writer) = open_writer("vault", &deps).unwrap();
            index_written_until(&vault, stop);
            let search = vault.search_keeping_index().unwrap();
            search.reindex_counts().unwrap()
        };

        let next = pass_then_next(&|| true);
        assert!(
            next.full,
            "the stopped pass left the full pass owed: {next:?}"
        );
        assert_eq!(next.notes_indexed, 1, "and the note to it");

        let next = pass_then_next(&|| false);
        assert!(
            !next.full,
            "the pass that ran out did the full pass: {next:?}"
        );
    }

    /// A domain write the app holds the database against past the busy timeout says the vault
    /// is busy, not SQLite's "database is locked".
    #[test]
    fn a_domain_write_held_past_the_busy_timeout_says_the_vault_is_busy() {
        let dir = tempfile::tempdir().unwrap();
        publish_device(dir.path());
        let (_, domain) = open_domain("vault", &deps(dir.path())).unwrap();
        let app = rusqlite::Connection::open(dir.path().join("vault/.memry/core/data.db")).unwrap();
        app.execute_batch("BEGIN IMMEDIATE").unwrap();

        let held = domain
            .open
            .vault
            .custom_icons_for(&domain.local_device)
            .create("cli", "svg", "PHN2Zz48L3N2Zz4=", 1)
            .unwrap_err();

        assert_eq!(storage_error(held), CliError(BUSY.to_owned()));
    }

    #[test]
    fn corrupt_storage_and_session_errors_map_to_damaged() {
        for err in [
            StorageError::Corrupt {
                path: "data.db".to_owned(),
            },
            StorageError::Failed {
                what: "database disk image is malformed".to_owned(),
            },
            StorageError::Failed {
                what: "file is not a database".to_owned(),
            },
        ] {
            assert_eq!(storage_error(err.clone()), CliError(DAMAGED.to_owned()));
            assert_eq!(
                session_error(SessionError::Storage(err)),
                CliError(DAMAGED.to_owned())
            );
        }
        assert_eq!(
            session_error(SessionError::Corrupt {
                path: "data.db".to_owned(),
            }),
            CliError(DAMAGED.to_owned())
        );
    }
}
