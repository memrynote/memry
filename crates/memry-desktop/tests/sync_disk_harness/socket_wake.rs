//! A note a socket frame delivers (chapter 09 §9.13) gets its body and its file from the frame's
//! wake pass, as Electron pulls owed bodies right after its wake pull
//! (`apps/desktop/src/main/sync/engine.ts:878-882`), over the harness of `sync_disk_harness`.

use memry_core::api::errors::TransportError;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest,
};
use memry_core::sync::driver::progress::SilentInitialSync;
use memry_core::sync::driver::socket_items::{SocketApplied, SocketItemsOutcome};

use super::*;

/// The app transport, keeping every item `POST /sync/pull` answers: the envelopes a frame carries.
struct Envelopes {
    inner: Arc<dyn Transport>,
    items: Mutex<Vec<Value>>,
}

#[async_trait::async_trait]
impl Transport for Envelopes {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let pull = request.method == "POST" && request.url.ends_with("/sync/pull");
        let response = self.inner.send(request).await?;
        if pull && let Ok(body) = serde_json::from_slice::<Value>(&response.body) {
            let items = body["items"].as_array().cloned().unwrap_or_default();
            self.items.lock().unwrap().extend(items);
        }
        Ok(response)
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.inner.open_socket(request, listener)
    }
}

/// A's note reaches B from a frame alone, which leaves its body owed; the wake pass the frame
/// triggers pulls the body, so the file is written with no full pass. Red without the body
/// pull in `SyncDriver::wake`: the debt stays owed until the next full pass.
#[tokio::test(flavor = "multi_thread")]
async fn a_note_from_a_socket_frame_gets_its_body_and_file_from_the_wake() {
    let server = Server::start();
    let b = Disk::new(&server).await;
    // A frame applies only on a vault whose first sync finished.
    b.driver
        .first_sync(Arc::new(SilentInitialSync))
        .await
        .unwrap()
        .expect("not paused");
    let a = Peer::new(&server).await;
    let id = a.create("Remote plan", Some("Work"), "from A");
    a.sync().await;

    // The frame's items: A's note as `POST /sync/pull` serves it, read by another vault of B's
    // device, so B's own vault pulls nothing before the frame.
    let tap = Arc::new(Envelopes {
        inner: app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)),
        items: Mutex::new(Vec::new()),
    });
    let reader = Peer::over(&server, 1, tap.clone()).await;
    reader.sync().await;
    let items: Vec<Value> = tap
        .items
        .lock()
        .unwrap()
        .iter()
        .filter(|item| item["id"] == id.as_str())
        .cloned()
        .collect();
    assert_eq!(items.len(), 1, "A's note as the pull serves it");

    let applied = b.driver.apply_socket_items(None, items).await;
    assert!(
        matches!(
            applied,
            SocketItemsOutcome::Applied(SocketApplied { applied: 1, .. })
        ),
        "{applied:?}"
    );
    let owed = || {
        b.env
            .core()
            .db_handle()
            .call_blocking(|conn| body_debt::owed(conn))
            .unwrap()
    };
    assert!(owed().contains(&id), "the frame's note owes its body");

    b.driver.wake(None).await.expect("the wake ran a pass");
    assert!(!owed().contains(&id), "the wake pulled the body");
    until_holds(&b.env, "Work/Remote plan.md", "from A");
    filed(&b.env, &id, "Work/Remote plan.md");
}
