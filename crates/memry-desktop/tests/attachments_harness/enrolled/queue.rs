use std::path::PathBuf;

use memry_core::api::sync::VaultSync;
use memry_core::domain::attachment_uploads;
use memry_core::storage::Db;
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::transfer::AttachmentTransfer;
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
