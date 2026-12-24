//! The `memry://` URL table (`handleDeepLink` in `apps/desktop/src/main/index.ts`, plus
//! `parseInboxOpenItemId`). Pure: the shell routes what this returns. A URL comes from outside
//! the app (a browser, the extension, the checkout page), so the parser bounds its input and
//! never reports the URL itself, only its coarse [`DeepLink::target`].

use url::Url;

/// Longer URLs are not ours: a clipper or checkout link is a few hundred bytes.
pub const MAX_URL_LEN: usize = 8192;

/// Links held while the main window is not ready. Anything can open a `memry://` URL, so the queue
/// is bounded: past this the oldest are dropped.
pub const MAX_PENDING: usize = 32;

/// Links that arrived before the main window could act on them.
#[derive(Debug, Default)]
pub struct PendingLinks {
    urls: std::collections::VecDeque<String>,
    dropped: usize,
}

impl PendingLinks {
    /// Queues `url`. An identical repeat of the newest link is ignored; past [`MAX_PENDING`] the
    /// oldest is dropped and counted.
    pub fn push(&mut self, url: &str) {
        if self.urls.back().is_some_and(|last| last == url) {
            return;
        }
        if self.urls.len() == MAX_PENDING {
            self.urls.pop_front();
            self.dropped += 1;
        }
        self.urls.push_back(url.to_owned());
    }

    /// Everything queued, oldest first, and how many were dropped since the last drain.
    pub fn drain(&mut self) -> (Vec<String>, usize) {
        (
            self.urls.drain(..).collect(),
            std::mem::take(&mut self.dropped),
        )
    }
}

/// Links that open one item in the main window. The shell hands the URL to the page, which
/// resolves it with `lib/memry-links.ts`, as a click on the same link inside the app does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InContent {
    Note,
    Task,
    Canvas,
    /// `memry://journal/<YYYY-MM-DD>`.
    Journal,
    /// `memry://calendar/event/<id>?date=<YYYY-MM-DD>`: without the day the page has nothing to
    /// focus (`tabFromMemryHref`), so the date is required.
    CalendarEvent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeepLink {
    /// `memry://open[?item=<id>]`: launch or focus, and open an inbox item.
    Open {
        item_id: Option<String>,
    },
    BillingStart,
    BillingComplete {
        transaction_id: Option<String>,
    },
    Billing,
    /// Dead in Electron (nothing registers an OAuth state): the shell focuses and logs.
    OAuth {
        code: Option<String>,
        state: Option<String>,
    },
    Pair,
    InContent(InContent),
    Unknown,
}

impl DeepLink {
    /// The telemetry dimension: a coarse kind, never the URL.
    pub fn target(&self) -> &'static str {
        match self {
            Self::Open { .. } => "open",
            Self::BillingStart => "billing_start",
            Self::BillingComplete { .. } => "billing_complete",
            Self::Billing => "billing",
            Self::OAuth { .. } => "oauth",
            Self::Pair => "pair",
            Self::InContent(InContent::Note) => "note",
            Self::InContent(InContent::Task) => "task",
            Self::InContent(InContent::Canvas) => "canvas",
            Self::InContent(InContent::Journal) => "journal",
            Self::InContent(InContent::CalendarEvent) => "calendar_event",
            Self::Unknown => "unknown",
        }
    }
}

fn query(url: &Url, name: &str) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

/// Parses `raw`. `None` when it is not a `memry:` URL at all (ignored, as Electron does); a
/// `memry:` URL with an unrecognised shape is [`DeepLink::Unknown`].
pub fn parse(raw: &str) -> Option<DeepLink> {
    if raw.len() > MAX_URL_LEN {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "memry" {
        return None;
    }
    let host = url.host_str().unwrap_or("");
    let path = url.path();
    Some(match host {
        "open" => DeepLink::Open {
            item_id: query(&url, "item").filter(|id| !id.is_empty()),
        },
        "billing" => match path {
            "/start" => DeepLink::BillingStart,
            "/complete" => DeepLink::BillingComplete {
                transaction_id: query(&url, "transactionId"),
            },
            _ => DeepLink::Billing,
        },
        "pair" => DeepLink::Pair,
        "oauth" => oauth(&url),
        _ if path.starts_with("/oauth") => oauth(&url),
        "note" if has_id(path) => DeepLink::InContent(InContent::Note),
        "task" if has_id(path) => DeepLink::InContent(InContent::Task),
        "canvas" if has_id(path) => DeepLink::InContent(InContent::Canvas),
        "journal" if path.strip_prefix('/').is_some_and(is_date) => {
            DeepLink::InContent(InContent::Journal)
        }
        "calendar"
            if path
                .strip_prefix("/event/")
                .is_some_and(|id| !id.is_empty())
                && query(&url, "date").is_some_and(|date| is_date(&date)) =>
        {
            DeepLink::InContent(InContent::CalendarEvent)
        }
        _ => DeepLink::Unknown,
    })
}

fn oauth(url: &Url) -> DeepLink {
    DeepLink::OAuth {
        code: query(url, "code"),
        state: query(url, "state"),
    }
}

fn has_id(path: &str) -> bool {
    path.strip_prefix('/').is_some_and(|id| !id.is_empty())
}

/// `YYYY-MM-DD` naming a real day, the one form `buildMemryHref` writes. Anything else is not
/// handed to the page, whose journal and calendar would read it as a date.
fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    let shaped = bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        });
    // Shaped means every field is ASCII digits, so no parse below fails.
    shaped
        && chrono::NaiveDate::from_ymd_opt(
            text[0..4].parse().unwrap_or(0),
            text[5..7].parse().unwrap_or(0),
            text[8..10].parse().unwrap_or(0),
        )
        .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(raw: &str) -> Option<&'static str> {
        parse(raw).map(|link| link.target())
    }

    #[test]
    fn every_route_has_its_target() {
        let table = [
            ("memry://open", "open"),
            ("memry://open?item=abc", "open"),
            ("memry://billing/start", "billing_start"),
            (
                "memry://billing/complete?transactionId=txn_1",
                "billing_complete",
            ),
            ("memry://billing/other", "billing"),
            ("memry://billing", "billing"),
            ("memry://oauth?code=c&state=s", "oauth"),
            ("memry://auth/oauth/callback?code=c", "oauth"),
            ("memry://pair", "pair"),
            ("memry://note/n1", "note"),
            ("memry://task/t1", "task"),
            ("memry://canvas/c1", "canvas"),
            ("memry://journal/2026-01-02", "journal"),
            (
                "memry://calendar/event/e1?date=2026-01-02",
                "calendar_event",
            ),
            ("memry://nope", "unknown"),
            ("memry://", "unknown"),
        ];
        for (url, expected) in table {
            assert_eq!(target(url), Some(expected), "{url}");
        }
    }

    #[test]
    fn a_calendar_event_link_with_a_date_is_an_in_content_link_not_unknown() {
        assert_eq!(
            parse("memry://calendar/event/abc%20d?date=2026-01-02"),
            Some(DeepLink::InContent(InContent::CalendarEvent))
        );
    }

    #[test]
    fn an_in_content_link_without_an_id_is_unknown() {
        assert_eq!(target("memry://note"), Some("unknown"));
        assert_eq!(target("memry://note/"), Some("unknown"));
        assert_eq!(target("memry://calendar/event/"), Some("unknown"));
        assert_eq!(
            target("memry://calendar/event/?date=2026-01-02"),
            Some("unknown")
        );
        assert_eq!(target("memry://calendar/other/1"), Some("unknown"));
        assert_eq!(target("memry://journal"), Some("unknown"));
        assert_eq!(target("memry://journal/"), Some("unknown"));
    }

    /// The page reads the journal path and the calendar `date` as a day; only a real
    /// `YYYY-MM-DD` is handed to it.
    #[test]
    fn journal_and_calendar_links_need_a_real_yyyy_mm_dd_day() {
        let table = [
            ("memry://journal/2024-02-29", "journal"),
            ("memry://journal/0001-01-01", "journal"),
            ("memry://journal/9999-12-31", "journal"),
            ("memry://journal/2026-01-02?label=Day", "journal"),
            ("memry://journal/2026-01-02#top", "journal"),
            ("memry://journal/2025-02-29", "unknown"),
            ("memry://journal/2026-02-30", "unknown"),
            ("memry://journal/2026-04-31", "unknown"),
            ("memry://journal/2026-13-01", "unknown"),
            ("memry://journal/2026-00-10", "unknown"),
            ("memry://journal/2026-01-00", "unknown"),
            ("memry://journal/2026-1-2", "unknown"),
            ("memry://journal/20260102", "unknown"),
            ("memry://journal/2026-01-022", "unknown"),
            ("memry://journal/2026-01-02/", "unknown"),
            ("memry://journal/2026-01-02/x", "unknown"),
            ("memry://journal/+026-01-02", "unknown"),
            ("memry://journal/2026/01/02", "unknown"),
            ("memry://journal/%32026-01-0", "unknown"),
            ("memry://journal/2026-01-0%32", "unknown"),
            ("memry://journal/２０２６-01-02", "unknown"),
            ("memry://journal/today", "unknown"),
            ("memry://calendar/event/e1", "unknown"),
            ("memry://calendar/event/e1?date=", "unknown"),
            ("memry://calendar/event/e1?date=tomorrow", "unknown"),
            ("memry://calendar/event/e1?date=2026-02-30", "unknown"),
            ("memry://calendar/event/e1?date=2026-01-02T10:00", "unknown"),
            ("memry://calendar/event/e1?day=2026-01-02", "unknown"),
            (
                "memry://calendar/event/e1?date=2026%2D01%2D02",
                "calendar_event",
            ),
            (
                "memry://calendar/event/e1?label=x&date=2026-01-02",
                "calendar_event",
            ),
        ];
        for (url, expected) in table {
            assert_eq!(target(url), Some(expected), "{url}");
        }
    }

    #[test]
    fn other_schemes_and_garbage_are_ignored() {
        for url in [
            "https://open",
            "file:///etc/passwd",
            "memry",
            "",
            "not a url",
        ] {
            assert_eq!(parse(url), None, "{url}");
        }
    }

    #[test]
    fn open_carries_the_inbox_item_id() {
        assert_eq!(
            parse("memry://open?item=a%20b"),
            Some(DeepLink::Open {
                item_id: Some("a b".to_owned())
            })
        );
        assert_eq!(
            parse("memry://open?other=1"),
            Some(DeepLink::Open { item_id: None })
        );
    }

    /// `deeplink-utils.test.ts` plus the empty `item`: `index.ts:1257` sends OPEN_ITEM only for a
    /// non-empty id.
    #[test]
    fn open_reports_an_item_id_only_when_it_is_present_and_non_empty() {
        let open = |id: Option<&str>| {
            Some(DeepLink::Open {
                item_id: id.map(str::to_owned),
            })
        };
        assert_eq!(parse("memry://open?item=abc-123"), open(Some("abc-123")));
        assert_eq!(parse("memry://pair?item=abc-123"), Some(DeepLink::Pair));
        assert_eq!(parse("memry://open"), open(None));
        assert_eq!(parse("https://open?item=abc-123"), None);
        assert_eq!(parse("memry://open?item="), open(None));
    }

    #[test]
    fn billing_complete_carries_the_transaction_id() {
        assert_eq!(
            parse("memry://billing/complete?transactionId=txn_9"),
            Some(DeepLink::BillingComplete {
                transaction_id: Some("txn_9".to_owned())
            })
        );
    }

    #[test]
    fn an_oversized_url_is_not_parsed() {
        let url = format!("memry://open?item={}", "a".repeat(MAX_URL_LEN));
        assert_eq!(parse(&url), None);
        let edge = format!("memry://open?item={}", "a".repeat(MAX_URL_LEN - 18));
        assert!(parse(&edge).is_some());
    }

    #[test]
    fn hostile_shapes_never_panic_and_stay_bounded() {
        // A fixed-seed generator: the same inputs on every run.
        let mut state = 0x9E37_79B9_7F4A_7C15_u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let alphabet = b"memry:/?&=%#.@[]\\ aZ09\0\xff";
        for _ in 0..5000 {
            let len = (next() % 64) as usize;
            let bytes: Vec<u8> = (0..len)
                .map(|_| alphabet[(next() % alphabet.len() as u64) as usize])
                .collect();
            let text = format!("memry://{}", String::from_utf8_lossy(&bytes));
            let _ = parse(&text);
        }
        let deep = format!("memry://note/{}", "/..".repeat(100_000 / 3));
        assert_eq!(parse(&deep), None);
        let nested = format!("memry://open?item={}", "%25".repeat(2000));
        let _ = parse(&nested);
    }

    #[test]
    fn a_flood_keeps_only_the_newest_links_and_counts_the_drops() {
        let mut pending = PendingLinks::default();
        for n in 0..(MAX_PENDING + 10) {
            pending.push(&format!("memry://open?item={n}"));
        }
        let (urls, dropped) = pending.drain();
        assert_eq!(urls.len(), MAX_PENDING);
        assert_eq!(dropped, 10);
        assert_eq!(urls[0], "memry://open?item=10");
        assert_eq!(
            urls.last().unwrap(),
            &format!("memry://open?item={}", MAX_PENDING + 9)
        );
        assert_eq!(pending.drain(), (vec![], 0));
    }

    #[test]
    fn an_identical_repeat_of_the_newest_link_is_queued_once() {
        let mut pending = PendingLinks::default();
        for _ in 0..100 {
            pending.push("memry://open");
        }
        pending.push("memry://pair");
        pending.push("memry://open");
        assert_eq!(
            pending.drain().0,
            ["memry://open", "memry://pair", "memry://open"]
        );
    }
}
