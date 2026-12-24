//! The command line's domain open (`session::open_headless_domain`, #3552): the `OpenVault`
//! the app's tasks, inbox, calendar and other owners take, under the device `device-id.pub`
//! names, in a real second process beside the running app.

use std::collections::BTreeSet;
use std::path::Path;

use memry_core::api::task_store::NewDesktopTask;
use memry_core::domain::projects::NewProject;
use memry_desktop::seams::secure_store::read_device_public;
use memry_desktop::session::{HeadlessDomainOpen, HeadlessOpen, open_headless_domain};

use super::{app_device, document_rows, ids, opened, profile_of, run_child};

/// `<svg></svg>`.
const ICON: &str = "PHN2Zz48L3N2Zz4=";

/// The child's side: a project, a task in it and a custom icon, written through the domain open.
pub(super) fn child(root: &Path) {
    let device = read_device_public(&profile_of(root)).expect("device-id.pub");
    let domain = match open_headless_domain(root, device).expect("the open") {
        HeadlessDomainOpen::Opened(domain) => domain,
        HeadlessDomainOpen::Refused(_) => panic!("the open was refused"),
    };
    let device = &domain.local_device;
    let vault = &domain.open.vault;
    let tasks = vault.task_store_for(device);
    let project = NewProject {
        id: None,
        name: "Work",
        description: None,
        color: None,
        icon: None,
        statuses: None,
    };
    let (project, _) = tasks.create_project(project).unwrap();
    let task = NewDesktopTask {
        title: "From the command line".into(),
        project_id: project.project.id.clone(),
        ..NewDesktopTask::default()
    };
    let task = tasks
        .create(task, false)
        .unwrap()
        .expect("the task is created");
    let icon = vault
        .custom_icons_for(device)
        .create("cli", "svg", ICON, 1)
        .unwrap();
    assert!(!vault.has_editor(), "no editor is built");
    println!("\nIDS {task} {icon} {}", project.project.id);
}

/// Every device a clock of these records names.
fn clock_devices(root: &Path, ids: &[String]) -> BTreeSet<String> {
    let conn = rusqlite::Connection::open(root.join(".memry/core/data.db")).unwrap();
    let mut devices = BTreeSet::new();
    for id in ids {
        let clock: String = conn
            .query_row(
                "SELECT clock FROM sync_items WHERE item_id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        let clock: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&clock).unwrap();
        devices.extend(clock.keys().cloned());
    }
    devices
}

/// Beside the running app, the domain open writes a project, a task and a custom icon under the device
/// `device-id.pub` names and nothing else: no Yjs row, no editor. The app reads both, and its
/// search finds the task with no reindex.
#[test]
fn beside_the_running_app_a_domain_write_ticks_the_published_device_only() {
    let e = opened();
    let before = document_rows(&e.vault);

    let out = run_child(&e.vault, "domain");

    let ids = ids(&out);
    assert_eq!(document_rows(&e.vault), before, "no document update");
    assert_eq!(
        clock_devices(&e.vault, &ids),
        BTreeSet::from([app_device().device_id().to_owned()])
    );
    let open = e.session.current().unwrap();
    let store = super::device_key::with_device_key();
    let task = open.vault.task_store(&store).unwrap().get(&ids[0]).unwrap();
    assert_eq!(
        task.expect("the app reads the task").task.title,
        "From the command line"
    );
    let icons = open.vault.custom_icons(store).unwrap().list().unwrap();
    assert!(format!("{icons:?}").contains(&ids[1]), "{icons:?}");
    // In the app's search at once, with no reindex: the domain open keeps `fts_tasks` in step.
    let found = open.search.search("command".into(), None, 20).unwrap();
    assert!(format!("{found:?}").contains(&ids[0]), "{found:?}");
}

/// A vault the headless open refuses is refused here too, and nothing is created: Electron's
/// `data.db` that no import brought over.
#[test]
fn a_vault_the_headless_open_refuses_opens_no_domain() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".memry")).unwrap();
    std::fs::write(dir.path().join(".memry/data.db"), b"").unwrap();

    let opened = open_headless_domain(dir.path(), app_device()).unwrap();

    assert!(matches!(
        opened,
        HeadlessDomainOpen::Refused(HeadlessOpen::NotMigrated)
    ));
    assert!(!dir.path().join(".memry/core").exists());
}
