//! `DesktopReachability`: online or offline from the OS network events, with Electron's rules
//! (`apps/desktop/src/main/sync/network.ts`).
//!
//! The state is `Wifi` while at least one usable address is up (not loopback, not link-local, not
//! unspecified), else `Offline`; a desktop never reports `Cellular`. On macOS (`SCDynamicStore`)
//! and Windows (`NotifyIpInterfaceChange`), `if-watch` delivers address changes; on Linux, a
//! `NETLINK_ROUTE` socket tracks both link state (`IFF_UP | IFF_LOWER_UP | IFF_RUNNING`,
//! non-loopback) and addresses so a link dropping or losing carrier while keeping a static IPv4
//! address reads as `Offline`. Nothing polls. A change is reported once it has held for
//! [`DEBOUNCE`], so a flapping interface makes no callback; the first state the OS reports at
//! start applies at once.
//!
//! Virtual adapters that stay up with no path out (`docker0`, a Hyper-V or WSL `vEthernet`,
//! VMware's `vmnet`, a VPN's `utun` or `wg` interface) still read as online; requests fail and sync
//! backs off as on any failed request.
//!
//! After the watcher fails, the state reads as online for good (requests decide), and a suspend
//! and resume come back to it.
//!
//! Step 17 (#3534) calls [`DesktopReachability::on_power_suspend`] and
//! [`DesktopReachability::on_power_resume`] from the power monitor: a suspend reports `Offline` at
//! once, and a resume re-reads the network state, as `network.ts` does.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(target_os = "linux", test))]
mod netlink;

#[cfg(any(not(target_os = "linux"), test))]
use std::collections::HashSet;
use std::io;
use std::net::IpAddr;
#[cfg(any(not(target_os = "linux"), test))]
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
#[cfg(any(not(target_os = "linux"), test))]
use std::task::{Context, Poll};
use std::time::Duration;

use futures_util::{FutureExt as _, Stream, StreamExt as _};
#[cfg(any(not(target_os = "linux"), test))]
use if_watch::{IfEvent, IpNet};
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tokio::time::Instant;

/// Electron's `DEFAULT_DEBOUNCE_MS`.
pub const DEBOUNCE: Duration = Duration::from_secs(2);

/// An address a request to the sync server could leave from.
fn usable_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !(ip.is_loopback() || ip.is_link_local() || ip.is_unspecified()),
        IpAddr::V6(ip) => !(ip.is_loopback() || ip.is_unspecified() || ip.is_unicast_link_local()),
    }
}

#[cfg(any(not(target_os = "linux"), test))]
fn classify(addrs: &HashSet<IpNet>) -> Reachable {
    if addrs.iter().any(|net| usable_ip(net.addr())) {
        Reachable::Wifi
    } else {
        Reachable::Offline
    }
}

#[cfg(any(not(target_os = "linux"), test))]
struct AddrEvents<S> {
    inner: S,
    addrs: HashSet<IpNet>,
}

#[cfg(any(not(target_os = "linux"), test))]
impl<S> AddrEvents<S> {
    fn new(inner: S) -> Self {
        Self {
            inner,
            addrs: HashSet::new(),
        }
    }
}

#[cfg(any(not(target_os = "linux"), test))]
impl<S> Stream for AddrEvents<S>
where
    S: Stream<Item = io::Result<IfEvent>> + Unpin,
{
    type Item = io::Result<Reachable>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.as_mut().get_mut();
        match Pin::new(&mut this.inner).poll_next(cx) {
            Poll::Ready(Some(Ok(event))) => {
                match event {
                    IfEvent::Up(net) => {
                        this.addrs.insert(net);
                    }
                    IfEvent::Down(net) => {
                        this.addrs.remove(&net);
                    }
                }
                Poll::Ready(Some(Ok(classify(&this.addrs))))
            }
            Poll::Ready(Some(Err(error))) => Poll::Ready(Some(Err(error))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

struct State {
    /// Latest reachability reported by the OS watcher.
    live: Reachable,
    reported: Reachable,
    /// A change waiting out the debounce: the state it would report, and when.
    pending: Option<(Reachable, Instant)>,
    /// The OS has reported its first network state.
    settled: bool,
    /// The watcher failed: requests decide from here on, so the state reads as online.
    failed: bool,
}

impl State {
    /// What the OS watcher says now (online for good once the watcher failed).
    fn current(&self) -> Reachable {
        if self.failed {
            Reachable::Wifi
        } else {
            self.live
        }
    }
}

struct Shared {
    state: Mutex<State>,
    observers: Mutex<Vec<Arc<dyn ReachabilityObserver>>>,
    /// Held while observers are told, so they hear the changes in the order they happened. A
    /// second change waits on it until the observers of the first returned, so an observer must be
    /// quick (the core's only queues a pass) and must not call `on_power_suspend` or
    /// `on_power_resume`.
    delivery: Mutex<()>,
    /// Wakes the watch task when `pending` changed outside it.
    wake: Notify,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Shared {
    /// Changes the state under `change` and tells the observers when the reported state moved.
    /// An observer must not call back into `on_power_suspend` or `on_power_resume`.
    fn transition(&self, change: impl FnOnce(&mut State, Instant) -> Option<Reachable>) {
        let delivery = lock(&self.delivery);
        let moved = {
            let mut state = lock(&self.state);
            change(&mut state, Instant::now())
                .filter(|to| *to != state.reported)
                .inspect(|to| state.reported = *to)
        };
        if let Some(to) = moved {
            tracing::info!(scope = "Reachability", "network is {to:?}");
            let observers = lock(&self.observers).clone();
            for observer in observers {
                observer.on_change(to);
            }
        }
        drop(delivery);
    }

    /// Re-reads the live state: a change starts (or keeps) its debounce, and a return to the
    /// reported state cancels it. The first state the OS reports applies at once.
    fn recompute(&self) {
        self.transition(|state, now| {
            let current = state.current();
            if !state.settled {
                state.settled = true;
                state.pending = None;
                return Some(current);
            }
            if current == state.reported {
                state.pending = None;
            } else if state.pending.is_none_or(|(target, _)| target != current) {
                state.pending = Some((current, now + DEBOUNCE));
            }
            None
        });
    }

    /// The debounce ran out: the live state now is reported.
    fn fire(&self) {
        self.transition(|state, now| {
            let (_, at) = state.pending?;
            if at > now {
                return None;
            }
            state.pending = None;
            Some(state.current())
        });
    }

    fn apply(&self, live: Reachable) {
        lock(&self.state).live = live;
    }

    /// The watcher failed: requests decide from here on, so the state stays online and sync keeps
    /// trying (a failed request is its own offline signal).
    fn give_up(&self, error: &io::Error) {
        tracing::error!(
            scope = "Reachability",
            "network changes can no longer be watched; reporting online from now on: {error}"
        );
        self.transition(|state, _| {
            state.pending = None;
            state.settled = true;
            state.failed = true;
            Some(Reachable::Wifi)
        });
    }
}

pub struct DesktopReachability {
    shared: Arc<Shared>,
    task: Option<JoinHandle<()>>,
}

impl DesktopReachability {
    /// `net.isOnline()`: any usable path.
    pub fn is_online(&self) -> bool {
        self.current() != Reachable::Offline
    }

    /// Watches the OS network events on `runtime` until dropped.
    pub fn start(runtime: &tokio::runtime::Handle) -> Self {
        #[cfg(target_os = "linux")]
        {
            let watcher = {
                let _entered = runtime.enter();
                linux::LinuxWatcher::open()
            };
            match watcher {
                Ok(watcher) => Self::with_updates(runtime, watcher.into_stream()),
                Err(error) => Self::failed(runtime, &error),
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let watcher = {
                let _entered = runtime.enter();
                if_watch::tokio::IfWatcher::new()
            };
            match watcher {
                Ok(watcher) => Self::with_events(runtime, watcher),
                Err(error) => Self::failed(runtime, &error),
            }
        }
    }

    /// A watcher that could not start: online from the start.
    fn failed(runtime: &tokio::runtime::Handle, error: &io::Error) -> Self {
        let reachability = Self::with_updates(runtime, futures_util::stream::pending());
        reachability.shared.give_up(error);
        reachability
    }

    /// The same over any stream of address events, for non-Linux watchers and tests.
    #[cfg(any(not(target_os = "linux"), test))]
    pub(crate) fn with_events<S>(runtime: &tokio::runtime::Handle, events: S) -> Self
    where
        S: Stream<Item = io::Result<IfEvent>> + Unpin + Send + 'static,
    {
        Self::with_updates(runtime, AddrEvents::new(events))
    }

    fn with_updates<S>(runtime: &tokio::runtime::Handle, updates: S) -> Self
    where
        S: Stream<Item = io::Result<Reachable>> + Unpin + Send + 'static,
    {
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                live: Reachable::Offline,
                reported: Reachable::Offline,
                pending: None,
                settled: false,
                failed: false,
            }),
            observers: Mutex::new(Vec::new()),
            delivery: Mutex::new(()),
            wake: Notify::new(),
        });
        let task = runtime.spawn(watch(shared.clone(), updates));
        Self {
            shared,
            task: Some(task),
        }
    }

    /// The machine is going to sleep: offline now, as `network.ts` does.
    pub fn on_power_suspend(&self) {
        self.shared.transition(|state, _| {
            state.pending = None;
            Some(Reachable::Offline)
        });
        self.shared.wake.notify_one();
    }

    /// The machine woke: the network state is read again now rather than at the next OS event.
    pub fn on_power_resume(&self) {
        self.shared.recompute();
        self.shared.wake.notify_one();
    }
}

impl Drop for DesktopReachability {
    fn drop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

impl Reachability for DesktopReachability {
    fn current(&self) -> Reachable {
        lock(&self.shared.state).reported
    }

    fn observe(&self, observer: Arc<dyn ReachabilityObserver>) {
        lock(&self.shared.observers).push(observer);
    }
}

async fn watch<S>(shared: Arc<Shared>, mut updates: S)
where
    S: Stream<Item = io::Result<Reachable>> + Unpin,
{
    // After a failure the loop keeps running without the stream, so a debounce started by a
    // resume still fires.
    let mut watching = true;
    loop {
        let deadline = lock(&shared.state).pending.map(|(_, at)| at);
        let sleep = async {
            match deadline {
                Some(at) => tokio::time::sleep_until(at).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            update = updates.next(), if watching => {
                let mut next = update;
                // Everything the stream has ready is one change: the first set at start, or the
                // several events of one interface transition.
                loop {
                    let failure = match next {
                        Some(Ok(live)) => {
                            shared.apply(live);
                            None
                        }
                        Some(Err(error)) => Some(error),
                        None => Some(io::Error::other("the watcher stopped")),
                    };
                    if let Some(error) = failure {
                        shared.give_up(&error);
                        watching = false;
                        break;
                    }
                    match updates.next().now_or_never() {
                        Some(more) => next = more,
                        None => break,
                    }
                }
                if watching {
                    shared.recompute();
                }
            }
            () = sleep => shared.fire(),
            () = shared.wake.notified() => {}
        }
    }
}

#[cfg(test)]
#[path = "reachability_tests.rs"]
mod tests;
