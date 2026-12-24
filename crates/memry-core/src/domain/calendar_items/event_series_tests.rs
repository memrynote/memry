use std::collections::HashSet;

use super::*;
use crate::domain::calendar_items::zone::FixedZone;
use crate::domain::calendar_items::zone::tests::NewYork;

fn ms(text: &str) -> i64 {
    instants::to_epoch_ms(text).expect("instant")
}

fn starts(expansion: &Expansion) -> Vec<String> {
    expansion
        .occurrences
        .iter()
        .map(|o| iso(o.start_ms))
        .collect()
}

const NY: SeriesZones<'static> = SeriesZones {
    event: &NewYork,
    device: &NewYork,
};

fn weekly_tue_thu() -> Series<'static> {
    // Tuesday 2026-03-03 09:00 EST, an hour long.
    Series {
        start_at: "2026-03-03T14:00:00.000Z",
        end_at: Some("2026-03-03T15:00:00.000Z"),
        is_all_day: false,
        rrule: "FREQ=WEEKLY;BYDAY=TU,TH",
    }
}

#[test]
fn a_timed_series_keeps_its_wall_time_across_dst() {
    let got = expand(
        &weekly_tue_thu(),
        NY,
        &HashSet::new(),
        ms("2026-03-03T00:00:00.000Z"),
        ms("2026-03-13T00:00:00.000Z"),
    )
    .expect("series");
    // 09:00 EST is 14:00Z; after the 8 March change 09:00 EDT is 13:00Z.
    assert_eq!(
        starts(&got),
        [
            "2026-03-03T14:00:00.000Z",
            "2026-03-05T14:00:00.000Z",
            "2026-03-10T13:00:00.000Z",
            "2026-03-12T13:00:00.000Z",
        ]
    );
    let first = &got.occurrences[0];
    assert_eq!(first.end_ms, Some(first.start_ms + 3_600_000));
    assert!(!got.capped);
}

#[test]
fn exceptions_and_overridden_occurrences_are_skipped_by_their_original_start() {
    let series = weekly_tue_thu();
    let clock = SeriesClock::new(NY, false);
    let skip = walls_of(
        &clock,
        ["2026-03-05T14:00:00.000Z", "2026-03-10T13:00:00.000Z"],
    );
    let got = expand(
        &series,
        NY,
        &skip,
        ms("2026-03-03T00:00:00.000Z"),
        ms("2026-03-13T00:00:00.000Z"),
    )
    .expect("series");
    assert_eq!(
        starts(&got),
        ["2026-03-03T14:00:00.000Z", "2026-03-12T13:00:00.000Z"]
    );
}

#[test]
fn count_and_until_end_the_series() {
    let window = (
        ms("2026-03-01T00:00:00.000Z"),
        ms("2026-06-01T00:00:00.000Z"),
    );
    let counted = Series {
        rrule: "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=3",
        ..weekly_tue_thu()
    };
    let got = expand(&counted, NY, &HashSet::new(), window.0, window.1).expect("series");
    assert_eq!(got.occurrences.len(), 3);
    let until = Series {
        rrule: "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20260310T130000Z",
        ..weekly_tue_thu()
    };
    let got = expand(&until, NY, &HashSet::new(), window.0, window.1).expect("series");
    assert_eq!(
        starts(&got).last().map(String::as_str),
        Some("2026-03-10T13:00:00.000Z")
    );
    assert_eq!(got.occurrences.len(), 3);
}

#[test]
fn an_all_day_series_repeats_by_date_on_local_midnights() {
    // A two-day all-day event from Monday 2026-03-02, stored as New York midnights.
    let series = Series {
        start_at: "2026-03-02T05:00:00.000Z",
        end_at: Some("2026-03-04T05:00:00.000Z"),
        is_all_day: true,
        rrule: "FREQ=WEEKLY;UNTIL=20260316",
    };
    let got = expand(
        &series,
        NY,
        &HashSet::new(),
        ms("2026-03-01T00:00:00.000Z"),
        ms("2026-04-01T00:00:00.000Z"),
    )
    .expect("series");
    assert_eq!(
        starts(&got),
        [
            "2026-03-02T05:00:00.000Z",
            "2026-03-09T04:00:00.000Z",
            "2026-03-16T04:00:00.000Z",
        ]
    );
    assert_eq!(
        got.occurrences[1].end_ms.map(iso).as_deref(),
        Some("2026-03-11T04:00:00.000Z")
    );
    // An exception written as another zone's midnight still names the day.
    let clock = SeriesClock::new(NY, true);
    assert_eq!(
        clock.wall_of("2026-03-09T00:00:00.000Z"),
        clock.wall_of("2026-03-09T04:00:00.000Z")
    );
}

#[test]
fn an_occurrence_ending_before_the_range_is_left_out() {
    let got = expand(
        &weekly_tue_thu(),
        NY,
        &HashSet::new(),
        ms("2026-03-05T15:00:00.001Z"),
        ms("2026-03-10T14:00:00.000Z"),
    )
    .expect("series");
    assert_eq!(starts(&got), ["2026-03-10T13:00:00.000Z"]);
}

#[test]
fn a_runaway_rule_is_capped() {
    let series = Series {
        start_at: "2026-01-01T00:00:00.000Z",
        end_at: None,
        is_all_day: false,
        rrule: "FREQ=MINUTELY",
    };
    let utc = SeriesZones {
        event: &FixedZone(0),
        device: &FixedZone(0),
    };
    let got = expand(
        &series,
        utc,
        &HashSet::new(),
        ms("2026-01-01T00:00:00.000Z"),
        ms("2027-01-01T00:00:00.000Z"),
    )
    .expect("series");
    assert!(got.capped);
    assert_eq!(got.occurrences.len(), MAX_OCCURRENCES_PER_SERIES);
}

#[test]
fn an_unreadable_rule_is_no_series() {
    let series = Series {
        rrule: "BYDAY=TU",
        ..weekly_tue_thu()
    };
    assert!(expand(&series, NY, &HashSet::new(), 0, 1).is_none());
    assert_eq!(rule_text(&serde_json::json!({})), None);
    assert_eq!(rule_text(&serde_json::json!({ "rrule": " " })), None);
    assert_eq!(
        rule_text(&serde_json::json!({ "rrule": "FREQ=DAILY" })),
        Some("FREQ=DAILY")
    );
}

#[test]
fn a_split_ends_the_first_rule_just_before_the_occurrence() {
    let clock = SeriesClock::new(NY, false);
    let at = clock.wall_of("2026-03-10T13:00:00.000Z").expect("wall");
    let got = split(&weekly_tue_thu(), NY, at).expect("split");
    assert_eq!(got.before, "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20260310T125959Z");
    assert_eq!(got.after, "FREQ=WEEKLY;BYDAY=TU,TH");
    // The first occurrence and a day the rule never lands on are no split.
    let first = clock.wall_of("2026-03-03T14:00:00.000Z").expect("wall");
    assert_eq!(split(&weekly_tue_thu(), NY, first), None);
    let monday = clock.wall_of("2026-03-09T13:00:00.000Z").expect("wall");
    assert_eq!(split(&weekly_tue_thu(), NY, monday), None);
}

#[test]
fn a_split_divides_count_between_the_two_rules() {
    let series = Series {
        rrule: "FREQ=WEEKLY;COUNT=5;BYDAY=TU,TH",
        ..weekly_tue_thu()
    };
    let clock = SeriesClock::new(NY, false);
    let third = clock.wall_of("2026-03-10T13:00:00.000Z").expect("wall");
    let got = split(&series, NY, third).expect("split");
    assert_eq!(got.before, "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=2");
    assert_eq!(got.after, "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=3");
}

#[test]
fn an_all_day_split_ends_on_the_day_before() {
    let series = Series {
        start_at: "2026-03-02T05:00:00.000Z",
        end_at: None,
        is_all_day: true,
        rrule: "FREQ=DAILY",
    };
    let clock = SeriesClock::new(NY, true);
    let at = clock.wall_of("2026-03-05T05:00:00.000Z").expect("wall");
    let got = split(&series, NY, at).expect("split");
    assert_eq!(got.before, "FREQ=DAILY;UNTIL=20260304");
}

#[test]
fn weekdays_shift_with_the_series() {
    assert_eq!(
        shift_weekdays("FREQ=WEEKLY;BYDAY=TU,TH;INTERVAL=2", 1),
        "FREQ=WEEKLY;BYDAY=WE,FR;INTERVAL=2"
    );
    assert_eq!(
        shift_weekdays("FREQ=MONTHLY;BYDAY=-1SA", 1),
        "FREQ=MONTHLY;BYDAY=-1SU"
    );
    assert_eq!(
        shift_weekdays("FREQ=WEEKLY;BYDAY=MO", 7),
        "FREQ=WEEKLY;BYDAY=MO"
    );
    assert_eq!(shift_weekdays("FREQ=DAILY", -1), "FREQ=DAILY");
}
