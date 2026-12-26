//! Repeating memrynote events (#7731): an event whose `recurrenceRule.rrule` holds an RFC 5545
//! rule. A timed series repeats on the wall clock of its own `timezone`, so 09:00 stays 09:00
//! across a DST change; an all-day series repeats by date. `recurrenceExceptions` lists the
//! original starts of cancelled occurrences, and an override is its own row naming the series
//! (`parentEventId`) and the occurrence it replaces (`originalStartTime`).
//!
//! Every occurrence is keyed by its *wall* value on the series clock: wall seconds in the event's
//! zone, or the day times 86 400 for an all-day series. Exceptions and overrides written as ISO
//! instants by any device read back to the same key.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::ical::rrule::{Occurrences, Rule, Until, parse_rule};
use super::projection::iso;
use super::zone::{LocalZone, all_day_date, all_day_range, local_to_utc};
use crate::api::calendar_records::CalendarZone;
use crate::domain::calendar::CivilDate;
use crate::storage::repositories::instants;

/// Rule periods one series may walk: a daily rule started 130 years ago, or a minutely rule
/// started a month ago, stops here.
pub const MAX_RULE_STEPS: usize = 50_000;
/// Occurrences one series may put in one range.
pub const MAX_OCCURRENCES_PER_SERIES: usize = 2_000;
const DAY: i64 = 86_400;

/// The rule text of a stored `recurrenceRule`. A rule without `rrule` (`{}`, which a removed
/// repeat writes because sync reads a `null` rule as "keep") is no rule.
pub fn rule_text(rule: &Value) -> Option<&str> {
    rule.get("rrule")?
        .as_str()
        .map(str::trim)
        .filter(|r| !r.is_empty())
}

/// [`rule_text`] in SQL over `calendar_events`: a row that is not an override and whose rule
/// has a non-blank string `rrule`. Any other rule (`{}`, `{"rrule": null}`, a number) is none.
/// Never NULL, so `NOT` it is the single events.
pub const IS_SERIES_SQL: &str = "(parent_event_id IS NULL
    AND coalesce(json_type(recurrence_rule, '$.rrule'), '') = 'text'
    AND trim(coalesce(json_extract(recurrence_rule, '$.rrule'), '')) != '')";

/// Whether the expander reads `rrule`: a FREQ it knows, without the `RRULE:` prefix the stored
/// shape leaves off.
pub fn rule_reads(rrule: &str) -> bool {
    !rrule
        .trim_start()
        .to_ascii_uppercase()
        .starts_with("RRULE:")
        && parse_rule(rrule, |_| None).is_some()
}

/// The two zones a series reads in: its own, for a timed series, and the device's, which places
/// an all-day series' days (memrynote stores them as local midnights).
#[derive(Clone, Copy)]
pub struct SeriesZones<'a> {
    pub event: &'a dyn LocalZone,
    pub device: &'a dyn LocalZone,
}

/// The zones a shell resolved: each series reads its wall clock in the zone its `timezone`
/// names, and falls back to the device's when that zone is not here.
#[derive(Clone, Copy)]
pub struct ZoneBook<'a> {
    pub named: &'a HashMap<String, CalendarZone>,
    /// The device's zone as the range read has it (it may cover the range only).
    pub device: &'a dyn LocalZone,
    /// The device's IANA name: its table in `named`, when there, reaches back to a series' start.
    pub device_name: &'a str,
}

impl<'a> ZoneBook<'a> {
    fn zone(&self, name: &str) -> &'a dyn LocalZone {
        self.named
            .get(name)
            .map_or(self.device, |zone| zone as &dyn LocalZone)
    }

    /// The zones a series with this `timezone` reads in.
    pub fn series(&self, timezone: &str) -> SeriesZones<'a> {
        SeriesZones {
            event: self.zone(timezone),
            device: self.zone(self.device_name),
        }
    }
}

/// A series' own fields.
#[derive(Debug, Clone, Copy)]
pub struct Series<'a> {
    pub start_at: &'a str,
    pub end_at: Option<&'a str>,
    pub is_all_day: bool,
    pub rrule: &'a str,
}

/// A series' clock: values to wall keys and back.
#[derive(Clone, Copy)]
pub struct SeriesClock<'a> {
    zones: SeriesZones<'a>,
    all_day: bool,
}

impl<'a> SeriesClock<'a> {
    pub fn new(zones: SeriesZones<'a>, all_day: bool) -> Self {
        Self { zones, all_day }
    }

    /// The wall key of a stored instant (or a bare date for an all-day series).
    pub fn wall_of(&self, value: &str) -> Option<i64> {
        if self.all_day {
            return all_day_date(self.zones.device, value).map(|day| day.days_since_epoch() * DAY);
        }
        let ms = instants::to_epoch_ms(value)?;
        Some((ms + self.zones.event.offset_ms(ms)).div_euclid(1_000))
    }

    /// The instant a wall key starts at: the event zone's wall time, or the device's midnight.
    pub fn instant_of(&self, wall: i64) -> i64 {
        let date = CivilDate::from_days_since_epoch(wall.div_euclid(DAY));
        if self.all_day {
            return local_to_utc(self.zones.device, date, 0, 0);
        }
        let rest = wall.rem_euclid(DAY);
        let hour = u32::try_from(rest / 3_600).unwrap_or(0);
        let minute = u32::try_from(rest % 3_600 / 60).unwrap_or(0);
        local_to_utc(self.zones.event, date, hour, minute) + (rest % 60) * 1_000
    }

    /// The ISO instant an occurrence originally starts at, as exceptions and overrides store it.
    pub fn original_start(&self, wall: i64) -> String {
        iso(self.instant_of(wall))
    }

    fn rule(&self, rrule: &str) -> Option<Rule> {
        let all_day = self.all_day;
        parse_rule(rrule, move |raw: &str| {
            let date = CivilDate::new(
                raw.get(..4)?.parse().ok()?,
                raw.get(4..6)?.parse().ok()?,
                raw.get(6..8)?.parse().ok()?,
            )?;
            if raw.len() <= 8 || all_day {
                return Some(Until::Date(date));
            }
            let clock = raw.get(9..15)?;
            let seconds = date.days_since_epoch() * DAY
                + clock.get(..2)?.parse::<i64>().ok()? * 3_600
                + clock.get(2..4)?.parse::<i64>().ok()? * 60
                + clock.get(4..6)?.parse::<i64>().ok()?;
            Some(if raw.ends_with(['Z', 'z']) {
                Until::Instant(seconds)
            } else {
                Until::Wall(seconds)
            })
        })
    }

    /// Every wall key of the rule from `start`, in order, at most [`MAX_RULE_STEPS`].
    fn walk<T>(
        &self,
        rule: &Rule,
        start: i64,
        visit: impl FnOnce(&mut dyn Iterator<Item = i64>) -> T,
    ) -> T {
        let to_utc = |wall: i64| self.instant_of(wall).div_euclid(1_000);
        let mut walls = Occurrences::new(rule, start, &to_utc).take(MAX_RULE_STEPS);
        visit(&mut walls)
    }
}

/// One occurrence: its wall key and where it lands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Occurrence {
    pub wall: i64,
    pub start_ms: i64,
    pub end_ms: Option<i64>,
}

/// The occurrences that overlap a range, and whether the series hit a bound doing it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Expansion {
    pub occurrences: Vec<Occurrence>,
    pub capped: bool,
}

/// The series' start key and length: seconds for a timed series (none without an end), whole
/// days for an all-day one.
fn start_and_span(series: &Series<'_>, clock: &SeriesClock<'_>) -> Option<(i64, Option<i64>)> {
    if series.is_all_day {
        let (first, last) = all_day_range(clock.zones.device, series.start_at, series.end_at)?;
        let start = first.days_since_epoch() * DAY;
        return Some((start, Some(last.days_since_epoch() * DAY - start)));
    }
    let start = clock.wall_of(series.start_at)?;
    let span = series
        .end_at
        .and_then(instants::to_epoch_ms)
        .zip(instants::to_epoch_ms(series.start_at))
        .map(|(end, start)| (end - start).div_euclid(1_000));
    Some((start, span))
}

/// The series' occurrences overlapping `[window_start_ms, window_end_ms)` (an occurrence ending
/// exactly at the start still counts, as an event row does), minus the wall keys in `skip`
/// (exceptions and overridden occurrences). `None` when the series cannot be read.
pub fn expand(
    series: &Series<'_>,
    zones: SeriesZones<'_>,
    skip: &HashSet<i64>,
    window_start_ms: i64,
    window_end_ms: i64,
) -> Option<Expansion> {
    let clock = SeriesClock::new(zones, series.is_all_day);
    let rule = clock.rule(series.rrule)?;
    let (start, span) = start_and_span(series, &clock)?;
    let mut out = Expansion::default();
    let mut steps = 0_usize;
    clock.walk(&rule, start, |walls| {
        for wall in walls {
            steps += 1;
            let start_ms = clock.instant_of(wall);
            if start_ms >= window_end_ms {
                return;
            }
            if skip.contains(&wall) {
                continue;
            }
            let end_ms = span.map(|span| {
                if series.is_all_day {
                    clock.instant_of(wall + span)
                } else {
                    start_ms + span * 1_000
                }
            });
            if end_ms.unwrap_or(start_ms) < window_start_ms {
                continue;
            }
            if out.occurrences.len() == MAX_OCCURRENCES_PER_SERIES {
                out.capped = true;
                return;
            }
            out.occurrences.push(Occurrence {
                wall,
                start_ms,
                end_ms,
            });
        }
    });
    out.capped |= steps == MAX_RULE_STEPS;
    Some(out)
}

/// The wall keys of stored ISO values (exceptions, override starts) on the series clock.
pub fn walls_of<'v>(
    clock: &SeriesClock<'_>,
    values: impl IntoIterator<Item = &'v str>,
) -> HashSet<i64> {
    values
        .into_iter()
        .filter_map(|v| clock.wall_of(v))
        .collect()
}

/// How a series ends before the occurrence at `split` and how the rest goes on: the first rule
/// stops just before it, the second starts there (`COUNT` divided between them).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Split {
    pub before: String,
    pub after: String,
}

/// The occurrence at the wall key `wall` and how many come before it. `None` when the rule
/// cannot be read or never lands on `wall`.
pub fn locate(series: &Series<'_>, zones: SeriesZones<'_>, wall: i64) -> Option<(u64, Occurrence)> {
    let clock = SeriesClock::new(zones, series.is_all_day);
    let rule = clock.rule(series.rrule)?;
    let (start, span) = start_and_span(series, &clock)?;
    let before = clock.walk(&rule, start, |walls| {
        for (count, next) in (0_u64..).zip(walls) {
            if next >= wall {
                return (next == wall).then_some(count);
            }
        }
        None
    })?;
    let start_ms = clock.instant_of(wall);
    let end_ms = span.map(|span| {
        if series.is_all_day {
            clock.instant_of(wall + span)
        } else {
            start_ms + span * 1_000
        }
    });
    Some((
        before,
        Occurrence {
            wall,
            start_ms,
            end_ms,
        },
    ))
}

/// [`Split`] at the wall key `split`. `None` when the rule cannot be read or `split` is not one
/// of its occurrences after the first.
pub fn split(series: &Series<'_>, zones: SeriesZones<'_>, split: i64) -> Option<Split> {
    let clock = SeriesClock::new(zones, series.is_all_day);
    let rule = clock.rule(series.rrule)?;
    let (before_count, _) = locate(series, zones, split)?;
    if before_count == 0 {
        return None;
    }
    if let Some(total) = rule.count {
        return Some(Split {
            before: with_part(
                series.rrule,
                &["COUNT", "UNTIL"],
                &format!("COUNT={before_count}"),
            ),
            after: with_part(
                series.rrule,
                &["COUNT", "UNTIL"],
                &format!("COUNT={}", total.saturating_sub(before_count).max(1)),
            ),
        });
    }
    let until = if series.is_all_day {
        let day = CivilDate::from_days_since_epoch(split.div_euclid(DAY) - 1);
        day.key().replace('-', "")
    } else {
        stamp_utc(clock.instant_of(split) - 1_000)
    };
    Some(Split {
        before: with_part(series.rrule, &["COUNT", "UNTIL"], &format!("UNTIL={until}")),
        after: series.rrule.to_owned(),
    })
}

/// `YYYYMMDDTHHMMSSZ`, the UTC form RFC 5545 requires of an UNTIL beside a zoned start.
fn stamp_utc(ms: i64) -> String {
    let day = CivilDate::from_days_since_epoch(ms.div_euclid(86_400_000));
    let rest = ms.rem_euclid(86_400_000) / 1_000;
    format!(
        "{}T{:02}{:02}{:02}Z",
        day.key().replace('-', ""),
        rest / 3_600,
        rest / 60 % 60,
        rest % 60
    )
}

/// The rule without the parts named in `drop`, with `part` appended.
fn with_part(rrule: &str, drop: &[&str], part: &str) -> String {
    let mut parts: Vec<&str> = rrule
        .trim()
        .trim_start_matches("RRULE:")
        .split(';')
        .filter(|p| !p.is_empty())
        .filter(|p| {
            let key = p.split_once('=').map_or(*p, |(k, _)| k).trim();
            !drop.iter().any(|d| key.eq_ignore_ascii_case(d))
        })
        .collect();
    parts.push(part);
    parts.join(";")
}

const WEEKDAYS: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/// The rule with each BYDAY weekday moved `days` along (ordinals kept), so a series moved from
/// Tuesday to Wednesday repeats on Wednesdays. Other parts stay as written.
pub fn shift_weekdays(rrule: &str, days: i64) -> String {
    let shift = days.rem_euclid(7);
    if shift == 0 {
        return rrule.to_owned();
    }
    rrule
        .split(';')
        .map(|part| {
            let Some((key, value)) = part.split_once('=') else {
                return part.to_owned();
            };
            if !key.trim().eq_ignore_ascii_case("BYDAY") {
                return part.to_owned();
            }
            let moved: Vec<String> = value
                .split(',')
                .map(|entry| {
                    let entry = entry.trim();
                    let Some(split) = entry.len().checked_sub(2) else {
                        return entry.to_owned();
                    };
                    let (ordinal, code) = entry.split_at(split);
                    match WEEKDAYS.iter().position(|d| code.eq_ignore_ascii_case(d)) {
                        Some(index) => {
                            let next = (index as i64 + shift).rem_euclid(7) as usize;
                            format!("{ordinal}{}", WEEKDAYS[next])
                        }
                        None => entry.to_owned(),
                    }
                })
                .collect();
            format!("{key}={}", moved.join(","))
        })
        .collect::<Vec<_>>()
        .join(";")
}

#[cfg(test)]
#[path = "event_series_tests.rs"]
mod tests;
