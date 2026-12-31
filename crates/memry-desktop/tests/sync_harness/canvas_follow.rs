//! A canvas another device pushed reaches this device's vault as a document, through the shell's
//! wiring ([`SyncWiring`] attached to a real `Session`) against the real Worker. The document is
//! written only by the canvas mirror `SyncWiring::start` plugs into the backend
//! (`.with_observer(...)`): without it the record lands in the database and no file follows
//! until the next open's reconcile.

use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::api::vault::Vault;
use memry_core::sync::driver::{DriverConfig, SyncDriver};
use memry_core::sync::state::PassTrigger;
use memry_desktop::account::binding::BindingState;
use memry_desktop::registry::config::AppConfig;
use memry_desktop::registry::vaults::VaultRegistry;
use memry_desktop::session::{OpenSource, Session};
use zeroize::Zeroizing;

use super::account::{CODE, EMAIL, install};
use super::binding::{attach, new_account, wait_for_binding, wiring};
use super::{Online, Server, device_key};

const WAIT: Duration = Duration::from_secs(25);

/// A canvas A pushes is written under B's `canvases/` by B's next pull. Red without
/// `.with_observer(mirror)` in `SyncWiring::start`.
#[tokio::test(flavor = "multi_thread")]
async fn a_pulled_canvas_reaches_its_document() {
    let mut server = Server::start();
    let a_store = device_key::with_device_key();
    let (_a_dir, a, phrase) = new_account(&mut server, a_store.clone(), EMAIL).await;

    // B: the shell's wiring over a vault the account already knows.
    let b_store = device_key::without_device_key();
    let (_b_dir, b) = install(&server, b_store.clone());
    b.request_otp(EMAIL.into()).await.unwrap();
    server.otp(EMAIL, CODE);
    assert!(
        b.verify_otp(CODE.into())
            .await
            .unwrap()
            .needs_recovery_input
    );
    b.link_via_recovery(phrase).await.expect("linked");
    let b = Arc::new(b);
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("note.md"), "# mine\n").unwrap();
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(dir.path().join("vaults.json"))));
    let session = Session::new(registry);
    session.open(&root, OpenSource::Select).expect("the vault");
    let open = session.current().unwrap();
    let vault_id = open.vault.id();
    b.session()
        .register_vault(vault_id.clone(), "Mine".into())
        .await
        .expect("the vault is on the account");
    let (b_wiring, b_changes) = wiring(&b, &b_store, &session);
    attach(&session, &b_wiring).await;
    wait_for_binding(&b_changes, &BindingState::Bound).await;
    let supervisor = session.sync_supervisor().expect("a supervisor");

    // A: a bare core vault on the same server vault draws a canvas and pushes it.
    let a_dir = tempfile::tempdir().unwrap();
    let data = a_dir.path().join("vault/.memry/core");
    std::fs::create_dir_all(&data).unwrap();
    let peer = Vault::open("peer".into(), data.to_string_lossy().into_owned()).unwrap();
    peer.set_at_rest_key(Some(Zeroizing::new([5u8; 32])))
        .unwrap();
    super::harness_server::bind_cloud_owner(&peer, &a.shared_session());
    peer.bind_server_vault(&vault_id).unwrap();
    let canvas = peer
        .canvases(a_store.clone())
        .unwrap()
        .create(Some("Plan".into()), None, None)
        .expect("the canvas");
    let driver: SyncDriver = peer
        .sync_driver(
            a.shared_session(),
            Arc::new(Online),
            DriverConfig::desktop(),
            Vec::new(),
            Vec::new(),
        )
        .await
        .expect("the driver");
    for _ in 0..2 {
        driver
            .run_pass(PassTrigger::Explicit)
            .await
            .expect("not paused");
    }

    // B pulls it; the mirror writes its document.
    let document = root.join("canvases/Plan.excalidraw");
    let deadline = Instant::now() + WAIT;
    while !document.exists() {
        assert!(
            Instant::now() < deadline,
            "no document followed the pulled canvas"
        );
        let _ = supervisor.sync_now().await;
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    assert!(
        std::fs::read_to_string(&document)
            .unwrap()
            .contains(&canvas.id),
        "the document names its canvas"
    );
}
