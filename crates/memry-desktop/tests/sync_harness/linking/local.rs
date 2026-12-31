use std::path::PathBuf;
use std::sync::Arc;

use memry_core::domain::projects;
use memry_core::sync::{outbox, store};
use memry_desktop::account::binding::{
    Applied, BindingChoice, BindingMode, BindingState, read_binding,
};
use memry_desktop::notes::{create::NewNoteFile, service::NotesService};
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_desktop::tasks::{defaults, project_contract::ProjectCreateInput, service::TasksService};
use memry_desktop::vault::consumer::VaultTier;

use super::{
    EMAIL, HOME, LinkPoll, Server, binding, bound, device_key, eventually, install, link,
    new_device, sign_in,
};

// #8724: approving a device does not approve merging its pre-sign-in work.
#[tokio::test(flavor = "multi_thread")]
async fn single_vault_qr_keeps_local_work_until_the_user_chooses() {
    check_consent(Work::Note(&[]), Login::Qr).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn single_vault_qr_keeps_a_note_beyond_the_folder_scan_limit() {
    let folders = ["one", "two", "three", "four", "five", "six", "seven"];
    check_consent(Work::Note(&folders), Login::Qr).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_project_without_tasks_stays_local_until_merge() {
    check_consent(Work::Project, Login::Qr).await;
    check_consent(Work::Project, Login::Recovery).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn phrase_note() {
    check_consent(Work::Note(&[]), Login::Recovery).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn deep_consent() {
    let folders = ["one", "two", "three", "four", "five", "six", "seven"];
    check_consent(Work::Note(&folders[..6]), Login::Qr).await;
    check_consent(Work::Note(&folders[..6]), Login::Recovery).await;
    check_consent(Work::Note(&folders), Login::Recovery).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn single_vault_qr_does_not_adopt_an_empty_folder_with_ownerless_history() {
    let mut server = Server::start();
    let (_a_dir, account, _a_store) = super::approver(&mut server, &[HOME]).await;
    let (_dir, device, _store, session) = new_device(&mut server, true).await;
    let open = session.current().unwrap();
    let db = open.vault.db_handle();
    db.call_blocking(|conn| store::write_cursor(conn, store::RECORD_CURSOR_SCOPE, Some("42"), 1))
        .unwrap();

    let (_, _, finalized) = link(&account, None, &device, &session).await;
    finalized.await.unwrap().expect("device registered");
    assert_eq!(bound(&session), None);
    assert_eq!(
        device.adopt_account_vault_if_absent(&open).await.unwrap(),
        None
    );
    assert_eq!(
        device
            .apply_open_vault_binding(&open, session.registry())
            .await
            .unwrap(),
        Applied::Held(BindingState::Unknown)
    );
    assert_eq!(read_binding(&open.vault).unwrap(), None);
    assert_eq!(bound(&session), None);
}

enum Login {
    Qr,
    Recovery,
}

enum Work<'a> {
    Note(&'a [&'a str]),
    Project,
}

enum Saved {
    Note {
        id: String,
        file: PathBuf,
        bytes: String,
    },
    Project(String),
}

impl Saved {
    fn check(&self, open: &OpenVault, present: bool) {
        match self {
            Self::Note { id, .. } => {
                let note = open.vault.notes().read(id.clone()).unwrap();
                assert_eq!(note.is_some(), present);
                if let Some(note) = note {
                    assert_eq!(&note.summary.id, id);
                    assert_eq!(note.summary.title, "Local");
                    assert_eq!(note.body.text, "Local body");
                }
            }
            Self::Project(id) => {
                let project = open
                    .vault
                    .db_handle()
                    .read_blocking(|conn| projects::get(conn, id))
                    .unwrap();
                assert_eq!(project.is_some(), present);
                if let Some(project) = project {
                    assert_eq!(&project.id, id);
                    assert_eq!(project.name, "Winter trips");
                    assert_eq!(project.description.as_deref(), Some("Dates and bookings"));
                }
            }
        }
    }
}

async fn check_consent(work: Work<'_>, login: Login) {
    for choice in [BindingChoice::Local, BindingChoice::Merge] {
        let mut server = Server::start();
        let (_approver_dir, approver, phrase) =
            binding::new_account(&mut server, device_key::with_device_key(), EMAIL).await;
        approver
            .session()
            .register_vault(HOME.into(), "Home".into())
            .await
            .unwrap();

        let store = device_key::with_peer_device_key();
        let (dir, device) = install(&server, store.clone());
        let device = Arc::new(device);
        let session = || {
            let config = AppConfig::load(dir.path().join("vaults.json"));
            let session = Session::new(VaultRegistry::new(Arc::new(config)));
            defaults::register(&session, store.clone());
            session
        };
        let first = session();
        let tier = VaultTier::new(store.clone());
        tier.register(&first);
        first.create(dir.path(), "Mine").unwrap();
        let open = first.current().unwrap();
        let path = open.path.clone();
        let (saved, depth) = match work {
            Work::Note(folders) => {
                let notes = NotesService::new(tier, store.clone());
                for depth in 1..=folders.len() {
                    notes
                        .create_folder(&open, &folders[..depth].join("/"))
                        .unwrap();
                }
                let folder = folders.join("/");
                let note = notes
                    .create(
                        &open,
                        NewNoteFile {
                            title: "Local".into(),
                            folder: (!folders.is_empty()).then_some(folder.clone()),
                            content: "Local body".into(),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                let file = path.join(folder).join("Local.md");
                let bytes = std::fs::read_to_string(&file).unwrap();
                assert!(bytes.contains("Local body"));
                (
                    Saved::Note {
                        id: note.id,
                        file,
                        bytes,
                    },
                    folders.len() + 2,
                )
            }
            Work::Project => {
                let tasks = TasksService::open(&open, store.clone()).unwrap();
                let created = tasks
                    .create_project(ProjectCreateInput {
                        name: "Winter trips".into(),
                        description: Some("Dates and bookings".into()),
                        ..Default::default()
                    })
                    .unwrap();
                (
                    Saved::Project(created.mutation.project.unwrap().project.id),
                    1,
                )
            }
        };
        let queue = |open: &OpenVault| {
            open.vault
                .db_handle()
                .read_blocking(|conn| outbox::claim(conn, i64::MAX, depth, &[], &[]))
                .unwrap()
        };
        let queued = queue(&open);
        assert_eq!(queued.len(), depth);
        let local_id = open.vault.id();
        let check_local = |s: &Session, kept_local: bool| {
            let open = s.current().unwrap();
            assert_eq!(open.vault.id(), local_id);
            assert_eq!(bound(s), None, "no remote vault selected");
            let owner = read_binding(&open.vault).unwrap();
            assert_eq!(
                owner.map(|b| b.mode),
                kept_local.then_some(BindingMode::Local)
            );
            let entry = s.registry().get(&path.to_string_lossy()).unwrap();
            assert_eq!(entry.vault_uuid.as_ref(), Some(&local_id));
            assert_eq!(
                entry.account_binding.as_ref().map(|b| b.mode.as_str()),
                kept_local.then_some("local")
            );
            let db = open.vault.db_handle();
            assert_eq!(db.read_blocking(outbox::depth).unwrap(), depth);
            assert_eq!(queue(&open), queued);
            saved.check(&open, true);
            if let Saved::Note { file, bytes, .. } = &saved {
                assert_eq!(&std::fs::read_to_string(file).unwrap(), bytes);
            }
        };
        check_local(&first, false);

        assert!(sign_in(&mut server, &device).await.needs_recovery_input);
        match login {
            Login::Qr => {
                let (_, poll, finalized) = link(&approver, None, &device, &first).await;
                assert_eq!(poll, LinkPoll::Linked { vaults: None });
                finalized.await.unwrap().expect("device registered");
            }
            Login::Recovery => {
                device.link_via_recovery(phrase.clone()).await.unwrap();
            }
        }
        check_local(&first, false);
        assert_eq!(
            device.adopt_account_vault_if_absent(&open).await.unwrap(),
            None
        );

        let (wiring, changes) = binding::wiring(&device, &store, &first);
        binding::attach(&first, &wiring).await;
        eventually(|| !changes.lock().unwrap().is_empty()).await;
        let pending = wiring.bindings.state();
        assert!(matches!(&pending, BindingState::NeedsDecision {
            account_vault_count: 1, merge_target: Some(target)
        } if target.vault_uuid == HOME));
        assert!(!first.sync_supervisor().unwrap().sync_now().await.success);
        if choice == BindingChoice::Local {
            assert_eq!(
                wiring.resolve(&open, choice).unwrap(),
                BindingState::LocalOnly
            );
        }
        binding::detach(&first).await;
        drop(open);
        first.close();

        let reopened = session();
        reopened.open(&path, OpenSource::Startup).unwrap();
        let (wiring, changes) = binding::wiring(&device, &store, &reopened);
        binding::attach(&reopened, &wiring).await;
        let local = choice == BindingChoice::Local;
        let expected = if local {
            BindingState::LocalOnly
        } else {
            pending
        };
        binding::wait_for_binding(&changes, &expected).await;
        let sync = reopened.sync_supervisor().unwrap();
        assert!(!sync.sync_now().await.success);
        check_local(&reopened, local);

        let (_peer_dir, peer, peer_store, reader) = new_device(&mut server, true).await;
        peer.link_via_recovery(phrase).await.unwrap();
        let remote = reader.current().unwrap();
        assert_eq!(
            peer.adopt_account_vault_if_absent(&remote)
                .await
                .unwrap()
                .as_deref(),
            Some(HOME)
        );
        let (peer_wiring, changes) = binding::wiring(&peer, &peer_store, &reader);
        binding::attach(&reader, &peer_wiring).await;
        binding::wait_for_binding(&changes, &BindingState::Bound).await;
        let pull = reader.sync_supervisor().unwrap();
        assert!(pull.sync_now().await.success);
        saved.check(&remote, false);

        if choice == BindingChoice::Merge {
            let open = reopened.current().unwrap();
            assert_eq!(wiring.resolve(&open, choice).unwrap(), BindingState::Bound);
            assert_eq!(bound(&reopened).as_deref(), Some(HOME));
            let owner = read_binding(&open.vault).unwrap().unwrap();
            assert_eq!(owner.mode, BindingMode::Sync);
            assert_eq!(
                Some(&owner.user_id),
                approver.session().account_user_id().as_ref()
            );
            let entry = reopened.registry().get(&path.to_string_lossy()).unwrap();
            assert_eq!(entry.vault_uuid.as_deref(), Some(HOME));
            let mirror = entry.account_binding.unwrap();
            assert_eq!(mirror.mode, "sync");
            assert_eq!(mirror.user_id, owner.user_id);
            assert!(sync.sync_now().await.success);
            assert_eq!(open.vault.db_handle().read(outbox::depth).await.unwrap(), 0);
            assert!(pull.sync_now().await.success);
            saved.check(&remote, true);
        }
        binding::detach(&reader).await;
        reader.close();
        binding::detach(&reopened).await;
        reopened.close();
    }
}
