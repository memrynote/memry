//! A bounded queue with a crash-durable mirror and one sender, the shape both the event queue
//! and the log queue take (`ship-queue.ts`): at most 500 items, a flush ships the oldest 50, a
//! 4xx other than 429 drops the batch (a permanently rejected head would wedge the queue), and
//! anything else keeps it. Turning it off empties it and removes the mirror. A flush removes only
//! the items it sent: a push at the cap while the request is in flight evicts the head, so the
//! batch's front is counted against what already left (`ship-queue.ts` drops the next window).

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::time::Instant;

use super::journal::Journal;
use super::service::{FlushReason, FlushResult, Sender};

pub const QUEUE_LIMIT: usize = 500;
pub const BATCH_LIMIT: usize = 50;
/// Outgoing batch cap kept safely under the 512 KiB server body limit so oversized batches split
/// instead of hitting HTTP 413.
pub const MAX_BATCH_BYTES: usize = 384 * 1024;
/// Maximum number of batches a bounded shutdown flush needs to drain a full queue.
pub const SHUTDOWN_MAX_BATCHES: usize = QUEUE_LIMIT / BATCH_LIMIT;

#[derive(Debug)]
pub enum QueueKind {
    Events,
    Logs,
}

struct FailureRun {
    error: String,
    repeats: u64,
    reported: Instant,
}

const SUMMARY_INTERVAL: Duration = Duration::from_secs(5 * 60);

struct Inner<T> {
    items: Vec<T>,
    journal: Journal,
    enabled: bool,
    /// Items ever removed from the front (cap eviction, a flush, turning off). The difference
    /// across a request is how much of its batch is already gone.
    removed: u64,
}

pub struct ShipQueue<T> {
    inner: Mutex<Inner<T>>,
    /// Serializes flushes so overlapping interval, urgent, manual, and shutdown calls never
    /// double-send the same batch.
    flush_lock: tokio::sync::Mutex<Option<FailureRun>>,
    kind: QueueKind,
    sender: Sender,
    same_batch: fn(&T, &T) -> bool,
}

impl<T: Serialize + DeserializeOwned + Clone> ShipQueue<T> {
    /// Restores what the previous process left in the mirror. Off, it removes the mirror.
    pub fn restore(path: PathBuf, sender: Sender, enabled: bool, kind: QueueKind) -> Self {
        let mut journal = Journal::new(path);
        let mut items = Vec::new();
        if enabled {
            items = journal.load::<T>();
            if items.len() > QUEUE_LIMIT {
                items.drain(..items.len() - QUEUE_LIMIT);
                journal.save(&items);
            }
        } else {
            journal.clear();
        }
        Self {
            inner: Mutex::new(Inner {
                items,
                journal,
                enabled,
                removed: 0,
            }),
            flush_lock: tokio::sync::Mutex::new(None),
            kind,
            sender,
            same_batch: |_, _| true,
        }
    }

    pub(super) fn group_by(mut self, same_batch: fn(&T, &T) -> bool) -> Self {
        self.same_batch = same_batch;
        self
    }

    fn lock(&self) -> MutexGuard<'_, Inner<T>> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn sender(&self) -> &Sender {
        &self.sender
    }

    pub fn depth(&self) -> usize {
        self.lock().items.len()
    }

    pub fn is_enabled(&self) -> bool {
        self.lock().enabled
    }

    pub fn items(&self) -> Vec<T> {
        self.lock().items.clone()
    }

    pub fn set_enabled(&self, enabled: bool) {
        let mut inner = self.lock();
        inner.enabled = enabled;
        if !enabled {
            inner.removed += inner.items.len() as u64;
            inner.items.clear();
            inner.journal.clear();
        }
    }

    pub fn push(&self, item: T) {
        let mut inner = self.lock();
        if !inner.enabled {
            return;
        }
        inner.items.push(item.clone());
        let over = inner.items.len().saturating_sub(QUEUE_LIMIT);
        if over > 0 {
            inner.items.drain(..over);
            inner.removed += over as u64;
        }
        let Inner { journal, items, .. } = &mut *inner;
        journal.append(&item, items);
    }

    /// Mutates the newest queued item matched by `mutate` in place and persists the journal.
    /// Returns `true` if a queued item was updated.
    pub fn update_queued(&self, mut mutate: impl FnMut(&mut T) -> bool) -> bool {
        let mut inner = self.lock();
        if !inner.enabled {
            return false;
        }
        let updated = inner.items.iter_mut().rev().any(&mut mutate);
        if updated {
            let Inner { journal, items, .. } = &mut *inner;
            journal.save(items);
        }
        updated
    }

    /// Ships the oldest batch, capping serialized JSON at [`MAX_BATCH_BYTES`]. Overlapping calls
    /// serialize on `flush_lock` so two callers never ship the same items concurrently.
    pub async fn flush(
        &self,
        reason: FlushReason,
        body: impl FnMut(&[T], usize) -> Result<String, serde_json::Error>,
    ) -> FlushResult {
        self.flush_with_max_bytes(reason, MAX_BATCH_BYTES, body)
            .await
    }

    /// Drains up to `max_batches` within `deadline`, stopping on empty queue, failure, or timeout.
    pub async fn flush_bounded(
        &self,
        reason: FlushReason,
        max_batches: usize,
        deadline: Duration,
        mut body: impl FnMut(&[T], usize) -> Result<String, serde_json::Error>,
    ) -> FlushResult {
        if max_batches == 0 {
            return FlushResult::idle();
        }
        let start = tokio::time::Instant::now();
        let mut attempted = 0usize;
        let mut accepted = 0usize;
        let mut success = true;
        let mut error = None;

        for _ in 0..max_batches {
            let Some(remaining) = deadline.checked_sub(start.elapsed()) else {
                break;
            };
            if remaining.is_zero() {
                break;
            }
            match tokio::time::timeout(
                remaining,
                self.flush_with_max_bytes(reason, MAX_BATCH_BYTES, &mut body),
            )
            .await
            {
                Ok(batch) => {
                    if batch.attempted == 0 {
                        break;
                    }
                    attempted += batch.attempted;
                    accepted += batch.accepted;
                    if !batch.success {
                        success = false;
                        error = batch.error;
                        break;
                    }
                }
                Err(_) => {
                    success = false;
                    tracing::warn!(
                        scope = "Telemetry",
                        queue = ?self.kind,
                        "flush deadline exceeded; queued items ship next launch"
                    );
                    error = Some("flush deadline exceeded".to_owned());
                    break;
                }
            }
        }

        FlushResult {
            success,
            attempted,
            accepted,
            error,
        }
    }

    pub(crate) async fn flush_with_max_bytes(
        &self,
        reason: FlushReason,
        max_bytes: usize,
        body: impl FnMut(&[T], usize) -> Result<String, serde_json::Error>,
    ) -> FlushResult {
        let mut run = self.flush_lock.lock().await;
        let (result, dropped) = self.send_batch(reason, max_bytes, body).await;
        if let Some(error) = &result.error {
            if let Some(last) = run.as_mut().filter(|last| last.error == *error) {
                last.repeats += 1;
                if last.reported.elapsed() >= SUMMARY_INTERVAL {
                    tracing::warn!(
                        scope = "Telemetry", queue = ?self.kind, %error,
                        repeats = last.repeats, dropped, "flush still failing"
                    );
                    last.reported = Instant::now();
                }
            } else {
                tracing::warn!(
                    scope = "Telemetry", queue = ?self.kind, ?reason, %error,
                    attempted = result.attempted, accepted = result.accepted, dropped,
                    "flush failed"
                );
                *run = Some(FailureRun {
                    error: error.clone(),
                    repeats: 0,
                    reported: Instant::now(),
                });
            }
        } else if result.attempted > 0
            && let Some(last) = run.take()
        {
            tracing::info!(
                scope = "Telemetry", queue = ?self.kind, previous_error = %last.error,
                repeats = last.repeats, accepted = result.accepted, "flush recovered"
            );
        }
        result
    }

    /// Returns the delivery result and whether rejected items left the queue.
    async fn send_batch(
        &self,
        reason: FlushReason,
        max_bytes: usize,
        mut body: impl FnMut(&[T], usize) -> Result<String, serde_json::Error>,
    ) -> (FlushResult, bool) {
        let (text, size, start) = {
            let inner = self.lock();
            if !inner.enabled || inner.items.is_empty() {
                return (FlushResult::idle(), false);
            }
            let limit = inner
                .items
                .iter()
                .take(BATCH_LIMIT)
                .take_while(|item| (self.same_batch)(&inner.items[0], item))
                .count();
            match build_capped_batch(
                &inner.items[..limit],
                inner.items.len(),
                max_bytes,
                &mut body,
            ) {
                Ok((text, size)) => (text, size, inner.removed),
                Err((size, error)) => return (FlushResult::failed(size, error.to_string()), false),
            }
        };
        match self.sender.post_with_reason(text, reason).await {
            Ok(response) if (200..300).contains(&response.status) => {
                // A partial 202 is terminal. Replaying it would resend accepted items.
                self.drop_sent(size, start);
                #[derive(serde::Deserialize)]
                struct Receipt {
                    accepted: usize,
                    #[serde(default)]
                    rejected: usize,
                }
                let accepted = if response.body.is_empty() {
                    size // Legacy empty 2xx response.
                } else {
                    match serde_json::from_slice::<Receipt>(&response.body) {
                        Ok(r) if r.accepted.checked_add(r.rejected) == Some(size) => r.accepted,
                        _ => {
                            return (
                                FlushResult::failed(size, "invalid telemetry receipt".into()),
                                true,
                            );
                        }
                    }
                };
                let rejected = size - accepted;
                (
                    FlushResult {
                        success: rejected == 0,
                        attempted: size,
                        accepted,
                        error: (rejected > 0).then(|| format!("{rejected} rejected")),
                    },
                    rejected > 0,
                )
            }
            Ok(response) => {
                let status = response.status;
                let permanent = (400..500).contains(&status) && status != 429;
                if permanent {
                    self.drop_sent(size, start);
                }
                (
                    FlushResult::failed(size, format!("HTTP {status}")),
                    permanent,
                )
            }
            Err(error) => (FlushResult::failed(size, error), false),
        }
    }

    /// Drops what is left of a batch of `size` taken when `removed` was `start`.
    fn drop_sent(&self, size: usize, start: u64) {
        let mut inner = self.lock();
        let gone = usize::try_from(inner.removed - start).unwrap_or(usize::MAX);
        let count = size.saturating_sub(gone).min(inner.items.len());
        if count == 0 {
            return;
        }
        inner.items.drain(..count);
        inner.removed += count as u64;
        let Inner { journal, items, .. } = &mut *inner;
        journal.save(items);
    }
}

/// Picks the largest prefix of `items` whose serialized JSON fits within `max_bytes`. If a single
/// item already exceeds `max_bytes`, ships that one item alone so a permanent 413 drops only it.
fn build_capped_batch<T>(
    items: &[T],
    depth: usize,
    max_bytes: usize,
    body: &mut impl FnMut(&[T], usize) -> Result<String, serde_json::Error>,
) -> Result<(String, usize), (usize, serde_json::Error)> {
    let full = body(items, depth).map_err(|e| (items.len(), e))?;
    if full.len() <= max_bytes || items.len() <= 1 {
        return Ok((full, items.len()));
    }
    let single = body(&items[..1], depth).map_err(|e| (1, e))?;
    if single.len() > max_bytes {
        return Ok((single, 1));
    }
    let mut best_text = single;
    let mut best_len = 1usize;
    let mut lo = 2usize;
    let mut hi = items.len() - 1;
    while lo <= hi {
        let mid = lo + (hi - lo) / 2;
        let candidate = body(&items[..mid], depth).map_err(|e| (mid, e))?;
        if candidate.len() <= max_bytes {
            best_text = candidate;
            best_len = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    Ok((best_text, best_len))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use async_trait::async_trait;
    use memry_core::api::errors::TransportError;
    use memry_core::seams::transport::{
        HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
    };
    use tokio::sync::Notify;

    use super::*;

    struct GatedTransport {
        bodies: Mutex<Vec<String>>,
        in_flight: Mutex<usize>,
        max_in_flight: Mutex<usize>,
        entered: Notify,
        release: Notify,
        hold_first: Mutex<bool>,
    }

    impl GatedTransport {
        fn new(hold_first: bool) -> Arc<Self> {
            Arc::new(Self {
                bodies: Mutex::new(Vec::new()),
                in_flight: Mutex::new(0),
                max_in_flight: Mutex::new(0),
                entered: Notify::new(),
                release: Notify::new(),
                hold_first: Mutex::new(hold_first),
            })
        }
    }

    #[async_trait]
    impl Transport for GatedTransport {
        async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
            let should_hold = {
                let mut current = self.in_flight.lock().unwrap();
                *current += 1;
                let mut max = self.max_in_flight.lock().unwrap();
                *max = (*max).max(*current);
                let mut hold = self.hold_first.lock().unwrap();
                let was = *hold;
                *hold = false;
                was
            };
            if should_hold {
                self.entered.notify_one();
                self.release.notified().await;
            }
            let body = String::from_utf8(request.body.unwrap_or_default()).expect("utf8");
            self.bodies.lock().unwrap().push(body);
            *self.in_flight.lock().unwrap() -= 1;
            Ok(HttpResponse {
                status: 202,
                headers: HashMap::new(),
                body: Vec::new(),
            })
        }

        fn open_socket(
            &self,
            _request: SocketRequest,
            _listener: Arc<dyn SocketListener>,
        ) -> Result<Arc<dyn SocketHandle>, TransportError> {
            Err(TransportError::Offline)
        }
    }

    #[tokio::test]
    async fn concurrent_flushes_serialize_and_never_double_send() {
        let dir = tempfile::tempdir().expect("tmp");
        let transport = GatedTransport::new(true);
        let queue = Arc::new(ShipQueue::<u32>::restore(
            dir.path().join("q.json"),
            Sender::new("http://127.0.0.1/batch", transport.clone()),
            true,
            QueueKind::Events,
        ));
        for i in 0..5 {
            queue.push(i);
        }

        let first = tokio::spawn({
            let queue = Arc::clone(&queue);
            async move {
                queue
                    .flush(FlushReason::Interval, |items, _| {
                        serde_json::to_string(items)
                    })
                    .await
            }
        });
        transport.entered.notified().await;

        let second = tokio::spawn({
            let queue = Arc::clone(&queue);
            async move {
                queue
                    .flush(FlushReason::Shutdown, |items, _| {
                        serde_json::to_string(items)
                    })
                    .await
            }
        });
        tokio::task::yield_now().await;
        transport.release.notify_one();

        let (r1, r2) = tokio::join!(first, second);
        let (r1, r2) = (r1.expect("first"), r2.expect("second"));
        assert_eq!(*transport.max_in_flight.lock().unwrap(), 1);
        assert_eq!(transport.bodies.lock().unwrap().len(), 1);
        assert_eq!(r1.accepted, 5);
        assert_eq!(r2.attempted, 0);
        assert!(r2.success);
        assert_eq!(queue.depth(), 0);
    }

    #[tokio::test]
    async fn flush_bounded_drains_multiple_batches_within_budget() {
        let dir = tempfile::tempdir().expect("tmp");
        let transport = GatedTransport::new(false);
        let queue = ShipQueue::<u32>::restore(
            dir.path().join("q.json"),
            Sender::new("http://127.0.0.1/batch", transport.clone()),
            true,
            QueueKind::Events,
        );
        for i in 0..120 {
            queue.push(i);
        }
        let result = queue
            .flush_bounded(
                FlushReason::Shutdown,
                SHUTDOWN_MAX_BATCHES,
                Duration::from_secs(5),
                |items, _| serde_json::to_string(items),
            )
            .await;
        assert!(result.success);
        assert_eq!(result.attempted, 120);
        assert_eq!(result.accepted, 120);
        assert_eq!(queue.depth(), 0);
        assert_eq!(transport.bodies.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn oversized_batch_splits_under_byte_cap_without_dropping() {
        let dir = tempfile::tempdir().expect("tmp");
        let transport = GatedTransport::new(false);
        let queue = ShipQueue::<String>::restore(
            dir.path().join("q.json"),
            Sender::new("http://127.0.0.1/batch", transport.clone()),
            true,
            QueueKind::Events,
        );
        for i in 0..10 {
            queue.push(format!("{i:02}-{}", "x".repeat(40)));
        }
        let mut shipped = Vec::new();
        while queue.depth() > 0 {
            let res = queue
                .flush_with_max_bytes(FlushReason::Manual, 160, |items, _| {
                    serde_json::to_string(items)
                })
                .await;
            assert!(res.success);
            assert!(res.accepted > 0);
        }
        let bodies = transport.bodies.lock().unwrap();
        assert!(bodies.len() >= 3, "must split into multiple capped batches");
        for body in bodies.iter() {
            assert!(body.len() <= 160, "body {} bytes exceeded cap", body.len());
            let batch: Vec<String> = serde_json::from_str(body).expect("json");
            shipped.extend(batch);
        }
        assert_eq!(shipped.len(), 10);
    }
}
