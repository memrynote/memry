//! Subscribed-calendar links (split from [`super::ics`] at the 600-line
//! ceiling): desktop's `normalizeIcsUrl` and `icsSourceIdForUrl`, so the same
//! pasted link lands on the same source row on every device, through the
//! WHATWG `url` crate as desktop goes through Node's `URL`. A source stored
//! under an id hashed from an older build's string keeps that id: the string
//! only names new subscriptions.

use sha2::{Digest, Sha256};
use url::{Position, Url};

use crate::domain::journal_rules::{js_trim, utf16_len};

/// Desktop's contract caps a link at 4096 UTF-16 units after `trim()`
/// (`packages/contracts/src/calendar-api.ts:136`).
const MAX_URL: usize = 4096;

/// `normalizeIcsUrl`: `input.trim()`, a leading `webcal(s)://` becomes
/// `https://`, then `new URL(..)` with the fragment cleared, http(s) with a
/// host only. The source id hashes this string, so one byte that differs
/// from desktop's is a second source row for the same link.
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
    let mut url = Url::parse(&rewritten).ok()?;
    if !matches!(url.scheme(), "https" | "http") || url.host_str().is_none_or(str::is_empty) {
        return None;
    }
    url.set_fragment(None);
    // `^` is in Node's path percent-encode set and not in the `url` crate's.
    Some(format!(
        "{}{}{}",
        &url[..Position::BeforePath],
        url[Position::BeforePath..Position::AfterPath].replace('^', "%5E"),
        &url[Position::AfterPath..]
    ))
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
            (
                "https://\u{645}\u{62b}\u{627}\u{644}.com/",
                Some("https://xn--mgbh0fb.com/"),
            ),
            (
                "https://\u{13e3}\u{13b3}\u{13a9}.com/",
                Some("https://xn--f9dt7l.com/"),
            ),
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
}
