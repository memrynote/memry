//! Subscribed-calendar links (split from [`super::ics`] at the 600-line
//! ceiling): desktop's `normalizeIcsUrl` and `icsSourceIdForUrl`, so the same
//! pasted link lands on the same source row on every device. A source stored
//! under an id hashed from an older build's string keeps that id: the string
//! only names new subscriptions.

mod idna;
mod url_host;

use sha2::{Digest, Sha256};

use crate::domain::journal_rules::{js_trim, utf16_len};

/// Desktop's contract caps a link at 4096 UTF-16 units after `trim()`
/// (`packages/contracts/src/calendar-api.ts:136`); the cap also bounds
/// Punycode, which is quadratic in a label's length.
const MAX_URL: usize = 4096;

/// WHATWG percent-encode sets, beyond C0 controls and bytes above `~`.
const SPECIAL_QUERY: &[u8] = b" \"#<>'";
const PATH: &[u8] = b" \"#<>?^`{}";
const USERINFO: &[u8] = b" \"#<>?^`{}/:;=@[\\]|";

/// `normalizeIcsUrl`: `input.trim()`, a leading `webcal(s)://` becomes
/// `https://`, then `new URL(..)` with the fragment cleared, http(s) only.
/// Below is the WHATWG URL parser and serializer for those two schemes,
/// written out because the `url` crate is not in the iOS build: the source id
/// hashes this string, so one byte that differs from desktop's is a second
/// source row for the same link.
pub fn normalize_url(input: &str) -> Option<String> {
    let trimmed = js_trim(input);
    if utf16_len(trimmed) > MAX_URL {
        return None;
    }
    let rewritten = ["webcals://", "webcal://"]
        .iter()
        .find(|prefix| {
            trimmed
                .get(..prefix.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
        })
        .map(|prefix| format!("https://{}", &trimmed[prefix.len()..]))
        .unwrap_or_else(|| trimmed.to_owned());
    // C0 controls and spaces go from both ends, tabs and newlines from anywhere.
    let url: String = rewritten
        .trim_matches(|c: char| c <= ' ')
        .chars()
        .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
        .collect();
    let (scheme, rest) = url.split_once(':')?;
    let mut scheme_chars = scheme.chars();
    if !scheme_chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        || !scheme_chars.all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    {
        return None;
    }
    let scheme = scheme.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "https" => 443,
        "http" => 80,
        _ => return None,
    };
    // A special scheme skips every slash after the `:`; the fragment is cleared.
    let rest = rest.trim_start_matches(['/', '\\']);
    let rest = rest.split('#').next().unwrap_or(rest);
    let (authority, tail) = rest.split_at(rest.find(['/', '\\', '?']).unwrap_or(rest.len()));
    let (userinfo, host_port) = match authority.rsplit_once('@') {
        Some((credentials, host_port)) => (serialize_userinfo(credentials), host_port),
        None => (String::new(), authority),
    };
    let (host, port) = split_port(host_port);
    if host.is_empty() {
        return None;
    }
    let host = url_host::parse(host)?;
    let port = port.map_or(Some(None), parse_port)?;
    let port = port
        .filter(|port| *port != default_port)
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let (path, query) = match tail.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (tail, None),
    };
    let mut out = format!("{scheme}://{userinfo}{host}{port}{}", resolve_path(path));
    if let Some(query) = query {
        out.push('?');
        out.push_str(&percent_encode(query, SPECIAL_QUERY));
    }
    Some(out)
}

/// Everything before the last `@`: the username up to the first `:`, the
/// password after it, `user:pass@` only when either is non-empty.
fn serialize_userinfo(credentials: &str) -> String {
    let (username, password) = credentials.split_once(':').unwrap_or((credentials, ""));
    let (username, password) = (
        percent_encode(username, USERINFO),
        percent_encode(password, USERINFO),
    );
    match (username.is_empty(), password.is_empty()) {
        (true, true) => String::new(),
        (_, true) => format!("{username}@"),
        _ => format!("{username}:{password}@"),
    }
}

/// The port starts at the first `:` outside an IPv6 literal's brackets.
fn split_port(host_port: &str) -> (&str, Option<&str>) {
    let mut in_brackets = false;
    for (at, byte) in host_port.bytes().enumerate() {
        match byte {
            b'[' => in_brackets = true,
            b']' => in_brackets = false,
            b':' if !in_brackets => return (&host_port[..at], Some(&host_port[at + 1..])),
            _ => {}
        }
    }
    (host_port, None)
}

/// `None` refuses the URL; `Some(None)` is an empty port, which is dropped.
/// Leading zeros are fine (`:0443` is 443).
fn parse_port(text: &str) -> Option<Option<u16>> {
    if text.is_empty() {
        return Some(None);
    }
    if !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port = text.bytes().try_fold(0u32, |port, digit| {
        let port = port * 10 + u32::from(digit - b'0');
        (port <= u32::from(u16::MAX)).then_some(port)
    })?;
    u16::try_from(port).ok().map(Some)
}

/// The path state: `/` and `\` separate segments, `.` and `..` (also written
/// `%2e`) resolve, and one at the end leaves an empty last segment.
fn resolve_path(path: &str) -> String {
    let body = path.strip_prefix(['/', '\\']).unwrap_or(path);
    let pieces: Vec<&str> = body.split(['/', '\\']).collect();
    let mut segments: Vec<String> = Vec::with_capacity(pieces.len());
    for (index, piece) in pieces.iter().enumerate() {
        let at_end = index + 1 == pieces.len();
        let segment = percent_encode(piece, PATH);
        let lower = segment.to_ascii_lowercase();
        if matches!(lower.as_str(), ".." | ".%2e" | "%2e." | "%2e%2e") {
            segments.pop();
            if at_end {
                segments.push(String::new());
            }
        } else if matches!(lower.as_str(), "." | "%2e") {
            if at_end {
                segments.push(String::new());
            }
        } else {
            segments.push(segment);
        }
    }
    segments
        .iter()
        .map(|segment| format!("/{segment}"))
        .collect()
}

/// UTF-8 percent-encoding: C0 controls, bytes above `~` and the set's own
/// bytes; an existing `%XX` stays.
fn percent_encode(text: &str, set: &[u8]) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if !(0x20..=0x7E).contains(&byte) || set.contains(&byte) {
            out.push_str(&format!("%{byte:02X}"));
        } else {
            out.push(char::from(byte));
        }
    }
    out
}

/// `icsSourceIdForUrl`.
pub fn source_id(normalized_url: &str) -> String {
    let digest = hex::encode(Sha256::digest(normalized_url.as_bytes()));
    format!("ics-calendar:{}", &digest[..32])
}

pub(super) fn host(url: &str) -> String {
    url.split_once("://")
        .map(|(_, rest)| {
            rest.split(['/', '?', ':'])
                .next()
                .unwrap_or(rest)
                .to_owned()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_normalise_like_whatwg() {
        assert_eq!(
            normalize_url("webcal://Example.com/cal.ics").as_deref(),
            Some("https://example.com/cal.ics")
        );
        assert_eq!(
            normalize_url(" HTTPS://example.com:443 ").as_deref(),
            Some("https://example.com/")
        );
        assert_eq!(
            normalize_url("http://example.com:8080/a?b=c#frag").as_deref(),
            Some("http://example.com:8080/a?b=c")
        );
        assert_eq!(normalize_url("ftp://example.com/x"), None);
        assert_eq!(normalize_url("not a url"), None);
        assert_eq!(
            source_id("https://example.com/cal.ics").len(),
            "ics-calendar:".len() + 32
        );
    }

    /// Each expected value is desktop's `normalizeIcsUrl` (`ics-feed.ts:41-53`)
    /// run in Node 24: a byte that differs is a second source row for the
    /// same pasted link.
    #[test]
    fn urls_normalise_as_desktop_does() {
        let cases: &[(&str, Option<&str>)] = &[
            // Dot segments, backslashes, `./` and `//`.
            (
                "https://example.com/a/../b.ics",
                Some("https://example.com/b.ics"),
            ),
            (
                "https://example.com\\a\\b.ics",
                Some("https://example.com/a/b.ics"),
            ),
            (
                "https://example.com/a/./b/.//c",
                Some("https://example.com/a/b//c"),
            ),
            (
                "https://example.com/a/%2e%2E/b",
                Some("https://example.com/b"),
            ),
            ("https://example.com/a/..", Some("https://example.com/")),
            ("https://example.com/a/.", Some("https://example.com/a/")),
            // Tab, CR and LF anywhere; C0 and space at either end.
            ("https://exa\tmple.com/x", Some("https://example.com/x")),
            ("  https://example.com/x\n", Some("https://example.com/x")),
            ("https://example.com/x\u{0}", Some("https://example.com/x")),
            ("\u{1}https://example.com/", Some("https://example.com/")),
            // Slashes after the scheme.
            ("https:example.com/x", Some("https://example.com/x")),
            ("https:///example.com/x", Some("https://example.com/x")),
            ("webcal:x.com", None),
            ("https:///", None),
            // Ports.
            ("https://example.com:0443/x", Some("https://example.com/x")),
            ("http://example.com:080/x", Some("http://example.com/x")),
            ("https://example.com:/x", Some("https://example.com/x")),
            (
                "https://example.com:65535/",
                Some("https://example.com:65535/"),
            ),
            ("https://example.com:65536/", None),
            ("https://example.com:99999/x", None),
            ("https://example.com:+1/", None),
            ("https://example.com:1a/", None),
            // Forbidden host code points and percent-decoding of the host.
            ("https://exa<mple.com/x", None),
            ("https://exa mple.com/", None),
            ("https://a|b.com/", None),
            ("https://a%00b.com/", None),
            ("https://ex%2fample.com/", None),
            ("https://ex%41mple.com/", Some("https://example.com/")),
            ("http://a;b.com/", Some("http://a;b.com/")),
            ("https://a..b/", Some("https://a..b/")),
            ("https://a.b./", Some("https://a.b./")),
            // IPv4 in every form `new URL` reads.
            ("https://127.1/x", Some("https://127.0.0.1/x")),
            ("https://0x7f.1/x", Some("https://127.0.0.1/x")),
            ("https://010.0.0.1/x", Some("https://8.0.0.1/x")),
            ("https://1.2.3/x", Some("https://1.2.0.3/x")),
            ("https://1.2.3.4./x", Some("https://1.2.3.4/x")),
            ("https://4294967295/x", Some("https://255.255.255.255/x")),
            ("https://4294967296/x", None),
            ("https://256.0.0.1/x", None),
            ("https://1.2.3.4.5/x", None),
            ("https://1..2/x", None),
            ("https://foo.1/x", None),
            ("https://foo.0x/x", None),
            ("https://foo.09/x", None),
            // IPv6.
            ("https://[::1]:8080/x", Some("https://[::1]:8080/x")),
            ("https://[0:0:0:0:0:0:0:1]/x", Some("https://[::1]/x")),
            ("https://[2001:DB8::0:1]/", Some("https://[2001:db8::1]/")),
            (
                "https://[::ffff:192.168.0.1]/",
                Some("https://[::ffff:c0a8:1]/"),
            ),
            ("https://[1:0:0:2:0:0:0:3]/", Some("https://[1:0:0:2::3]/")),
            ("https://[::1/x", None),
            // Userinfo.
            ("https://a@b@c.com/x", Some("https://a%40b@c.com/x")),
            ("https://:pw@c.com/x", Some("https://:pw@c.com/x")),
            ("https://user:@c.com/x", Some("https://user@c.com/x")),
            ("https://@c.com/x", Some("https://c.com/x")),
            (
                "https://u s:p<w@c.com/x",
                Some("https://u%20s:p%3Cw@c.com/x"),
            ),
            // Path and query percent-encode sets.
            ("https://example.com/a^b", Some("https://example.com/a%5Eb")),
            (
                "https://example.com/{}`|",
                Some("https://example.com/%7B%7D%60|"),
            ),
            (
                "https://example.com/\u{7f}",
                Some("https://example.com/%7F"),
            ),
            (
                "https://example.com/%zz/%41",
                Some("https://example.com/%zz/%41"),
            ),
            (
                "https://example.com/\u{fc}?\u{fc}",
                Some("https://example.com/%C3%BC?%C3%BC"),
            ),
            (
                "https://example.com/x?a b<'\"#f",
                Some("https://example.com/x?a%20b%3C%27%22"),
            ),
            ("https://example.com/x?", Some("https://example.com/x?")),
            ("https://example.com/x#", Some("https://example.com/x")),
            ("https://example.com?q", Some("https://example.com/?q")),
            (
                "https://example.com/a?b#c?d",
                Some("https://example.com/a?b"),
            ),
            ("WEBCALS://x.com", Some("https://x.com/")),
            // Internationalised hosts.
            (
                "https://m\u{fc}nchen.de/cal.ics",
                Some("https://xn--mnchen-3ya.de/cal.ics"),
            ),
            (
                "https://M\u{dc}NCHEN.de/",
                Some("https://xn--mnchen-3ya.de/"),
            ),
            ("https://stra\u{df}e.de/", Some("https://xn--strae-oqa.de/")),
            (
                "https://\u{3b1}\u{3b2}\u{3b3}.gr/",
                Some("https://xn--mxacd.gr/"),
            ),
            (
                "https://\u{391}\u{392}\u{393}.gr/",
                Some("https://xn--mxacd.gr/"),
            ),
            ("https://\u{131}i.com/", Some("https://xn--i-eka.com/")),
            ("https://\u{130}.com/", Some("https://xn--i-9bb.com/")),
            (
                "https://\u{43f}\u{440}\u{438}\u{43c}\u{435}\u{440}.\u{440}\u{444}/",
                Some("https://xn--e1afmkfd.xn--p1ai/"),
            ),
            (
                "https://\u{4f8b}\u{5b50}.\u{4e2d}\u{56fd}/",
                Some("https://xn--fsqu00a.xn--fiqs8s/"),
            ),
            (
                "https://\u{4f8b}\u{3048}\u{3002}jp/",
                Some("https://xn--r8jz45g.jp/"),
            ),
            ("https://\u{fb00}.com/", Some("https://ff.com/")),
            ("https://\u{24b6}.com/", Some("https://a.com/")),
            (
                "https://xn--mnchen-3ya.de/",
                Some("https://xn--mnchen-3ya.de/"),
            ),
            (
                "https://XN--MNCHEN-3YA.de/",
                Some("https://xn--mnchen-3ya.de/"),
            ),
            ("https://xn--ls8h.la/", Some("https://xn--ls8h.la/")),
            ("https://xn--mgbh0fb.com/", Some("https://xn--mgbh0fb.com/")),
            ("https://xn--abc-.de/", None),
            ("https://xn--a.de/", None),
            ("https://a\u{200d}b.com/", None),
            ("https://\u{301}a.com/", None),
        ];
        for (input, expected) in cases {
            assert_eq!(normalize_url(input).as_deref(), *expected, "{input:?}");
        }
    }

    #[test]
    fn links_past_the_contract_cap_are_refused() {
        let host: String = ('\u{4e00}'..).take(1000).collect();
        let at_cap = format!("https://{host}.com/{}", "a".repeat(MAX_URL - 1013));
        assert_eq!(utf16_len(&at_cap), MAX_URL);
        assert!(normalize_url(&at_cap).is_some_and(|url| url.starts_with("https://xn--")));
        assert_eq!(normalize_url(&format!("{at_cap}a")), None);
    }

    /// Hosts desktop accepts that this parser refuses rather than guess: UTS 46
    /// checks right-to-left labels against the Bidi rule and maps Cherokee by
    /// case folding, and neither table is in this crate. Desktop's answers:
    /// `xn--mgbh0fb.com` and `xn--f9dt7l.com`.
    #[test]
    fn hosts_without_a_sure_mapping_are_refused() {
        assert_eq!(
            normalize_url("https://\u{645}\u{62b}\u{627}\u{644}.com/"),
            None
        );
        assert_eq!(normalize_url("https://\u{13e3}\u{13b3}\u{13a9}.com/"), None);
    }
}
