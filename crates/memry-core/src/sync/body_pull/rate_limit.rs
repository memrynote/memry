//! The 429s a first sync's body reads wait out themselves (#5570, #5423).
//!
//! A refused probe or manifest page otherwise falls back to a route pull per
//! document, and a refused document pull is `retryOn429: false` (§7.10), so
//! it would fail the run. The wait goes through the client's sleeper
//! ([`super::BodyPull::wait`], or the bodies pass's queue), so a paused driver
//! cuts it as it cuts a retry's sleep, and the next request answers the pause.

use std::sync::Mutex;
use std::time::Duration;

use tokio::time::Instant;

use crate::api::errors::ApiError;
use crate::protocol::http::HttpClient;

/// The longest `Retry-After` a body read waits out itself. `crdt_pull` is a
/// sixty-second fixed window, so anything longer is not this limiter and is
/// returned to the caller instead of sat through.
pub const MAX_RATE_LIMIT_PAUSE_S: u64 = 60;

/// How many 429s in a row one bodies pass waits out, its probes and its
/// document pulls together, before it gives up. A read the server answers
/// starts the count again: a bucket that refills (the unelevated thirty batch
/// requests a minute) never runs it out, and a server that refuses every read
/// holds the pass for at most this many windows. The run is resumable, so
/// giving up loses no work.
pub const MAX_RATE_LIMIT_PAUSES: u32 = 8;

/// The 429 pauses a read, or a whole pass, may still take in a row.
#[derive(Debug)]
pub(in crate::sync) struct RateLimitPauses {
    cap: u32,
    in_a_row: u32,
}

impl RateLimitPauses {
    pub(in crate::sync) const fn new(cap: u32) -> Self {
        Self { cap, in_a_row: 0 }
    }

    /// The wait `error` asks for, counted as one more 429 in a row. `None`
    /// when it is no 429, asks for more than [`MAX_RATE_LIMIT_PAUSE_S`], or
    /// `cap` 429s in a row were waited out already.
    pub(in crate::sync) fn take(&mut self, error: &ApiError) -> Option<Duration> {
        // One second at least, the server's own floor (#5547's owner).
        let wait_s = error.rate_limit_wait_s()?;
        if self.in_a_row >= self.cap || wait_s > MAX_RATE_LIMIT_PAUSE_S {
            return None;
        }
        self.in_a_row += 1;
        Some(Duration::from_secs(wait_s))
    }

    /// The server answered a request: its window turned.
    pub(in crate::sync) fn answered(&mut self) {
        self.in_a_row = 0;
    }
}

/// `wait` in whole milliseconds for [`crate::protocol::http::HttpClient::sleep_ms`],
/// rounded up so the wait never ends early.
pub(in crate::sync) fn ceil_ms(wait: Duration) -> u64 {
    u64::try_from(wait.as_micros().div_ceil(1_000)).unwrap_or(u64::MAX)
}

/// Shared 429 cooldown across concurrent body workers (probes, snapshot
/// batches, and per-doc pulls alike). One worker's 429 pauses every worker
/// until the window turns and counts once against the pass's `cap`.
pub(in crate::sync) struct SharedRateLimit {
    state: Mutex<SharedRateState>,
    http: std::sync::Arc<HttpClient>,
}

struct SharedRateState {
    pauses: RateLimitPauses,
    paused_until: Option<Instant>,
}

impl SharedRateLimit {
    pub(in crate::sync) fn new(cap: u32, http: std::sync::Arc<HttpClient>) -> Self {
        Self {
            state: Mutex::new(SharedRateState {
                pauses: RateLimitPauses::new(cap),
                paused_until: None,
            }),
            http,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, SharedRateState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(in crate::sync) fn answered(&self) {
        self.lock().pauses.answered();
    }

    /// Waits out any active cooldown set by a sibling worker before issuing a
    /// request. Sleeps through `HttpClient::sleep_ms` so a paused driver cuts
    /// the wait immediately, and clears the completed cooldown window once the
    /// sleep returns so instant/cut sleeps still charge subsequent 429 waves.
    pub(in crate::sync) async fn wait_if_paused(&self) {
        loop {
            let Some(until) = self.lock().paused_until else {
                return;
            };
            let now = Instant::now();
            if until <= now {
                let mut state = self.lock();
                if state.paused_until == Some(until) {
                    state.paused_until = None;
                }
                return;
            }
            let wait = until.saturating_duration_since(now);
            self.http.sleep_ms(ceil_ms(wait)).await;
            let mut state = self.lock();
            if state.paused_until == Some(until) {
                state.paused_until = None;
                return;
            }
        }
    }

    /// Records a 429's cooldown if the pass still has pause budget. Returns
    /// `true` when the caller should retry after [`Self::wait_if_paused`].
    ///
    /// Multiple concurrent workers hitting 429 for the same cooldown window
    /// share one pause slot rather than charging `cap` once per worker.
    pub(in crate::sync) fn record_429(&self, error: &ApiError) -> bool {
        let Some(wait_s) = error.rate_limit_wait_s() else {
            return false;
        };
        if wait_s > MAX_RATE_LIMIT_PAUSE_S {
            return false;
        }
        let mut state = self.lock();
        let now = Instant::now();
        let until = now + Duration::from_secs(wait_s);
        if let Some(held) = state.paused_until.filter(|held| *held > now) {
            let paused_until = held.max(until);
            state.paused_until = Some(paused_until);
            let delta_ms =
                u64::try_from(paused_until.duration_since(held).as_millis()).unwrap_or(u64::MAX);
            if delta_ms > 0 {
                self.http.paused(delta_ms);
            }
            return true;
        }
        let Some(wait) = state.pauses.take(error) else {
            return false;
        };
        state.paused_until = Some(now + wait);
        self.http
            .paused(u64::try_from(wait.as_millis()).unwrap_or(u64::MAX));
        true
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::api::errors::TransportError;
    use crate::protocol::http::{ClientIdentity, RequestObserver, Sleeper};
    use crate::seams::transport::{
        HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
    };

    struct UnusedTransport;

    #[async_trait::async_trait]
    impl Transport for UnusedTransport {
        async fn send(&self, _req: HttpRequest) -> Result<HttpResponse, TransportError> {
            Err(TransportError::Failed {
                what: "unused".to_owned(),
            })
        }

        fn open_socket(
            &self,
            _request: SocketRequest,
            _listener: Arc<dyn SocketListener>,
        ) -> Result<Arc<dyn SocketHandle>, TransportError> {
            Err(TransportError::Failed {
                what: "unused".to_owned(),
            })
        }
    }

    #[derive(Default)]
    struct PauseRecorder(Mutex<Vec<u64>>);

    impl RequestObserver for PauseRecorder {
        fn attempt(&self, _status: Option<u16>, _elapsed_ms: u64) {}
        fn retry(&self, _status: Option<u16>, _wait_ms: u64) {}
        fn paused(&self, wait_ms: u64) {
            self.0.lock().unwrap().push(wait_ms);
        }
    }

    fn rate_limited(retry_after_s: Option<u64>) -> ApiError {
        ApiError::RateLimited {
            message: "slow down".to_owned(),
            retry_after_s,
        }
    }

    #[test]
    fn refusals_in_a_row_run_the_budget_out_and_an_answer_restores_it() {
        let mut pauses = RateLimitPauses::new(2);
        assert_eq!(
            pauses.take(&rate_limited(None)),
            Some(Duration::from_secs(1))
        );
        assert!(pauses.take(&rate_limited(Some(3))).is_some());
        assert_eq!(pauses.take(&rate_limited(Some(3))), None, "out");

        pauses.answered();
        assert_eq!(
            pauses.take(&rate_limited(Some(MAX_RATE_LIMIT_PAUSE_S))),
            Some(Duration::from_secs(MAX_RATE_LIMIT_PAUSE_S))
        );
        assert_eq!(
            pauses.take(&rate_limited(Some(MAX_RATE_LIMIT_PAUSE_S + 1))),
            None,
            "not this limiter"
        );
        assert_eq!(
            RateLimitPauses::new(0).take(&rate_limited(Some(1))),
            None,
            "a read that never waits"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn concurrent_429_wave_consumes_one_pause_slot_and_skips_zero_delta_reports() {
        let observer = Arc::new(PauseRecorder::default());
        let http = Arc::new(
            HttpClient::new(
                Arc::new(UnusedTransport),
                "https://sync.example",
                ClientIdentity::new("desktop", "1.0.0").expect("id"),
            )
            .observed(observer.clone()),
        );
        let shared = SharedRateLimit::new(2, http);

        // Four concurrent workers hit 429 in the same window: only 1 slot charged.
        assert!(shared.record_429(&rate_limited(Some(5))));
        assert!(shared.record_429(&rate_limited(Some(5))));
        assert!(shared.record_429(&rate_limited(Some(4))));
        assert!(shared.record_429(&rate_limited(Some(6))));
        assert_eq!(*observer.0.lock().unwrap(), vec![5_000, 1_000]);

        // Over-limit wait or non-429 is still rejected even during an active window.
        assert!(!shared.record_429(&rate_limited(Some(MAX_RATE_LIMIT_PAUSE_S + 1))));
        assert!(!shared.record_429(&ApiError::Unauthorized {
            code: "UNAUTHORIZED".to_owned(),
            message: "nope".to_owned(),
        }));

        // After the first window ends, a second wave consumes slot 2 (of 2).
        tokio::time::advance(Duration::from_secs(7)).await;
        assert!(shared.record_429(&rate_limited(Some(2))));
        assert!(shared.record_429(&rate_limited(Some(2))));
        assert_eq!(*observer.0.lock().unwrap(), vec![5_000, 1_000, 2_000]);

        // A third wave after the second window ends exhausts cap = 2.
        tokio::time::advance(Duration::from_secs(3)).await;
        assert!(!shared.record_429(&rate_limited(Some(2))));
    }

    struct InstantSleeper;

    #[async_trait::async_trait]
    impl Sleeper for InstantSleeper {
        async fn sleep_ms(&self, _ms: u64) {}
    }

    #[tokio::test]
    async fn completed_wait_clears_window_even_when_sleeper_returns_early() {
        let http = Arc::new(
            HttpClient::new(
                Arc::new(UnusedTransport),
                "https://sync.example",
                ClientIdentity::new("desktop", "1.0.0").expect("id"),
            )
            .with_sleeper(Arc::new(InstantSleeper)),
        );
        let shared = SharedRateLimit::new(2, http);

        assert!(shared.record_429(&rate_limited(Some(5))));
        shared.wait_if_paused().await;
        assert!(shared.record_429(&rate_limited(Some(5))));
        shared.wait_if_paused().await;
        assert!(
            !shared.record_429(&rate_limited(Some(5))),
            "early-returning sleeper must still exhaust cap across waves"
        );
    }
}
