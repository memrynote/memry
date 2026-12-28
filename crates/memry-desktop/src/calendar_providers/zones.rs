//! The IANA zones a feed names, resolved into the core's offset tables
//! ([`CalendarFeedZones`]). Electron's `ical-events.ts` resolved them through `Intl`; here the
//! zone database is jiff's (the system zoneinfo, or its bundled copy on Windows). A name it does
//! not know stays out, and the core reads that time as floating, as Electron did.

use std::collections::HashSet;

use jiff::tz::TimeZone;
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::domain::calendar_items::ical;
use memry_desktop_kernel::tasks::zone_cache;

const DAY_MS: i64 = 86_400_000;
/// Wider than the mirror's ahead window (365 days), as the iOS shell takes it.
/// Tables start at epoch (0) so repeating events started years back still resolve their first
/// occurrence's DST offset accurately (#7731).
const AFTER_MS: i64 = 800 * DAY_MS;

pub(super) fn feed_zones(text: &str, now_ms: i64) -> CalendarFeedZones {
    named_zones(ical::zone_ids(text), now_ms)
}

/// [`feed_zones`] plus `extra` series timezones (for CalDAV objects whose own `VTIMEZONE` is
/// non-IANA or UTC while the bound memrynote series repeats in an IANA zone).
pub(super) fn feed_zones_with(
    text: &str,
    extra: impl IntoIterator<Item = String>,
    now_ms: i64,
) -> CalendarFeedZones {
    let mut ids: HashSet<String> = ical::zone_ids(text).into_iter().collect();
    ids.extend(extra);
    named_zones(ids, now_ms)
}

/// The device's zone and each named one jiff knows, from 1970 to past `now_ms`.
pub(super) fn named_zones(ids: impl IntoIterator<Item = String>, now_ms: i64) -> CalendarFeedZones {
    zones_between(ids, 0, now_ms + AFTER_MS)
}

/// [`named_zones`] over `[from, to]`: a repeating event reads its wall clock from its first
/// start, which can be years back.
pub(crate) fn zones_between(
    ids: impl IntoIterator<Item = String>,
    from: i64,
    to: i64,
) -> CalendarFeedZones {
    let named = ids
        .into_iter()
        .filter_map(|id| {
            if from == 0 {
                return zone_cache::cached_zone_from_epoch(&id, to);
            }
            let zone = TimeZone::get(&id).ok()?;
            Some(zone_cache::jiff_zone_table(id, &zone, from, to))
        })
        .collect();
    let system = TimeZone::system();
    let local = match (from == 0, system.iana_name()) {
        (true, Some(iana)) => zone_cache::cached_zone_from_epoch(iana, to)
            .unwrap_or_else(|| zone_cache::jiff_zone_table(iana.to_owned(), &system, from, to)),
        (_, iana) => {
            zone_cache::jiff_zone_table(iana.unwrap_or("UTC").to_owned(), &system, from, to)
        }
    };
    CalendarFeedZones { named, local }
}

#[cfg(test)]
mod tests {
    use jiff::Timestamp;
    use memry_core::domain::calendar_items::zone::LocalZone;

    use super::*;

    const HOUR: i64 = 3_600_000;
    /// 2026-03-29T01:00:00Z and 2026-10-25T01:00:00Z: Europe's changes.
    const SPRING: i64 = 1_774_746_000_000;
    const AUTUMN: i64 = 1_792_890_000_000;

    #[test]
    fn a_named_zone_carries_its_transitions_and_an_unknown_one_stays_out() {
        let text = "BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:Europe/Berlin\r\nBEGIN:VEVENT\r\n\
            DTSTART;TZID=Not/AZone:20260601T090000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let zones = feed_zones(text, SPRING);
        assert_eq!(zones.named.len(), 1, "{:?}", zones.named);
        let berlin = &zones.named[0];
        assert_eq!(berlin.identifier, "Europe/Berlin");
        assert_eq!(berlin.offset_ms(SPRING - 1), HOUR);
        assert_eq!(berlin.offset_ms(SPRING), 2 * HOUR);
        assert_eq!(berlin.offset_ms(AUTUMN), HOUR);
        assert!(
            berlin
                .transitions
                .windows(2)
                .all(|w| w[0].at_ms < w[1].at_ms)
        );
        assert!(!zones.local.identifier.is_empty());
    }

    #[test]
    fn provider_zones_cover_old_dst_series_and_extra_series_zones() {
        // Summer 2024 in America/New_York is EDT (-04:00), >400 days before 2026-03-29 (`SPRING`).
        let summer_2024 = Timestamp::from_second(1_717_506_000)
            .expect("2024-06-04T13:00:00Z")
            .as_millisecond();
        // A CalDAV object using a non-IANA VTIMEZONE (`Office`) names no IANA zone itself.
        let office_ics = "BEGIN:VCALENDAR\r\nBEGIN:VTIMEZONE\r\nTZID:Office\r\n\
            BEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:-0400\r\n\
            TZOFFSETTO:-0400\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\n\
            DTSTART;TZID=Office:20240604T090000\r\nRRULE:FREQ=WEEKLY;BYDAY=TU\r\n\
            EXDATE;TZID=Office:20260602T090000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

        let zones = feed_zones_with(office_ics, ["America/New_York".to_owned()], SPRING);
        let ny = zones
            .named
            .iter()
            .find(|z| z.identifier == "America/New_York")
            .expect("extra series timezone is included even when the ICS has no IANA TZID");
        assert_eq!(
            ny.offset_ms(summer_2024),
            -4 * HOUR,
            "2024 summer start (>400 days before SPRING) keeps EDT -04:00"
        );
        // 2026-01-06T14:00:00Z is winter EST (-05:00).
        let winter_2026 = Timestamp::from_second(1_767_708_000)
            .expect("2026-01-06T14:00:00Z")
            .as_millisecond();
        assert_eq!(ny.offset_ms(winter_2026), -5 * HOUR);
        // 2026-06-02T13:00:00Z is summer EDT (-04:00).
        let summer_2026 = Timestamp::from_second(1_780_405_200)
            .expect("2026-06-02T13:00:00Z")
            .as_millisecond();
        assert_eq!(ny.offset_ms(summer_2026), -4 * HOUR);
    }
}
