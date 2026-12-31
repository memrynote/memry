//! `createDormantVault` (`sync/vault-provisioning.ts:21-64`, main `2466ccc9f0`): a vault for an
//! account vault, made and bound to the server's vault id without becoming the open vault. The
//! caller opens it with [`Session::switch`] once it exists.

use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use memry_core::api::vault::Vault;
use memry_core::storage::OpenOptions;

use super::{Session, SessionError, canonical, lock};
use crate::registry::vaults::{AccountBinding, StoredVault, basename, iso_millis};

impl Session {
    /// Creates `folder` (and any missing parent), initialises it as a vault, binds its core to
    /// `server_vault_id` and registers it. The open vault is never closed or repointed. On a
    /// failure, the folders this call created are removed from `.memry` upward while they are
    /// empty, as Electron does: a `.memry` with content keeps the whole vault, so a retry finds it
    /// initialised and complete.
    pub fn provision_dormant(
        &self,
        folder: &Path,
        server_vault_id: &str,
    ) -> Result<(), SessionError> {
        self.provision(folder, server_vault_id, None, None)
    }

    /// [`Self::provision_dormant`] into a folder this call makes with `create_dir`: a folder that
    /// exists already, because it appeared after the caller picked the name, is refused with
    /// [`SessionError::FolderExists`] and never bound, registered or cleaned up. Registered under
    /// the account's `name`, else the folder name.
    pub fn provision_new_dormant(
        &self,
        folder: &Path,
        server_vault_id: &str,
        owner: &str,
        name: Option<&str>,
    ) -> Result<(), SessionError> {
        self.provision(folder, server_vault_id, Some(owner), name)
    }

    fn provision(
        &self,
        folder: &Path,
        server_vault_id: &str,
        owner: Option<&str>,
        name: Option<&str>,
    ) -> Result<(), SessionError> {
        let new_folder = owner.is_some();
        let server_vault_id = server_vault_id.trim();
        if server_vault_id.is_empty() {
            return Err(SessionError::Invalid("the account vault has no id".into()));
        }
        // `<userData>/Sandbox` is regenerated with each app version and never syncs: an account
        // vault there would be listed and bound, then replaced. A download moves on to the next
        // name, as for any taken one.
        if self.inner.registry.is_sandbox(folder) {
            return Err(if new_folder {
                SessionError::FolderExists(folder.display().to_string())
            } else {
                SessionError::Invalid("the sandbox folder cannot hold an account vault".into())
            });
        }
        let _queue = lock(&self.inner.lifecycle);
        if !new_folder && let Some(open) = self.current().filter(|open| open.path == folder) {
            open.vault.bind_server_vault(server_vault_id)?;
            return Ok(());
        }
        let created = first_missing(folder);
        let made = if new_folder {
            self.create_new_dir(folder)
        } else {
            self.ensure_not_held(folder)?;
            std::fs::create_dir_all(folder).map_err(|e| not_created(folder, &e))
        };
        let provisioned =
            made.and_then(|()| self.provision_in(folder, server_vault_id, owner, name));
        if let (Err(error), Some(first)) = (&provisioned, created)
            && !matches!(error, SessionError::FolderExists(_))
        {
            tracing::warn!(%error, "vault provisioning failed; removing the folders it created");
            remove_created_empty_dirs(folder, &first);
        }
        provisioned
    }

    fn provision_in(
        &self,
        folder: &Path,
        server_vault_id: &str,
        owner: Option<&str>,
        name: Option<&str>,
    ) -> Result<(), SessionError> {
        let core = super::open::prepare_core_dir(folder, self.vault_migrator().as_ref())?;
        let vault = Vault::open_with(core.to_string_lossy().into_owned(), OpenOptions::default())?;
        vault.bind_server_vault(server_vault_id)?;
        let account_binding = owner.map(|user| AccountBinding {
            user_id: user.to_owned(),
            mode: "sync".into(),
        });
        if let Some(binding) = &account_binding {
            vault.set_account_binding(&serde_json::json!(binding).to_string())?;
        }
        drop(vault);
        let path = folder.to_string_lossy().into_owned();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
        self.inner.registry.upsert(&StoredVault {
            name: name.map_or_else(|| basename(&path), str::to_owned),
            path,
            note_count: 0,
            task_count: 0,
            last_opened: iso_millis(now),
            is_default: false,
            vault_uuid: Some(server_vault_id.to_owned()),
            account_binding,
            account_name: name.map(str::to_owned),
        })?;
        tracing::info!("provisioned a dormant vault");
        Ok(())
    }
}

impl Session {
    /// Makes `folder`'s missing parents, then `folder` itself, refusing as taken one that exists,
    /// the open vault's path, or a path a closed vault is still held under (in both, the folder
    /// was deleted): the open or held vault would write into the new folder by path. These checks
    /// come first and never wait, so a download moves on to the next name at once and a crash
    /// cannot leave an empty folder under a held name. Runs under the lifecycle queue, which
    /// every open and close takes, so neither changes between the check and `create_dir`.
    fn create_new_dir(&self, folder: &Path) -> Result<(), SessionError> {
        let taken = || SessionError::FolderExists(folder.display().to_string());
        if let Some(parent) = folder.parent() {
            std::fs::create_dir_all(parent).map_err(|e| not_created(parent, &e))?;
            let key = deleted_folder_key(folder);
            let open_here = self
                .current()
                .is_some_and(|open| deleted_folder_key(&open.path) == key);
            if open_here || self.held_now(&key) {
                return Err(taken());
            }
        }
        std::fs::create_dir(folder).map_err(|e| match e.kind() {
            io::ErrorKind::AlreadyExists => taken(),
            _ => not_created(folder, &e),
        })
    }
}

/// The key `close` stored for a vault (its canonical path), computed in a way that still works
/// once the folder is deleted: the canonical parent joined with the folder's name.
fn deleted_folder_key(folder: &Path) -> PathBuf {
    match (folder.parent(), folder.file_name()) {
        (Some(parent), Some(name)) => canonical(parent).join(name),
        _ => canonical(folder),
    }
}

fn not_created(folder: &Path, error: &io::Error) -> SessionError {
    SessionError::Invalid(format!("Could not create {}: {error}", folder.display()))
}

/// The topmost ancestor of `folder` (itself included) that does not exist yet: what
/// `create_dir_all` is about to create first. `None` when `folder` exists.
fn first_missing(folder: &Path) -> Option<PathBuf> {
    let mut first = None;
    let mut current = Some(folder);
    while let Some(path) = current {
        match path.try_exists() {
            Ok(false) => first = Some(path.to_path_buf()),
            _ => break,
        }
        current = path.parent();
    }
    first
}

/// Electron's cleanup walk (`vault-provisioning.ts:40-61`): removes `folder/.memry`, then
/// `folder` and its parents up to `first`, the first folder the attempt created, each only while
/// it is empty. Stops at the first one that is not; never removes a file.
fn remove_created_empty_dirs(folder: &Path, first: &Path) {
    let stop = first.parent();
    let memry = folder.join(crate::vault::layout::MEMRY_DIR);
    let mut current = Some(memry.as_path());
    while let Some(dir) = current.filter(|dir| Some(*dir) != stop) {
        match std::fs::remove_dir(dir) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(
                    kind = ?error.kind(),
                    "an incomplete vault folder was kept after provisioning failed"
                );
                return;
            }
        }
        current = dir.parent();
    }
}

#[cfg(test)]
mod tests {
    use super::super::fixture::*;
    use super::*;

    #[test]
    fn provisioning_binds_and_registers_without_touching_the_open_vault() {
        let f = fixture();
        let active = f.vault("active");
        let opened = f.session.open(&active, OpenSource::Select).expect("open");
        put_meta(&opened, "user.note", "keep me");
        let target = f.dir.path().join("parent").join("memry-vault-server-v");

        f.session
            .provision_dormant(&target, "server-vault-uuid")
            .expect("provision");

        let current = f.session.current().expect("still open");
        assert_eq!(current.path, active);
        assert_eq!(meta(&active, "user.note").as_deref(), Some("keep me"));
        assert_eq!(
            meta(&target, "sync.server_vault_id").as_deref(),
            Some("server-vault-uuid")
        );
        let stored = f
            .session
            .registry()
            .get(&target.to_string_lossy())
            .expect("registered");
        assert_eq!(stored.vault_uuid.as_deref(), Some("server-vault-uuid"));
        assert_eq!(
            f.session.registry().current().as_deref(),
            Some(active.to_string_lossy().as_ref())
        );
    }

    /// A failure after the folders exist (here the registry write: `vaults` is not a list) keeps
    /// the open vault and the vault the attempt initialised, whole: a retry finds it initialised
    /// and must still find its `journal` and `attachments` folders. Nothing outside the attempt is
    /// touched.
    #[test]
    fn a_failed_provisioning_keeps_the_active_vault_and_a_retry_finds_a_whole_vault() {
        let f = fixture();
        let active = f.vault("active");
        f.session.open(&active, OpenSource::Select).expect("open");
        let sibling = f.vault("my-notes");
        std::fs::write(sibling.join("keep.md"), "existing vault content").unwrap();
        let set_vaults = |value: serde_json::Value| {
            f.session
                .registry()
                .config()
                .update(|map| {
                    map.insert("vaults".into(), value);
                    Ok::<_, crate::registry::config::ConfigError>(())
                })
                .unwrap();
        };
        set_vaults(serde_json::json!({}));
        let target = f.dir.path().join("new").join("memry-vault-abc");

        let error = f
            .session
            .provision_dormant(&target, "server-vault-uuid")
            .unwrap_err();

        assert!(matches!(error, SessionError::Registry(_)), "{error:?}");
        assert_eq!(f.session.current().expect("open").path, active);
        assert_eq!(
            std::fs::read_to_string(sibling.join("keep.md")).unwrap(),
            "existing vault content"
        );
        assert!(target.join(".memry/core/data.db").is_file());

        set_vaults(serde_json::json!([]));
        f.session
            .provision_dormant(&target, "server-vault-uuid")
            .expect("the retry");
        assert!(target.join("attachments").is_dir());
        assert!(target.join("journal").is_dir());
    }

    #[test]
    fn the_cleanup_removes_an_untouched_attempt_and_keeps_a_started_vault() {
        let dir = tempfile::tempdir().unwrap();
        let attempt = dir.path().join("a").join("vault");
        std::fs::create_dir_all(attempt.join(".memry")).unwrap();
        remove_created_empty_dirs(&attempt, &dir.path().join("a"));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);

        std::fs::create_dir_all(attempt.join(".memry")).unwrap();
        std::fs::create_dir_all(attempt.join("attachments")).unwrap();
        std::fs::write(attempt.join(".memry/config.json"), "{}").unwrap();
        remove_created_empty_dirs(&attempt, &dir.path().join("a"));
        assert!(attempt.join(".memry/config.json").is_file());
        assert!(attempt.join("attachments").is_dir());
    }

    /// A download names its folder, then makes it: a folder that appeared in between (another
    /// app, a sync client) is someone else's and must not be bound to the account and synced.
    #[test]
    fn a_new_vault_refuses_a_folder_that_exists_and_leaves_it_alone() {
        let f = fixture();
        let taken = f.dir.path().join("parent").join("work");
        std::fs::create_dir_all(&taken).unwrap();
        std::fs::write(taken.join("theirs.txt"), "not a vault").unwrap();

        let error = f
            .session
            .provision_new_dormant(&taken, "server-vault-uuid", "owner", None)
            .unwrap_err();

        assert!(matches!(error, SessionError::FolderExists(_)), "{error:?}");
        assert!(!taken.join(crate::vault::layout::MEMRY_DIR).exists());
        assert!(f.session.registry().stored().is_empty());
        assert_eq!(
            std::fs::read_to_string(taken.join("theirs.txt")).unwrap(),
            "not a vault"
        );
    }

    /// A closed vault still held by an overrunning thread keeps its folder: a download refuses
    /// it as taken, so it moves on to the next name instead of waiting for the thread and failing.
    #[test]
    fn a_new_vault_refuses_a_held_folder_as_taken() {
        let f = fixture();
        let taken = f.vault("work");
        f.session.open(&taken, OpenSource::Select).expect("open");
        let _held = f.session.current().expect("open").vault;
        f.session.close();

        let error = f
            .session
            .provision_new_dormant(&taken, "server-vault-uuid", "owner", None)
            .unwrap_err();

        assert!(matches!(error, SessionError::FolderExists(_)), "{error:?}");
    }

    /// The folder of a held vault was deleted: the name is free on disk but its databases are
    /// still held, so the name is refused as taken without making its folder or waiting for the
    /// thread (the production deadline here). Unix only: Windows cannot delete a folder whose
    /// databases are open.
    #[cfg(unix)]
    #[test]
    fn a_new_vault_in_a_held_path_whose_folder_is_gone_is_refused_as_taken_and_never_made() {
        let f = fixture();
        let path = f.vault("work");
        f.session.open(&path, OpenSource::Select).expect("open");
        let _held = f.session.current().expect("open").vault;
        f.session.close();
        std::fs::remove_dir_all(&path).unwrap();

        let error = f
            .session
            .provision_new_dormant(&path, "server-vault-uuid", "owner", None)
            .unwrap_err();

        assert!(matches!(error, SessionError::FolderExists(_)), "{error:?}");
        assert!(!path.exists());
    }

    /// `<userData>/Sandbox` never holds an account vault: a download refuses it as taken and a
    /// linked vault fails, and neither makes, binds or registers it.
    #[test]
    fn the_sandbox_folder_is_never_provisioned() {
        let f = fixture();
        let user_data = f.session.registry().config().path().parent().unwrap();
        let sandbox = crate::sandbox::marker::sandbox_path(user_data);

        let download =
            f.session
                .provision_new_dormant(&sandbox, "server-vault-uuid", "owner", None);
        let linked = f.session.provision_dormant(&sandbox, "server-vault-uuid");

        assert!(
            matches!(download, Err(SessionError::FolderExists(_))),
            "{download:?}"
        );
        assert!(
            matches!(linked, Err(SessionError::Invalid(_))),
            "{linked:?}"
        );
        assert!(!sandbox.exists());
        assert!(f.session.registry().stored().is_empty());
    }

    #[test]
    fn an_empty_server_id_creates_nothing() {
        let f = fixture();
        let target = f.dir.path().join("x");
        assert!(f.session.provision_dormant(&target, " ").is_err());
        assert!(!target.exists());
    }
}
