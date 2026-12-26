//! Process-wide bounded in-memory cache of IANA [`CalendarZone`] transition tables
//! built from epoch `0` through `covered_until_ms`.
//!
//! Shared by the 60-second reminder scheduler (`tasks::reminders`) and desktop's
//! calendar range / series zone resolution (`calendar_providers::zones`), so repeated
//! ticks and calendar range reads take microseconds instead of scanning 56+ years of
//! DST transitions on every call.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex, PoisonError};

use chrono::{Offset, TimeZone as _};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use memry_core::api::calendar_records::{CalendarZone, CalendarZoneTransition};

const ZONE_PAD_MS: i64 = 2 * 86_400_000;
const ZONE_STEP_MS: i64 = 12 * 3_600_000;
/// Extend cached coverage a full year past the requested horizon so minute-by-minute
/// ticks stay on the cache hit path without rebuilding.
const CACHE_HORIZON_PAD_MS: i64 = 366 * 86_400_000;
/// There are ~450 IANA timezones globally; 512 holds every valid zone without growing
/// unboundedly if arbitrary invalid strings are queried.
const MAX_CACHED_ZONES: usize = 512;

struct CachedZone {
    covered_until_ms: i64,
    zone: CalendarZone,
}

static NAMED_ZONE_CACHE: LazyLock<Mutex<HashMap<String, CachedZone>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static CACHE_HITS: AtomicUsize = AtomicUsize::new(0);
static CACHE_MISSES: AtomicUsize = AtomicUsize::new(0);

/// Returns a [`CalendarZone`] covering `[0 - 2d, until_ms + 2d]` for the IANA zone
/// `name`, reusing the cached table whenever its horizon already covers `until_ms`.
///
/// Extra future transitions past `until_ms` do not alter `LocalZone::offset_ms(t)` for
/// any `t <= until_ms` because `CalendarZone::offset_ms` binary-searches with
/// `partition_point(|tr| tr.at_ms <= utc_ms)`.
pub fn cached_zone_from_epoch(name: &str, until_ms: i64) -> Option<CalendarZone> {
    let max_ms = Timestamp::MAX.as_millisecond();
    let requested_until = until_ms.min(max_ms);
    {
        let guard = NAMED_ZONE_CACHE
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(entry) = guard.get(name)
            && entry.covered_until_ms >= requested_until
        {
            CACHE_HITS.fetch_add(1, Ordering::Relaxed);
            return Some(entry.zone.clone());
        }
    }

    CACHE_MISSES.fetch_add(1, Ordering::Relaxed);
    let target_until = requested_until
        .saturating_add(CACHE_HORIZON_PAD_MS)
        .min(max_ms);
    let to_ms = target_until.saturating_add(ZONE_PAD_MS).min(max_ms);
    let zone = build_zone_table(name, -ZONE_PAD_MS, to_ms)?;

    let mut guard = NAMED_ZONE_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if guard.len() >= MAX_CACHED_ZONES && !guard.contains_key(name) {
        guard.clear();
    }
    if guard
        .get(name)
        .is_none_or(|existing| existing.covered_until_ms < target_until)
    {
        guard.insert(
            name.to_owned(),
            CachedZone {
                covered_until_ms: target_until,
                zone: zone.clone(),
            },
        );
    }
    Some(zone)
}

/// Builds a [`CalendarZone`] covering `[from_ms, to_ms]` directly from jiff's
/// transition iterator (`O(transitions)` instead of 12-hour probes), falling back to
/// `chrono_tz` only if jiff does not recognize the identifier.
pub fn build_zone_table(name: &str, from_ms: i64, to_ms: i64) -> Option<CalendarZone> {
    if let Ok(zone) = TimeZone::get(name) {
        return Some(jiff_zone_table(name.to_owned(), &zone, from_ms, to_ms));
    }
    let tz: chrono_tz::Tz = name.parse().ok()?;
    Some(chrono_tz_zone_table(name, tz, from_ms, to_ms))
}

/// Builds a [`CalendarZone`] from a `jiff::tz::TimeZone` over `[from_ms, to_ms]`.
pub fn jiff_zone_table(
    identifier: String,
    zone: &TimeZone,
    from_ms: i64,
    to_ms: i64,
) -> CalendarZone {
    let at = |ms: i64| {
        Timestamp::from_millisecond(ms).unwrap_or(if ms < 0 {
            Timestamp::MIN
        } else {
            Timestamp::MAX
        })
    };
    let (from, to) = (at(from_ms), at(to_ms.max(from_ms)));
    let transitions = zone
        .following(from)
        .take_while(|t| t.timestamp() <= to)
        .map(|t| CalendarZoneTransition {
            at_ms: t.timestamp().as_millisecond(),
            offset_ms: i64::from(t.offset().seconds()) * 1000,
        })
        .collect();
    CalendarZone {
        identifier,
        base_offset_ms: i64::from(zone.to_offset(from).seconds()) * 1000,
        transitions,
    }
}

fn chrono_tz_zone_table(name: &str, tz: chrono_tz::Tz, from_ms: i64, to_ms: i64) -> CalendarZone {
    let offset = |utc_ms: i64| {
        tz.timestamp_millis_opt(utc_ms).single().map_or(0, |at| {
            i64::from(at.offset().fix().local_minus_utc()) * 1000
        })
    };
    let to = to_ms.max(from_ms);
    let base_offset_ms = offset(from_ms);
    let mut transitions = Vec::new();
    let (mut at, mut current) = (from_ms, base_offset_ms);
    while at < to {
        let next = (at + ZONE_STEP_MS).min(to);
        let next_offset = offset(next);
        if next_offset != current {
            let (mut lo, mut hi) = (at, next);
            while hi - lo > 1 {
                let mid = lo + (hi - lo) / 2;
                if offset(mid) == current {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            transitions.push(CalendarZoneTransition {
                at_ms: hi,
                offset_ms: next_offset,
            });
            current = next_offset;
        }
        at = next;
    }
    CalendarZone {
        identifier: name.to_owned(),
        base_offset_ms,
        transitions,
    }
}

/// Process-wide `(hits, misses)` counters for regression tests.
#[doc(hidden)]
pub fn cache_stats() -> (usize, usize) {
    (
        CACHE_HITS.load(Ordering::Relaxed),
        CACHE_MISSES.load(Ordering::Relaxed),
    )
}

#[cfg(test)]
mod tests {
    use memry_core::domain::calendar_items::zone::LocalZone;

    use super::*;

    const HOUR: i64 = 3_600_000;

    #[test]
    fn max_timestamp_and_i64_max_do_not_clamp_to_epoch_or_poison_cache() {
        // 2026-03-08T07:00:00.000Z (NY spring-forward EST -5h -> EDT -4h)
        let spring_ny = 1_772_953_200_000_i64;
        // 2026-11-01T06:00:00.000Z (NY fall-back EDT -4h -> EST -5h)
        let autumn_ny = 1_793_512_800_000_i64;

        for extreme in [i64::MAX, Timestamp::MAX.as_millisecond()] {
            let zone = cached_zone_from_epoch("America/New_York", extreme)
                .expect("America/New_York resolves at extreme horizon");
            assert!(
                !zone.transitions.is_empty(),
                "extreme horizon must retain real DST transitions"
            );
            assert_eq!(zone.offset_ms(spring_ny - 1), -5 * HOUR);
            assert_eq!(zone.offset_ms(spring_ny), -4 * HOUR);
            assert_eq!(zone.offset_ms(autumn_ny - 1), -4 * HOUR);
            assert_eq!(zone.offset_ms(autumn_ny), -5 * HOUR);
        }

        // Subsequent normal-horizon lookup must hit the cache and preserve transitions.
        let (hits_before, misses_before) = cache_stats();
        let normal = cached_zone_from_epoch("America/New_York", autumn_ny + HOUR)
            .expect("cached America/New_York");
        let (hits_after, misses_after) = cache_stats();
        assert_eq!(misses_after, misses_before);
        assert!(hits_after > hits_before);
        assert_eq!(normal.offset_ms(spring_ny), -4 * HOUR);
        assert_eq!(normal.offset_ms(autumn_ny), -5 * HOUR);
    }
}
