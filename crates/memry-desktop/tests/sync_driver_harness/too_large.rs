//! A note the push gives up on as too large to sync is named to the driver's observers (#3535),
//! with two devices on the real Worker. The desktop status that names it is
//! `sync::supervisor::event_tests`; here the driver's own wiring is proved, and that the push
//! does what it did before: the item never reaches the peer, and the rest still does.
//!
//! | Test                                                     | Electron                         |
//! | -------------------------------------------------------- | -------------------------------- |
//! | a note record over the seal cap is named and retired     | `reportItemTooLarge`, #1465      |
//! | a body whose snapshot is over the cap is named and parked | `emitNoteTooLarge`               |

use std::sync::{Arc, Mutex};

use memry_core::crdt::body_edit::BlockEdit;
use memry_core::protocol::envelope::NOTE_SYNC_MAX_BYTES;
use memry_core::sync::driver::{ApplyObserver, DriverConfig, TooLargeToPush};
use memry_desktop::notes::property_definitions::DefinitionsSeed;

use super::{Device, Local, Online, Server, VAULT};

#[derive(Default)]
struct Told(Mutex<Vec<TooLargeToPush>>);

impl ApplyObserver for Told {
    fn name(&self) -> &str {
        "told"
    }

    fn too_large_to_push(&self, item: &TooLargeToPush) {
        self.0.lock().unwrap().push(item.clone());
    }
}

impl Told {
    fn items(&self) -> Vec<TooLargeToPush> {
        self.0.lock().unwrap().clone()
    }
}

/// The server's device 0, its driver observed by `told`.
async fn observed(server: &Server, told: Arc<Told>) -> Device {
    let local = Local::new(&server.url, &server.devices[0]);
    local.core.bind_server_vault(VAULT).unwrap();
    let driver = local
        .core
        .sync_driver(
            Arc::clone(&local.session),
            Arc::new(Online),
            DriverConfig::desktop(),
            vec![Arc::new(DefinitionsSeed(Arc::clone(&local.definitions)))],
            vec![told],
        )
        .await
        .expect("the driver");
    let Local {
        dir,
        core,
        store,
        definitions,
        session,
    } = local;
    Device {
        _dir: dir,
        core,
        store,
        definitions,
        session,
        driver,
    }
}

fn note(id: &str) -> Vec<TooLargeToPush> {
    vec![TooLargeToPush {
        item_type: "note".to_owned(),
        item_id: id.to_owned(),
    }]
}

/// How many outbox rows of `item_id` wait to be pushed.
fn queued_of(device: &Device, item_id: &str) -> i64 {
    let item_id = item_id.to_owned();
    device
        .db()
        .call_blocking(move |conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM outbox WHERE item_id = ?1",
                [&item_id],
                |row| row.get(0),
            )
            .map_err(super::failed)
        })
        .unwrap()
}

/// Text deflate cannot shrink much: 64 symbols from a xorshift stream.
fn incompressible(len: usize) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            char::from(ALPHABET[(state >> 58) as usize])
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_note_record_over_the_seal_cap_is_named_retired_and_never_reaches_the_peer() {
    let server = Server::start();
    let told = Arc::new(Told::default());
    let a = observed(&server, Arc::clone(&told)).await;
    let b = Device::new(&server, 1).await;
    // Past each first sync, so nothing is owed a pull when the push runs.
    a.sync().await;
    b.sync().await;
    let writer = a.core.notes_writer(a.store.clone()).unwrap();
    let big = writer.create("Server log dump".into(), None).unwrap();
    let log = serde_json::to_string(&"x".repeat(NOTE_SYNC_MAX_BYTES)).unwrap();
    writer.set_property(big.clone(), "log".into(), log).unwrap();
    let small = writer.create("Plan".into(), None).unwrap();

    a.sync().await;
    assert_eq!(told.items(), note(&big));
    assert_eq!(queued_of(&a, &big), 0, "retired, not retried");

    b.sync().await;
    let pulled = b.ids("note");
    assert!(pulled.contains(&small), "{pulled:?}");
    assert!(!pulled.contains(&big), "{pulled:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_body_whose_snapshot_is_over_the_cap_is_named_parked_and_the_note_still_syncs() {
    let server = Server::start();
    let told = Arc::new(Told::default());
    let a = observed(&server, Arc::clone(&told)).await;
    let b = Device::new(&server, 1).await;
    // Past each first sync, so nothing is owed a pull when the push runs.
    a.sync().await;
    b.sync().await;
    let writer = a.core.notes_writer(a.store.clone()).unwrap();
    let big = writer.create("Server log dump".into(), None).unwrap();
    let edit = BlockEdit::InsertParagraph {
        after_block_id: None,
        text: incompressible(9 * 1024 * 1024),
        new_block_id: "log".into(),
    };
    assert!(writer.edit_block(big.clone(), edit).unwrap());

    a.sync().await;
    assert_eq!(told.items(), note(&big));
    assert!(queued_of(&a, &big) > 0, "parked, not retired");

    // The note's record is small and still reaches the peer.
    b.sync().await;
    let pulled = b.ids("note");
    assert!(pulled.contains(&big), "{pulled:?}");
}
