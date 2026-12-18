//! The renderer hears an external sidebar edit over the settings this open applied. A
//! watcher hint carries no settings and keeps neither the database nor the open alive.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

use memry_core::api::vault::Vault;
use tokio::sync::broadcast;

use super::{JournalFollow, VaultConfig, VaultConfigPatch, normalized};
use crate::session::{OpenStage, OpenVault, Session, lock};
use crate::vault::config::vault_config::{observe_sidebar, presentation_base};
use crate::vault::consumer::VaultTier;
use crate::vault::watch::{EventSink, VaultEvent};

struct Snapshot {
    root: PathBuf,
    vault: Weak<Vault>,
    effective: Arc<Published>,
}

pub(in crate::vault::config) struct Published {
    settings: VaultConfig,
    // Order live reads against the final hint without holding OPEN during file I/O.
    exposed_change: Mutex<bool>,
}

impl Published {
    fn new(settings: VaultConfig) -> Arc<Self> {
        Arc::new(Self {
            settings,
            exposed_change: Mutex::new(false),
        })
    }
}

// Folder follows and settings writes both know the root, including those outside a command.
// Only the registered open owns a snapshot. A late close cannot retire its replacement.
static OPEN: Mutex<Vec<Snapshot>> = Mutex::new(Vec::new());

#[derive(Clone)]
pub struct ConfigHint(Weak<Vault>);

pub fn subscribe(session: &Session, tier: &VaultTier) -> broadcast::Receiver<ConfigHint> {
    let changes = tier.config_changes.subscribe();
    session.attach_lifecycle(
        "sidebar-config",
        OpenStage::Defaults,
        Arc::new(|open| {
            let _held = JournalFollow::hold();
            let effective = normalized(presentation_base(&open.path));
            lock(&OPEN).push(Snapshot {
                root: open.path.clone(),
                vault: Arc::downgrade(&open.vault),
                effective: Published::new(effective),
            });
            Ok(())
        }),
        Arc::new(|open| {
            lock(&OPEN).retain(|s| !s.vault.ptr_eq(&Arc::downgrade(&open.vault)));
        }),
    );
    changes
}

pub(crate) fn route(
    changes: &broadcast::Sender<ConfigHint>,
    open: &OpenVault,
    notes: EventSink,
) -> EventSink {
    let changes = changes.clone();
    let hint = ConfigHint(Arc::downgrade(&open.vault));
    Arc::new(move |event| {
        if matches!(
            event,
            VaultEvent::ConfigTouched | VaultEvent::Rescanned { .. }
        ) {
            // No listener on a tier without windows. Rescans recover dropped OS events.
            let _ = changes.send(hint.clone());
        }
        if !matches!(event, VaultEvent::ConfigTouched) {
            notes(event);
        }
    })
}

pub(in crate::vault::config) fn applied(root: &Path) -> Option<Arc<Published>> {
    lock(&OPEN)
        .iter()
        .rev()
        .find(|s| s.root == root && s.vault.strong_count() != 0)
        .map(|s| s.effective.clone())
}

/// A transient edit can disappear before debounce without ever producing an announcement.
pub(super) fn current(root: &Path) -> Option<VaultConfig> {
    let published = applied(root)?;
    let mut settings = published.settings.clone();
    let mut changed = lock(&published.exposed_change);
    if let Some(visible) = observe_sidebar(root) {
        *changed |= visible != settings.journal_show_in_sidebar;
        settings.journal_show_in_sidebar = visible;
    }
    Some(settings)
}

/// The disk write preserves unrelated edits. Only the patch and live visibility belong
/// in this open. Replace the snapshot even on an equal save to retire pending observations.
pub(super) fn saved(root: &Path, patch: VaultConfigPatch, written: VaultConfig) -> VaultConfig {
    let Some(current) = current(root) else {
        return normalized(written);
    };
    let settings = normalized(VaultConfig {
        exclude_patterns: if patch.exclude_patterns.is_some() {
            written.exclude_patterns
        } else {
            current.exclude_patterns
        },
        default_note_folder: patch
            .default_note_folder
            .unwrap_or(current.default_note_folder),
        journal_folder: patch.journal_folder.unwrap_or(current.journal_folder),
        journal_date_format: patch
            .journal_date_format
            .unwrap_or(current.journal_date_format),
        attachments_folder: patch
            .attachments_folder
            .unwrap_or(current.attachments_folder),
        journal_show_in_sidebar: patch
            .journal_show_in_sidebar
            .unwrap_or(current.journal_show_in_sidebar),
    });
    if let Some(snapshot) = lock(&OPEN).iter_mut().rev().find(|s| s.root == root) {
        snapshot.effective = Published::new(settings.clone());
    }
    settings
}

impl ConfigHint {
    pub fn refresh(self, session: &Session, announce: impl FnOnce(VaultConfig)) {
        if let Some(observation) = self.read() {
            observation.publish(session, announce);
        }
    }

    fn read(self) -> Option<Observation> {
        let (root, before) = {
            // A write may already be on disk but still restarting the watcher before it
            // announces. Compare against its final snapshot, not the one it replaced.
            let _held = JournalFollow::hold();
            let snapshots = lock(&OPEN);
            let snapshot = snapshots.iter().find(|s| s.vault.ptr_eq(&self.0))?;
            (snapshot.root.clone(), snapshot.effective.clone())
        };
        // No lifecycle or settings lock during file I/O.
        let visible = {
            let changed = lock(&before.exposed_change);
            let visible = observe_sidebar(&root)?;
            if !*changed && visible == before.settings.journal_show_in_sidebar {
                return None;
            }
            visible
        };
        Some(Observation {
            vault: self.0,
            before,
            visible,
        })
    }
}

struct Observation {
    vault: Weak<Vault>,
    before: Arc<Published>,
    visible: bool,
}

impl Observation {
    fn publish(self, session: &Session, announce: impl FnOnce(VaultConfig)) {
        session.with_current(|open| {
            if !self.vault.ptr_eq(&Arc::downgrade(&open.vault)) {
                return;
            }
            let _held = JournalFollow::hold();
            let settings = {
                let mut snapshots = lock(&OPEN);
                let Some(snapshot) = snapshots.iter_mut().find(|s| s.vault.ptr_eq(&self.vault))
                else {
                    return;
                };
                if !Arc::ptr_eq(&snapshot.effective, &self.before) {
                    return;
                }
                let mut next = self.before.settings.clone();
                next.journal_show_in_sidebar = self.visible;
                snapshot.effective = Published::new(next.clone());
                next
            };
            announce(settings);
        });
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::notes::folders;
    use crate::registry::{AppConfig, VaultRegistry};
    use crate::session::OpenSource;
    use crate::vault::config::settings::{update_vault_settings, vault_settings};
    use crate::vault::config::{VaultConfigPatch, config_path, read_vault_config};
    use crate::vault::consumer::test_device::with_device_key;

    fn opened() -> (tempfile::TempDir, Session, PathBuf, ConfigHint) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("a");
        fs::create_dir_all(root.join(".memry")).unwrap();
        fs::write(config_path(&root), r#"{"excludePatterns":["private"]}"#).unwrap();
        let registry = VaultRegistry::new(Arc::new(AppConfig::load(dir.path().join("app.json"))));
        let session = Session::new(registry);
        let _changes = subscribe(&session, &VaultTier::new(with_device_key()));
        let open = session.open(&root, OpenSource::Select).unwrap();
        let hint = ConfigHint(Arc::downgrade(&open.vault.vault));
        (dir, session, root, hint)
    }

    #[test]
    fn only_a_valid_object_can_reset_visibility_and_no_observation_changes_known_excludes() {
        let (_dir, session, root, hint) = opened();
        let path = config_path(&root);
        let mut heard = Vec::new();
        let mut refresh = || {
            hint.clone()
                .refresh(&session, |s| heard.push(s.journal_show_in_sidebar))
        };
        fs::write(
            &path,
            r#"{"journalShowInSidebar":true,"excludePatterns":[]}"#,
        )
        .unwrap();
        refresh();
        refresh();
        fs::remove_file(&path).unwrap();
        refresh();
        assert_eq!(read_vault_config(&root).exclude_patterns, ["private"]);
        for invalid in ["{", "[]", r#"{"journalShowInSidebar":"false"}"#] {
            fs::write(&path, invalid).unwrap();
            refresh();
        }
        fs::write(&path, r#"{"journalShowInSidebar":true}"#).unwrap();
        refresh();
        fs::write(&path, "{}").unwrap();
        refresh();
        assert_eq!(heard, [true, false]);
        session.close();
    }

    #[test]
    fn restoring_visibility_before_the_hint_does_not_strand_a_reader() {
        let (_dir, session, root, hint) = opened();
        let path = config_path(&root);
        let shown = r#"{"journalShowInSidebar":true}"#;
        fs::create_dir_all(root.join("journal")).unwrap();
        fs::write(&path, shown).unwrap();
        let mut visible = false;
        hint.clone()
            .refresh(&session, |s| visible = s.journal_show_in_sidebar);
        assert!(visible);
        let listed = || {
            folders::list(&session.current().unwrap())
                .unwrap()
                .iter()
                .any(|f| f.path == "journal")
        };
        assert!(listed());

        fs::write(&path, "{}").unwrap();
        let mut reader = (
            vault_settings(Some(&root)).journal_show_in_sidebar,
            listed(),
        );
        fs::write(path, shown).unwrap();
        let mut correction = None;
        hint.refresh(&session, |s| correction = Some(s.journal_show_in_sidebar));
        if let Some(shown) = correction {
            reader = (shown, listed());
        }
        session.close();
        assert_eq!(reader, (true, true));
    }

    #[test]
    fn a_sample_before_an_app_save_cannot_follow_it_or_echo_its_write() {
        let (_dir, session, root, hint) = opened();
        fs::write(config_path(&root), r#"{"journalShowInSidebar":true}"#).unwrap();
        let pending = hint.clone().read().unwrap();
        let patch = VaultConfigPatch {
            journal_show_in_sidebar: Some(false),
            ..VaultConfigPatch::default()
        };
        let mut heard = Vec::new();
        update_vault_settings(&root, None, patch, |s| {
            heard.push(s.journal_show_in_sidebar)
        })
        .unwrap();
        pending.publish(&session, |s| heard.push(s.journal_show_in_sidebar));
        hint.refresh(&session, |s| heard.push(s.journal_show_in_sidebar));
        assert_eq!(heard, [false]);
        session.close();
    }

    #[test]
    fn queued_results_do_not_cross_a_switch_or_same_path_reopen() {
        let (dir, session, root, hint) = opened();
        let other = dir.path().join("b");
        fs::create_dir(&other).unwrap();
        fs::write(config_path(&root), r#"{"journalShowInSidebar":true}"#).unwrap();
        let switched = hint.clone().read().unwrap();
        let reopened = hint.clone().read().unwrap();
        session.switch(&other).unwrap();
        switched.publish(&session, |_| panic!("published into another vault"));
        fs::write(config_path(&root), "{}").unwrap();
        let current = session.switch(&root).unwrap();
        reopened.publish(&session, |_| panic!("published into a later open"));
        fs::write(config_path(&root), r#"{"journalShowInSidebar":true}"#).unwrap();
        hint.refresh(&session, |_| panic!("a retired watcher read the new open"));
        let mut heard = Vec::new();
        ConfigHint(Arc::downgrade(&current.vault.vault))
            .refresh(&session, |s| heard.push(s.journal_show_in_sidebar));
        assert_eq!(heard, [true]);
        session.close();
    }
}
