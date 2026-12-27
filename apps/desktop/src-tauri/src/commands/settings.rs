//! Settings commands: every group and flat key of the open vault, read and written through
//! `memry_desktop::settings`. The commands are generic over the group on purpose: the renderer
//! already has the typed shapes (`@memry/contracts/settings-schemas`) and `lib/settings-api.ts`
//! gives each function its old name; the rules (types, ranges, which fields sync) live in core.

use std::sync::Arc;

use memry_desktop::ai::features::{self, AiSettings, AiSettingsPatch};
use memry_desktop::electron_import::vault_db::tables::settings::{SettingRule, rule};
use memry_desktop::embedding::PROJECTORS as EMBEDDING_PROJECTORS;
use memry_desktop::embedding::service::EmbeddingService;
use memry_desktop::fold::agent::FoldAgents;
use memry_desktop::fold::service::FoldService;
use memry_desktop::registry::AppConfig;
use memry_desktop::services::capture::pairing::ALLOWLIST_KEY;
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::settings::{SettingsError, SettingsService, is_group_field};
use memry_desktop::shell::inbox_review::InboxReview;
use memry_desktop::startup_values;
use memry_desktop::telemetry::lifecycle::setting_changed;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, Runtime, Wry};

use super::error::{CommandError, ErrorKind, log_failure};
use super::notes::open_vault;
use super::{VaultWrite, blocking};
use crate::events::{SettingsChangedEvent, broadcast};
use crate::shell::services::telemetry;

fn current(app: &AppHandle<Wry>) -> Option<OpenVault> {
    app.state::<Session>().current()
}

fn service(app: &AppHandle<Wry>) -> SettingsService {
    app.state::<SettingsService>().inner().clone()
}

pub(crate) fn map_error(error: SettingsError) -> CommandError {
    match error {
        SettingsError::NoVault => {
            CommandError::new(ErrorKind::NotFound, "no_vault_open", "No vault is open")
        }
        SettingsError::Invalid(message) => {
            CommandError::new(ErrorKind::Invalid, "settings_invalid_value", message)
        }
        SettingsError::DeviceIdentityMissing => CommandError::new(
            ErrorKind::SecureStore,
            "device_identity_missing",
            error.to_string(),
        ),
        SettingsError::Failed(message) => {
            CommandError::new(ErrorKind::Storage, "settings_failed", message)
        }
    }
}

/// The part of [`announce`] every runtime has: one `setting_changed` per field, then
/// `settings-changed` to every window.
pub(crate) fn notify<R: Runtime>(app: &AppHandle<R>, key: &str, fields: Vec<String>) {
    if let Some(service) = telemetry(app) {
        if fields.is_empty() {
            setting_changed(&service, key);
        }
        for field in &fields {
            setting_changed(&service, &format!("{key}.{field}"));
        }
    }
    broadcast(
        app,
        SettingsChangedEvent {
            key: key.to_owned(),
            fields,
        },
    );
}

fn patch_of(value: Value) -> Result<Map<String, Value>, CommandError> {
    match value {
        Value::Object(map) => Ok(map),
        _ => Err(CommandError::new(
            ErrorKind::Invalid,
            "settings_invalid_value",
            "a settings patch is an object",
        )),
    }
}

/// Tells every window and telemetry what was written: names only. The write is saved either way;
/// an error says the login item could not follow `general.startOnBoot`.
pub(crate) fn announce(
    app: &AppHandle<Wry>,
    key: &str,
    fields: Vec<String>,
) -> Result<(), CommandError> {
    let mut login_item = Ok(());
    if key == "general" {
        login_item = crate::autostart::on_general_written(app, &fields);
        // `general.minimizeToTray` lives here; apply converges and ignores an unchanged value.
        if let Err(error) = crate::tray::apply_from_settings(app) {
            tracing::warn!(scope = "Tray", "could not apply the tray setting: {error}");
        }
    }
    notify(app, key, fields);
    if key == "sticky" {
        crate::windows::edge_tab::refresh(app);
    }
    if key == "keyboard" {
        crate::menu::apply(app, false);
        crate::shortcuts::apply_from_settings(app);
    }
    login_item
}

/// A group of the open vault, or its defaults while no vault is open.
#[tauri::command]
#[specta::specta]
pub async fn settings_get_group(app: AppHandle<Wry>, group: String) -> Result<Value, CommandError> {
    let (service, vault) = (service(&app), current(&app));
    blocking("settings_get_group", move || {
        let read = service.read_group(vault.as_ref(), &group).map_err(map_error)?;
        if read.corrupt_reset {
            tracing::warn!(scope = "Settings", error_code = %format!("settings_group_corrupted_{group}"), "settings group `{group}` was unreadable and was reset to its defaults");
        }
        Ok(Value::Object(read.value))
    })
    .await
}

/// Merges `patch` into a group. A value the group refuses rejects with `settings_invalid_value`
/// and nothing is written.
#[tauri::command]
#[specta::specta]
pub async fn settings_set_group(
    app: AppHandle<Wry>,
    group: String,
    patch: VaultWrite<Value>,
) -> Result<(), CommandError> {
    let service = service(&app);
    let change = patch
        .run(&app, "settings_set_group", move |vault, patch| {
            service
                .write_group(Some(&vault), &group, patch_of(patch)?)
                .map_err(map_error)
        })
        .await?;
    announce(&app, &change.group, change.fields)
}

/// A calendar provider's `calendar.<provider>` group with its defaults, `null` for a provider
/// this build does not know (`settings:getCalendarProviderSettings`).
#[tauri::command]
#[specta::specta]
pub async fn settings_get_calendar_provider(
    app: AppHandle<Wry>,
    provider: String,
) -> Result<Option<Value>, CommandError> {
    let (service, vault) = (service(&app), current(&app));
    blocking("settings_get_calendar_provider", move || {
        let read = service
            .read_calendar_provider(vault.as_ref(), &provider)
            .map_err(map_error)?;
        Ok(read.map(|read| Value::Object(read.value)))
    })
    .await
}

/// Writes the fields a provider's group declares; the rest of `updates` is dropped. An unknown
/// provider rejects with `Unsupported calendar provider: <id>`, a wrong type with
/// `settings_invalid_value`, and nothing is written.
#[tauri::command]
#[specta::specta]
pub async fn settings_set_calendar_provider(
    app: AppHandle<Wry>,
    provider: String,
    updates: Value,
) -> Result<(), CommandError> {
    let (service, vault) = (service(&app), open_vault(&app)?);
    let change = blocking("settings_set_calendar_provider", move || {
        service
            .write_calendar_provider(Some(&vault), &provider, patch_of(updates)?)
            .map_err(map_error)
    })
    .await?;
    announce(&app, &change.group, change.fields)
}

/// One value by `<group>.<field>` or `<group>.<field>.<entry>`.
#[tauri::command]
#[specta::specta]
pub async fn settings_get_path(
    app: AppHandle<Wry>,
    path: String,
) -> Result<Option<Value>, CommandError> {
    let (service, vault) = (service(&app), current(&app));
    blocking("settings_get_path", move || {
        let Some(vault) = vault else { return Ok(None) };
        service.get_path(&vault, &path).map_err(map_error)
    })
    .await
}

/// A flat device-local key (`tagSearches`, `graphViews`).
#[tauri::command]
#[specta::specta]
pub async fn settings_get_local(
    app: AppHandle<Wry>,
    key: String,
) -> Result<Option<Value>, CommandError> {
    let (service, vault) = (service(&app), current(&app));
    blocking("settings_get_local", move || {
        service.get_local(vault.as_ref(), &key).map_err(map_error)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn settings_set_local(
    app: AppHandle<Wry>,
    key: String,
    value: Value,
) -> Result<(), CommandError> {
    let (service, vault) = (service(&app), current(&app));
    let change = blocking("settings_set_local", move || {
        service
            .set_local(vault.as_ref(), &key, &value)
            .map_err(map_error)
    })
    .await?;
    announce(&app, &change.group, change.fields)
}

/// Electron flat keys the import copies into `local_settings` verbatim that Tauri reads from
/// another owner: the synced settings record (`calendar_items/providers/mod.rs` `default_target`,
/// the renderer's `settingsGetPath('editor.calloutTypes')`) and `memry-config.json`
/// (`capture/pairing.rs`).
const READ_ELSEWHERE: [&str; 3] = [
    "calendar.defaultWriteTarget",
    "editor.calloutTypes",
    ALLOWLIST_KEY,
];

/// Refuses a key whose owner in Tauri is not `local_settings`, so `settings_set` never answers
/// success for a write nothing reads and `settings_get` never answers a stale row: a key the
/// import moves out of `local_settings` ([`rule`]: group fields, synced paths, `meta`, staged
/// state), a field of a core group (`sidebar.showFiles`), and [`READ_ELSEWHERE`].
fn require_flat_key(key: &str) -> Result<(), CommandError> {
    let local = matches!(rule(key), SettingRule::Local { .. });
    if local && !is_group_field(key) && !READ_ELSEWHERE.contains(&key) {
        return Ok(());
    }
    Err(CommandError::new(
        ErrorKind::Invalid,
        "settings_invalid_value",
        format!("`{key}` is kept by another setting, not as a flat key"),
    ))
}

/// `settings:get` (`settings-handlers.ts:572`): a flat key's stored text, as Electron's
/// `getSetting` reads its `settings` row; Electron's flat rows live in `local_settings`, where
/// the import put them. `None` when never written or with no vault open. A group's name, a key
/// another owner holds ([`require_flat_key`]) or a key the local store does not hold is refused:
/// a group is read through its own commands.
#[tauri::command]
#[specta::specta]
pub async fn settings_get<R: Runtime>(
    app: AppHandle<R>,
    key: String,
) -> Result<Option<String>, CommandError> {
    let service = app.state::<SettingsService>().inner().clone();
    let vault = app.state::<Session>().current();
    require_flat_key(&key)?;
    blocking("settings_get", move || {
        service
            .get_local_text(vault.as_ref(), &key)
            .map_err(map_error)
    })
    .await
}

/// `settings:set` (`settings-handlers.ts:582`): replaces a flat key's stored text, then
/// `settings-changed` names the key and `setting_changed` is tracked for it. Refuses with no
/// vault open, and refuses a group's name as [`settings_get`] does.
#[tauri::command]
#[specta::specta]
pub async fn settings_set<R: Runtime>(
    app: AppHandle<R>,
    key: String,
    value: String,
) -> Result<(), CommandError> {
    let service = app.state::<SettingsService>().inner().clone();
    let vault = app.state::<Session>().current();
    require_flat_key(&key)?;
    let change = blocking("settings_set", move || {
        service
            .set_local_text(vault.as_ref(), &key, &value)
            .map_err(map_error)
    })
    .await?;
    notify(&app, &change.group, change.fields);
    Ok(())
}

/// `settings:getAISettings`: the AI switches of the open vault, or their defaults.
#[tauri::command]
#[specta::specta]
pub async fn settings_get_ai(app: AppHandle<Wry>) -> Result<AiSettings, CommandError> {
    let (service, vault) = (service(&app), current(&app));
    blocking("settings_get_ai", move || {
        features::read(&service, vault.as_ref()).map_err(map_error)
    })
    .await
}

/// `settings:setAISettings` (`writeAISettings`): writes the switches, forgets the fold's
/// agent detection when a switch the fold reads changed (`refreshNoteFold`), and announces
/// `ai` with the written fields, one `setting_changed` each. With no vault open it refuses with
/// the localized "no vault is open"; an empty patch only announces. Turning AI on clears the
/// embedding model's load backoff and, when it was off, starts a catch-up pass of the embedding
/// projectors; turning it off stops the model (ai-settings.ts:72-74, :105-119).
#[tauri::command]
#[specta::specta]
pub async fn settings_set_ai<R: Runtime>(
    app: AppHandle<R>,
    patch: VaultWrite<AiSettingsPatch>,
) -> Result<(), CommandError> {
    let service = app.state::<SettingsService>().inner().clone();
    let fields = patch.payload.fields();
    let touches_fold = patch.payload.touches_fold();
    let enabled = patch.payload.enabled;
    // The written vault's runtime: a vault switch during the write must not catch up another.
    let projections = app
        .try_state::<Session>()
        .and_then(|session| session.projections());
    let was_enabled = patch
        .run(&app, "settings_set_ai", move |vault, patch| {
            let was_enabled = features::read(&service, Some(&vault))
                .map_err(map_error)?
                .enabled;
            features::write(&service, Some(&vault), &patch).map_err(map_error)?;
            Ok(was_enabled)
        })
        .await?;
    let embedding = app
        .try_state::<Arc<EmbeddingService>>()
        .map(|service| service.inner().clone());
    if enabled == Some(true)
        && let Some(embedding) = &embedding
    {
        embedding.reset_failure();
    }
    // `refreshNoteFold`: forget the agent detection, clear any persisted pause when the user
    // explicitly touched fold settings, then every fetched note fetches again.
    if touches_fold {
        if let Some(agents) = app.try_state::<Arc<FoldAgents>>() {
            agents.reset();
        }
        if let Some(fold) = app.try_state::<Arc<FoldService>>() {
            let fold_clear = fold.inner().clone();
            let _ = tokio::task::spawn_blocking(move || fold_clear.clear_pause()).await;
            fold.refresh();
        }
    }
    broadcast(
        &app,
        SettingsChangedEvent {
            key: "ai".to_owned(),
            fields: fields.clone(),
        },
    );
    if let Some(service) = telemetry(&app) {
        for field in &fields {
            setting_changed(&service, &format!("ai.{field}"));
        }
    }
    match (enabled, was_enabled) {
        (Some(true), false) => {
            let pass =
                projections.map(|projections| projections.reconcile_named(&EMBEDDING_PROJECTORS));
            if let Some(Err(error)) = pass {
                tracing::error!(scope = "Settings", "AI embedding recovery failed: {error}");
            }
        }
        (Some(false), true) => {
            if let Some(embedding) = &embedding {
                embedding.stop();
            }
        }
        _ => {}
    }
    Ok(())
}

/// Restores the shortcut defaults. The folder shortcuts are entries the user added, not
/// departures from a default, so they stay.
#[tauri::command]
#[specta::specta]
pub async fn settings_reset_keyboard(app: AppHandle<Wry>) -> Result<(), CommandError> {
    let (service, vault) = (service(&app), current(&app));
    let change = blocking("settings_reset_keyboard", move || {
        let kept = service
            .read_group(vault.as_ref(), "keyboard")
            .map_err(map_error)?
            .value
            .get("folderNoteShortcuts")
            .cloned();
        let mut defaults = service
            .read_group(None, "keyboard")
            .map_err(map_error)?
            .value;
        if let Some(kept) = kept {
            defaults.insert("folderNoteShortcuts".to_owned(), kept);
        }
        service
            .write_group(vault.as_ref(), "keyboard", defaults)
            .map_err(map_error)
    })
    .await?;
    announce(&app, &change.group, change.fields)
}

/// Stores the zoom factor for the next launch's first paint (`startupValues`).
#[tauri::command]
#[specta::specta]
pub async fn app_set_zoom_factor(app: AppHandle<Wry>, factor: f64) -> Result<(), CommandError> {
    let config: Arc<AppConfig> = app.state::<Arc<AppConfig>>().inner().clone();
    let clamped = blocking("app_set_zoom_factor", move || {
        startup_values::set_zoom(&config, &Value::from(factor))
            .map_err(|e| CommandError::new(ErrorKind::Storage, "config_write", e.to_string()))
    })
    .await?;
    crate::windows::zoom::apply(&app, clamped);
    Ok(())
}

/// What the inbox review test reports: `supported` is false when the platform cannot show a
/// notification. A refusal by the user shows nowhere, as in Electron.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxReviewTestResult {
    pub supported: bool,
}

/// Shows the inbox review notification now (Settings > Inbox), so the user can check that the
/// system shows it and, on macOS, answer the permission prompt (`sendTestReviewNotification`).
#[tauri::command]
#[specta::specta]
pub async fn settings_send_test_inbox_review_notification(
    app: AppHandle<Wry>,
) -> Result<InboxReviewTestResult, CommandError> {
    const COMMAND: &str = "settings_send_test_inbox_review_notification";
    let review = app
        .try_state::<Arc<InboxReview>>()
        .map(|review| review.inner().clone())
        .ok_or_else(|| {
            CommandError::new(
                ErrorKind::Internal,
                "inbox_review_not_started",
                "the inbox review has not started",
            )
        })
        .inspect_err(|error| log_failure(COMMAND, error))?;
    blocking(COMMAND, move || {
        Ok(InboxReviewTestResult {
            supported: review.send_test(),
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each [`READ_ELSEWHERE`] key is one the import still copies verbatim as a known local
    /// row, and one neither [`rule`] nor the group table already refuses: once the import routes
    /// it, or a group takes it as a field, its entry here is dead and this fails.
    #[test]
    fn read_elsewhere_holds_only_keys_the_import_copies_and_no_group_owns() {
        for key in READ_ELSEWHERE {
            assert_eq!(rule(key), SettingRule::Local { known: true }, "{key}");
            assert!(!is_group_field(key), "{key}");
        }
    }
}
