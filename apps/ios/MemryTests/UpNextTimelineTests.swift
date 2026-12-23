import Foundation
import SwiftUI
import Testing
import WidgetKit

@testable import Memry

// #4925. The Up Next timeline as a pure function of `calendar.json`, the date
// and the time zone: what is next at each entry, where entries fall, and the
// stale entry at the end of the file.

private let zone = TimeZone(identifier: "America/New_York") ?? .gmt

private func at(_ day: Int, _ hour: Int, _ minute: Int = 0, month: Int = 1) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let components = DateComponents(year: 2026, month: month, day: day, hour: hour, minute: minute)
    return calendar.date(from: components) ?? .distantPast
}

private func timed(_ start: Date, _ end: Date?, kind: String = "event", title: String? = "T") -> CalendarSnapshot.Item {
    CalendarSnapshot.Item(title: title, startAt: start, endAt: end, isAllDay: false, color: nil, kind: kind)
}

private func allDay(_ day: Int) -> CalendarSnapshot.Item {
    CalendarSnapshot.Item(
        title: "All", startAt: at(day, 0), endAt: at(day + 1, 0), isAllDay: true, color: nil, kind: "event"
    )
}

/// A file written on 2026-01-14 covering seven days, the given ids on each.
private func file(_ items: [String: CalendarSnapshot.Item], days: [String: [String]] = [:], month: Int = 1,
                  first: Int = 14) -> SnapshotRead<CalendarSnapshot> {
    let keys = (0 ..< 7).map { String(format: "2026-%02d-%02d", month, first + $0) }
    return .found(CalendarSnapshot(
        vaultId: "vault-1", writtenAt: at(first, 8, month: month),
        days: keys.map { CalendarSnapshot.Day(date: $0, items: days[$0] ?? []) }, items: items
    ))
}

private var meta: SnapshotRead<WidgetMeta> {
    .found(WidgetMeta(
        vaultId: "vault-1", writtenAt: at(14, 8), features: .allOn, calendarWeekStartsOn: 1, accentHex: "#000000",
        showContent: true
    ))
}

private func page(_ entry: UpNextEntry) -> UpNextPage? {
    if case let .content(page) = entry.state { page } else { nil }
}

private func entry(_ timeline: Timeline<UpNextEntry>, at date: Date) -> UpNextEntry? {
    timeline.entries.last { $0.date <= date }
}

@Suite("Up Next timeline")
struct UpNextTimelineTests {
    @Test("next moves to the following event at the first one's end, and an event starting runs")
    func startAndEnd() throws {
        let read = file(
            ["a": timed(at(14, 9), at(14, 10)), "b": timed(at(14, 11), at(14, 12))],
            days: ["2026-01-14": ["a", "b"]]
        )
        let timeline = UpNextTimeline.timeline(file: read, meta: meta, now: at(14, 8), zone: zone)
        let dates = timeline.entries.map(\.date)

        let expected = [at(14, 8), at(14, 8, 30), at(14, 9), at(14, 10), at(14, 10, 30), at(14, 11), at(14, 12)]
        #expect(Array(dates.prefix(7)) == expected)
        let first = try #require(page(timeline.entries[0]))
        #expect(first.next?.id == "a" && first.next?.item.isRunning(at: first.now) == false)
        let started = try #require(entry(timeline, at: at(14, 9)).flatMap(page))
        #expect(started.next?.id == "a" && started.next?.item.isRunning(at: started.now) == true)
        let ended = try #require(entry(timeline, at: at(14, 10)).flatMap(page))
        #expect(ended.next?.id == "b" && ended.todayRows.map(\.id) == ["b"])
        let done = try #require(entry(timeline, at: at(14, 12)).flatMap(page))
        #expect(done.isEmpty)
        #expect(entry(timeline, at: at(14, 8, 30))?.relevance?.score == 1)
        #expect(timeline.entries[0].relevance?.score == 0.4)
    }

    /// The day view lists an item that runs past midnight first: a flight
    /// tonight comes before this afternoon's standup.
    @Test("next is today's earliest-starting timed item, not an overnight one the day lists first")
    func overnightIsNotNext() throws {
        let read = file(
            ["flight": timed(at(14, 22), at(15, 6)), "standup": timed(at(14, 13), at(14, 14))],
            days: ["2026-01-14": ["flight", "standup"], "2026-01-15": ["flight"]]
        )
        let timeline = UpNextTimeline.timeline(file: read, meta: meta, now: at(14, 12, 40), zone: zone)

        let first = try #require(page(timeline.entries[0]))
        #expect(first.next?.id == "standup")
        #expect(first.restOfToday.map(\.id) == ["flight"])
        #expect(timeline.entries[0].relevance?.score == 1)
        let after = try #require(entry(timeline, at: at(14, 14)).flatMap(page))
        #expect(after.next?.id == "flight")
        let overnight = try #require(page(UpNextTimeline.entry(file: read, meta: meta, at: at(15, 1), zone: zone)))
        #expect(overnight.next?.id == "flight")
    }

    /// A hotel stay from the 14th to the 17th is listed on each day it covers.
    @Test("a stay that began on an earlier day is next only once nothing else is left today")
    func multiDayStay() throws {
        let read = file(
            ["hotel": timed(at(14, 15), at(17, 11)), "standup": timed(at(15, 13), at(15, 14))],
            days: ["2026-01-14": ["hotel"], "2026-01-15": ["hotel", "standup"], "2026-01-16": ["hotel"]]
        )
        func next(at date: Date) -> String? {
            page(UpNextTimeline.entry(file: read, meta: meta, at: date, zone: zone))?.next?.id
        }

        #expect(next(at: at(14, 9)) == "hotel")
        let morning = try #require(page(UpNextTimeline.entry(file: read, meta: meta, at: at(15, 9), zone: zone)))
        #expect(morning.next?.id == "standup")
        #expect(morning.restOfToday.map(\.id) == ["hotel"])
        #expect(next(at: at(15, 14)) == "hotel")
        #expect(next(at: at(16, 9)) == "hotel")
    }

    @Test("two boundaries closer than five minutes are held five minutes apart")
    func closeBoundaries() throws {
        let read = file(
            ["a": timed(at(14, 9), at(14, 10)), "b": timed(at(14, 10, 3), at(14, 10, 30))],
            days: ["2026-01-14": ["a", "b"]]
        )
        let timeline = UpNextTimeline.timeline(file: read, meta: meta, now: at(14, 9, 58), zone: zone)
        let dates = timeline.entries.map(\.date)

        #expect(Array(dates.prefix(4)) == [at(14, 9, 58), at(14, 10, 3), at(14, 10, 8), at(14, 10, 30)])
        for (earlier, later) in zip(dates, dates.dropFirst()) {
            #expect(later.timeIntervalSince(earlier) >= UpNextTimeline.spacing)
        }
        let shifted = try #require(entry(timeline, at: at(14, 10, 8)).flatMap(page))
        #expect(shifted.next?.id == "b" && shifted.next?.item.isRunning(at: shifted.now) == true)
    }

    @Test("today's all-day item is listed but is next only once no timed item is left today")
    func allDayItem() throws {
        let read = file(
            ["x": allDay(14), "t": timed(at(14, 15), at(14, 16)), "y": allDay(15)],
            days: ["2026-01-14": ["x", "t"], "2026-01-15": ["y"]]
        )
        let timeline = UpNextTimeline.timeline(file: read, meta: meta, now: at(14, 13), zone: zone)

        let before = try #require(page(timeline.entries[0]))
        #expect(before.next?.id == "t" && before.todayRows.map(\.id) == ["x", "t"])
        #expect(before.restOfToday.map(\.id) == ["x"])
        let after = try #require(entry(timeline, at: at(14, 16)).flatMap(page))
        #expect(after.next?.id == "x" && !after.todayIsEmpty)
        // An all-day item adds no boundary: nothing half an hour before tomorrow.
        #expect(!timeline.entries.map(\.date).contains(at(14, 23, 30)))
        let tomorrow = try #require(entry(timeline, at: at(15, 0)).flatMap(page))
        #expect(tomorrow.next?.id == "y" && tomorrow.today == "2026-01-15")
    }

    @Test("a point in time is upcoming until it is reached, never runs and has no end boundary")
    func pointInTime() throws {
        let read = file(
            ["r": timed(at(14, 14), nil, kind: "reminder", title: nil), "e": timed(at(16, 9), at(16, 10))],
            days: ["2026-01-14": ["r"], "2026-01-16": ["e"]]
        )
        let timeline = UpNextTimeline.timeline(file: read, meta: meta, now: at(14, 13), zone: zone)

        let before = try #require(page(timeline.entries[0]))
        #expect(before.next?.id == "r" && before.next?.item.displayTitle == UpNextCopy.reminder)
        #expect(before.next?.item.isRunning(at: at(14, 14)) == false)
        let reached = try #require(entry(timeline, at: at(14, 14)).flatMap(page))
        #expect(reached.next?.id == "e" && reached.todayIsEmpty && reached.next?.day == "2026-01-16")
        let todays = timeline.entries.map(\.date).filter { $0 > at(14, 13) && $0 < at(15, 0) }
        #expect(todays == [at(14, 13, 30), at(14, 14)])
    }

    @Test("entries switch at each local midnight, a daylight-saving day included, then go stale")
    func midnightsAndEnd() throws {
        let days = (2 ... 8).map { String(format: "2026-03-%02d", $0) }
        let read = file([:], month: 3, first: 2)
        let timeline = UpNextTimeline.timeline(file: read, meta: meta, now: at(2, 10, month: 3), zone: zone)
        let dates = timeline.entries.map(\.date)

        #expect(dates == [at(2, 10, month: 3)] + (3 ... 9).map { at($0, 0, month: 3) })
        // 2026-03-08 has 23 hours in New York.
        #expect(at(9, 0, month: 3).timeIntervalSince(at(8, 0, month: 3)) == 23 * 3600)
        #expect(timeline.entries.dropLast().allSatisfy { page($0)?.isEmpty == true })
        #expect(zip(timeline.entries.dropLast(), days).allSatisfy { page($0)?.today == $1 })
        guard case .stale = try #require(timeline.entries.last).state else {
            Issue.record("the file's end does not draw stale")
            return
        }
        #expect(timeline.policy == .never)
    }

    @Test("a timeline past the entry limit ends early and asks again")
    func entryLimit() {
        var items: [String: CalendarSnapshot.Item] = [:]
        for index in 0 ..< 100 {
            items["e\(index)"] = timed(at(14, 9).addingTimeInterval(Double(index) * 3600), nil)
        }
        let timeline = UpNextTimeline.timeline(file: file(items), meta: meta, now: at(14, 8), zone: zone)

        #expect(timeline.entries.count == UpNextTimeline.entryLimit)
        #expect(timeline.policy == .atEnd)
    }

    @Test("Calendar off, no file and another vault's file draw their states")
    func states() {
        let off = SnapshotRead.found(WidgetMeta(
            vaultId: "vault-1", writtenAt: at(14, 8),
            features: WidgetMeta.Features(inbox: true, journal: true, tasks: true, calendar: false),
            calendarWeekStartsOn: 1, accentHex: "#000000", showContent: true
        ))
        let now = at(14, 9)
        let moduleOff = UpNextTimeline.timeline(file: file([:]), meta: off, now: now, zone: zone)
        let missing = UpNextTimeline.timeline(file: .missing, meta: meta, now: now, zone: zone)
        var other = file([:]).value
        other?.vaultId = "vault-2"
        let foreign = UpNextTimeline.timeline(file: other.map(SnapshotRead.found) ?? .missing, meta: meta, now: now,
                                              zone: zone)

        #expect(moduleOff.entries.first?.state.message == .moduleOff(.calendar) && moduleOff.entries.count == 1)
        #expect(missing.entries.first?.state.message == .openMemry)
        #expect(foreign.entries.first?.state.message == .openMemry)
    }

    /// A file written with content on, read after the switch went off and
    /// before the app rewrote it.
    @Test("with the content switch off the page draws no title, even one the file holds")
    func contentOffHidesTitles() throws {
        let read = file(
            ["a": timed(at(14, 9), at(14, 10), title: "Dentist"), "r": timed(at(14, 11), nil, kind: "reminder")],
            days: ["2026-01-14": ["a", "r"]]
        )
        let off = SnapshotRead.found(WidgetMeta(
            vaultId: "vault-1", writtenAt: at(14, 8), features: .allOn, calendarWeekStartsOn: 1,
            accentHex: "#000000", showContent: false
        ))
        let timeline = UpNextTimeline.timeline(file: read, meta: off, now: at(14, 8), zone: zone)

        let first = try #require(page(timeline.entries[0]))
        #expect(first.next?.item.displayTitle == UpNextCopy.event)
        #expect(first.restOfToday.map(\.item.displayTitle) == [UpNextCopy.reminder])
        #expect(first.next.map { UpNextCopy.inline($0.item) }?.contains("Dentist") == false)
    }

    @Test("a hidden title reads as what the item is, and VoiceOver reads no title where it is redacted")
    func hiddenTitles() {
        #expect(timed(at(14, 9), nil, title: nil).displayTitle == UpNextCopy.event)
        #expect(timed(at(14, 9), nil, kind: "reminder", title: nil).displayTitle == UpNextCopy.reminder)
        let item = timed(at(14, 9), nil, title: "Dentist")
        #expect(item.accessibilityTitle(redactions: []) == "Dentist")
        #expect(item.accessibilityTitle(redactions: .privacy).isEmpty)
    }
}
