//! Vault commands: the picker, the registry and the open vault's lifecycle. Each one parses
//! its arguments, calls `Session` and maps the result; the decisions live in `memry-desktop`.
//! The session is synchronous, so every command runs it on `spawn_blocking`.

use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use memry_desktop::account::AccountService;
use memry_desktop::i18n;
use memry_desktop::locale::LocaleService;
use memry_desktop::notes::error::NotesError;
use memry_desktop::registry::create::is_valid_folder_name;
use memry_desktop::vault::obsidian_copy::{Choice, CopyTarget, resolve_obsidian_open};

use memry_desktop::registry::GetVaultsResponse;
use memry_desktop::registry::vault_icon::IconError;
use memry_desktop::sandbox::marker;
use memry_desktop::session::response::{
    SelectVaultResponse, VaultStatus, create_response, open_response,
};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::vault::config::settings::{
    SettingsError, update_vault_settings, vault_settings,
};
use memry_desktop::vault::config::{
    ConfigError, PERMISSION_DENIED_KEY, VaultConfig, VaultConfigPatch,
};
use memry_desktop::vault::consumer::VaultTier;
use tauri::{AppHandle, Manager, Runtime, Wry};
use tauri_plugin_opener::OpenerExt;

use super::blocking;
use super::error::{CommandError, ErrorKind, log_failure, log_soft_failure};
use super::folders::announce_followed;
use super::notes::open_vault;
use crate::events::{VaultConfigChangedEvent, broadcast};
use crate::shell::dialogs;
use crate::shell::vault_boot::{RepairPrompt, asker};
use memry_desktop::paths::AppPaths;

/// `system:dialog.vault.title` in the live language.
pub(crate) fn picker_title(app: &AppHandle<Wry>) -> String {
    let locale = app.state::<Arc<LocaleService>>().get();
    i18n::t(locale, "system:dialog.vault.title", &i18n::Args::new())
}

/// The Obsidian vault prompt (`askHowToOpen`, `obsidian-vault-copy.ts`) in the live language.
fn ask_obsidian(app: &AppHandle<Wry>, source: &Path, target: &CopyTarget) -> Choice {
    let locale = app.state::<Arc<LocaleService>>().get();
    let t = |key: &str, args: &i18n::Args| {
        i18n::t(locale, &format!("system:dialog.obsidianVault.{key}"), args)
    };
    let none = i18n::Args::new();
    let name = |path: &Path| {
        i18n::Arg::Str(
            path.file_name()
                .map_or_else(String::new, |name| name.to_string_lossy().into_owned()),
        )
    };
    let names = i18n::Args::from([
        ("name".to_owned(), name(source)),
        ("copyName".to_owned(), name(target.path())),
    ]);
    let (detail, copy) = match target {
        CopyTarget::Reuse(_) => ("detailExistingCopy", "buttonOpenCopy"),
        CopyTarget::Create(_) => ("detail", "buttonCopy"),
    };
    let (detail, copy) = (t(detail, &names), t(copy, &none));
    let original = t("buttonOpenOriginal", &none);
    let cancel = t("buttonCancel", &none);
    let chosen = dialogs::choose(
        app,
        &t("title", &none),
        &t("message", &none),
        &detail,
        [&copy, &original, &cancel],
    );
    [Choice::Copy, Choice::Original, Choice::Cancel][chosen]
}

fn session(app: &AppHandle<Wry>) -> Session {
    app.state::<Session>().inner().clone()
}

#[tauri::command]
#[specta::specta]
pub async fn vault_list(app: AppHandle<Wry>) -> Result<GetVaultsResponse, CommandError> {
    let session = session(&app);
    let data_dir = app.state::<AppPaths>().data_dir.clone();
    blocking("vault_list", move || {
        Ok(session.list(marker::info(&data_dir)))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_get_status(app: AppHandle<Wry>) -> Result<VaultStatus, CommandError> {
    Ok(super::vault_index::current_status(&app, &session(&app)))
}

/// Next to the current vault when one is registered, else `<documents>/Memry`.
#[tauri::command]
#[specta::specta]
pub async fn vault_get_default_parent(app: AppHandle<Wry>) -> Result<String, CommandError> {
    let session = session(&app);
    let documents = documents_dir(&app)?;
    blocking("vault_get_default_parent", move || {
        Ok(default_parent(&session, &documents)
            .to_string_lossy()
            .into_owned())
    })
    .await
}

/// Electron's `app.getPath('documents')`: Chromium answers `<home>/Documents` on Linux when
/// `user-dirs.dirs` names no documents folder, where Tauri's `document_dir` fails.
pub(crate) fn documents_dir(app: &AppHandle<Wry>) -> Result<PathBuf, CommandError> {
    let paths = app.path();
    documents_or_home(paths.document_dir().ok(), paths.home_dir().ok()).ok_or_else(|| {
        let error = CommandError::new(
            ErrorKind::Internal,
            "documents_dir",
            "neither a documents nor a home folder is known",
        );
        log_failure("documents_dir", &error);
        error
    })
}

fn documents_or_home(documents: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    documents.or_else(|| home.map(|home| home.join("Documents")))
}

/// `defaultVaultParentDir`: next to the current vault when one is registered, else
/// `<documents>/Memry`.
pub(crate) fn default_parent(session: &Session, documents: &Path) -> PathBuf {
    session
        .registry()
        .current()
        .and_then(|current| PathBuf::from(current).parent().map(PathBuf::from))
        .unwrap_or_else(|| documents.join("Memry"))
}

/// Opens `path` through `open`, offering repair once when its database is damaged.
pub(crate) fn open_offering_repair(
    app: &AppHandle<Wry>,
    path: &std::path::Path,
    open: impl Fn(
        &Session,
    )
        -> Result<memry_desktop::session::VaultOpened, memry_desktop::session::SessionError>,
) -> SelectVaultResponse {
    let session = session(app);
    let prompt = &app.state::<RepairPrompt>().0;
    open_response(prompt.open_with_offer(&session, &asker(app), path, || open(&session)))
}

#[tauri::command]
#[specta::specta]
pub async fn vault_select(
    app: AppHandle<Wry>,
    path: Option<String>,
) -> Result<SelectVaultResponse, CommandError> {
    blocking("vault_select", move || {
        let picked = match path {
            Some(path) => PathBuf::from(path),
            None => match dialogs::pick_folder(&app, &picker_title(&app), None) {
                Some(folder) => folder,
                None => return Ok(SelectVaultResponse::no_folder()),
            },
        };
        // The picker, the Obsidian prompt and its copy run before the session's lifecycle
        // queue, as in Electron: a dialog left open must not hold up a close or a quit.
        let folder = match resolve_obsidian_open(&picked, |source, target| {
            ask_obsidian(&app, source, target)
        }) {
            Ok(decision) => match decision.into_folder() {
                Some(folder) => folder,
                None => return Ok(SelectVaultResponse::no_folder()),
            },
            Err(error) => {
                tracing::error!(
                    kind = ?error.kind(),
                    "vault_select: the Obsidian vault copy failed"
                );
                return Ok(SelectVaultResponse::failure(format!(
                    "Could not copy the Obsidian vault: {error}"
                )));
            }
        };
        let response = open_offering_repair(&app, &folder, |session| {
            session.replace(&folder, OpenSource::Select)
        });
        if !response.success {
            log_soft_failure(
                "vault_select",
                ErrorKind::Storage,
                "vault_select_failed",
                response.error.as_deref().unwrap_or("vault select failed"),
            );
        }
        Ok(response)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_create(
    app: AppHandle<Wry>,
    parent_path: String,
    name: String,
) -> Result<SelectVaultResponse, CommandError> {
    let session = session(&app);
    let parent = PathBuf::from(parent_path);
    let target = parent.join(name.trim());
    let account = app.state::<Arc<AccountService>>().inner().clone();
    let fresh = if account.sync_facts() == (true, true)
        && is_valid_folder_name(name.trim())
        && matches!(target.try_exists(), Ok(false))
    {
        account
            .reserve_new_vault(&target)
            .await
            .map_err(|error| CommandError::from_core(&error))?
    } else {
        None
    };
    blocking("vault_create", move || {
        let response = if let Some(id) = fresh {
            open_response(
                session
                    .provision_new_dormant(&target, &id, Some(name.trim()))
                    .and_then(|()| {
                        account.finish_vault_creation(&target);
                        session.switch(&target)
                    }),
            )
        } else {
            create_response(session.create(&parent, &name))
        };
        if !response.success {
            log_soft_failure(
                "vault_create",
                ErrorKind::Storage,
                "vault_create_failed",
                response.error.as_deref().unwrap_or("vault create failed"),
            );
        }
        Ok(response)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_switch(
    app: AppHandle<Wry>,
    path: String,
) -> Result<SelectVaultResponse, CommandError> {
    blocking("vault_switch", move || {
        let target = PathBuf::from(path);
        let response = open_offering_repair(&app, &target, |session| session.switch(&target));
        if !response.success {
            log_soft_failure(
                "vault_switch",
                ErrorKind::Storage,
                "vault_switch_failed",
                response.error.as_deref().unwrap_or("vault switch failed"),
            );
        }
        Ok(response)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_close(app: AppHandle<Wry>) -> Result<(), CommandError> {
    let session = session(&app);
    blocking("vault_close", move || {
        session.close();
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_remove(app: AppHandle<Wry>, path: String) -> Result<(), CommandError> {
    let session = session(&app);
    blocking("vault_remove", move || {
        session
            .remove(&path)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_set_default(app: AppHandle<Wry>, path: String) -> Result<(), CommandError> {
    let session = session(&app);
    blocking("vault_set_default", move || {
        session
            .set_default(&path)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn vault_reveal(app: AppHandle<Wry>, path: String) -> Result<(), CommandError> {
    #[cfg(feature = "e2e")]
    if crate::e2e::record_reveal(&app, &path) {
        return Ok(());
    }
    app.opener().reveal_item_in_dir(&path).map_err(|error| {
        let error = CommandError::new(ErrorKind::Internal, "reveal_failed", error.to_string());
        log_failure("vault_reveal", &error);
        error
    })
}

#[tauri::command]
#[specta::specta]
pub async fn vault_set_icon(
    app: AppHandle<Wry>,
    path: String,
    icon: Option<String>,
) -> Result<(), CommandError> {
    let session = session(&app);
    blocking("vault_set_icon", move || {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| {
                i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
            });
        session
            .set_icon(&path, icon.as_deref(), now_ms)
            .map_err(icon_error)
    })
    .await?;
    // Pushes the change to the account; a failure stays pending for the next refresh
    // (`vault-handlers.ts:161-164`).
    super::vault_account::refresh_in_background(app);
    Ok(())
}

fn icon_error(error: IconError) -> CommandError {
    let (kind, code) = match &error {
        IconError::Invalid => (ErrorKind::Invalid, "invalid_icon"),
        IconError::NotRegistered(_) => (ErrorKind::NotFound, "vault_not_registered"),
        IconError::Unreachable(_) => (ErrorKind::NotFound, "vault_unreachable"),
        IconError::Registry(_) | IconError::Unreadable { .. } | IconError::Write { .. } => {
            (ErrorKind::Storage, "vault_icon_failed")
        }
    };
    CommandError::new(kind, code, error.to_string())
}

/// `vault:get-config`: the open vault's settings, or Electron's fallback with none open.
#[tauri::command]
#[specta::specta]
pub async fn vault_get_config<R: Runtime>(app: AppHandle<R>) -> Result<VaultConfig, CommandError> {
    blocking("vault_get_config", move || {
        Ok(app.state::<Session>().exclusive(vault_settings))
    })
    .await
}

/// `vault:update-config`: writes the fields `config` names, a new date format or journal folder
/// with the day files moved to it first, new exclude patterns with the watcher restarted on them,
/// and answers the settings after it, which every window hears as [`VaultConfigChangedEvent`], in
/// the order the writes land. A setting not every day can take is refused as
/// `journal_format_incomplete`, `journal_folder_invalid`, `journal_folder_respelled`,
/// `journal_unlisted`, `journal_days_not_renamed`, `journal_change_waits`, `journal_moves_wait`,
/// `journal_folder_held` or `journal_change_unrecorded` (`vault::config::settings`). A journal
/// folder moved outside the app is followed first, and every window hears that too, whether the
/// update then writes, changes nothing or is refused. New exclude patterns whose watcher could
/// not restart are saved and sent, and answer `vault_unwatched`.
#[tauri::command]
#[specta::specta]
pub async fn vault_update_config<R: Runtime>(
    app: AppHandle<R>,
    config: VaultConfigPatch,
) -> Result<VaultConfig, CommandError> {
    let open = open_vault(&app)?;
    let tier = app
        .try_state::<Arc<VaultTier>>()
        .map(|tier| tier.inner().clone());
    let announcer = app.clone();
    blocking("vault_update_config", move || {
        announcer
            .state::<Session>()
            .with_open(&open, || {
                let days = tier.as_deref().map(|tier| (&open.vault, tier));
                let before = vault_settings(Some(&open.path));
                let announced = Cell::new(false);
                let updated = update_vault_settings(&open.path, days, config, |settings| {
                    announced.set(true);
                    broadcast(&announcer, VaultConfigChangedEvent(settings.clone()));
                });
                // A journal folder moved outside the app is followed first, whatever the update does.
                if !announced.get() {
                    announce_followed(&announcer, &open.path, &before);
                }
                updated
            })
            .ok_or_else(|| CommandError::from_core(&NotesError::Closed))
    })
    .await?
    .map_err(|error| settings_failed(&app, error))
    .inspect_err(|error| log_failure("vault_update_config", error))
}

/// The messages of refused changes, which Settings shows as it puts the saved value back.
const FORMAT_INCOMPLETE_KEY: &str = "errors:vault.journalFormatIncomplete";
const FOLDER_INVALID_KEY: &str = "errors:vault.journalFolderInvalid";
const FOLDER_RESPELLED_KEY: &str = "errors:vault.journalFolderRespelled";
pub(crate) const CHANGE_WAITS_KEY: &str = "errors:vault.journalChangeWaits";
pub(crate) const FOLDER_HELD_KEY: &str = "errors:vault.journalFolderHeld";
const UNRECORDED_KEY: &str = "errors:vault.journalChangeUnrecorded";
const MOVES_WAIT_KEY: &str = "errors:vault.journalMovesWait";
const DAYS_NOT_RENAMED_KEY: &str = "errors:vault.journalDaysNotRenamed";
const UNLISTED_KEY: &str = "errors:vault.journalUnlisted";
const UNWATCHED_KEY: &str = "errors:vault.excludeUnwatched";

fn localized<R: Runtime>(app: &AppHandle<R>, key: &str) -> String {
    localized_with(app, key, &i18n::Args::new())
}

fn localized_with<R: Runtime>(app: &AppHandle<R>, key: &str, args: &i18n::Args) -> String {
    i18n::t(app.state::<Arc<LocaleService>>().get(), key, args)
}

fn settings_failed<R: Runtime>(app: &AppHandle<R>, error: SettingsError) -> CommandError {
    match error {
        SettingsError::IncompleteFormat => CommandError::new(
            ErrorKind::Invalid,
            "journal_format_incomplete",
            localized(app, FORMAT_INCOMPLETE_KEY),
        ),
        SettingsError::InvalidJournalFolder => CommandError::new(
            ErrorKind::Invalid,
            "journal_folder_invalid",
            localized(app, FOLDER_INVALID_KEY),
        ),
        SettingsError::RespelledJournalFolder => CommandError::new(
            ErrorKind::Invalid,
            "journal_folder_respelled",
            localized(app, FOLDER_RESPELLED_KEY),
        ),
        SettingsError::ChangeWaits => CommandError::new(
            ErrorKind::Invalid,
            "journal_change_waits",
            localized(app, CHANGE_WAITS_KEY),
        ),
        SettingsError::JournalFolderHeld => CommandError::new(
            ErrorKind::Invalid,
            "journal_folder_held",
            localized(app, FOLDER_HELD_KEY),
        ),
        SettingsError::MovesWait => CommandError::new(
            ErrorKind::Invalid,
            "journal_moves_wait",
            localized(app, MOVES_WAIT_KEY),
        ),
        SettingsError::Unrecorded(why) => {
            tracing::warn!(
                scope = "vault_config",
                "the journal setting change was not recorded: {why}"
            );
            CommandError::new(
                ErrorKind::Storage,
                "journal_change_unrecorded",
                localized(app, UNRECORDED_KEY),
            )
        }
        SettingsError::DaysNotRenamed { left } => {
            let count = i64::try_from(left).unwrap_or(i64::MAX);
            let args = i18n::Args::from([("count".to_owned(), i18n::Arg::from(count))]);
            CommandError::new(
                ErrorKind::Storage,
                "journal_days_not_renamed",
                localized_with(app, DAYS_NOT_RENAMED_KEY, &args),
            )
        }
        SettingsError::JournalUnlisted(error) => {
            tracing::warn!(
                scope = "vault_config",
                "the journal folder was not listed: {error}"
            );
            CommandError::new(
                ErrorKind::Storage,
                "journal_unlisted",
                localized(app, UNLISTED_KEY),
            )
        }
        // Electron's `noteLockedError`, which the renderer maps to its localized message.
        SettingsError::Locked => {
            CommandError::new(ErrorKind::Locked, "note_locked", error.to_string())
        }
        // Saved and sent; the vault's outside edits wait for a later change or open.
        SettingsError::Unwatched(_) => CommandError::new(
            ErrorKind::Internal,
            "vault_unwatched",
            localized(app, UNWATCHED_KEY),
        ),
        SettingsError::NoTier => {
            CommandError::new(ErrorKind::Internal, "no_vault_tier", "no vault tier")
        }
        SettingsError::Config(ConfigError::PermissionDenied) => CommandError::new(
            ErrorKind::Storage,
            "vault_config_permission_denied",
            localized(app, PERMISSION_DENIED_KEY),
        ),
        SettingsError::Config(error) => {
            CommandError::new(ErrorKind::Storage, "vault_config_failed", error.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// No XDG documents folder (a bare `$HOME`, as on the CI runners): `<home>/Documents`.
    #[test]
    fn documents_fall_back_to_home_documents() {
        let docs = PathBuf::from("/x/Docs");
        let home = PathBuf::from("/home/u");
        assert_eq!(
            documents_or_home(Some(docs.clone()), Some(home.clone())),
            Some(docs)
        );
        assert_eq!(
            documents_or_home(None, Some(home)),
            Some(PathBuf::from("/home/u/Documents"))
        );
        assert_eq!(documents_or_home(None, None), None);
    }
}
