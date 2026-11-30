import Foundation
import Testing
import WidgetKit

@testable import Memry

// #4925. Where the Up Next timeline's days begin and end, and how much one
// timeline holds: the days are the ones the app cut, read in another time
// zone too; a midnight entry never moves; a crowded week stays bounded.

private let newYork = TimeZone(identifier: "America/New_York") ?? .gmt
private let istanbul = TimeZone(identifier: "Europe/Istanbul") ?? .gmt

private func at(_ day: Int, _ hour: Int, _ minute: Int = 0, in zone: TimeZone = newYork) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let components = DateComponents(year: 2026, month: 1, day: day, hour: hour, minute: minute)
    return calendar.date(from: components) ?? .distantPast
}

private func timed(_ start: Date, _ end: Date) -> CalendarSnapshot.Item {
    CalendarSnapshot.Item(title: "T", startAt: start, endAt: end, isAllDay: false, color: nil, kind: "event")
}

private var meta: SnapshotRead<WidgetMeta> { .found(WidgetMeta(
    vaultId: "vault-1", writtenAt: at(14, 8), features: .allOn, calendarWeekStartsOn: 1, accentHex: "#000000",
    showContent: true
)) }

private func page(_ entry: UpNextEntry?) -> UpNextPage? {
    if case let .content(page)? = entry?.state { page } else { nil }
}

private func isStale(_ entry: UpNextEntry?) -> Bool {
    if case .stale? = entry?.state { true } else { false }
}

/// A week from the 14th whose 14th lists `today`, counts four items and
/// lists them all only until 17:00; the 15th lists a 09:00 meeting.
private func leftOut(_ today: [String: CalendarSnapshot.Item]) -> CalendarSnapshot {
    CalendarSnapshot(
        vaultId: "vault-1", writtenAt: at(14, 8),
        days: (14 ... 20).map { day in
            CalendarSnapshot.Day(
                date: String(format: "2026-01-%02d", day),
                items: day == 14 ? today.keys.sorted() : day == 15 ? ["meeting"] : [], startAt: at(day, 0),
                count: day == 14 ? 4 : nil, coveredUntil: day == 14 ? at(14, 17) : nil
            )
        },
        items: today.merging(["meeting": timed(at(15, 9), at(15, 10))]) { $1 }
    )
}

@Suite("Up Next timeline bounds")
struct UpNextBoundsTests {
    /// Written in Istanbul, read in New York after the flight: until the app
    /// writes again, a day is the one the app cut. 19:00 in New York is 03:00
    /// the next day in Istanbul, so the dinner running now is on that day,
    /// and that day is today.
    @Test("after a time zone change the widget's days are the ones the file was cut by")
    func timeZoneChange() throws {
        let keys = (13 ... 19).map { String(format: "2026-01-%02d", $0) }
        let file = CalendarSnapshot(
            vaultId: "vault-1", writtenAt: at(13, 10, in: istanbul),
            days: zip(keys, 13 ... 19).map { key, day in
                CalendarSnapshot.Day(date: key, items: key == "2026-01-15" ? ["dinner"] : [],
                                     startAt: at(day, 0, in: istanbul))
            },
            items: ["dinner": timed(at(14, 19), at(14, 21))]
        )
        let now = at(14, 20)
        let timeline = UpNextTimeline.timeline(file: .found(file), meta: meta, now: now, zone: newYork)

        let first = try #require(page(timeline.entries.first))
        #expect(first.today == "2026-01-15")
        #expect(first.next?.id == "dinner" && first.next?.day == first.today && !first.todayIsEmpty)
        let dates = timeline.entries.map(\.date)
        #expect(dates.contains(at(16, 0, in: istanbul)) && !dates.contains(at(15, 0)))
        #expect(page(timeline.entries.last { $0.date <= at(16, 0, in: istanbul) })?.today == "2026-01-16")
        #expect(dates.last == at(20, 0, in: istanbul))
        guard case .stale = try #require(timeline.entries.last).state else {
            Issue.record("the end of the file's last day does not draw stale")
            return
        }
    }

    /// An event ending at 23:58 puts a boundary two minutes before midnight;
    /// holding entries five minutes apart must not push midnight past it,
    /// or the widget calls yesterday "Today" until then.
    @Test("the entry at local midnight is never moved")
    func midnightNotMoved() throws {
        let keys = (14 ... 20).map { String(format: "2026-01-%02d", $0) }
        let file = CalendarSnapshot(
            vaultId: "vault-1", writtenAt: at(14, 8),
            days: keys.map { key in
                CalendarSnapshot.Day(date: key, items: ["2026-01-14": ["late"], "2026-01-15": ["early"]][key] ?? [])
            },
            items: ["late": timed(at(14, 22, 58), at(14, 23, 58)), "early": timed(at(15, 0, 2), at(15, 1))]
        )
        let timeline = UpNextTimeline.timeline(file: .found(file), meta: meta, now: at(14, 22), zone: newYork)
        let dates = timeline.entries.map(\.date)

        #expect(dates.contains(at(14, 23, 58)) && dates.contains(at(15, 0)))
        #expect(page(timeline.entries.last { $0.date <= at(15, 0) })?.today == "2026-01-15")
        // After midnight the five minutes hold again.
        #expect(dates.contains(at(15, 0, 5)))
    }

    /// The 14th lists two of its four items and holds them all until 17:00:
    /// from then the two left out may run or be over, so the count and Next
    /// are unknown and the widget draws stale, as past the file's last day.
    /// The stale entry is never moved off 17:00 by the five minutes.
    @Test("a day that left items out turns the widget stale where it stops listing them")
    func leftOutItems() throws {
        let file = leftOut(["a": timed(at(14, 13), at(14, 16, 58)), "b": timed(at(14, 16, 30), at(14, 18))])
        let timeline = UpNextTimeline.timeline(file: .found(file), meta: meta, now: at(14, 12), zone: newYork)
        let dates = timeline.entries.map(\.date)

        let before = try #require(page(timeline.entries.last { $0.date < at(14, 17) }))
        #expect(before.next?.id == "b" && before.restOfTodayCount == 2)
        #expect(dates.contains(at(14, 16, 58)) && dates.last == at(14, 17))
        #expect(isStale(timeline.entries.last))
        for date in [at(14, 17), at(14, 20), at(14, 23, 50), at(15, 9)] {
            #expect(isStale(UpNextTimeline.entry(file: .found(file), meta: meta, at: date, zone: newYork)))
        }
    }

    /// The 14th's items it lists end at 16:00, the first it left out starts
    /// at 17:00 or later: from 16:00 the next item is one it left out, so
    /// the widget draws stale rather than tomorrow's meeting or nothing.
    @Test("a day that left items out turns the widget stale once the items it lists are over")
    func leftOutAfterListedEnd() throws {
        let file = leftOut(["a": timed(at(14, 13), at(14, 14)), "b": timed(at(14, 15), at(14, 16))])
        let entry = { (date: Date) in UpNextTimeline.entry(file: .found(file), meta: meta, at: date, zone: newYork) }

        let before = try #require(page(entry(at(14, 15, 30))))
        #expect(before.next?.id == "b" && before.restOfTodayCount == 2)
        #expect(isStale(entry(at(14, 16))) && isStale(entry(at(14, 16, 30))))
        let timeline = UpNextTimeline.timeline(file: .found(file), meta: meta, now: at(14, 12), zone: newYork)
        #expect(timeline.entries.last?.date == at(14, 16) && isStale(timeline.entries.last))
    }

    /// 400 events a day: one entry keeps the rows a family can draw and the
    /// counts, not every row of seven days.
    @Test("a crowded week keeps each page to the rows a family draws, with today's count")
    func crowdedWeek() throws {
        var items: [String: CalendarSnapshot.Item] = [:]
        var days: [CalendarSnapshot.Day] = []
        for day in 0 ..< 7 {
            let ids = (0 ..< 400).map { "e\(day)-\($0)" }
            for (index, id) in ids.enumerated() {
                let start = at(14 + day, 0).addingTimeInterval(Double(index) * 120)
                items[id] = timed(start, start.addingTimeInterval(1800))
            }
            days.append(CalendarSnapshot.Day(date: String(format: "2026-01-%02d", 14 + day), items: ids))
        }
        let file = CalendarSnapshot(vaultId: "vault-1", writtenAt: at(14, 0), days: days, items: items)
        let timeline = UpNextTimeline.timeline(file: .found(file), meta: meta, now: at(14, 0), zone: newYork)

        let rows = timeline.entries.map { page($0)?.days.reduce(0) { $0 + $1.rows.count } ?? 0 }
        #expect(rows.max() ?? 0 <= UpNextPage.rowLimit * 2)
        let first = try #require(page(timeline.entries.first))
        #expect(first.next?.id == "e0-0" && first.restOfTodayCount == 399)
        #expect(first.todayRows.count == UpNextPage.rowLimit)
    }
}
