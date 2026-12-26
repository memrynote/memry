//! The vault tier over a real session, a temp vault and the shipped watcher, for the
//! end-to-end tests of the consumer and the write-back.

#![allow(dead_code, reason = "each test binary uses a part of it")]

pub mod files_too;

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use memry_core::api::vault::Vault;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::vault::consumer::identity::{
    Adoption, Candidate, IdentityCtx, IdentityError, NoteIdentity, Removal, Rename,
};
use memry_desktop::vault::consumer::{Applied, VaultTier};
use tokio::sync::broadcast::Receiver;
use tokio::sync::broadcast::error::TryRecvError;

use crate::device_key;

pub const WAIT: Duration = Duration::from_secs(25);
pub const QUIET: Duration = Duration::from_millis(2500);
const PROBE: &str = "reconcile-barrier.md";

/// Runs each case on its own thread. For cases that make their own [`Env`]: they share nothing, and
/// almost all of their time is waiting for a watcher to go quiet.
pub fn at_once<T: Send>(cases: impl IntoIterator<Item = T>, run: impl Fn(T) + Sync) {
    let run = &run;
    std::thread::scope(|scope| {
        for case in cases {
            scope.spawn(move || run(case));
        }
    });
}

/// Makes a note for every file it is offered, and remembers which. Fails the first
/// `failures` offers at once, held or not.
pub struct Creates {
    pub store: Arc<dyn SecureStore>,
    pub offered: Mutex<Vec<String>>,
    pub failures: Mutex<usize>,
    /// While set, an offer waits (`WAIT` at most) with the rows' lane held, as a slow
    /// identity does: every write through the lane, the write-back's included, waits too.
    pub held: Mutex<bool>,
    pub released: Condvar,
}

impl Creates {
    pub fn hold(&self) {
        *self.held.lock().unwrap() = true;
    }

    pub fn release(&self) {
        *self.held.lock().unwrap() = false;
        self.released.notify_all();
    }
}

impl NoteIdentity for Creates {
    fn adopt_or_create(
        &self,
        ctx: &IdentityCtx<'_>,
        file: &Candidate<'_>,
    ) -> Result<Adoption, IdentityError> {
        self.offered.lock().unwrap().push(file.path.to_owned());
        {
            let mut failures = self.failures.lock().unwrap();
            if *failures > 0 {
                *failures -= 1;
                return Err(IdentityError::Other("not yet".into()));
            }
        }
        {
            let held = self.held.lock().unwrap();
            let _ = self
                .released
                .wait_timeout_while(held, WAIT, |held| *held)
                .unwrap();
        }
        let writer = ctx
            .vault
            .notes_writer(self.store.clone())
            .map_err(|error| IdentityError::Other(error.to_string()))?;
        // Named as the shipped identity names a found file (`notes::identity::file::place`):
        // the folder it is in, and its name without `.md`.
        let (folder, name) = match file.path.rsplit_once('/') {
            Some((folder, name)) => (Some(folder.to_owned()), name),
            None => (None, file.path),
        };
        let title = name.strip_suffix(".md").filter(|stem| !stem.is_empty());
        let title = title.unwrap_or(name).to_owned();
        Ok(Adoption::Created(writer.create(title, folder)?))
    }

    fn on_removed(&self, _: &IdentityCtx<'_>, _: &str, _: &str) -> Result<Removal, IdentityError> {
        Ok(Removal::Kept)
    }

    fn on_renamed(
        &self,
        _: &IdentityCtx<'_>,
        _: &str,
        _: &str,
        _: &str,
    ) -> Result<Rename, IdentityError> {
        Ok(Rename::Followed)
    }
}

/// Closes the session when the test's [`Env`] drops, as the app closes its vault at quit. An open
/// vault outlives its dropped session: the open's background tasks (the note index's) stop only
/// at a close, and hold the vault, its databases and the tier's watcher. The leaked descriptors
/// of hundreds of tests passed macOS's `OPEN_MAX` (10240) in one test process, where every later
/// child spawn failed with EBADF (`posix_spawn_file_actions_adddup2` refuses one past it, #7554).
struct ClosesOnDrop(Session);

impl Drop for ClosesOnDrop {
    fn drop(&mut self) {
        self.0.close();
    }
}

pub struct Env {
    /// First, so the vault closes before its folder is deleted.
    _closes: ClosesOnDrop,
    pub _dir: tempfile::TempDir,
    pub vault: PathBuf,
    pub session: Session,
    pub tier: Arc<VaultTier>,
    /// The open vault's database.
    pub core: Option<Arc<Vault>>,
    pub facts: Receiver<Applied>,
}

pub fn env(identity: impl FnOnce(Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>>) -> Env {
    env_named("vault", identity)
}

/// [`env`] with the vault in a folder called `name`.
pub fn env_named(
    name: &str,
    identity: impl FnOnce(Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>>,
) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join(name);
    fs::create_dir_all(&vault).unwrap();
    fs::create_dir_all(dir.path().join("app")).unwrap();
    env_in(dir, vault, identity)
}

/// A new session on the vault and app config of `dir`, as a new app run gets.
fn env_in(
    dir: tempfile::TempDir,
    vault: PathBuf,
    identity: impl FnOnce(Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>>,
) -> Env {
    let store = device_key::with_device_key();
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(
        dir.path().join("app/memry-config.json"),
    )));
    let session = Session::new(registry);
    let tier = VaultTier::new(store.clone());
    if let Some(identity) = identity(store) {
        tier.set_identity(identity);
    }
    tier.register(&session);
    Env {
        _closes: ClosesOnDrop(session.clone()),
        facts: tier.subscribe(),
        _dir: dir,
        vault,
        session,
        tier,
        core: None,
    }
}

pub fn creates(store: Arc<dyn SecureStore>) -> Arc<Creates> {
    Arc::new(Creates {
        store,
        offered: Mutex::default(),
        failures: Mutex::new(0),
        held: Mutex::new(false),
        released: Condvar::new(),
    })
}

impl Env {
    /// Closes the vault and starts a new app run on it: a new session and tier, the same
    /// vault and app data (the device key is fixed).
    pub fn restart(
        mut self,
        identity: impl FnOnce(Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>>,
    ) -> Env {
        self.close();
        env_in(self._dir, self.vault, identity)
    }

    pub fn open(&mut self) {
        let opened = self.session.open(&self.vault, OpenSource::Select).unwrap();
        self.core = Some(opened.vault.vault.clone());
    }

    pub fn close(&mut self) {
        self.core = None;
        self.session.close();
    }

    pub fn write(&self, rel: &str, text: &str) {
        let path = self.vault.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// The facts up to and including the first that `until` accepts.
    pub fn facts_until(&mut self, until: impl Fn(&Applied) -> bool) -> Vec<Applied> {
        let deadline = Instant::now() + WAIT;
        let mut seen = Vec::new();
        loop {
            match self.facts.try_recv() {
                Ok(fact) => {
                    let done = until(&fact);
                    seen.push(fact);
                    if done {
                        return seen;
                    }
                }
                Err(TryRecvError::Empty) => {
                    assert!(Instant::now() < deadline, "still waiting after {seen:?}");
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(error) => panic!("{error}"),
            }
        }
    }

    /// Waits until the watcher reports a file written now: it is live, and what the OS reported
    /// from before it was armed (FSEvents delivers it late, in one burst) was read before this
    /// file, so the test's next write is the next thing the watcher sees. The file stays.
    pub fn watcher_live(&mut self) {
        self.write(PROBE, "barrier\n");
        self.facts_until(|f| matches!(f, Applied::Added { path, .. } if path == PROBE));
    }

    /// Waits until the open's `after_walk` (the write-back's reconcile) has run. The consumer
    /// publishes `Indexed` and then runs it on its one thread, which applies a later fact only
    /// after: a note written now and seen added, then removed, proves it ran and leaves no row.
    pub fn after_reconcile(&mut self) {
        self.watcher_live();
        fs::remove_file(self.vault.join(PROBE)).unwrap();
        self.facts_until(|f| matches!(f, Applied::Removed { path, .. } if path == PROBE));
    }

    pub fn drain(&mut self) -> Vec<Applied> {
        std::iter::from_fn(|| self.facts.try_recv().ok()).collect()
    }

    pub fn rows(&self) -> Vec<(String, String)> {
        let core = self.core.as_ref().expect("opened");
        let mut rows = core.note_files().list_paths().unwrap();
        rows.sort_by(|a, b| a.1.cmp(&b.1));
        rows
    }

    pub fn read(&self, rel: &str) -> String {
        fs::read_to_string(self.vault.join(rel)).unwrap()
    }

    pub fn core(&self) -> Arc<Vault> {
        self.core.clone().expect("opened")
    }

    /// The note's first block, retyped in the app's editor.
    pub fn edit_in_app(&self, store: &Arc<dyn SecureStore>, id: &str, text: &str) {
        edit_in_app(&self.core(), store, id, text);
    }

    /// The text of the note's body, block by block.
    pub fn body(&self, id: &str) -> String {
        let blocks = self.core().notes().blocks(id.to_owned()).unwrap().unwrap();
        blocks
            .iter()
            .map(|b| {
                b.inline
                    .iter()
                    .map(|run| {
                        if run.marks.iter().any(|mark| mark == "wikiLink") {
                            let target = run.target.as_deref().unwrap_or("");
                            let alias = run
                                .mark_attrs
                                .get("wikiLink.alias")
                                .map(String::as_str)
                                .unwrap_or("");
                            if !alias.is_empty() && alias != target {
                                format!("[[{target}|{alias}]]")
                            } else {
                                format!("[[{target}]]")
                            }
                        } else {
                            run.text.clone()
                        }
                    })
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The versions kept for the note.
    pub fn versions(&self, id: &str) -> Vec<String> {
        let id = id.to_owned();
        self.core()
            .db_handle()
            .call_blocking(move |conn| {
                let mut statement = conn
                    .prepare("SELECT content FROM note_snapshots WHERE note_id = ?1")
                    .unwrap();
                Ok(statement
                    .query_map([id], |row| row.get(0))
                    .unwrap()
                    .collect::<Result<Vec<String>, _>>()
                    .unwrap())
            })
            .unwrap()
    }
}

/// The note's first block, retyped in the app's editor.
pub fn edit_in_app(core: &Vault, store: &Arc<dyn SecureStore>, id: &str, text: &str) {
    let blocks = core.notes().blocks(id.to_owned()).unwrap().unwrap();
    let block_id = blocks
        .iter()
        .find_map(|b| b.id.clone())
        .expect("a block id");
    let edit = BlockEdit::SetText {
        block_id,
        text: text.to_owned(),
    };
    let writer = core.notes_writer(store.clone()).unwrap();
    assert!(writer.edit_block(id.to_owned(), edit).unwrap());
}

pub fn indexed(fact: &Applied) -> bool {
    matches!(fact, Applied::Indexed { .. })
}
