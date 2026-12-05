//! A 500 MiB upload holds a few chunks at a time, never the file (#3535 "Memory"): the growth over
//! the upload stays under 64 MiB. The upload runs through the real path,
//! `AttachmentTransfer::upload_file` and `HttpClient`, against an in-process server that answers
//! the upload protocol and drops each chunk once it has counted it. Each chunk PUT is held, its
//! body with it, until four are on the wire at once, as on a network slower than the disk: the
//! upload's worst case, every PUT slot full while the file is still being read.
//!
//! Two measures. Everywhere: the peak of the live heap, from an allocator that counts the whole
//! process (the measure `stats_alloc` takes, without the dependency). On Linux also the resident
//! set: the peak (`VmHWM`, reset through `/proc/self/clear_refs`) over the resident size before.
//!
//! Own test binary because it installs a global allocator.

use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use memry_core::api::errors::TransportError;
use memry_core::crypto::sodium;
use memry_core::protocol::account::DeviceSigner;
use memry_core::protocol::attachments::SignerResolver;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::sync::attachments::transfer::AttachmentTransfer;
use memry_core::sync::attachments::upload::MAX_ATTACHMENT_SIZE;
use serde_json::{Value, json};
use tokio::sync::Notify;
use zeroize::Zeroizing;

struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

fn grew(by: usize) {
    let live = LIVE.fetch_add(by, Ordering::Relaxed) + by;
    PEAK.fetch_max(live, Ordering::Relaxed);
}

// SAFETY: every call goes to the system allocator unchanged; this only counts sizes.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller's contract for `alloc`, passed on.
        let ptr = unsafe { System.alloc(layout) };
        if !ptr.is_null() {
            grew(layout.size());
        }
        ptr
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        // SAFETY: the caller's contract for `alloc_zeroed`, passed on.
        let ptr = unsafe { System.alloc_zeroed(layout) };
        if !ptr.is_null() {
            grew(layout.size());
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: the caller's contract for `dealloc`, passed on.
        unsafe { System.dealloc(ptr, layout) };
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        // SAFETY: the caller's contract for `realloc`, passed on.
        let moved = unsafe { System.realloc(ptr, layout, new_size) };
        if !moved.is_null() {
            // Both blocks may be live while the bytes move.
            grew(new_size);
            LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        }
        moved
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

const MIB: usize = 1024 * 1024;
/// The box's bound (#3535 "Memory").
const BOUND: usize = 64 * MIB;
const R2: &str = "https://r2.example/";
/// The upload's PUTs in flight at most (`MAX_CONCURRENT_CHUNKS`).
const PUTS: usize = 4;
const CHUNKS: usize = (MAX_ATTACHMENT_SIZE as usize).div_ceil(8 * MIB);

/// The upload protocol, in process: every chunk goes straight to "R2", is held until four are,
/// then counted and dropped.
#[derive(Default)]
struct Server {
    puts: Mutex<Puts>,
    released: Notify,
    framed_bytes: AtomicU64,
}

#[derive(Default)]
struct Puts {
    arrived: usize,
    in_flight: usize,
    most_in_flight: usize,
    /// Every PUT that arrived up to here may answer.
    released: usize,
}

impl Server {
    /// Holds a PUT until `PUTS` are in flight, or every chunk has arrived.
    async fn hold(&self) {
        let me = {
            let mut puts = self.puts.lock().unwrap();
            puts.arrived += 1;
            puts.in_flight += 1;
            puts.most_in_flight = puts.most_in_flight.max(puts.in_flight);
            if puts.in_flight == PUTS || puts.arrived == CHUNKS {
                puts.released = puts.arrived;
            }
            puts.arrived
        };
        self.released.notify_waiters();
        loop {
            let wake = self.released.notified();
            if self.puts.lock().unwrap().released >= me {
                return;
            }
            wake.await;
        }
    }
}

fn answer(body: Value) -> HttpResponse {
    HttpResponse {
        status: 200,
        headers: HashMap::new(),
        body: serde_json::to_vec(&body).unwrap(),
    }
}

#[async_trait]
impl Transport for Server {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let url = request.url.as_str();
        if url.starts_with(R2) {
            let body = request.body.unwrap_or_default();
            self.hold().await;
            self.framed_bytes
                .fetch_add(body.len() as u64, Ordering::Relaxed);
            drop(body);
            self.puts.lock().unwrap().in_flight -= 1;
            return Ok(answer(json!({})));
        }
        if url.ends_with("/sync/attachments/upload/initiate") {
            let sent: Value = serde_json::from_slice(&request.body.unwrap()).unwrap();
            let urls: serde_json::Map<String, Value> = sent["chunkHashes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|hash| {
                    let hash = hash.as_str().unwrap();
                    (hash.to_owned(), json!(format!("{R2}{hash}")))
                })
                .collect();
            return Ok(answer(
                json!({ "sessionId": "s1", "expiresAt": 1, "chunkUrls": urls }),
            ));
        }
        if url.ends_with("/sync/attachments/upload/s1") {
            return Ok(answer(json!({
                "sessionId": "s1", "attachmentId": "a", "chunkCount": 0,
                "uploadedChunks": [], "expiresAt": 1,
            })));
        }
        if url.ends_with("/sync/attachments/upload/s1/complete") {
            return Ok(answer(json!({ "success": true })));
        }
        panic!("unexpected request {} {url}", request.method);
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        unreachable!("an upload opens no socket")
    }
}

struct NoSigners;

impl SignerResolver for NoSigners {
    fn public_key(&self, _device_id: &str) -> Option<Vec<u8>> {
        None
    }
}

/// `MAX_ATTACHMENT_SIZE` bytes, written one MiB at a time so the writer holds one MiB.
fn write_file(path: &std::path::Path) {
    let mut block = sodium::random_bytes(MIB);
    let mut out = std::fs::File::create(path).unwrap();
    for index in 0..(MAX_ATTACHMENT_SIZE as usize / MIB) {
        block[..8].copy_from_slice(&(index as u64).to_le_bytes());
        out.write_all(&block).unwrap();
    }
    out.sync_all().unwrap();
}

/// A `/proc/self/status` field in bytes.
#[cfg(target_os = "linux")]
fn status_bytes(field: &str) -> usize {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = status
        .lines()
        .find(|line| line.starts_with(field))
        .unwrap_or_else(|| panic!("{field} in /proc/self/status"));
    let kib: usize = line[field.len()..]
        .trim()
        .trim_end_matches("kB")
        .trim()
        .parse()
        .unwrap();
    kib * 1024
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_500_mib_upload_grows_the_process_by_less_than_64_mib() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big.bin");
    write_file(&path);

    let server = Arc::new(Server::default());
    let (_, secret) = sodium::sign_seed_keypair(&[11u8; 32]).unwrap();
    let http = HttpClient::new(
        server.clone(),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.2.3").unwrap(),
    );
    let transfer = AttachmentTransfer::new(
        Arc::new(http),
        "default",
        Zeroizing::new(vec![3u8; 32]),
        DeviceSigner::new("device-a", secret.to_vec()).unwrap(),
        Arc::new(NoSigners),
        |name| name.to_owned(),
    );
    let file = std::fs::File::open(&path).unwrap();

    #[cfg(target_os = "linux")]
    let resident_before = {
        // "5" resets the peak resident size (`VmHWM`) to the current one.
        std::fs::write("/proc/self/clear_refs", "5").expect("reset VmHWM");
        status_bytes("VmRSS:")
    };
    let heap_before = LIVE.load(Ordering::Relaxed);
    PEAK.store(heap_before, Ordering::Relaxed);

    let uploaded = transfer
        .upload_file(file, "big.bin", &[], None)
        .await
        .expect("the upload");

    let heap_growth = PEAK.load(Ordering::Relaxed) - heap_before;
    eprintln!("heap growth: {:.1} MiB", heap_growth as f64 / MIB as f64);
    #[cfg(target_os = "linux")]
    let resident_growth = {
        let growth = status_bytes("VmHWM:").saturating_sub(resident_before);
        eprintln!("resident growth: {:.1} MiB", growth as f64 / MIB as f64);
        growth
    };

    let puts = server.puts.lock().unwrap();
    assert!(!uploaded.reused);
    assert_eq!(uploaded.manifest.size, MAX_ATTACHMENT_SIZE);
    assert_eq!(puts.arrived, CHUNKS, "every chunk went up once");
    assert_eq!(
        puts.most_in_flight, PUTS,
        "the worst case: every PUT slot full"
    );
    assert_eq!(
        server.framed_bytes.load(Ordering::Relaxed),
        MAX_ATTACHMENT_SIZE + CHUNKS as u64 * 40,
        "the whole file went up, as nonce ‖ ciphertext ‖ tag"
    );
    assert!(
        heap_growth < BOUND,
        "the upload's live heap peaked {heap_growth} bytes above its start, bound {BOUND}"
    );
    #[cfg(target_os = "linux")]
    assert!(
        resident_growth < BOUND,
        "the upload's resident set peaked {resident_growth} bytes above its start, bound {BOUND}"
    );
}
