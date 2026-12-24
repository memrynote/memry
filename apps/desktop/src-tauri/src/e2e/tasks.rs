use std::sync::Arc;

use memry_desktop::seams::secure_store::DeviceIdentityStore;
use tauri::{AppHandle, Manager, Wry};

use crate::commands::blocking;
use crate::commands::error::{CommandError, ErrorKind};
use crate::commands::notes::open_vault;

/// Delete only the disposable project, without the shell's ProjectDeleted event. The editor
/// still knows its +name, so its next create reaches core with a stale project id.
#[tauri::command]
pub async fn e2e_delete_fixture_project(
    app: AppHandle<Wry>,
    project_id: String,
) -> Result<(), CommandError> {
    blocking("e2e_delete_fixture_project", move || {
        let open = open_vault(&app)?;
        let invalid = || {
            CommandError::new(
                ErrorKind::Invalid,
                "e2e_fixture_project",
                "expected the imported-checkbox project in a temporary test vault",
            )
        };
        let vault = open.path.canonicalize().map_err(|_| invalid())?;
        let temp = std::env::temp_dir().canonicalize().map_err(|_| invalid())?;
        let root = vault.parent().ok_or_else(invalid)?;
        if root.parent() != Some(temp.as_path())
            || !root
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("memry-e2e-vault-"))
        {
            return Err(invalid());
        }
        let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
        let tasks = open
            .vault
            .tasks(store)
            .map_err(|err| CommandError::from_core(&err))?;
        let projects = tasks
            .projects(false)
            .map_err(|err| CommandError::from_core(&err))?;
        if !projects.iter().any(|project| {
            project.id == project_id && !project.is_inbox && project.name == "E2eMissingProject"
        }) {
            return Err(invalid());
        }
        tasks
            .delete_project(project_id, false)
            .map_err(|err| CommandError::from_core(&err))
    })
    .await
}
