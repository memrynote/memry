//! `DesktopReachability` over the real OS watcher, in a network namespace of its own so the tests
//! can add, drop, and toggle the only usable interface. Linux only; CI runs the test binary under
//! `sudo unshare -n`, which starts the namespace with nothing but a loopback interface.
//!
//! Exercises both address removal/addition and link admin down/up + carrier off/on while a static
//! IPv4 address remains assigned (see `seams::reachability`).
#![cfg(target_os = "linux")]

use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_desktop::seams::reachability::DesktopReachability;

/// CI runs `sudo unshare -n "$binary" --ignored`, placing every test thread in one shared network
/// namespace; serialize them so they never collide on `memry0`.
static NETNS_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Default)]
struct Heard(Mutex<Vec<Reachable>>);

impl ReachabilityObserver for Heard {
    fn on_change(&self, reachable: Reachable) {
        self.0.lock().unwrap().push(reachable);
    }
}

struct DummyLink(&'static str);

impl DummyLink {
    fn create(name: &'static str) -> Self {
        let _ = Command::new("ip").args(["link", "del", name]).status();
        ip(&format!("link add {name} type dummy"));
        Self(name)
    }
}

impl Drop for DummyLink {
    fn drop(&mut self) {
        let _ = Command::new("ip").args(["link", "del", self.0]).status();
    }
}

fn ip(args: &str) {
    let status = Command::new("ip")
        .args(args.split_whitespace())
        .status()
        .expect("the ip command runs");
    assert!(status.success(), "ip {args}");
}

fn ip_output(args: &str) -> String {
    let output = Command::new("ip")
        .args(args.split_whitespace())
        .output()
        .expect("the ip command runs");
    assert!(output.status.success(), "ip {args}");
    String::from_utf8_lossy(&output.stdout).into_owned()
}

/// Waits up to 5 s for the observer to have heard `expected`, then 3 s more to be sure nothing
/// else follows.
async fn hears(heard: &Heard, expected: &[Reachable]) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while heard.0.lock().unwrap().len() < expected.len() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(heard.0.lock().unwrap().as_slice(), expected);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a network namespace of its own: sudo unshare -n <test binary> --ignored"]
async fn an_address_going_and_coming_back_is_one_offline_then_one_wifi() {
    let _guard = NETNS_LOCK.lock().await;
    let reachability = DesktopReachability::start(&tokio::runtime::Handle::current());
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(
        reachability.current(),
        Reachable::Offline,
        "only loopback is up"
    );
    let heard = Arc::new(Heard::default());
    reachability.observe(heard.clone());

    let _link = DummyLink::create("memry0");
    ip("addr add 10.77.0.2/24 dev memry0");
    ip("link set memry0 up");
    hears(&heard, &[Reachable::Wifi]).await;

    ip("addr flush dev memry0");
    hears(&heard, &[Reachable::Wifi, Reachable::Offline]).await;

    ip("addr add 10.77.0.2/24 dev memry0");
    hears(
        &heard,
        &[Reachable::Wifi, Reachable::Offline, Reachable::Wifi],
    )
    .await;
    assert_eq!(reachability.current(), Reachable::Wifi);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a network namespace of its own: sudo unshare -n <test binary> --ignored"]
async fn a_link_going_down_and_up_with_a_static_address_is_one_offline_then_one_wifi() {
    let _guard = NETNS_LOCK.lock().await;
    let reachability = DesktopReachability::start(&tokio::runtime::Handle::current());
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(
        reachability.current(),
        Reachable::Offline,
        "only loopback is up"
    );
    let heard = Arc::new(Heard::default());
    reachability.observe(heard.clone());

    let _link = DummyLink::create("memry0");
    ip("addr add 10.77.0.2/24 dev memry0");
    ip("link set memry0 up");
    hears(&heard, &[Reachable::Wifi]).await;

    ip("link set memry0 down");
    hears(&heard, &[Reachable::Wifi, Reachable::Offline]).await;
    let addrs = ip_output("addr show dev memry0");
    assert!(
        addrs.contains("10.77.0.2/24"),
        "static IPv4 address should remain assigned while link is down: {addrs}"
    );

    ip("link set memry0 up");
    hears(
        &heard,
        &[Reachable::Wifi, Reachable::Offline, Reachable::Wifi],
    )
    .await;

    ip("link set dev memry0 carrier off");
    hears(
        &heard,
        &[
            Reachable::Wifi,
            Reachable::Offline,
            Reachable::Wifi,
            Reachable::Offline,
        ],
    )
    .await;
    let addrs = ip_output("addr show dev memry0");
    assert!(
        addrs.contains("10.77.0.2/24"),
        "static IPv4 address should remain assigned while carrier is off: {addrs}"
    );

    ip("link set dev memry0 carrier on");
    hears(
        &heard,
        &[
            Reachable::Wifi,
            Reachable::Offline,
            Reachable::Wifi,
            Reachable::Offline,
            Reachable::Wifi,
        ],
    )
    .await;
    assert_eq!(reachability.current(), Reachable::Wifi);
}
