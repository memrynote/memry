//! Linux `NETLINK_ROUTE` reachability watcher backed by `tokio::io::unix::AsyncFd`.
//!
//! Opens one non-blocking netlink socket subscribed to link, IPv4 address, and IPv6 address
//! multicast groups, performs serialized `RTM_GETLINK` and `RTM_GETADDR` dumps before emitting the
//! initial state, and resyncs via a fresh dump on `ENOBUFS`, `NLMSG_OVERRUN`, or `NLM_F_DUMP_INTR`.

use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::pin::Pin;

use futures_util::Stream;
use memry_core::seams::reachability::Reachable;
use tokio::io::Interest;
use tokio::io::unix::AsyncFd;

use super::netlink::{
    MessageKind, NetlinkState, encode_addr_dump_request, encode_link_dump_request, parse_datagram,
};

const INITIAL_BUF_LEN: usize = 8192;
const MAX_DATAGRAM_BYTES: usize = 1024 * 1024;
const MAX_DUMP_RETRIES: usize = 5;
const MAX_ENOBUFS_DRAIN: usize = 64;

enum RecvOutcome {
    Datagram(usize),
    Ignored,
    Overrun,
}

pub(super) struct LinuxWatcher {
    fd: AsyncFd<OwnedFd>,
    table: NetlinkState,
    buf: Vec<u8>,
    seq: u32,
    initialized: bool,
    last_emitted: Option<Reachable>,
}

impl LinuxWatcher {
    /// Opens and binds the netlink socket and registers it with the current Tokio runtime.
    pub(super) fn open() -> io::Result<Self> {
        let fd = open_socket()?;
        let fd = AsyncFd::new(fd)?;
        Ok(Self {
            fd,
            table: NetlinkState::default(),
            buf: vec![0u8; INITIAL_BUF_LEN],
            seq: 0,
            initialized: false,
            last_emitted: None,
        })
    }

    pub(super) fn into_stream(self) -> Pin<Box<dyn Stream<Item = io::Result<Reachable>> + Send>> {
        Box::pin(futures_util::stream::unfold(
            self,
            |mut watcher| async move {
                let item = watcher.next_change().await;
                Some((item, watcher))
            },
        ))
    }

    async fn next_change(&mut self) -> io::Result<Reachable> {
        if !self.initialized {
            self.sync_full_dump().await?;
            self.initialized = true;
            let current = self.table.reachable();
            self.last_emitted = Some(current);
            return Ok(current);
        }

        loop {
            self.drain_events().await?;
            let current = self.table.reachable();
            if self.last_emitted != Some(current) {
                self.last_emitted = Some(current);
                return Ok(current);
            }
        }
    }

    async fn drain_events(&mut self) -> io::Result<()> {
        let mut needs_resync = false;
        let mut enobufs_streak = 0usize;
        {
            let mut guard = self.fd.readable().await?;
            loop {
                match guard.try_io(|fd| recv_datagram(fd.as_raw_fd(), &mut self.buf)) {
                    Ok(Ok(RecvOutcome::Datagram(len))) => {
                        enobufs_streak = 0;
                        for msg in parse_datagram(&self.buf[..len]) {
                            match msg.kind {
                                MessageKind::Overrun => needs_resync = true,
                                MessageKind::Error(code) if code != 0 => {
                                    return Err(io::Error::from_raw_os_error(code));
                                }
                                other => self.table.apply(other),
                            }
                        }
                    }
                    Ok(Ok(RecvOutcome::Ignored)) => {
                        enobufs_streak = 0;
                    }
                    Ok(Ok(RecvOutcome::Overrun)) => {
                        needs_resync = true;
                        enobufs_streak += 1;
                        if enobufs_streak >= MAX_ENOBUFS_DRAIN {
                            return Err(io::Error::from_raw_os_error(libc::ENOBUFS));
                        }
                    }
                    Ok(Err(error)) if error.raw_os_error() == Some(libc::ENOBUFS) => {
                        needs_resync = true;
                        enobufs_streak += 1;
                        if enobufs_streak >= MAX_ENOBUFS_DRAIN {
                            return Err(error);
                        }
                    }
                    Ok(Err(error)) => return Err(error),
                    Err(_would_block) => break,
                }
            }
        }
        if needs_resync {
            tracing::warn!(
                scope = "Reachability",
                "netlink receive buffer overrun; resyncing interfaces"
            );
            self.sync_full_dump().await?;
        }
        Ok(())
    }

    async fn sync_full_dump(&mut self) -> io::Result<()> {
        for _ in 0..MAX_DUMP_RETRIES {
            let mut staging = NetlinkState::default();

            let link_seq = self.next_seq();
            let link_req = encode_link_dump_request(link_seq);
            self.send_request(&link_req).await?;
            if self.read_dump(&mut staging, link_seq).await? {
                continue;
            }

            let addr_seq = self.next_seq();
            let addr_req = encode_addr_dump_request(addr_seq);
            self.send_request(&addr_req).await?;
            if self.read_dump(&mut staging, addr_seq).await? {
                continue;
            }

            self.table = staging;
            return Ok(());
        }
        Err(io::Error::other(
            "netlink interface dump interrupted repeatedly",
        ))
    }

    /// Reads dump messages (and any interleaved multicast updates) into `staging` until
    /// `NLMSG_DONE` with `expected_seq`. Returns `Ok(true)` if the dump was interrupted and must
    /// be retried.
    async fn read_dump(
        &mut self,
        staging: &mut NetlinkState,
        expected_seq: u32,
    ) -> io::Result<bool> {
        let mut interrupted = false;
        let mut enobufs_streak = 0usize;
        loop {
            let mut guard = self.fd.readable().await?;
            loop {
                match guard.try_io(|fd| recv_datagram(fd.as_raw_fd(), &mut self.buf)) {
                    Ok(Ok(RecvOutcome::Datagram(len))) => {
                        enobufs_streak = 0;
                        let mut done = false;
                        for msg in parse_datagram(&self.buf[..len]) {
                            if msg.seq == expected_seq && msg.dump_intr {
                                interrupted = true;
                            }
                            match msg.kind {
                                MessageKind::Done { error } if msg.seq == expected_seq => {
                                    if let Some(code) = error {
                                        if code == libc::ENOBUFS {
                                            interrupted = true;
                                        } else {
                                            return Err(io::Error::from_raw_os_error(code));
                                        }
                                    }
                                    done = true;
                                }
                                MessageKind::Error(code) if code != 0 => {
                                    return Err(io::Error::from_raw_os_error(code));
                                }
                                MessageKind::Overrun => {
                                    interrupted = true;
                                }
                                other => staging.apply(other),
                            }
                        }
                        if done {
                            // Keep readiness asserted because more datagrams may still be queued.
                            guard.retain_ready();
                            return Ok(interrupted);
                        }
                    }
                    Ok(Ok(RecvOutcome::Ignored)) => {
                        enobufs_streak = 0;
                    }
                    Ok(Ok(RecvOutcome::Overrun)) => {
                        interrupted = true;
                        enobufs_streak += 1;
                        if enobufs_streak >= MAX_ENOBUFS_DRAIN {
                            return Err(io::Error::from_raw_os_error(libc::ENOBUFS));
                        }
                    }
                    Ok(Err(error)) if error.raw_os_error() == Some(libc::ENOBUFS) => {
                        interrupted = true;
                        enobufs_streak += 1;
                        if enobufs_streak >= MAX_ENOBUFS_DRAIN {
                            return Err(error);
                        }
                    }
                    Ok(Err(error)) => return Err(error),
                    Err(_would_block) => break,
                }
            }
        }
    }

    async fn send_request(&self, payload: &[u8]) -> io::Result<()> {
        self.fd
            .async_io(Interest::WRITABLE, |fd| {
                send_to_kernel(fd.as_raw_fd(), payload)
            })
            .await
    }

    fn next_seq(&mut self) -> u32 {
        self.seq = self.seq.wrapping_add(1);
        if self.seq == 0 {
            self.seq = 1;
        }
        self.seq
    }
}

fn open_socket() -> io::Result<OwnedFd> {
    // SAFETY: `socket` accepts integer constants and returns either a new fd or -1.
    let raw = unsafe {
        libc::socket(
            libc::AF_NETLINK,
            libc::SOCK_DGRAM | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC,
            libc::NETLINK_ROUTE,
        )
    };
    if raw < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `raw` is a fresh open descriptor owned exclusively by this function.
    let fd = unsafe { OwnedFd::from_raw_fd(raw) };

    // SAFETY: `sockaddr_nl` is a C POD struct valid when zero-initialized (including `nl_pad`).
    let mut addr: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
    addr.nl_family = libc::AF_NETLINK as libc::sa_family_t;
    addr.nl_pid = 0;
    addr.nl_groups =
        (libc::RTMGRP_LINK | libc::RTMGRP_IPV4_IFADDR | libc::RTMGRP_IPV6_IFADDR) as u32;

    // SAFETY: `fd` is an open netlink socket and `addr` is a valid `sockaddr_nl`.
    let rc = unsafe {
        libc::bind(
            fd.as_raw_fd(),
            std::ptr::from_ref(&addr).cast::<libc::sockaddr>(),
            size_of::<libc::sockaddr_nl>() as libc::socklen_t,
        )
    };
    if rc < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(fd)
}

fn send_to_kernel(fd: RawFd, payload: &[u8]) -> io::Result<()> {
    // SAFETY: zeroed `sockaddr_nl` is valid; `nl_pid = 0` addresses the kernel.
    let mut dst: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
    dst.nl_family = libc::AF_NETLINK as libc::sa_family_t;
    dst.nl_pid = 0;
    dst.nl_groups = 0;

    loop {
        // SAFETY: `fd` is open, `payload` is valid for `payload.len()` bytes, and `dst` is valid.
        let written = unsafe {
            libc::sendto(
                fd,
                payload.as_ptr().cast::<libc::c_void>(),
                payload.len(),
                0,
                std::ptr::from_ref(&dst).cast::<libc::sockaddr>(),
                size_of::<libc::sockaddr_nl>() as libc::socklen_t,
            )
        };
        if written < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        if written as usize != payload.len() {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "short netlink sendto",
            ));
        }
        return Ok(());
    }
}

fn recv_datagram(fd: RawFd, buf: &mut Vec<u8>) -> io::Result<RecvOutcome> {
    let mut probe = [0u8; 1];
    let peeked = loop {
        // SAFETY: `fd` is open; `probe` is a non-null 1-byte buffer with `len = 0` so the kernel
        // writes 0 bytes and `MSG_PEEK | MSG_TRUNC` returns the queued datagram's full length.
        let n = unsafe {
            libc::recvfrom(
                fd,
                probe.as_mut_ptr().cast::<libc::c_void>(),
                0,
                libc::MSG_PEEK | libc::MSG_TRUNC,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if n < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        break n as usize;
    };

    if peeked == 0 {
        discard_datagram(fd)?;
        return Ok(RecvOutcome::Ignored);
    }
    if peeked > MAX_DATAGRAM_BYTES {
        discard_datagram(fd)?;
        return Ok(RecvOutcome::Overrun);
    }

    if buf.len() < peeked {
        buf.resize(peeked, 0);
    }

    // SAFETY: zeroed `sockaddr_nl` is valid; `recvfrom` populates the sender address.
    let mut sender: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
    let mut sender_len = size_of::<libc::sockaddr_nl>() as libc::socklen_t;
    let received = loop {
        // SAFETY: `fd` is open, `buf` has at least `peeked` writable bytes, and `sender` has
        // `sender_len == size_of::<libc::sockaddr_nl>()` bytes.
        let n = unsafe {
            libc::recvfrom(
                fd,
                buf.as_mut_ptr().cast::<libc::c_void>(),
                buf.len(),
                0,
                std::ptr::from_mut(&mut sender).cast::<libc::sockaddr>(),
                std::ptr::from_mut(&mut sender_len),
            )
        };
        if n < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        break n as usize;
    };

    if (sender_len as usize) < size_of::<libc::sockaddr_nl>()
        || sender.nl_family != libc::AF_NETLINK as libc::sa_family_t
        || sender.nl_pid != 0
    {
        return Ok(RecvOutcome::Ignored);
    }
    Ok(RecvOutcome::Datagram(received.min(buf.len())))
}

fn discard_datagram(fd: RawFd) -> io::Result<()> {
    let mut scratch = [0u8; 1];
    loop {
        // SAFETY: `fd` is open and `scratch` is valid for 1 byte; for SOCK_DGRAM this dequeues
        // and discards one full datagram.
        let n = unsafe {
            libc::recvfrom(
                fd,
                scratch.as_mut_ptr().cast::<libc::c_void>(),
                scratch.len(),
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if n < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        return Ok(());
    }
}
