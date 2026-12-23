//! Pure-Rust Linux `NETLINK_ROUTE` wire codec and link/address reachability table.
//!
//! Tracks each interface's link usability (`IFF_UP | IFF_LOWER_UP | IFF_RUNNING`, non-loopback)
//! alongside its assigned addresses so an interface that goes down or loses carrier while keeping
//! a static IPv4 address reads as `Offline`. Contains no `unsafe` code and builds in tests on
//! every OS; on Linux, compile-time assertions pin every wire constant and struct layout to
//! `libc`.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use memry_core::seams::reachability::Reachable;

use super::usable_ip;

const NLMSG_HDRLEN: usize = 16;
const IFINFOMSG_LEN: usize = 16;
const IFADDRMSG_LEN: usize = 8;
const RTATTR_HDRLEN: usize = 4;
const NLMSGERR_ERROR_LEN: usize = 4;

const NLMSG_NOOP: u16 = 0x1;
const NLMSG_ERROR: u16 = 0x2;
const NLMSG_DONE: u16 = 0x3;
const NLMSG_OVERRUN: u16 = 0x4;

const RTM_NEWLINK: u16 = 16;
const RTM_DELLINK: u16 = 17;
const RTM_GETLINK: u16 = 18;
const RTM_NEWADDR: u16 = 20;
const RTM_DELADDR: u16 = 21;
const RTM_GETADDR: u16 = 22;

const NLM_F_REQUEST: u16 = 0x0001;
const NLM_F_DUMP_INTR: u16 = 0x0010;
const NLM_F_DUMP: u16 = 0x0300;

const AF_UNSPEC: u8 = 0;
const AF_INET: u8 = 2;
const AF_INET6: u8 = 10;

const IFF_UP: u32 = 0x1;
const IFF_LOOPBACK: u32 = 0x8;
const IFF_RUNNING: u32 = 0x40;
const IFF_LOWER_UP: u32 = 0x10000;
const LINK_UP_MASK: u32 = IFF_UP | IFF_LOWER_UP | IFF_RUNNING;

const IFA_ADDRESS: u16 = 1;
const IFA_LOCAL: u16 = 2;
const IFA_FLAGS: u16 = 8;
const NLA_TYPE_MASK: u16 = 0x3fff;

const IFA_F_DADFAILED: u32 = 0x08;
const IFA_F_TENTATIVE: u32 = 0x40;
const ADDR_UNUSABLE_FLAGS: u32 = IFA_F_TENTATIVE | IFA_F_DADFAILED;

#[cfg(target_os = "linux")]
const _: () = {
    assert!(size_of::<libc::nlmsghdr>() == NLMSG_HDRLEN);
    assert!(std::mem::offset_of!(libc::nlmsghdr, nlmsg_len) == 0);
    assert!(std::mem::offset_of!(libc::nlmsghdr, nlmsg_type) == 4);
    assert!(std::mem::offset_of!(libc::nlmsghdr, nlmsg_flags) == 6);
    assert!(std::mem::offset_of!(libc::nlmsghdr, nlmsg_seq) == 8);
    assert!(size_of::<libc::ifinfomsg>() == IFINFOMSG_LEN);
    assert!(std::mem::offset_of!(libc::ifinfomsg, ifi_family) == 0);
    assert!(std::mem::offset_of!(libc::ifinfomsg, ifi_index) == 4);
    assert!(std::mem::offset_of!(libc::ifinfomsg, ifi_flags) == 8);
    assert!(size_of::<libc::ifaddrmsg>() == IFADDRMSG_LEN);
    assert!(std::mem::offset_of!(libc::ifaddrmsg, ifa_family) == 0);
    assert!(std::mem::offset_of!(libc::ifaddrmsg, ifa_prefixlen) == 1);
    assert!(std::mem::offset_of!(libc::ifaddrmsg, ifa_flags) == 2);
    assert!(std::mem::offset_of!(libc::ifaddrmsg, ifa_index) == 4);
    assert!(size_of::<libc::rtattr>() == RTATTR_HDRLEN);
    assert!(std::mem::offset_of!(libc::rtattr, rta_len) == 0);
    assert!(std::mem::offset_of!(libc::rtattr, rta_type) == 2);
    assert!(std::mem::offset_of!(libc::nlmsgerr, error) == 0);

    assert!(libc::NLMSG_NOOP == NLMSG_NOOP as libc::c_int);
    assert!(libc::NLMSG_ERROR == NLMSG_ERROR as libc::c_int);
    assert!(libc::NLMSG_DONE == NLMSG_DONE as libc::c_int);
    assert!(libc::NLMSG_OVERRUN == NLMSG_OVERRUN as libc::c_int);
    assert!(libc::RTM_NEWLINK == RTM_NEWLINK);
    assert!(libc::RTM_DELLINK == RTM_DELLINK);
    assert!(libc::RTM_GETLINK == RTM_GETLINK);
    assert!(libc::RTM_NEWADDR == RTM_NEWADDR);
    assert!(libc::RTM_DELADDR == RTM_DELADDR);
    assert!(libc::RTM_GETADDR == RTM_GETADDR);
    assert!(libc::NLM_F_REQUEST == NLM_F_REQUEST as libc::c_int);
    assert!(libc::NLM_F_DUMP_INTR == NLM_F_DUMP_INTR as libc::c_int);
    assert!(libc::NLM_F_DUMP == NLM_F_DUMP as libc::c_int);
    assert!(libc::AF_UNSPEC == AF_UNSPEC as libc::c_int);
    assert!(libc::AF_INET == AF_INET as libc::c_int);
    assert!(libc::AF_INET6 == AF_INET6 as libc::c_int);
    assert!(libc::IFF_UP as u32 == IFF_UP);
    assert!(libc::IFF_LOOPBACK as u32 == IFF_LOOPBACK);
    assert!(libc::IFF_RUNNING as u32 == IFF_RUNNING);
    assert!(libc::IFF_LOWER_UP as u32 == IFF_LOWER_UP);
    assert!(libc::IFA_ADDRESS == IFA_ADDRESS);
    assert!(libc::IFA_LOCAL == IFA_LOCAL);
    assert!(libc::IFA_FLAGS == IFA_FLAGS);
    assert!((libc::NLA_TYPE_MASK & 0xffff) == NLA_TYPE_MASK as libc::c_int);
    assert!(libc::IFA_F_DADFAILED == IFA_F_DADFAILED);
    assert!(libc::IFA_F_TENTATIVE == IFA_F_TENTATIVE);
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ParsedMessage {
    pub(super) seq: u32,
    pub(super) dump_intr: bool,
    pub(super) kind: MessageKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum MessageKind {
    NewLink {
        ifindex: u32,
        flags: u32,
    },
    DelLink {
        ifindex: u32,
    },
    NewAddr {
        ifindex: u32,
        addr: IpAddr,
        prefix_len: u8,
        flags: u32,
    },
    DelAddr {
        ifindex: u32,
        addr: IpAddr,
        prefix_len: u8,
    },
    Done {
        /// Positive OS errno if the kernel attached a negative error code to `NLMSG_DONE`.
        error: Option<i32>,
    },
    /// `0` for an ACK; positive OS errno when `nlmsgerr.error < 0`.
    Error(i32),
    Overrun,
}

pub(super) fn encode_link_dump_request(seq: u32) -> [u8; NLMSG_HDRLEN + IFINFOMSG_LEN] {
    let mut buf = [0u8; NLMSG_HDRLEN + IFINFOMSG_LEN];
    write_dump_header(&mut buf, RTM_GETLINK, seq);
    buf
}

pub(super) fn encode_addr_dump_request(seq: u32) -> [u8; NLMSG_HDRLEN + IFADDRMSG_LEN] {
    let mut buf = [0u8; NLMSG_HDRLEN + IFADDRMSG_LEN];
    write_dump_header(&mut buf, RTM_GETADDR, seq);
    buf
}

fn write_dump_header(buf: &mut [u8], msg_type: u16, seq: u32) {
    let len = buf.len() as u32;
    buf[0..4].copy_from_slice(&len.to_ne_bytes());
    buf[4..6].copy_from_slice(&msg_type.to_ne_bytes());
    buf[6..8].copy_from_slice(&(NLM_F_REQUEST | NLM_F_DUMP).to_ne_bytes());
    buf[8..12].copy_from_slice(&seq.to_ne_bytes());
    // nlmsg_pid = 0 and the trailing ifinfomsg / ifaddrmsg stay zeroed (AF_UNSPEC).
}

pub(super) fn parse_datagram(buf: &[u8]) -> impl Iterator<Item = ParsedMessage> + '_ {
    DatagramIter { rest: buf }
}

struct DatagramIter<'a> {
    rest: &'a [u8],
}

impl Iterator for DatagramIter<'_> {
    type Item = ParsedMessage;

    fn next(&mut self) -> Option<Self::Item> {
        while self.rest.len() >= NLMSG_HDRLEN {
            let nlmsg_len = read_u32_ne(self.rest, 0)? as usize;
            let nlmsg_type = read_u16_ne(self.rest, 4)?;
            let nlmsg_flags = read_u16_ne(self.rest, 6)?;
            let nlmsg_seq = read_u32_ne(self.rest, 8)?;
            if nlmsg_len < NLMSG_HDRLEN || nlmsg_len > self.rest.len() {
                self.rest = &[];
                return None;
            }
            let payload = &self.rest[NLMSG_HDRLEN..nlmsg_len];
            self.rest = self.rest.get(align4(nlmsg_len)..).unwrap_or(&[]);

            let dump_intr = (nlmsg_flags & NLM_F_DUMP_INTR) != 0;
            if let Some(kind) = parse_message_kind(nlmsg_type, payload) {
                return Some(ParsedMessage {
                    seq: nlmsg_seq,
                    dump_intr,
                    kind,
                });
            }
        }
        None
    }
}

fn parse_message_kind(msg_type: u16, payload: &[u8]) -> Option<MessageKind> {
    match msg_type {
        NLMSG_NOOP => None,
        NLMSG_OVERRUN => Some(MessageKind::Overrun),
        NLMSG_DONE => {
            let error = read_i32_ne(payload, 0).and_then(neg_errno);
            Some(MessageKind::Done { error })
        }
        NLMSG_ERROR => {
            let raw = read_i32_ne(payload, 0)?;
            Some(MessageKind::Error(neg_errno(raw).unwrap_or(0)))
        }
        RTM_NEWLINK => parse_link(true, payload),
        RTM_DELLINK => parse_link(false, payload),
        RTM_NEWADDR => parse_addr(true, payload),
        RTM_DELADDR => parse_addr(false, payload),
        _ => None,
    }
}

fn parse_link(is_new: bool, payload: &[u8]) -> Option<MessageKind> {
    if payload.len() < IFINFOMSG_LEN {
        return None;
    }
    // Ignore non-AF_UNSPEC notifications (e.g. AF_BRIDGE bridge-port detaches), which share
    // RTM_NEWLINK / RTM_DELLINK but do not represent the interface itself going down or away.
    if payload[0] != AF_UNSPEC {
        return None;
    }
    let ifi_index = read_i32_ne(payload, 4)?;
    let ifindex = u32::try_from(ifi_index).ok().filter(|&idx| idx > 0)?;
    if is_new {
        let flags = read_u32_ne(payload, 8)?;
        Some(MessageKind::NewLink { ifindex, flags })
    } else {
        Some(MessageKind::DelLink { ifindex })
    }
}

fn parse_addr(is_new: bool, payload: &[u8]) -> Option<MessageKind> {
    if payload.len() < IFADDRMSG_LEN {
        return None;
    }
    let family = payload[0];
    if family != AF_INET && family != AF_INET6 {
        return None;
    }
    let prefix_len = payload[1];
    let mut flags = u32::from(payload[2]);
    let ifindex = read_u32_ne(payload, 4)?;
    if ifindex == 0 {
        return None;
    }

    let mut local = None;
    let mut address = None;
    let mut attrs = &payload[IFADDRMSG_LEN..];
    while attrs.len() >= RTATTR_HDRLEN {
        let rta_len = read_u16_ne(attrs, 0)? as usize;
        let rta_type = read_u16_ne(attrs, 2)? & NLA_TYPE_MASK;
        if rta_len < RTATTR_HDRLEN || rta_len > attrs.len() {
            break;
        }
        let value = &attrs[RTATTR_HDRLEN..rta_len];
        match rta_type {
            IFA_LOCAL => {
                if let Some(ip) = parse_ip(family, value) {
                    local = Some(ip);
                }
            }
            IFA_ADDRESS => {
                if let Some(ip) = parse_ip(family, value) {
                    address = Some(ip);
                }
            }
            IFA_FLAGS => {
                if value.len() == 4
                    && let Some(extended) = read_u32_ne(value, 0)
                {
                    flags = extended;
                }
            }
            _ => {}
        }
        attrs = attrs.get(align4(rta_len)..).unwrap_or(&[]);
    }

    // Prefer IFA_LOCAL over IFA_ADDRESS (point-to-point links carry the peer in IFA_ADDRESS).
    let addr = local.or(address)?;
    if is_new {
        Some(MessageKind::NewAddr {
            ifindex,
            addr,
            prefix_len,
            flags,
        })
    } else {
        Some(MessageKind::DelAddr {
            ifindex,
            addr,
            prefix_len,
        })
    }
}

fn parse_ip(family: u8, bytes: &[u8]) -> Option<IpAddr> {
    match family {
        AF_INET => <[u8; 4]>::try_from(bytes)
            .ok()
            .map(|octets| IpAddr::V4(Ipv4Addr::from(octets))),
        AF_INET6 => <[u8; 16]>::try_from(bytes)
            .ok()
            .map(|octets| IpAddr::V6(Ipv6Addr::from(octets))),
        _ => None,
    }
}

fn link_usable(flags: u32) -> bool {
    (flags & IFF_LOOPBACK) == 0 && (flags & LINK_UP_MASK) == LINK_UP_MASK
}

#[derive(Default)]
pub(super) struct NetlinkState {
    links: HashMap<u32, bool>,
    addrs: HashMap<u32, HashSet<(IpAddr, u8)>>,
}

impl NetlinkState {
    pub(super) fn apply(&mut self, msg: MessageKind) {
        match msg {
            MessageKind::NewLink { ifindex, flags } => {
                self.links.insert(ifindex, link_usable(flags));
            }
            MessageKind::DelLink { ifindex } => {
                self.links.remove(&ifindex);
                self.addrs.remove(&ifindex);
            }
            MessageKind::NewAddr {
                ifindex,
                addr,
                prefix_len,
                flags,
            } => {
                if (flags & ADDR_UNUSABLE_FLAGS) != 0 {
                    self.remove_addr(ifindex, addr, prefix_len);
                } else {
                    self.addrs
                        .entry(ifindex)
                        .or_default()
                        .insert((addr, prefix_len));
                }
            }
            MessageKind::DelAddr {
                ifindex,
                addr,
                prefix_len,
            } => {
                self.remove_addr(ifindex, addr, prefix_len);
            }
            MessageKind::Done { .. } | MessageKind::Error(_) | MessageKind::Overrun => {}
        }
    }

    pub(super) fn reachable(&self) -> Reachable {
        let online = self.addrs.iter().any(|(ifindex, addrs)| {
            self.links.get(ifindex).copied().unwrap_or(false)
                && addrs.iter().any(|(ip, _)| usable_ip(*ip))
        });
        if online {
            Reachable::Wifi
        } else {
            Reachable::Offline
        }
    }

    fn remove_addr(&mut self, ifindex: u32, addr: IpAddr, prefix_len: u8) {
        if let Some(set) = self.addrs.get_mut(&ifindex) {
            set.remove(&(addr, prefix_len));
            if set.is_empty() {
                self.addrs.remove(&ifindex);
            }
        }
    }
}

fn align4(len: usize) -> usize {
    len.checked_add(3).map_or(usize::MAX, |n| n & !3)
}

fn neg_errno(raw: i32) -> Option<i32> {
    (raw < 0).then(|| raw.saturating_neg())
}

fn read_u16_ne(buf: &[u8], offset: usize) -> Option<u16> {
    let bytes: [u8; 2] = buf.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_ne_bytes(bytes))
}

fn read_u32_ne(buf: &[u8], offset: usize) -> Option<u32> {
    let bytes: [u8; 4] = buf.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_ne_bytes(bytes))
}

fn read_i32_ne(buf: &[u8], offset: usize) -> Option<i32> {
    let bytes: [u8; NLMSGERR_ERROR_LEN] = buf
        .get(offset..offset + NLMSGERR_ERROR_LEN)?
        .try_into()
        .ok()?;
    Some(i32::from_ne_bytes(bytes))
}

#[cfg(test)]
#[path = "netlink_tests.rs"]
mod tests;
