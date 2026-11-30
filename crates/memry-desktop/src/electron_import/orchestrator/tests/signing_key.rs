//! The signing key Electron registered this device under, carried into `sync.signingPublicKey`
//! (REVIEW-5992 #3): Electron's `sync_devices.signing_public_key` is NOT NULL since data migration
//! 0013, so an imported install keeps the launch check of a swapped signing key (#2218).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;

use super::resume::v10;
use super::*;

#[test]
fn an_import_records_the_registered_signing_key_for_the_launch_check() {
    let w = two_vault_world();
    let (public, secret) = sodium::sign_seed_keypair(&[9; 32]).unwrap();
    let public = STANDARD.encode(public);
    let conn =
        Connection::open(Path::new(&w.vault("Work")).join(".memry").join("data.db")).unwrap();
    electron_db::seed(
        &conn,
        "sync_devices",
        &[
            ("id", Sql::Text("device-electron".into())),
            ("is_current_device", Sql::Integer(1)),
            ("signing_public_key", Sql::Text(public.clone())),
        ],
    );
    drop(conn);
    let store = json!({"version": 1, "entries": {
        "com.memry.sync": { "device-signing-key": v10(&STANDARD.encode(secret.as_slice())) },
    }});
    fs::write(
        w.profile.join("secure-secrets.json"),
        serde_json::to_vec(&store).unwrap(),
    )
    .unwrap();
    let mut ctx = w.ctx(None);
    ctx.env.host = HostOs::Linux;

    w.run_with(&ctx).unwrap();

    let sync = w.app_config.read(|c| c.get("sync").cloned()).unwrap();
    assert_eq!(sync["deviceId"], json!("device-electron"));
    assert_eq!(sync["signingPublicKey"], json!(public));
}
