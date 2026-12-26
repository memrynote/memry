import Foundation
import Testing
import WidgetKit

@testable import Memry

// #4926. The Month timeline as a pure function of `calendar.json`, `meta.json`,
// the date and the time zone: the month each entry draws, the week start of
// its grid, the days it dots, and the states around them.

private let zone = TimeZone(identifier: "America/New_York") ?? .gmt

private func at(_ key: String, hour: Double = 0) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let parts = key.split(separator: "-").compactMap { Int($0) }
    let midnight = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    return (midnight ?? .distantPast).addingTimeInterval(hour * 3600)
}

/// Seven days from `first`, each cut at its midnight in `zone`, an event at
/// 10:00 on `first`, and `marks`.
private func file(first: String, marks: [String: Int]?) -> SnapshotRead<CalendarSnapshot> {
    let keys = (0 ..< CalendarSnapshot.dayCount).map { CalendarDates.addDays(first, $0) }
    let event = CalendarSnapshot.Item(
        title: "Standup", startAt: at(first, hour: 10), endAt: at(first, hour: 11), isAllDay: false, color: nil,
        kind: "event"
    )
    return .found(CalendarSnapshot(
        vaultId: "vault-1", writtenAt: at(first, hour: 8),
        days: keys.map { CalendarSnapshot.Day(date: $0, items: $0 == first ? ["e"] : [], startAt: at($0), count: nil) },
        items: ["e": event], marks: marks
    ))
}

private func meta(weekStartsOn: Int = 1, calendar: Bool = true, showContent: Bool = true) -> SnapshotRead<WidgetMeta> {
    var features = WidgetMeta.Features.allOn
    features.calendar = calendar
    return .found(WidgetMeta(
        vaultId: "vault-1", writtenAt: .distantPast, features: features, calendarWeekStartsOn: weekStartsOn,
        accentHex: "#000000", showContent: showContent
    ))
}

private func page(_ entry: MonthEntry) -> MonthPage? {
    if case let .content(page) = entry.state { page } else { nil }
}

@Suite("Month timeline")
struct MonthTimelineTests {
    @Test("an entry on the first day of the next month draws that month and its marks")
    func monthChangesInsideTheFile() throws {
        let marks = ["2027-01-29": 2, "2027-01-31": 1, "2027-02-01": 1, "2027-02-14": 3]
        let file = file(first: "2027-01-29", marks: marks)
        let timeline = MonthTimeline.timeline(file: file, meta: meta(), now: at("2027-01-29", hour: 9), zone: zone)

        let january = try #require(timeline.entries.first.flatMap(page))
        #expect(january.today == "2027-01-29")
        #expect(january.grid.first(where: january.isInMonth) == "2027-01-01")
        #expect(january.marks == ["2027-01-29": 2, "2027-01-31": 1])

        let midnight = try #require(timeline.entries.first { $0.date == at("2027-02-01") })
        let february = try #require(page(midnight))
        #expect(february.today == "2027-02-01")
        #expect(february.grid.filter(february.isInMonth) == (0 ..< 28).map { CalendarDates.addDays("2027-02-01", $0) })
        #expect(february.marks == ["2027-02-01": 1, "2027-02-14": 3])
        // Just before midnight the grid still shows January.
        let late = MonthTimeline.entry(file: file, meta: meta(), at: at("2027-01-31", hour: 23.99), zone: zone)
        #expect(page(late)?.today == "2027-01-31")
    }

    @Test("the grid starts its weeks on the vault's week start, as the Calendar's month view does")
    func weekStarts() throws {
        let file = file(first: "2026-11-10", marks: [:])
        let now = at("2026-11-10", hour: 9)
        let entry = { (start: Int) in
            MonthTimeline.entry(file: file, meta: meta(weekStartsOn: start), at: now, zone: zone)
        }
        let monday = try #require(page(entry(1)))
        let sunday = try #require(page(entry(0)))
        // November 2026 starts on a Sunday.
        #expect(monday.grid == CalendarDates.monthGrid("2026-11-10", weekStartsOn: 1))
        #expect(monday.grid.first == "2026-10-26" && monday.grid.last == "2026-12-06")
        #expect(sunday.grid == CalendarDates.monthGrid("2026-11-10", weekStartsOn: 0))
        #expect(sunday.grid.first == "2026-11-01" && sunday.grid.last == "2026-12-05")
        #expect(CalendarDates.weeks(monday.grid).map(\.first) == [
            "2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"
        ])
        #expect(CalendarDates.weeks(sunday.grid).count == 5)
    }

    @Test("a month that needs six rows gets six whole weeks")
    func sixRows() throws {
        // August 2026 starts on a Saturday and has 31 days.
        let file = file(first: "2026-08-10", marks: [:])
        let shown = try #require(page(MonthTimeline.entry(
            file: file, meta: meta(weekStartsOn: 1), at: at("2026-08-10", hour: 9), zone: zone
        )))
        let weeks = CalendarDates.weeks(shown.grid)
        #expect(weeks.count == 6 && weeks.allSatisfy { $0.count == 7 })
        #expect(shown.grid.first == "2026-07-27" && shown.grid.last == "2026-09-06")
        #expect(shown.grid.filter(shown.isInMonth).count == 31)
    }

    @Test("only the days of the month with items are marked")
    func marksStayInTheMonth() throws {
        let marks = ["2026-08-03": 1, "2026-08-31": 4, "2026-09-01": 2, "2026-08-05": 0]
        let shown = try #require(page(MonthTimeline.entry(
            file: file(first: "2026-08-10", marks: marks), meta: meta(), at: at("2026-08-10", hour: 9), zone: zone
        )))
        #expect(shown.marks == ["2026-08-03": 1, "2026-08-31": 4])
        #expect(shown.grid.contains("2026-09-01"))
        #expect(shown.url("2026-08-03") == AppLink(
            destination: .calendar(date: "2026-08-03", event: nil), vaultId: "vault-1"
        ).url)
    }

    @Test("a file without marks draws Open Memry; Calendar off and an old file draw their states")
    func states() {
        let now = at("2026-08-10", hour: 9)
        let old = MonthTimeline.timeline(
            file: file(first: "2026-08-10", marks: nil), meta: meta(), now: now, zone: zone
        )
        guard case .noSnapshot = old.entries.first?.state, old.entries.count == 1 else {
            Issue.record("a file without marks drew \(String(describing: old.entries.first?.state))")
            return
        }
        let off = MonthTimeline.entry(file: file(first: "2026-08-10", marks: [:]), meta: meta(calendar: false), at: now)
        guard case .moduleOff(.calendar) = off.state else {
            Issue.record("Calendar off drew \(off.state)")
            return
        }
        let later = MonthTimeline.entry(
            file: file(first: "2026-08-10", marks: [:]), meta: meta(), at: at("2026-08-17", hour: 1), zone: zone
        )
        guard case .stale = later.state else {
            Issue.record("past the file's last day drew \(later.state)")
            return
        }
    }

    @Test("with content hidden the grid and marks stay and the agenda has no title")
    func contentHidden() throws {
        let shown = try #require(page(MonthTimeline.entry(
            file: file(first: "2026-08-10", marks: ["2026-08-10": 1]), meta: meta(showContent: false),
            at: at("2026-08-10", hour: 9), zone: zone
        )))
        #expect(shown.marks == ["2026-08-10": 1])
        #expect(shown.todayAgenda.rows.map(\.item.title) == [nil])
        #expect(shown.todayAgenda.rows.first?.item.displayTitle == "Event")
    }

    @Test("the timeline has an entry at each midnight of the file and ends stale")
    func entriesAtEachMidnight() {
        let timeline = MonthTimeline.timeline(
            file: file(first: "2026-08-10", marks: [:]), meta: meta(), now: at("2026-08-10", hour: 9), zone: zone
        )
        let dates = Set(timeline.entries.map(\.date))
        for offset in 1 ... CalendarSnapshot.dayCount {
            #expect(dates.contains(at(CalendarDates.addDays("2026-08-10", offset))), "no entry on day \(offset)")
        }
        guard case .stale = timeline.entries.last?.state else {
            Issue.record("the last entry is not stale")
            return
        }
    }
}
