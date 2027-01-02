use memry_core::api::errors::ApiError;
use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::sync::account_binding::{BindingMode, StoredBinding};

use super::*;

fn paragraph() -> BlockEdit {
    BlockEdit::InsertParagraph {
        after_block_id: None,
        text: "offline".into(),
        new_block_id: "block".into(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_definitive_cloud_limit_leaves_the_merge_choice_open() {
    let root = tempfile::tempdir().unwrap();
    let server = Server::launch("scripts/serve.ts");
    let client = crate::Device::new(&server, 0);
    let session = &client.session;
    for n in 0..10 {
        session
            .register_vault(format!("owned{n}"), "Owned".into())
            .await
            .unwrap();
    }
    for kind in ["ordinary", "legacy", "interrupted"] {
        let path = root.path().join(kind);
        let vault = if kind == "legacy" {
            fs::create_dir(&path).unwrap();
            open(&path)
        } else {
            Vault::create_local_with_store(
                VAULT_ID.into(),
                path.display().to_string(),
                client.store.clone(),
            )
            .unwrap()
        };
        let writer = vault.notes_writer(client.store.clone()).unwrap();
        let id = writer.create("Keep".into(), None).unwrap();
        writer.edit_block(id.clone(), paragraph()).unwrap();
        let pending = vault.sync(session.clone()).pending_changes().unwrap();
        assert!(pending >= 2);
        if kind == "interrupted" {
            client
                .wire
                .cut(|request| request.url.ends_with("/sync/vaults"));
            assert!(
                vault
                    .register_cloud_vault(session.clone(), "Local".into())
                    .await
                    .is_err()
            );
            client.wire.cut(|_| false);
            drop((writer, vault));
            let retry = open(&path);
            assert!(!retry.cloud_adoption_is_empty(session.clone()).unwrap());
            assert!(matches!(
                retry
                    .register_cloud_vault(session.clone(), "Local".into())
                    .await,
                Err(SyncError::Storage { .. })
            ));
            assert!(
                retry
                    .confirm_cloud_adoption(session.clone(), "owned0".into())
                    .is_err()
            );
            assert_eq!(
                retry.sync(session.clone()).pending_changes().unwrap(),
                pending
            );
            continue;
        }
        let result = vault
            .register_cloud_vault(session.clone(), "Local".into())
            .await;
        assert!(
            matches!(result, Err(SyncError::Api { source: ApiError::PaymentRequired { code: Some(ref code), .. } }) if code == "SYNC_VAULT_LIMIT_EXCEEDED"),
            "{result:?}"
        );
        drop((writer, vault));
        let vault = open(&path);
        assert!(!vault.cloud_adoption_is_empty(session.clone()).unwrap());
        vault
            .confirm_cloud_adoption(session.clone(), "owned0".into())
            .unwrap();
        assert_eq!(vault.server_vault_id().unwrap().as_deref(), Some("owned0"));
        assert!(
            vault
                .confirm_cloud_adoption(session.clone(), "owned1".into())
                .is_err()
        );
        assert_eq!(
            vault.sync(session.clone()).pending_changes().unwrap(),
            pending
        );
        assert_eq!(
            vault.notes().read(id).unwrap().unwrap().summary.title,
            "Keep"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn local_only_blocks_empty_adoption_until_explicit_sync() {
    let root = tempfile::tempdir().unwrap();
    let server = Server::launch("scripts/serve.ts");
    let client = crate::Device::new(&server, 0);
    let session = &client.session;
    for kind in ["legacy", "ordinary"] {
        let path = root.path().join(kind);
        let vault = if kind == "legacy" {
            fs::create_dir(&path).unwrap();
            open(&path)
        } else {
            Vault::create_local_with_store(
                VAULT_ID.into(),
                path.display().to_string(),
                client.store.clone(),
            )
            .unwrap()
        };
        assert!(vault.cloud_adoption_is_empty(session.clone()).unwrap());
        vault.confirm_local_only(session.clone()).unwrap();
        drop(vault);
        let vault = open(&path);
        assert_eq!(
            vault.sync_eligibility(session.clone()).unwrap(),
            VaultEligibility::Uncertain
        );
        let opted_out = vault.account_binding().unwrap().unwrap();
        let choice: StoredBinding = serde_json::from_str(&opted_out).unwrap();
        assert_eq!(choice.mode, BindingMode::Local);
        assert_eq!(Some(choice.user_id), session.account_user_id());
        assert!(vault.cloud_adoption_is_empty(session.clone()).is_err());
        assert!(vault.server_vault_id().unwrap().is_none());
        assert!(vault.sync(session.clone()).sync_now().await.is_err());
        let writer = vault.notes_writer(client.store.clone()).unwrap();
        writer.create("Kept local".into(), None).unwrap();
        writer
            .delete(writer.create("Trash".into(), None).unwrap())
            .unwrap();
        let pending = vault.sync(session.clone()).pending_changes().unwrap();
        assert!(pending > 0);
        seed(
            &vault,
            "CREATE TEMP TRIGGER stop_bind BEFORE INSERT ON meta
            WHEN NEW.key = 'sync.account-binding.v1' BEGIN SELECT RAISE(ABORT,'disk full'); END;",
        );
        assert!(
            vault
                .confirm_cloud_adoption(session.clone(), "merge-target".into())
                .is_err()
        );
        assert_eq!(vault.account_binding().unwrap(), Some(opted_out));
        assert!(vault.server_vault_id().unwrap().is_none());
        drop((writer, vault));
        let vault = open(&path);
        vault
            .confirm_cloud_adoption(session.clone(), "merge-target".into())
            .unwrap();
        drop(vault);
        let vault = open(&path);
        assert_eq!(
            vault.server_vault_id().unwrap().as_deref(),
            Some("merge-target")
        );
        assert_eq!(
            vault.sync(session.clone()).pending_changes().unwrap(),
            pending
        );
        assert!(
            vault
                .confirm_cloud_adoption(session.clone(), "different".into())
                .is_err()
        );
        assert!(vault.confirm_local_only(session.clone()).is_err());
    }
    assert!(client.wire.sent().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn ordinary_offline_work_goes_only_to_the_confirmed_server() {
    let root = tempfile::tempdir().unwrap();
    let cloud_server = Server::launch("scripts/serve.ts");
    let client = crate::Device::new(&cloud_server, 0);
    let cloud = &client.session;
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (_connection, private, _) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let create = |name: &str| {
        Vault::create_local_with_store(
            VAULT_ID.into(),
            root.path().join(name).display().to_string(),
            client.store.clone(),
        )
        .unwrap()
    };
    let choose_cloud = |v: &Vault| v.confirm_cloud_adoption(cloud.clone(), VAULT_ID.into());
    let legacy = open(root.path());
    assert!(legacy.cloud_adoption_is_empty(cloud.clone()).unwrap());
    assert!(attach(&legacy, &private).await.is_err());
    let foreign = create("cursor");
    seed(
        &foreign,
        "INSERT INTO sync_cursors(scope,cursor,updated_at) VALUES('record','90',1)",
    );
    assert!(choose_cloud(&foreign).is_err());
    assert!(foreign.confirm_local_only(cloud.clone()).is_err());
    assert!(attach(&foreign, &private).await.is_err());
    for (name, sql) in [
        (
            "foreign",
            "UPDATE sync_tombstone_clocks SET clock='{\"peer\":2}'",
        ),
        ("empty", "UPDATE sync_tombstone_clocks SET clock='{}'"),
        ("broken", "UPDATE sync_tombstone_clocks SET clock='bad'"),
        ("orphan", "DELETE FROM outbox WHERE op='delete'"),
        (
            "sent",
            "UPDATE outbox SET attempt_count=1 WHERE op='delete'",
        ),
        (
            "remote",
            "UPDATE sync_items SET server_cursor='9' WHERE deleted_at IS NOT NULL",
        ),
    ] {
        let vault = create(name);
        let writer = vault.notes_writer(client.store.clone()).unwrap();
        writer
            .delete(writer.create("Trash".into(), None).unwrap())
            .unwrap();
        seed(&vault, sql);
        assert!(choose_cloud(&vault).is_err(), "{name}");
        assert!(attach(&vault, &private).await.is_err(), "{name}");
    }
    let private_only = super::create(&root.path().join("private-only"), &private);
    assert!(choose_cloud(&private_only).is_err());
    let opt_out = create("opt-out");
    opt_out.confirm_local_only(cloud.clone()).unwrap();
    assert!(attach(&opt_out, &private).await.is_err());

    for (name, selected, rejected) in [("cloud", cloud, &private), ("private", &private, cloud)] {
        client.wire.clear();
        wire.clear();
        let vault = create(name);
        let writer = vault.notes_writer(client.store.clone()).unwrap();
        assert_eq!(writer.device_id(), client.clock_id);
        let id = writer.create(name.into(), None).unwrap();
        let removed = writer.create("Trash".into(), None).unwrap();
        writer.edit_block(removed.clone(), paragraph()).unwrap();
        writer.delete(removed).unwrap();
        writer.create_folder("Old".into(), None).unwrap();
        writer.rename_folder("Old".into(), "New".into()).unwrap();
        writer.delete_folder("New".into()).unwrap();
        writer.create_folder("Old".into(), None).unwrap();
        let journal = vault.journal(client.store.clone()).unwrap();
        journal.edit_day("2026-01-01".into(), paragraph()).unwrap();
        assert!(journal.delete_day("2026-01-01".into()).unwrap());
        let tasks = vault.tasks(client.store.clone()).unwrap();
        let project_id = tasks
            .create_project(ProjectDraft {
                name: "Gone".into(),
                description: None,
                color: None,
                icon: None,
                statuses: None,
            })
            .unwrap();
        let task = tasks
            .create(NewTaskInput {
                title: "Discard".into(),
                project_id: project_id.clone(),
                status_id: None,
                parent_id: None,
                priority: 0,
                description: None,
                due_date: None,
                due_time: None,
                start_date: None,
                repeat: None,
                repeat_from: None,
                tags: vec![],
                linked_note_ids: vec![],
                linked_canvas_ids: vec![],
                source_note_id: None,
                position: None,
            })
            .unwrap();
        tasks.delete(task.created[0].clone(), false).unwrap();
        tasks.delete_project(project_id, false).unwrap();
        drop((tasks, journal));
        drop((writer, vault));
        let path = root.path().join(name);
        let vault = open(&path);
        assert_eq!(
            vault.sync_eligibility(private.clone()).unwrap(),
            VaultEligibility::NeedsConsent
        );
        assert!(!vault.cloud_adoption_is_empty(cloud.clone()).unwrap());
        assert!(vault.sync(selected.clone()).sync_now().await.is_err());
        assert!(vault.sync(rejected.clone()).sync_now().await.is_err());
        drop(vault);
        let vault = open(&path);
        assert!(vault.server_vault_id().unwrap().is_none());
        assert!(vault.account_binding().unwrap().is_none());
        let pending = vault.sync(selected.clone()).pending_changes().unwrap();
        assert!(pending > 0);
        let copy = root.path().join(format!("{name}-copy"));
        fs::create_dir(&copy).unwrap();
        drop(vault);
        fs::copy(path.join("data.db"), copy.join("data.db")).unwrap();
        let copied = open(&copy);
        assert!(choose_cloud(&copied).is_err());
        assert!(attach(&copied, &private).await.is_err());
        assert!(client.wire.sent().is_empty() && wire.sent().is_empty());

        let vault = open(&path);
        if name == "cloud" {
            client
                .wire
                .cut(|request| request.url.ends_with("/sync/vaults"));
            assert!(
                vault
                    .register_cloud_vault(cloud.clone(), name.into())
                    .await
                    .is_err()
            );
            drop(vault);
            client.wire.cut(|_| false);
            let retry = open(&path);
            assert!(!retry.cloud_adoption_is_empty(cloud.clone()).unwrap());
            assert!(retry.sync(cloud.clone()).sync_now().await.is_err());
            assert!(
                retry
                    .confirm_cloud_adoption(cloud.clone(), "other".into())
                    .is_err()
            );
            assert!(attach(&retry, &private).await.is_err());
            retry
                .register_cloud_vault(cloud.clone(), name.into())
                .await
                .unwrap();
        } else {
            attach(&vault, &private).await.unwrap();
            drop(vault);
        }
        let vault = open(&path);
        assert_eq!(vault.server_vault_id().unwrap().as_deref(), Some(VAULT_ID));
        assert_eq!(vault.notes().read(id).unwrap().unwrap().summary.title, name);
        assert!(vault.sync(rejected.clone()).sync_now().await.is_err());
        if name == "cloud" {
            vault
                .register_cloud_vault(cloud.clone(), name.into())
                .await
                .unwrap();
            assert!(attach(&vault, &private).await.is_err());
            assert!(
                vault
                    .confirm_cloud_adoption(cloud.clone(), "other".into())
                    .is_err()
            );
        } else {
            assert!(choose_cloud(&vault).is_err());
            assert!(vault.cloud_adoption_is_empty(cloud.clone()).is_err());
        }
        let sync = vault.sync(selected.clone());
        assert_eq!(sync.pending_changes().unwrap(), pending);
        assert!(sync.sync_now().await.unwrap().pushed > 0);
        assert_eq!(sync.pending_changes().unwrap(), 0);
        let other = if name == "cloud" { &wire } else { &client.wire };
        assert!(other.sent().is_empty());
    }
}
