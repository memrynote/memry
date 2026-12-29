use serde::{Deserialize, Serialize};
use url::{Host, Url};

use super::private_connection::ConnectionError;

const CONNECT: &str = "memry://connect?origin=";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct ServerIdentity {
    pub origin: String,
    pub instance_id: String,
    pub generation: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum IdentityChange {
    WrongOrigin,
    Replaced,
    Restored,
}

impl ServerIdentity {
    pub(super) fn validate(&self) -> bool {
        canonical_origin(&self.origin) && uuid_v4(&self.instance_id) && uuid_v4(&self.generation)
    }

    pub(super) fn check(&self, observed: &Self) -> Result<(), IdentityChange> {
        if self.origin != observed.origin {
            Err(IdentityChange::WrongOrigin)
        } else if self.instance_id != observed.instance_id {
            Err(IdentityChange::Replaced)
        } else if self.generation != observed.generation {
            Err(IdentityChange::Restored)
        } else {
            Ok(())
        }
    }
}

pub(super) fn uuid_v4(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes[14] == b'4'
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(b),
        })
}

fn canonical_origin(input: &str) -> bool {
    if input.len() > 300 || !input.starts_with("https://") {
        return false;
    }
    let Ok(url) = Url::parse(input) else {
        return false;
    };
    if url.origin().ascii_serialization() != input || url.port() == Some(0) {
        return false;
    }
    match url.host() {
        Some(Host::Domain(host)) => {
            host.len() <= 253
                && host.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                })
        }
        Some(Host::Ipv4(_) | Host::Ipv6(_)) => true,
        None => false,
    }
}

pub(super) fn proposed_origin(input: &str) -> Result<String, ConnectionError> {
    if canonical_origin(input) {
        return Ok(input.to_owned());
    }
    let encoded = input
        .strip_prefix(CONNECT)
        .filter(|_| input.len() <= 1024)
        .ok_or(ConnectionError::InvalidProposal)?;
    let mut decoded = Vec::with_capacity(encoded.len());
    let mut remaining = encoded.as_bytes();
    while let Some((&byte, rest)) = remaining.split_first() {
        if byte == b'%' {
            let [hi, lo, tail @ ..] = rest else {
                return Err(ConnectionError::InvalidProposal);
            };
            let nibble = |b| match b {
                b'0'..=b'9' => Ok(b - b'0'),
                b'A'..=b'F' => Ok(b - b'A' + 10),
                _ => Err(ConnectionError::InvalidProposal),
            };
            let byte = nibble(*hi)? * 16 + nibble(*lo)?;
            if unescaped(byte) {
                return Err(ConnectionError::InvalidProposal);
            }
            decoded.push(byte);
            remaining = tail;
        } else if unescaped(byte) {
            decoded.push(byte);
            remaining = rest;
        } else {
            return Err(ConnectionError::InvalidProposal);
        }
    }
    String::from_utf8(decoded)
        .ok()
        .filter(|origin| canonical_origin(origin))
        .ok_or(ConnectionError::InvalidProposal)
}

fn unescaped(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b)
}
