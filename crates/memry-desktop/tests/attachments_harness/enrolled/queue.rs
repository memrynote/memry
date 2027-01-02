use std::path::PathBuf;

use memry_core::api::sync::VaultSync;
use memry_core::crypto::agent_envelope::{Purpose, SealError};
use memry_core::domain::attachment_uploads;
use memry_core::storage::{Db, OpenOptions};
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::transfer::AttachmentTransfer;
use memry_core::sync::outbox;
use serde_json::json;

use super::*;
use crate::content;

struct Sender {
    wire: Arc<Wire>,
    db: Db,
    sync: Arc<VaultSync>,
    images: PathBuf,
    receiver: AttachmentTransfer,
    _connections: [PrivateSyncConnection; 2],
}

fn launch(root: &Path) -> Server {
    // An explicit port skips the two pre-authorized protocol fixtures.
    Server::launch_with(SCRIPT, &[root.to_str().unwrap(), "0"])
}

#[tokio::test(flavor = "multi_thread")]
async fn cold_private_edit_reaches_a_second_device_only_after_verified_reconnect() {
    let root = tempfile::Builder::new()
        .prefix("offline-edit")
        .tempdir()
        .unwrap();
    let mut server = launch(root.path());
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (source, auth, store) =
        sign_in(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let author = auth.local_device_id().unwrap();
    let path = root.path().join("sender");
    let local = source.local_device().unwrap();
    let vault = Arc::new(
        Vault::create_local(
            VAULT_ID.into(),
            path.to_string_lossy().into_owned(),
            local.device_id().unwrap(),
        )
        .unwrap(),
    );
    assert!(vault.install_private_at_rest_key(&auth).is_err());
    attach(&vault, &auth).await.unwrap();
    vault.install_private_at_rest_key(&auth).unwrap();
    let title = Purpose::ConversationTitle;
    let sealed = vault.at_rest_key().seal(title, "Kept").unwrap();
    let id = local
        .notes_writer(vault.clone())
        .unwrap()
        .create("Original".into(), None)
        .unwrap();
    let sync = vault
        .bound_sync(auth.clone(), Declaration::desktop())
        .unwrap();
    assert!(sync.sync_now().await.unwrap().pushed > 0);
    assert_eq!(sync.pending_changes().unwrap(), 0);
    drop((local, sync, auth, vault, source));

    wire.cut(|_| true);
    let cold = connect(&server, wire.clone(), store.clone());
    assert!(cold.restore().await.is_err());
    wire.clear();
    let vault = Arc::new(open(&path));
    let local = cold.local_device().unwrap();
    let writer = local.notes_writer(vault.clone()).unwrap();
    assert_eq!(writer.device_id(), author);
    writer.rename(id.clone(), "Edited offline".into()).unwrap();
    drop((local, writer, vault, cold));

    let vault = Arc::new(open(&path));
    let queued = || {
        vault
            .db_handle()
            .call_blocking(|c| outbox::queued_for(c, &id))
            .unwrap()
    };
    assert_eq!(queued(), 1);
    assert_eq!(
        vault
            .notes()
            .read(id.clone())
            .unwrap()
            .unwrap()
            .summary
            .title,
        "Edited offline"
    );
    assert!(!vault.has_foreign_history(vec![author]).unwrap());
    assert!(wire.sent().is_empty());
    let connection = connect(&server, wire.clone(), store);
    wire.cut(|_| false);
    let restored = connection.restore().await.unwrap();
    assert!(matches!(
        vault.install_private_at_rest_key(&restored),
        Err(SyncError::Locked)
    ));
    assert!(matches!(
        vault.at_rest_key().seal(title, "Locked"),
        Err(SealError::KeyUnavailable)
    ));
    assert!(vault.sync(restored.clone()).sync_now().await.is_err());
    assert_eq!(queued(), 1);
    let owner = PrivateOwnerSession::new(restored.clone()).unwrap();
    assert_eq!(owner.access().await.unwrap().key, OwnerKeyState::Verified);
    assert_eq!(
        vault.sync_eligibility(restored.clone()).unwrap(),
        VaultEligibility::Current
    );
    vault.install_private_at_rest_key(&restored).unwrap();
    assert_eq!(vault.at_rest_key().open(title, &sealed).unwrap(), "Kept");
    let sync = vault.bound_sync(restored, Declaration::desktop()).unwrap();
    assert!(sync.sync_now().await.unwrap().pushed > 0);
    assert_eq!(queued(), 0);

    let peer_wire = Wire::new(&server);
    let (_peer, peer, _) = sign_in(&mut server, peer_wire, root.path(), &phrase, false).await;
    let receiver = create(&root.path().join("peer"), &peer);
    attach(&receiver, &peer).await.unwrap();
    receiver
        .bound_sync(peer, Declaration::desktop())
        .unwrap()
        .first_sync(None)
        .await
        .unwrap();
    assert_eq!(
        receiver.notes().read(id).unwrap().unwrap().summary.title,
        "Edited offline"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn local_edits_outlive_grants_but_cannot_follow_an_equal_id_to_another_server() {
    let root = tempfile::Builder::new()
        .prefix("local-owner")
        .tempdir()
        .unwrap();
    let mut server = launch(root.path());
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (first, auth, store) = sign_in(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let user = auth.account_user_id().unwrap();
    let path = root.path().join("sender");
    let vault = create(&path, &auth);
    attach(&vault, &auth).await.unwrap();
    seed(
        &vault,
        "INSERT INTO meta VALUES ('vault.crypto.verifier.v1', 'prior-verifier')",
    );
    assert!(matches!(
        vault.install_private_at_rest_key(&auth),
        Err(SyncError::Storage { .. })
    ));
    assert!(
        !vault
            .db_handle()
            .call_blocking(|c| memry_core::domain::agent_records::verifier_differs(
                c,
                "prior-verifier"
            ))
            .unwrap()
    );
    auth.mark_revoked().unwrap();
    drop((auth, first, vault));

    let cold = connect(&server, wire.clone(), store);
    let signed_out = cold.restore().await.unwrap();
    assert_eq!(
        signed_out.state(),
        memry_core::api::auth::AuthState::SignedOut
    );
    wire.clear();
    let vault = Arc::new(
        Vault::open_with(path.to_string_lossy().into_owned(), OpenOptions::default()).unwrap(),
    );
    assert_ne!(vault.id(), VAULT_ID);
    let local = cold.local_device().unwrap();
    let id = local
        .notes_writer(vault.clone())
        .unwrap()
        .create("Kept".into(), None)
        .unwrap();
    assert!(vault.sync(signed_out).sync_now().await.is_err());
    assert!(wire.sent().is_empty());
    cold.disconnect().await.unwrap();
    assert!(local.notes_writer(vault.clone()).is_err());

    let other = tempfile::Builder::new()
        .prefix("other-owner")
        .tempdir()
        .unwrap();
    let mut second = Server::launch_with(SCRIPT, &[other.path().to_str().unwrap(), "0", &user]);
    let other_wire = Wire::new(&second);
    let (connection, other_auth, _) = sign_in(
        &mut second,
        other_wire.clone(),
        other.path(),
        &generate_recovery_phrase(),
        true,
    )
    .await;
    let other_vault = Arc::new(create(&other.path().join("receiver"), &other_auth));
    attach(&other_vault, &other_auth).await.unwrap();
    other_wire.clear();
    let second_device = connection.local_device().unwrap();
    assert!(second_device.notes_writer(other_vault).is_ok());
    assert!(second_device.notes_writer(vault.clone()).is_err());
    assert!(vault.install_private_at_rest_key(&other_auth).is_err());
    assert!(other_wire.sent().is_empty());
    assert_eq!(
        vault
            .db_handle()
            .call_blocking(|c| outbox::queued_for(c, &id))
            .unwrap(),
        1
    );
}

async fn sender(server: &mut Server, root: &Path, wire: Arc<Wire>) -> Sender {
    let phrase = generate_recovery_phrase();
    let (source, auth, _) = sign_in(server, wire.clone(), root, &phrase, true).await;
    let (destination, peer, _) = sign_in(server, Wire::new(server), root, &phrase, false).await;
    let path = root.join("sender");
    let a = create(&path, &auth);
    let b = create(&root.join("peer"), &peer);
    note(&a, &auth, "note");
    attach(&a, &auth).await.unwrap();
    attach(&b, &peer).await.unwrap();
    let receiver = driver(&b, &peer)
        .await
        .unwrap()
        .attachment_transfer(&peer, crate::sanitize_filename)
        .unwrap();
    wire.clear();
    Sender {
        wire,
        db: a.db_handle(),
        sync: a.bound_sync(auth, Declaration::desktop()).unwrap(),
        images: path.join("images"),
        receiver,
        _connections: [source, destination],
    }
}

impl Sender {
    async fn upload(&self, plain: &[u8]) -> String {
        self.sync
            .upload_attachment(
                "note".into(),
                NAME.into(),
                "application/octet-stream".into(),
                plain.to_vec(),
            )
            .await
            .unwrap()
    }
    async fn check_file(&self, id: &str, plain: &[u8]) {
        assert_eq!(
            self.db
                .call_blocking(|c| notes::read_attachment_references(c, "note"))
                .unwrap(),
            [id]
        );
        assert!(
            self.db
                .call_blocking(|c| attachment_uploads::pending_ids(c))
                .unwrap()
                .is_empty()
        );
        let dir = tempfile::tempdir().unwrap();
        let landed = self
            .receiver
            .download_to_file(id, DownloadTarget::Dir(dir.path().to_owned()))
            .await
            .unwrap();
        assert_eq!(landed.manifest.filename, NAME);
        assert_eq!(fs::read(landed.path).unwrap(), plain);
    }
}

pub(in crate::private) async fn inline_manifest() {
    let root = tempfile::tempdir().unwrap();
    let mut server = launch(root.path());
    let wire = Wire::new(&server);
    let a = sender(&mut server, root.path(), wire).await;
    let plain = content(4117, 8581);
    a.wire
        .cut(|r| r.method == "PUT" && r.url.ends_with("/manifest"));
    let id = a.upload(&plain).await;
    a.wire.cut(|_| false);
    assert!(
        !a.wire
            .sent()
            .iter()
            .any(|r| r.method == "PUT" && r.path.ends_with("/manifest"))
    );
    super::super::drain_manifest(&mut server, &a.sync, &a.wire, false).await;
    a.check_file(&id, &plain).await;
}

struct LostCompletion {
    wire: Arc<dyn Transport>,
    committed: AtomicBool,
}

#[async_trait]
impl Transport for LostCompletion {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let complete = request.url.ends_with("/complete");
        let reply = self.wire.send(request).await?;
        if complete && reply.status == 200 && !self.committed.swap(true, Ordering::SeqCst) {
            return Err(TransportError::Offline);
        }
        Ok(reply)
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.wire.open_socket(request, listener)
    }
}

async fn lost_reply(server: &mut Server, root: &Path, plain: &[u8]) -> (Sender, String) {
    let mut wire = Wire::new(server);
    let lost = Arc::new(LostCompletion {
        wire: wire.inner.clone(),
        committed: AtomicBool::new(false),
    });
    Arc::get_mut(&mut wire).unwrap().inner = lost.clone();
    let a = sender(server, root, wire).await;
    let id = a.upload(plain).await;
    assert!(lost.committed.load(Ordering::SeqCst));
    (a, id)
}

// #8581: the server committed; the HTTP retry only sees the closed session.
#[tokio::test(flavor = "multi_thread")]
async fn queued_note_survives_a_lost_inline_success_reply() {
    let root = tempfile::tempdir().unwrap();
    let mut server = launch(root.path());
    let plain = content(4117, 8581);
    let (a, id) = lost_reply(&mut server, root.path(), &plain).await;
    let charged = server.command("attachment-usage")["harnessUsage"].clone();
    assert_eq!(charged["refs"], json!([1]));
    assert_eq!(server.command("sessions")["harnessSessions"], json!([]));
    let pending =
        a.db.call_blocking(|conn| attachment_uploads::pending_ids(conn))
            .unwrap();
    assert_eq!(pending, std::slice::from_ref(&id));
    assert_eq!(fs::read(a.images.join(&id)).unwrap(), plain);

    let sent = a.wire.sent().len();
    for first in [true, false, false, false] {
        let result = a.sync.upload_queued_attachments().await.unwrap();
        assert_eq!((result.uploaded, result.refused), (u32::from(first), 0));
        assert_eq!(server.command("attachment-usage")["harnessUsage"], charged);
    }
    assert!(
        !a.wire.sent()[sent..]
            .iter()
            .any(|r| r.path.contains("/upload/") || r.path.ends_with("/dereference"))
    );
    assert_eq!(
        a.wire
            .sent()
            .iter()
            .filter(|r| r.path.ends_with("/upload/initiate"))
            .count(),
        1
    );
    a.check_file(&id, &plain).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn queued_reconciliation_waits_for_a_verified_receipt_and_a_durable_reference() {
    let root = tempfile::tempdir().unwrap();
    let mut server = launch(root.path());
    let plain = content(4117, 8581);
    let (a, id) = lost_reply(&mut server, root.path(), &plain).await;
    let charged = server.command("attachment-usage");
    a.wire.clear();
    a.wire.cut(|r| r.url.ends_with("/manifest"));
    let offline = a.sync.upload_queued_attachments().await.unwrap();
    assert_eq!((offline.uploaded, offline.refused), (0, 0));
    assert!(a.wire.sent().iter().any(|r| r.path.ends_with("/manifest")));
    a.wire.cut(|_| false);

    a.db.call_blocking(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER interrupt_link BEFORE DELETE ON note_attachment_uploads
            BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
        )
        .unwrap();
        Ok(())
    })
    .unwrap();
    let interrupted = a.sync.upload_queued_attachments().await.unwrap();
    assert_eq!((interrupted.uploaded, interrupted.refused), (0, 0));

    let pending =
        a.db.call_blocking(move |conn| {
            conn.execute_batch("DROP TRIGGER interrupt_link").unwrap();
            assert!(notes::read_attachment_references(conn, "note")?.is_empty());
            attachment_uploads::pending_ids(conn)
        })
        .unwrap();
    assert_eq!(pending, std::slice::from_ref(&id));
    assert_eq!(fs::read(a.images.join(&id)).unwrap(), plain);
    assert_eq!(
        a.sync.upload_queued_attachments().await.unwrap().uploaded,
        1
    );
    assert!(
        !a.wire
            .sent()
            .iter()
            .any(|r| r.path.contains("/upload/") || r.path.ends_with("/dereference"))
    );
    assert_eq!(server.command("attachment-usage"), charged);
    a.check_file(&id, &plain).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn queued_local_edit_replaces_the_previous_publication_after_a_lost_reply() {
    let root = tempfile::tempdir().unwrap();
    let mut server = launch(root.path());
    let (a, id) = lost_reply(&mut server, root.path(), &content(4117, 8581)).await;
    let edited = content(4117, 8582);
    fs::write(a.images.join(&id), &edited).unwrap();
    let result = a.sync.upload_queued_attachments().await.unwrap();
    assert_eq!((result.uploaded, result.refused), (1, 0));
    let usage = server.command("attachment-usage");
    let mut refs: Vec<u64> = serde_json::from_value(usage["harnessUsage"]["refs"].clone()).unwrap();
    refs.sort_unstable();
    assert_eq!(refs, [0, 1]);
    a.check_file(&id, &edited).await;
}

// #8581: a disconnect can lose both completion and a best-effort cancellation.
#[tokio::test(flavor = "multi_thread")]
async fn queued_disconnects_do_not_accumulate_reservations() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_str().unwrap();
    let mut server = launch(root.path());
    let wire = Wire::new(&server);
    let a = sender(&mut server, root.path(), wire).await;
    let plain = content(4117, 8581);
    a.wire
        .cut(|r| r.url.ends_with("/complete") || r.method == "DELETE");
    let id = a.upload(&plain).await;
    assert!(a.wire.sent().iter().any(|r| r.path.ends_with("/complete")));
    assert_eq!(
        server.command("sessions")["harnessSessions"],
        json!([{"filename":"attachment"}])
    );
    server.crash();
    let port = server.url.rsplit_once(':').unwrap().1;
    let mut reopened = Server::launch_with(SCRIPT, &[path, port]);
    for _ in 0..2 {
        let result = a.sync.upload_queued_attachments().await.unwrap();
        assert_eq!((result.uploaded, result.refused), (0, 0));
        assert_eq!(
            reopened.command("attachment-usage")["harnessUsage"],
            json!({"used":4157, "refs":[1], "holds":0})
        );
        assert_eq!(
            reopened.command("sessions")["harnessSessions"],
            json!([{"filename":"attachment"}])
        );
    }
    a.wire.cut(|_| false);
    let result = a.sync.upload_queued_attachments().await.unwrap();
    assert_eq!((result.uploaded, result.refused), (1, 0));
    assert_eq!(reopened.command("sessions")["harnessSessions"], json!([]));
    let usage = reopened.command("attachment-usage");
    assert_eq!(usage["harnessUsage"]["refs"], json!([1]));
    assert!((4157..8314).contains(&usage["harnessUsage"]["used"].as_u64().unwrap()));
    a.check_file(&id, &plain).await;
}
