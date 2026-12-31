use std::sync::Arc;

use memry_core::sync::outbox;
use memry_desktop::account::binding::{BindingChoice, BindingMode, BindingState, read_binding};
use memry_desktop::notes::{create::NewNoteFile, service::NotesService};
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::vault::consumer::VaultTier;

use super::{
    EMAIL, HOME, LinkPoll, Server, binding, bound, device_key, eventually, install, link,
    new_device, sign_in,
};

// #8724: approving a device does not approve merging its pre-sign-in work.
#[tokio::test(flavor = "multi_thread")]
async fn single_vault_qr_keeps_local_work_until_the_user_chooses() {
    check_consent(&[]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn single_vault_qr_keeps_a_note_beyond_the_folder_scan_limit() {
    check_consent(&["one", "two", "three", "four", "five", "six", "seven"]).await;
}

async fn check_consent(folders: &[&str]) {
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
            Session::new(VaultRegistry::new(Arc::new(config)))
        };
        let first = session();
        let tier = VaultTier::new(store.clone());
        tier.register(&first);
        first.create(dir.path(), "Mine").unwrap();
        let open = first.current().unwrap();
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
        let path = open.path.clone();
        let file = path.join(&folder).join("Local.md");
        let bytes = std::fs::read_to_string(&file).unwrap();
        assert!(bytes.contains("Local body"));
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
            assert_eq!(db.read_blocking(outbox::depth).unwrap(), folders.len() + 2);
            let saved = open.vault.notes().read(note.id.clone()).unwrap().unwrap();
            assert_eq!(saved.body.text, "Local body");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), bytes);
        };
        check_local(&first, false);

        assert!(sign_in(&mut server, &device).await.needs_recovery_input);
        let (_, poll, finalized) = link(&approver, None, &device, &first).await;
        assert_eq!(poll, LinkPoll::Linked { vaults: None });
        finalized.await.unwrap().expect("device registered");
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
        let notes = remote.vault.notes();
        assert!(notes.read(note.id.clone()).unwrap().is_none());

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
            let received = notes.read(note.id.clone()).unwrap().unwrap();
            assert_eq!(received.summary.id, note.id);
            assert_eq!(received.summary.title, "Local");
            assert_eq!(received.body.text, "Local body");
        }
        binding::detach(&reader).await;
        reader.close();
        binding::detach(&reopened).await;
        reopened.close();
    }
}
