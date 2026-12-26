use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use super::*;

const AF_BRIDGE: u8 = 7;
const HEALTHY: u32 = IFF_UP | IFF_LOWER_UP | IFF_RUNNING;

fn push_nlmsg(out: &mut Vec<u8>, msg_type: u16, flags: u16, seq: u32, payload: &[u8]) {
    let len = (NLMSG_HDRLEN + payload.len()) as u32;
    out.extend_from_slice(&len.to_ne_bytes());
    out.extend_from_slice(&msg_type.to_ne_bytes());
    out.extend_from_slice(&flags.to_ne_bytes());
    out.extend_from_slice(&seq.to_ne_bytes());
    out.extend_from_slice(&0u32.to_ne_bytes());
    out.extend_from_slice(payload);
    let pad = align4(out.len()) - out.len();
    out.resize(out.len() + pad, 0);
}

fn push_rta(out: &mut Vec<u8>, rta_type: u16, value: &[u8]) {
    let len = (RTATTR_HDRLEN + value.len()) as u16;
    out.extend_from_slice(&len.to_ne_bytes());
    out.extend_from_slice(&rta_type.to_ne_bytes());
    out.extend_from_slice(value);
    let pad = align4(out.len()) - out.len();
    out.resize(out.len() + pad, 0);
}

fn link_payload(family: u8, ifindex: i32, flags: u32) -> Vec<u8> {
    let mut payload = vec![0u8; IFINFOMSG_LEN];
    payload[0] = family;
    payload[4..8].copy_from_slice(&ifindex.to_ne_bytes());
    payload[8..12].copy_from_slice(&flags.to_ne_bytes());
    payload
}

fn addr_payload(
    family: u8,
    prefix_len: u8,
    ifa_flags: u8,
    ifindex: u32,
    attrs: &[(u16, &[u8])],
) -> Vec<u8> {
    let mut payload = vec![0u8; IFADDRMSG_LEN];
    payload[0] = family;
    payload[1] = prefix_len;
    payload[2] = ifa_flags;
    payload[4..8].copy_from_slice(&ifindex.to_ne_bytes());
    for &(rta_type, value) in attrs {
        push_rta(&mut payload, rta_type, value);
    }
    payload
}

fn apply_nlmsg(state: &mut NetlinkState, msg_type: u16, payload: &[u8]) {
    let mut dgram = Vec::new();
    push_nlmsg(&mut dgram, msg_type, 0, 0, payload);
    for msg in parse_datagram(&dgram) {
        state.apply(msg.kind);
    }
}

fn apply_link(state: &mut NetlinkState, ifindex: i32, flags: u32) {
    apply_nlmsg(state, RTM_NEWLINK, &link_payload(AF_UNSPEC, ifindex, flags));
}

#[test]
fn link_usable_requires_up_lower_up_running_and_not_loopback() {
    assert!(link_usable(HEALTHY));
    assert!(!link_usable(HEALTHY | IFF_LOOPBACK));
    assert!(!link_usable(IFF_LOWER_UP | IFF_RUNNING));
    assert!(!link_usable(IFF_UP | IFF_RUNNING));
    assert!(!link_usable(IFF_UP | IFF_LOWER_UP));
    assert!(!link_usable(0));
}

#[test]
fn static_address_goes_offline_when_link_drops_or_loses_carrier_and_recovers() {
    let mut state = NetlinkState::default();
    let ip = Ipv4Addr::new(10, 77, 0, 2).octets();

    apply_link(&mut state, 2, HEALTHY);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET, 24, 0, 2, &[(IFA_ADDRESS, &ip), (IFA_LOCAL, &ip)]),
    );
    assert_eq!(state.reachable(), Reachable::Wifi);

    // Admin down: static IPv4 stays assigned, no RTM_DELADDR arrives.
    apply_link(&mut state, 2, 0);
    assert_eq!(state.reachable(), Reachable::Offline);

    // Admin up again.
    apply_link(&mut state, 2, HEALTHY);
    assert_eq!(state.reachable(), Reachable::Wifi);

    // Carrier off: IFF_UP stays set, IFF_LOWER_UP and IFF_RUNNING clear.
    apply_link(&mut state, 2, IFF_UP);
    assert_eq!(state.reachable(), Reachable::Offline);

    // Carrier back on.
    apply_link(&mut state, 2, HEALTHY);
    assert_eq!(state.reachable(), Reachable::Wifi);
}

#[test]
fn address_before_link_and_link_starting_down_stay_offline_until_link_is_up() {
    let mut state = NetlinkState::default();
    let ip = Ipv4Addr::new(192, 168, 1, 10).octets();

    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET, 24, 0, 2, &[(IFA_LOCAL, &ip)]),
    );
    assert_eq!(state.reachable(), Reachable::Offline);

    apply_link(&mut state, 2, 0);
    assert_eq!(state.reachable(), Reachable::Offline);

    apply_link(&mut state, 2, HEALTHY);
    assert_eq!(state.reachable(), Reachable::Wifi);
}

#[test]
fn interfaces_are_evaluated_independently_and_loopback_never_counts() {
    let mut state = NetlinkState::default();
    let lo_ip = Ipv4Addr::new(10, 0, 0, 1).octets();
    let ll_v6 = Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 1).octets();
    let global_v4 = Ipv4Addr::new(10, 0, 0, 2).octets();

    // Loopback stays offline even if it holds a non-127 address.
    apply_link(&mut state, 1, HEALTHY | IFF_LOOPBACK);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET, 32, 0, 1, &[(IFA_LOCAL, &lo_ip)]),
    );
    // eth0 is up with only link-local IPv6.
    apply_link(&mut state, 2, HEALTHY);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET6, 64, 0, 2, &[(IFA_ADDRESS, &ll_v6)]),
    );
    // eth1 is down with a global IPv4 address.
    apply_link(&mut state, 3, 0);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET, 24, 0, 3, &[(IFA_LOCAL, &global_v4)]),
    );
    assert_eq!(state.reachable(), Reachable::Offline);

    apply_link(&mut state, 3, HEALTHY);
    assert_eq!(state.reachable(), Reachable::Wifi);
}

#[test]
fn dellink_clears_link_and_addresses_while_bridge_messages_are_ignored() {
    let mut state = NetlinkState::default();
    let ip = Ipv4Addr::new(10, 0, 0, 2).octets();

    apply_link(&mut state, 2, HEALTHY);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET, 24, 0, 2, &[(IFA_LOCAL, &ip)]),
    );
    assert_eq!(state.reachable(), Reachable::Wifi);

    // AF_BRIDGE notifications must not alter interface state or delete addresses.
    apply_nlmsg(&mut state, RTM_NEWLINK, &link_payload(AF_BRIDGE, 2, 0));
    apply_nlmsg(&mut state, RTM_DELLINK, &link_payload(AF_BRIDGE, 2, 0));
    assert_eq!(state.reachable(), Reachable::Wifi);

    // Real AF_UNSPEC RTM_DELLINK drops both link and addresses.
    apply_nlmsg(&mut state, RTM_DELLINK, &link_payload(AF_UNSPEC, 2, 0));
    assert_eq!(state.reachable(), Reachable::Offline);

    // Reusing the same ifindex without RTM_NEWADDR must stay offline.
    apply_link(&mut state, 2, HEALTHY);
    assert_eq!(state.reachable(), Reachable::Offline);
}

#[test]
fn point_to_point_prefers_ifa_local_and_ipv6_falls_back_to_ifa_address() {
    let mut state = NetlinkState::default();
    let peer_global = Ipv4Addr::new(10, 9, 0, 1).octets();
    let local_link_local = Ipv4Addr::new(169, 254, 1, 2).octets();
    let peer_link_local = Ipv4Addr::new(169, 254, 1, 1).octets();
    let local_global = Ipv4Addr::new(10, 9, 0, 2).octets();
    let v6_global = Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1).octets();

    apply_link(&mut state, 3, HEALTHY);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(
            AF_INET,
            32,
            0,
            3,
            &[(IFA_ADDRESS, &peer_global), (IFA_LOCAL, &local_link_local)],
        ),
    );
    assert_eq!(state.reachable(), Reachable::Offline);

    // High NLA flag bits on rta_type must be masked off.
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(
            AF_INET,
            32,
            0,
            3,
            &[
                (IFA_ADDRESS, &peer_link_local),
                (0x4000 | IFA_LOCAL, &local_global),
            ],
        ),
    );
    assert_eq!(state.reachable(), Reachable::Wifi);

    apply_nlmsg(
        &mut state,
        RTM_DELADDR,
        &addr_payload(AF_INET, 32, 0, 3, &[(IFA_LOCAL, &local_global)]),
    );
    assert_eq!(state.reachable(), Reachable::Offline);

    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET6, 64, 0, 3, &[(IFA_ADDRESS, &v6_global)]),
    );
    assert_eq!(state.reachable(), Reachable::Wifi);

    apply_nlmsg(
        &mut state,
        RTM_DELADDR,
        &addr_payload(AF_INET6, 64, 0, 3, &[(IFA_ADDRESS, &v6_global)]),
    );
    assert_eq!(state.reachable(), Reachable::Offline);
}

#[test]
fn tentative_and_dadfailed_addresses_wait_for_dad_completion() {
    let mut state = NetlinkState::default();
    let v6 = Ipv6Addr::new(0x2a02, 1, 0, 0, 0, 0, 0, 5).octets();

    apply_link(&mut state, 2, HEALTHY);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(
            AF_INET6,
            64,
            IFA_F_TENTATIVE as u8,
            2,
            &[(IFA_ADDRESS, &v6)],
        ),
    );
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(
            AF_INET6,
            64,
            0,
            2,
            &[
                (IFA_ADDRESS, &v6),
                (IFA_FLAGS, &IFA_F_DADFAILED.to_ne_bytes()),
            ],
        ),
    );
    assert_eq!(state.reachable(), Reachable::Offline);

    // DAD completes: kernel sends RTM_NEWADDR without tentative/dadfailed flags.
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(
            AF_INET6,
            64,
            0,
            2,
            &[(IFA_ADDRESS, &v6), (IFA_FLAGS, &0u32.to_ne_bytes())],
        ),
    );
    assert_eq!(state.reachable(), Reachable::Wifi);

    // A later tentative update removes the address again until DAD finishes.
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(
            AF_INET6,
            64,
            0,
            2,
            &[
                (IFA_ADDRESS, &v6),
                (IFA_FLAGS, &IFA_F_TENTATIVE.to_ne_bytes()),
            ],
        ),
    );
    assert_eq!(state.reachable(), Reachable::Offline);
}

#[test]
fn secondary_prefix_lengths_for_same_ip_are_tracked_separately() {
    let mut state = NetlinkState::default();
    let ip = Ipv4Addr::new(10, 0, 0, 5).octets();

    apply_link(&mut state, 2, HEALTHY);
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET, 24, 0, 2, &[(IFA_LOCAL, &ip)]),
    );
    apply_nlmsg(
        &mut state,
        RTM_NEWADDR,
        &addr_payload(AF_INET, 32, 0, 2, &[(IFA_LOCAL, &ip)]),
    );
    assert_eq!(state.reachable(), Reachable::Wifi);

    apply_nlmsg(
        &mut state,
        RTM_DELADDR,
        &addr_payload(AF_INET, 24, 0, 2, &[(IFA_LOCAL, &ip)]),
    );
    assert_eq!(state.reachable(), Reachable::Wifi);

    apply_nlmsg(
        &mut state,
        RTM_DELADDR,
        &addr_payload(AF_INET, 32, 0, 2, &[(IFA_LOCAL, &ip)]),
    );
    assert_eq!(state.reachable(), Reachable::Offline);
}

#[test]
fn multi_message_datagram_parses_control_messages_flags_and_unpadded_tail() {
    let mut dgram = Vec::new();
    push_nlmsg(&mut dgram, NLMSG_NOOP, 0, 1, &[]);
    push_nlmsg(
        &mut dgram,
        RTM_NEWLINK,
        NLM_F_DUMP_INTR,
        7,
        &link_payload(AF_UNSPEC, 2, IFF_UP),
    );
    push_nlmsg(&mut dgram, NLMSG_OVERRUN, 0, 0, &[]);
    push_nlmsg(&mut dgram, NLMSG_ERROR, 0, 7, &0i32.to_ne_bytes());
    push_nlmsg(&mut dgram, NLMSG_ERROR, 0, 7, &(-13i32).to_ne_bytes());
    push_nlmsg(
        &mut dgram,
        NLMSG_DONE,
        NLM_F_DUMP_INTR,
        7,
        &(-12i32).to_ne_bytes(),
    );
    // Append an unpadded final NLMSG_DONE (18 bytes, not 4-byte aligned) to prove no panic.
    let unpadded_len = (NLMSG_HDRLEN + 2) as u32;
    dgram.extend_from_slice(&unpadded_len.to_ne_bytes());
    dgram.extend_from_slice(&NLMSG_DONE.to_ne_bytes());
    dgram.extend_from_slice(&0u16.to_ne_bytes());
    dgram.extend_from_slice(&8u32.to_ne_bytes());
    dgram.extend_from_slice(&0u32.to_ne_bytes());
    dgram.extend_from_slice(&[0u8; 2]);

    let parsed: Vec<_> = parse_datagram(&dgram).collect();
    assert_eq!(
        parsed,
        vec![
            ParsedMessage {
                seq: 7,
                dump_intr: true,
                kind: MessageKind::NewLink {
                    ifindex: 2,
                    flags: IFF_UP,
                },
            },
            ParsedMessage {
                seq: 0,
                dump_intr: false,
                kind: MessageKind::Overrun,
            },
            ParsedMessage {
                seq: 7,
                dump_intr: false,
                kind: MessageKind::Error(0),
            },
            ParsedMessage {
                seq: 7,
                dump_intr: false,
                kind: MessageKind::Error(13),
            },
            ParsedMessage {
                seq: 7,
                dump_intr: true,
                kind: MessageKind::Done { error: Some(12) },
            },
            ParsedMessage {
                seq: 8,
                dump_intr: false,
                kind: MessageKind::Done { error: None },
            },
        ]
    );
}

#[test]
fn malformed_and_truncated_datagrams_fail_closed_without_panicking() {
    let cases: &[&[u8]] = &[
        &[],
        &[0u8; 15],
        &[0u8; 16],                                         // nlmsg_len == 0
        &[8, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // nlmsg_len < 16
        &[0xff; 20],                                        // nlmsg_len == u32::MAX
    ];
    for case in cases {
        assert!(parse_datagram(case).next().is_none());
    }

    let mut dgram = Vec::new();
    push_nlmsg(&mut dgram, RTM_NEWLINK, 0, 1, &[0u8; 4]);
    push_nlmsg(
        &mut dgram,
        RTM_NEWLINK,
        0,
        1,
        &link_payload(AF_UNSPEC, 0, IFF_UP),
    );
    push_nlmsg(
        &mut dgram,
        RTM_NEWLINK,
        0,
        1,
        &link_payload(AF_UNSPEC, -1, IFF_UP),
    );
    push_nlmsg(&mut dgram, RTM_NEWADDR, 0, 1, &[0u8; 4]);
    push_nlmsg(&mut dgram, NLMSG_ERROR, 0, 1, &[0u8; 2]);
    push_nlmsg(&mut dgram, NLMSG_ERROR, 0, 1, &i32::MIN.to_ne_bytes());

    let mut bad_addr = vec![0u8; IFADDRMSG_LEN];
    bad_addr[0] = AF_INET;
    bad_addr[4..8].copy_from_slice(&2u32.to_ne_bytes());
    push_rta(&mut bad_addr, IFA_LOCAL, &[10, 0, 0]); // 3 bytes, invalid IPv4
    bad_addr.extend_from_slice(&2u16.to_ne_bytes()); // rta_len < 4
    bad_addr.extend_from_slice(&IFA_ADDRESS.to_ne_bytes());
    push_nlmsg(&mut dgram, RTM_NEWADDR, 0, 1, &bad_addr);

    let parsed: Vec<_> = parse_datagram(&dgram).collect();
    assert_eq!(
        parsed,
        vec![ParsedMessage {
            seq: 1,
            dump_intr: false,
            kind: MessageKind::Error(i32::MAX),
        }]
    );
}

#[test]
fn dump_request_encoding_matches_linux_uapi() {
    let link = encode_link_dump_request(42);
    assert_eq!(link.len(), 32);
    assert_eq!(read_u32_ne(&link, 0), Some(32));
    assert_eq!(read_u16_ne(&link, 4), Some(RTM_GETLINK));
    assert_eq!(read_u16_ne(&link, 6), Some(NLM_F_REQUEST | NLM_F_DUMP));
    assert_eq!(read_u32_ne(&link, 8), Some(42));
    assert_eq!(read_u32_ne(&link, 12), Some(0));
    assert!(link[16..].iter().all(|&b| b == 0));

    let addr = encode_addr_dump_request(99);
    assert_eq!(addr.len(), 24);
    assert_eq!(read_u32_ne(&addr, 0), Some(24));
    assert_eq!(read_u16_ne(&addr, 4), Some(RTM_GETADDR));
    assert_eq!(read_u16_ne(&addr, 6), Some(NLM_F_REQUEST | NLM_F_DUMP));
    assert_eq!(read_u32_ne(&addr, 8), Some(99));
    assert_eq!(read_u32_ne(&addr, 12), Some(0));
    assert!(addr[16..].iter().all(|&b| b == 0));
}

#[test]
fn addr_flags_parsing_supports_extended_ipv4_and_ipv6_attributes() {
    let ip = Ipv4Addr::new(198, 51, 100, 7).octets();
    let mut dgram = Vec::new();
    push_nlmsg(
        &mut dgram,
        RTM_NEWADDR,
        0,
        5,
        &addr_payload(
            AF_INET,
            24,
            0,
            4,
            &[(IFA_LOCAL, &ip), (IFA_FLAGS, &0x0000_0080u32.to_ne_bytes())],
        ),
    );
    let parsed: Vec<_> = parse_datagram(&dgram).collect();
    assert_eq!(
        parsed,
        vec![ParsedMessage {
            seq: 5,
            dump_intr: false,
            kind: MessageKind::NewAddr {
                ifindex: 4,
                addr: IpAddr::V4(Ipv4Addr::new(198, 51, 100, 7)),
                prefix_len: 24,
                flags: 0x80,
            },
        }]
    );
}
