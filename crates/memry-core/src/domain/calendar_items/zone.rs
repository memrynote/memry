//! Local time for the projection (spec 007 §6 CL002).
//!
//! Desktop's projection turns a task's `dueDate` + `dueTime` into an instant
//! with `new Date(y, m - 1, d, h, min)` and finds a range's local days with
//! `getFullYear()`/`getMonth()`/`getDate()`. Both read the process's time
//! zone. The core has no zone database, so the shell supplies one fact — the
//! UTC offset in force at an instant — and this module rebuilds JavaScript's
//! two conversions from it, including its DST rules: a wall time inside a
//! spring-forward gap resolves with the offset **before** the transition (so
//! 02:30 becomes 03:30), and a wall time inside a fall-back overlap takes the
//! earlier of its two instants (ECMA-262 `UTC(t)`).

use crate::domain::calendar::{CivilDate, MS_PER_DAY};
use crate::storage::repositories::instants;

/// The UTC offset in force at an instant, in milliseconds (east positive).
pub trait LocalZone: Send + Sync {
    fn offset_ms(&self, utc_ms: i64) -> i64;
}

/// A fixed offset (tests, UTC).
#[derive(Debug, Clone, Copy)]
pub struct FixedZone(pub i64);

impl LocalZone for FixedZone {
    fn offset_ms(&self, _utc_ms: i64) -> i64 {
        self.0
    }
}

/// `new Date(y, m - 1, d, h, min)`: a local wall time as epoch milliseconds.
pub fn local_to_utc(zone: &dyn LocalZone, date: CivilDate, hour: u32, minute: u32) -> i64 {
    let wall = date.days_since_epoch() * MS_PER_DAY
        + i64::from(hour) * 3_600_000
        + i64::from(minute) * 60_000;
    // A day each side: offsets reach +14 h, so a half day can miss the
    // transition of a zone past +12 h (Pacific/Chatham).
    let before = zone.offset_ms(wall - MS_PER_DAY);
    let after = zone.offset_ms(wall + MS_PER_DAY);
    if before == after {
        return wall - before;
    }
    let with_before = wall - before;
    if zone.offset_ms(with_before) == before {
        return with_before;
    }
    let with_after = wall - after;
    if zone.offset_ms(with_after) == after {
        return with_after;
    }
    // A gap: no instant shows this wall time; JavaScript uses the earlier offset.
    with_before
}

/// The local calendar day an instant falls on.
pub fn local_date(zone: &dyn LocalZone, utc_ms: i64) -> CivilDate {
    let local = utc_ms + zone.offset_ms(utc_ms);
    CivilDate::from_days_since_epoch(local.div_euclid(MS_PER_DAY))
}

/// `allDayDate` (desktop `calendar/all-day-date.ts`): the calendar day of a
/// stored all-day value. Provider mirrors (Google, CalDAV, ICS) store UTC
/// midnight of the day, memrynote's own events local midnight. The two agree
/// only at a zero offset, so the shape tells which reading to use.
pub fn all_day_date(zone: &dyn LocalZone, value: &str) -> Option<CivilDate> {
    if !day_reads_in_zone(value) {
        return CivilDate::parse_key(value.get(..10)?);
    }
    Some(local_date(zone, instants::to_epoch_ms(value)?))
}

/// A stored all-day value whose day depends on the reader's zone: memrynote's own local
/// midnight, not a date or a provider's UTC midnight ([`all_day_date`]).
pub fn day_reads_in_zone(value: &str) -> bool {
    let utc_midnight = value
        .get(10..)
        .and_then(|rest| rest.strip_prefix("T00:00:00")?.strip_suffix('Z'))
        .is_some_and(|fraction| {
            fraction.is_empty()
                || fraction
                    .strip_prefix('.')
                    .is_some_and(|z| !z.is_empty() && z.bytes().all(|b| b == b'0'))
        });
    value.len() != 10 && !utc_midnight
}

/// `allDayDateRange`: the first day and the exclusive end day a provider
/// expects. A missing end, or one on or before the start (the event form saves
/// a one-day event with end = start), ends the next day.
pub fn all_day_range(
    zone: &dyn LocalZone,
    start: &str,
    end: Option<&str>,
) -> Option<(CivilDate, CivilDate)> {
    let first = all_day_date(zone, start)?;
    let last = end
        .and_then(|end| all_day_date(zone, end))
        .filter(|last| *last > first)
        .unwrap_or_else(|| first.add_days(1));
    Some((first, last))
}

/// Minutes since local midnight at an instant.
pub fn local_minutes(zone: &dyn LocalZone, utc_ms: i64) -> i64 {
    let local = utc_ms + zone.offset_ms(utc_ms);
    local.rem_euclid(MS_PER_DAY) / 60_000
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// America/New_York since 2007: DST from the second Sunday of March 02:00
    /// local to the first Sunday of November 02:00 local.
    pub struct NewYork;

    fn nth_sunday(year: i64, month: u32, n: i64) -> CivilDate {
        let first = CivilDate::from_js_parts(year, i64::from(month) - 1, 1);
        let to_sunday = (7 - i64::from(first.weekday())) % 7;
        first.add_days(to_sunday + 7 * (n - 1))
    }

    impl LocalZone for NewYork {
        fn offset_ms(&self, utc_ms: i64) -> i64 {
            let year = CivilDate::from_days_since_epoch(utc_ms.div_euclid(MS_PER_DAY)).year;
            // 02:00 EST = 07:00Z; 02:00 EDT = 06:00Z.
            let start = nth_sunday(year, 3, 2).days_since_epoch() * MS_PER_DAY + 7 * 3_600_000;
            let end = nth_sunday(year, 11, 1).days_since_epoch() * MS_PER_DAY + 6 * 3_600_000;
            if utc_ms >= start && utc_ms < end {
                -4 * 3_600_000
            } else {
                -5 * 3_600_000
            }
        }
    }

    fn day(y: i64, m: u32, d: u32) -> CivilDate {
        CivilDate::new(y, m, d).expect("valid")
    }

    #[test]
    fn a_gap_moves_forward_and_an_overlap_takes_the_earlier_instant() {
        // 2026-03-08 02:30 does not exist in New York: 03:30 EDT = 07:30Z.
        let gap = local_to_utc(&NewYork, day(2026, 3, 8), 2, 30);
        assert_eq!(
            crate::storage::repositories::instants::to_iso8601(gap).as_deref(),
            Some("2026-03-08T07:30:00.000Z")
        );
        // 2026-11-01 01:30 happens twice: the EDT one, 05:30Z.
        let overlap = local_to_utc(&NewYork, day(2026, 11, 1), 1, 30);
        assert_eq!(
            crate::storage::repositories::instants::to_iso8601(overlap).as_deref(),
            Some("2026-11-01T05:30:00.000Z")
        );
        // A normal hour on the fall-back day: 10:00 EST = 15:00Z.
        let later = local_to_utc(&NewYork, day(2026, 11, 1), 10, 0);
        assert_eq!(
            crate::storage::repositories::instants::to_iso8601(later).as_deref(),
            Some("2026-11-01T15:00:00.000Z")
        );
    }

    /// Pacific/Chatham: +12:45, +13:45 in DST. The transitions sit 13 h 45 min
    /// or more from the wall clock, past a half-day sample.
    #[test]
    fn zones_past_twelve_hours_resolve_their_transition_days() {
        use crate::api::calendar_records::{CalendarZone, CalendarZoneTransition};
        let chatham = CalendarZone {
            identifier: "Pacific/Chatham".into(),
            base_offset_ms: 45_900_000,
            transitions: vec![
                CalendarZoneTransition {
                    at_ms: 1_758_981_600_000,
                    offset_ms: 49_500_000,
                },
                CalendarZoneTransition {
                    at_ms: 1_775_311_200_000,
                    offset_ms: 45_900_000,
                },
            ],
        };
        // Expected values are Node's `new Date(...)` under TZ=Pacific/Chatham.
        let cases = [
            (day(2026, 4, 5), 2, 1_775_304_900_000), // before the overlap, DST
            (day(2026, 4, 5), 3, 1_775_308_500_000), // overlap: the earlier instant
            (day(2026, 4, 5), 4, 1_775_315_700_000), // after it, standard
            (day(2025, 9, 28), 2, 1_758_978_900_000), // before the gap, standard
            (day(2025, 9, 28), 3, 1_758_982_500_000), // gap: moves forward
            (day(2025, 9, 28), 4, 1_758_982_500_000), // after it, DST
        ];
        for (date, hour, want) in cases {
            assert_eq!(
                local_to_utc(&chatham, date, hour, 0),
                want,
                "{date:?} {hour}:00"
            );
        }
    }

    #[test]
    fn local_date_reads_the_wall_day() {
        let ms = crate::storage::repositories::instants::to_epoch_ms("2026-09-25T02:00:00.000Z")
            .expect("iso");
        assert_eq!(local_date(&NewYork, ms), day(2026, 9, 24));
    }

    #[test]
    fn an_all_day_value_reads_by_its_shape() {
        let cases = [
            ("2026-11-10", day(2026, 11, 10)),
            ("2026-11-10T00:00:00Z", day(2026, 11, 10)),
            ("2026-11-10T00:00:00.000Z", day(2026, 11, 10)),
            // Local midnight in New York, and anything not exactly UTC midnight.
            ("2026-11-10T05:00:00.000Z", day(2026, 11, 10)),
            ("2026-11-10T00:00:00.001Z", day(2026, 11, 9)),
        ];
        for (value, want) in cases {
            assert_eq!(all_day_date(&NewYork, value), Some(want), "{value}");
        }
        assert_eq!(all_day_date(&NewYork, "nope"), None);
    }
}
