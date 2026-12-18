//! Settings for the shell: one service over a vault's `AppSettings`.
//!
//! Core owns the groups, the local and synced split and the clocks. This service adds what is
//! device-wide: the device identity every synced write needs, the vault-portable preferences in
//! `config.json`, the startup cache in `memry-config.json`, and the answer while no vault is
//! open (the group defaults). It does not emit events or telemetry; the shell does that from
//! the returned [`SettingsChange`].

pub mod calendar;

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError};

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::errors::{AuthError, StorageError};
use memry_core::domain::app_settings::{
    AppSettings, GroupPeek, SettingsChange, SettingsReader, group_defaults, group_names,
};
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Map, Value};

use crate::registry::AppConfig;
use crate::session::OpenVault;
use crate::startup_values;
use crate::vault::config;
use crate::vault::device::Device;

#[derive(Debug, thiserror::Error)]
pub enum SettingsError {
    /// A write needs the vault it belongs to.
    #[error("no vault is open")]
    NoVault,
    /// The value is not one the group accepts, or the group is unknown. Nothing was written.
    #[error("{0}")]
    Invalid(String),
    /// This device's key moved into the keychain and is gone from it. Nothing synced can be
    /// written, and no new key is minted over it; restoring the keychain item, or resetting the
    /// device identity (Step 19, #3536), is the way back.
    #[error("{}", crate::seams::secure_store::device_identity_missing())]
    DeviceIdentityMissing,
    #[error("{0}")]
    Failed(String),
}

impl From<AuthError> for SettingsError {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::SecureStore { source }
                if crate::seams::secure_store::is_device_identity_missing(&source) =>
            {
                SettingsError::DeviceIdentityMissing
            }
            other => SettingsError::Failed(other.to_string()),
        }
    }
}

impl From<StorageError> for SettingsError {
    fn from(error: StorageError) -> Self {
        match error {
            StorageError::Invalid { what } => Self::Invalid(what),
            other => Self::Failed(other.to_string()),
        }
    }
}

/// A group read: the value and whether a damaged row was reset to produce it (the shell logs
/// `settings_group_corrupted_<group>`).
pub struct Read {
    pub value: Map<String, Value>,
    pub corrupt_reset: bool,
}

#[derive(Clone)]
pub struct SettingsService {
    device: Device,
    config: Arc<AppConfig>,
}

/// The settings group of the inline AI fields. Closed to the generic settings commands, which
/// would hand a plaintext key to the webview.
pub const AI_INLINE_GROUP: &str = "ai-inline";

/// Groups that hold a secret and have their own owner: [`AI_INLINE_GROUP`], whose `apiKey` may
/// still be plaintext in an older row. The generic reads and writes refuse them.
const SECRET_GROUPS: &[&str] = &[AI_INLINE_GROUP];

fn open_group(group: &str) -> Result<(), SettingsError> {
    if SECRET_GROUPS.contains(&group) {
        return Err(SettingsError::Invalid(format!(
            "settings group `{group}` is read and written through its own commands"
        )));
    }
    Ok(())
}

/// Whether `key` names a field of a group, or an entry of one (`sidebar.showFiles`,
/// `journal.weekdayTemplates.1`): the group's row or the synced record holds it, never a flat
/// local row of that name.
pub fn is_group_field(key: &str) -> bool {
    group_names().into_iter().any(|group| {
        key.strip_prefix(group)
            .and_then(|path| path.strip_prefix('.'))
            .and_then(|path| path.split('.').next())
            .zip(group_defaults(group))
            .is_some_and(|(field, defaults)| defaults.get(field).is_some())
    })
}

/// A flat local JSON key's value. A row that will not parse reads as absent and stays until the
/// next write replaces it; the warn is logged once per key per process, since sync passes read
/// some keys on every tick.
pub fn read_local(settings: &AppSettings, key: &str) -> Result<Option<Value>, StorageError> {
    static WARNED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
    let read = settings.get_local(key)?;
    if read.unreadable
        && WARNED
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(key.to_owned())
    {
        tracing::warn!(scope = "Settings", error_code = %format!("settings_local_unreadable_{key}"), "settings key `{key}` is unreadable and reads as empty until it is written");
    }
    Ok(read.value)
}

/// On vault open: the synced leaves an earlier build kept in a local group move into the synced
/// item (see `AppSettings::promote_stranded`): every calendar group, and the `features` flags
/// as Electron's `seedFeaturesSyncedSettings` seeds them (chapter 13, `features` compat). A
/// failure leaves them where they were and never blocks the open.
fn promote_stranded(settings: &AppSettings) {
    for group in calendar::GROUPS.iter().chain(&["features"]) {
        match settings.promote_stranded(group) {
            Ok(0) => {}
            Ok(promoted) => tracing::info!(
                scope = "Settings",
                "promoted {promoted} settings of `{group}` into settings sync"
            ),
            Err(error) => tracing::warn!(
                scope = "Settings",
                "could not promote the settings of `{group}`: {error}"
            ),
        }
    }
}

fn flip_legacy_tabs(vault: &OpenVault) -> bool {
    let config = match config::read_checked(&vault.path) {
        config::ConfigRead::Object(map) => map,
        config::ConfigRead::Missing => return true,
        config::ConfigRead::Unusable(error) => {
            tracing::warn!(
                scope = "Settings",
                "could not read legacy tab preference: {error}"
            );
            return false;
        }
    };
    if config
        .get("preferences")
        .and_then(|p| p.get("openPagesInNewTab"))
        != Some(&Value::Bool(true))
    {
        return true;
    }
    // Recheck under the config lock: a concurrent writer may have changed the field.
    if let Err(error) = config::update(&vault.path, |map| {
        if let Some(tab) = map
            .get_mut("preferences")
            .and_then(|p| p.get_mut("openPagesInNewTab"))
            && *tab == Value::Bool(true)
        {
            *tab = Value::Bool(false);
        }
    }) {
        tracing::warn!(
            scope = "Settings",
            "could not flip the legacy tab preference: {error}"
        );
        return false;
    }
    true
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// Electron's read-time coercion (`apps/desktop/src/main/ipc/settings-handlers.ts:1123-1130`):
/// older builds stored the widths `narrow`/`medium`/`wide`, so only `full` and `link` read as
/// written. The stored value is left as it is.
fn coerce_legacy_editor(editor: &mut Map<String, Value>) {
    for (field, kept, otherwise) in [
        ("width", "full", "normal"),
        ("pdfDisplayMode", "link", "embed"),
    ] {
        let value = if editor.get(field).and_then(Value::as_str) == Some(kept) {
            kept
        } else {
            otherwise
        };
        editor.insert(field.to_owned(), Value::from(value));
    }
}

/// A group as [`SettingsService::read_group`] shows it, through a reader that needs no device key
/// and never writes (the command line, #3552): a corrupt blob reads as the defaults and stays,
/// and `unreadable` says so.
pub fn peek_group(reader: &SettingsReader, group: &str) -> Result<GroupPeek, SettingsError> {
    open_group(group)?;
    let peek = reader.group(group)?;
    let mut value = object(peek.value);
    if group == "editor" {
        coerce_legacy_editor(&mut value);
    }
    Ok(GroupPeek {
        value: Value::Object(value),
        unreadable: peek.unreadable,
    })
}

impl SettingsService {
    pub fn new(store: Arc<dyn SecureStore>, config: Arc<AppConfig>) -> Self {
        Self::on_device(Device::Store(store), config)
    }

    /// The service of a process that may hold only the device key's public half (the command
    /// line): its synced writes tick that device's clock and never mint a key.
    pub fn on_device(device: Device, config: Arc<AppConfig>) -> Self {
        Self { device, config }
    }

    pub fn config(&self) -> &Arc<AppConfig> {
        &self.config
    }

    fn settings(&self, vault: &OpenVault) -> Result<AppSettings, SettingsError> {
        // Mints the device key on the first synced write of a profile; sign-in reuses it.
        if let Device::Store(store) = &self.device {
            ensure_device_identity(store.clone()).map_err(SettingsError::from)?;
        }
        self.device
            .app_settings(&vault.vault)
            .map_err(SettingsError::from)
    }

    /// A group of the open vault, or its defaults while none is open.
    pub fn read_group(
        &self,
        vault: Option<&OpenVault>,
        group: &str,
    ) -> Result<Read, SettingsError> {
        open_group(group)?;
        let Some(vault) = vault else {
            let defaults = group_defaults(group).ok_or_else(|| {
                SettingsError::Invalid(format!("settings group `{group}` is not known"))
            })?;
            return Ok(Read {
                value: object(defaults),
                corrupt_reset: false,
            });
        };
        let read = self.settings(vault)?.get_group(group)?;
        let mut value = object(read.value);
        if group == "editor" {
            coerce_legacy_editor(&mut value);
        }
        Ok(Read {
            value,
            corrupt_reset: read.corrupt_reset,
        })
    }

    /// Writes a patch, then mirrors the portable fields to the vault's `config.json` and the
    /// startup values to `memry-config.json`.
    pub fn write_group(
        &self,
        vault: Option<&OpenVault>,
        group: &str,
        patch: Map<String, Value>,
    ) -> Result<SettingsChange, SettingsError> {
        open_group(group)?;
        let vault = vault.ok_or(SettingsError::NoVault)?;
        let settings = self.settings(vault)?;
        let change = settings.set_group(group, patch.clone())?;
        self.mirror(vault, &settings, group, &patch);
        Ok(change)
    }

    /// Writes one value by `<group>.<field>` or `<group>.<field>.<entry>` (the synced-settings
    /// wire path) as a one-field patch of its group: same validation and mirroring.
    pub fn write_path(
        &self,
        vault: Option<&OpenVault>,
        path: &str,
        value: Value,
    ) -> Result<SettingsChange, SettingsError> {
        let mut parts = path.splitn(3, '.');
        let (Some(group), Some(field)) = (parts.next(), parts.next()) else {
            return Err(SettingsError::Invalid(format!(
                "settings path `{path}` names no field"
            )));
        };
        let value = match parts.next() {
            None => value,
            Some(entry) => Value::Object(Map::from_iter([(entry.to_owned(), value)])),
        };
        self.write_group(vault, group, Map::from_iter([(field.to_owned(), value)]))
    }

    fn mirror(
        &self,
        vault: &OpenVault,
        settings: &AppSettings,
        group: &str,
        patch: &Map<String, Value>,
    ) {
        match group {
            "general" => {
                if let Err(error) = config::merge_preferences(&vault.path, patch, &Map::new()) {
                    tracing::warn!(
                        scope = "Settings",
                        "could not write the vault preferences: {error}"
                    );
                }
                if let Ok(read) = settings.get_group("general") {
                    startup_values::cache(&self.config, &object(read.value));
                }
            }
            "editor" => {
                if let Err(error) = config::merge_preferences(&vault.path, &Map::new(), patch) {
                    tracing::warn!(
                        scope = "Settings",
                        "could not write the vault preferences: {error}"
                    );
                }
            }
            _ => {}
        }
    }

    pub fn get_path(&self, vault: &OpenVault, path: &str) -> Result<Option<Value>, SettingsError> {
        open_group(path.split('.').next().unwrap_or_default())?;
        Ok(self.settings(vault)?.get_path(path)?)
    }

    pub fn get_local(
        &self,
        vault: Option<&OpenVault>,
        key: &str,
    ) -> Result<Option<Value>, SettingsError> {
        match vault {
            Some(vault) => Ok(read_local(&self.settings(vault)?, key)?),
            None => Ok(None),
        }
    }

    pub fn set_local(
        &self,
        vault: Option<&OpenVault>,
        key: &str,
        value: &Value,
    ) -> Result<SettingsChange, SettingsError> {
        let vault = vault.ok_or(SettingsError::NoVault)?;
        Ok(self.settings(vault)?.set_local(key, value)?)
    }

    /// A flat local key's stored text, as Electron wrote it; `None` while no vault is open.
    pub fn get_local_text(
        &self,
        vault: Option<&OpenVault>,
        key: &str,
    ) -> Result<Option<String>, SettingsError> {
        match vault {
            Some(vault) => Ok(self.settings(vault)?.get_local_text(key)?),
            None => Ok(None),
        }
    }

    pub fn set_local_text(
        &self,
        vault: Option<&OpenVault>,
        key: &str,
        text: &str,
    ) -> Result<SettingsChange, SettingsError> {
        let vault = vault.ok_or(SettingsError::NoVault)?;
        Ok(self.settings(vault)?.set_local_text(key, text)?)
    }

    /// Resets one group's local fields and synced fields to the defaults.
    pub fn reset_group(
        &self,
        vault: Option<&OpenVault>,
        group: &str,
    ) -> Result<SettingsChange, SettingsError> {
        let defaults = group_defaults(group).ok_or_else(|| {
            SettingsError::Invalid(format!("settings group `{group}` is not known"))
        })?;
        self.write_group(vault, group, object(defaults))
    }

    /// On vault open: seeds the vault's settings from the `config.json` preferences once, while
    /// every portable value is still the default, and gives a vault with no preferences the
    /// app-level language the user picked on the first-run screens. Refreshes the startup cache.
    /// Promotes the synced leaves an earlier build left in the local groups
    /// ([`promote_stranded`]).
    ///
    /// The language stays in `config.json` and is never seeded into the synced settings, as
    /// Electron's `migrateSettingsToConfig` (`vault/settings-cache.ts:60-65`) keeps it local: an
    /// open runs before the first pull, so a seed would tick `general.language` against the
    /// account's own value and push this device's language to every device (#7438).
    pub fn on_open(&self, vault: &OpenVault) -> Result<(), SettingsError> {
        let settings = self.settings(vault)?;
        let defaults = settings.apply_electron_defaults(|| flip_legacy_tabs(vault))?;
        if defaults.unreadable_features {
            tracing::warn!(
                scope = "Settings",
                "unreadable Electron features; kept the original row and skipped canvas promotion"
            );
        }
        promote_stranded(&settings);
        let general_now = object(settings.get_group("general")?.value);
        let editor_now = object(settings.get_group("editor")?.value);
        let general_defaults = object(group_defaults("general").unwrap_or_default());
        let editor_defaults = object(group_defaults("editor").unwrap_or_default());

        if let Some((general, editor)) =
            config::read_preferences(&vault.path, &general_defaults, &editor_defaults)
        {
            let untouched = config::PORTABLE_GENERAL
                .iter()
                .all(|f| general_now.get(*f) == general_defaults.get(*f))
                && config::PORTABLE_EDITOR
                    .iter()
                    .all(|f| editor_now.get(*f) == editor_defaults.get(*f));
            if untouched {
                let general: Map<String, Value> = general
                    .into_iter()
                    .filter(|(f, v)| {
                        f != "language"
                            && !(defaults.skip_tab_seed && f == "openPagesInNewTab")
                            && general_defaults.get(f) != Some(v)
                    })
                    .collect();
                let editor: Map<String, Value> = editor
                    .into_iter()
                    .filter(|(f, v)| editor_defaults.get(f) != Some(v))
                    .collect();
                // A value this build refuses (a newer build's) must not block the open.
                for (group, patch) in [("general", general), ("editor", editor)] {
                    if patch.is_empty() {
                        continue;
                    }
                    if let Err(error) = settings.set_group(group, patch) {
                        tracing::warn!(
                            scope = "Settings",
                            "vault preferences for `{group}` were not applied: {error}"
                        );
                    }
                }
            }
        } else if let Some(locale) = crate::locale::stored(&self.config) {
            let patch = Map::from_iter([("language".to_owned(), Value::from(locale))]);
            if let Err(error) = config::merge_preferences(&vault.path, &patch, &Map::new()) {
                tracing::warn!(
                    scope = "Settings",
                    "could not seed the vault language: {error}"
                );
            }
        }
        startup_values::cache(&self.config, &object(settings.get_group("general")?.value));
        Ok(())
    }
}
