import Foundation
import MemryCore
import Testing

@testable import Memry

// Correctness, timezone/DST/leap-year/locale parity, cache invalidation, and
// regression tests for CalendarDates Hinnant arithmetic, Month/Year bucketing,
// and TimelineModel grouping/sorting.

private func perfTask(
    _ id: String,
    title: String? = nil,
    project: String = "p1",
    statusId: String? = nil,
    parent: String? = nil,
    priority: Int64 = 0,
    start: String? = nil,
    due: String? = nil,
    completedAt: String? = nil,
    archivedAt: String? = nil
) -> TaskItem {
    TaskItem(
        id: id,
        title: title ?? id,
        description: nil,
        projectId: project,
        statusId: statusId,
        parentId: parent,
        priority: priority,
        position: 0,
        dueDate: due,
        dueTime: nil,
        startDate: start,
        repeat: nil,
        isRepeating: false,
        repeatFrom: nil,
        sourceNoteId: nil,
        completedAt: completedAt,
        archivedAt: archivedAt,
        tags: [],
        linkedNoteIds: [],
        linkedCanvasIds: [],
        createdAt: nil,
        modifiedAt: nil,
        statusType: nil,
        isDone: completedAt != nil
    )
}

private func perfProject(
    _ id: String,
    _ name: String,
    color: String = "#3e63dd",
    archived: Bool = false,
    statuses: [StatusItem] = []
) -> ProjectItem {
    ProjectItem(
        id: id,
        name: name,
        description: nil,
        color: color,
        icon: nil,
        position: 0,
        isInbox: false,
        archivedAt: archived ? "2026-01-01T00:00:00.000Z" : nil,
        homeNoteId: nil,
        statuses: statuses
    )
}

private func perfItem(
    _ id: String,
    title: String? = nil,
    start: String,
    end: String?,
    allDay: Bool = false,
    type: String = "event",
    displayColor: String? = nil
) -> CalendarItem {
    CalendarItem(
        projectionId: "\(type):\(id)",
        sourceType: type,
        sourceId: id,
        title: title ?? id,
        descriptionPreview: nil,
        startAt: start,
        endAt: end,
        isAllDay: allDay,
        timezone: "UTC",
        visualType: type,
        editability: CalendarEditability(canMove: true, canResize: true, canEditText: true, canDelete: true),
        source: CalendarItemSource(
            provider: nil,
            calendarSourceId: nil,
            title: "memrynote",
            color: nil,
            kind: nil,
            isMemryManaged: true
        ),
        binding: nil,
        snoozeOffsetMinutes: nil,
        color: nil,
        displayColor: displayColor,
        noteId: nil,
        anchorId: nil,
        isTriggered: nil
    )
}

/// Reference Foundation-based day span matching the pre-optimization implementation.
private func referenceDaySpan(_ item: CalendarItem, timeZone: TimeZone) -> (start: String, end: String, days: Int) {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = timeZone
    func key(_ date: Date) -> String {
        let p = cal.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", p.year ?? 1970, p.month ?? 1, p.day ?? 1)
    }
    let startDate = CalendarDates.date(item.startAt)
    let endDate = item.endAt.flatMap(CalendarDates.date)
    let utcAllDay: Bool = {
        guard item.isAllDay, let startDate else { return false }
        let sUtc = Int64(startDate.timeIntervalSince1970).isMultiple(of: 86_400)
        let eUtc = endDate.map { Int64($0.timeIntervalSince1970).isMultiple(of: 86_400) } ?? true
        return sUtc && eUtc && timeZone.secondsFromGMT(for: startDate) != 0
    }()
    let startKey = utcAllDay ? String(item.startAt.prefix(10)) : (startDate.map(key) ?? String(item.startAt.prefix(10)))
    let endKey: String = {
        guard let endDate else { return startKey }
        if utcAllDay {
            let last = String(CalendarDates.iso(endDate.addingTimeInterval(-1)).prefix(10))
            return last < startKey ? startKey : last
        }
        let parts = cal.dateComponents([.hour, .minute, .second, .nanosecond], from: endDate)
        let midnight = parts.hour == 0 && parts.minute == 0 && parts.second == 0 && (parts.nanosecond ?? 0) < 1_000_000
        let inclusive = item.isAllDay || midnight ? endDate.addingTimeInterval(-0.001) : endDate
        let k = key(inclusive)
        return k < startKey ? startKey : k
    }()
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = .gmt
    func refIndex(_ k: String) -> Int {
        let p = k.split(separator: "-").compactMap { Int($0) }
        let d = utc.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))!
        let epoch = utc.date(from: DateComponents(year: 2020, month: 1, day: 1))!
        return Int((d.timeIntervalSince(epoch) / 86_400).rounded())
    }
    let days = min(max(refIndex(endKey) - refIndex(startKey) + 1, 1), 400)
    return (startKey, endKey, days)
}

@Suite("CalendarDates Hinnant arithmetic parity")
struct CalendarDatesParityTests {
    @Test func hinnant_matches_foundation_across_century_and_leap_years() {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt
        let epoch = utc.date(from: DateComponents(year: 2020, month: 1, day: 1))!

        let years = [1899, 1900, 1904, 1969, 1970, 1999, 2000, 2019, 2020, 2024, 2026, 2099, 2100]
        for year in years {
            let start = utc.date(from: DateComponents(year: year, month: 1, day: 1))!
            let dayCount = CalendarDates.isLeapYear(year) ? 366 : 365
            for offset in 0 ..< dayCount {
                let date = utc.date(byAdding: .day, value: offset, to: start)!
                let parts = utc.dateComponents([.year, .month, .day, .weekday], from: date)
                let key = String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
                let expectedIndex = Int((date.timeIntervalSince(epoch) / 86_400).rounded())
                let expectedWeekday = parts.weekday! - 1

                #expect(CalendarDates.dayIndex(key) == expectedIndex, "dayIndex mismatch on \(key)")
                #expect(CalendarDates.key(dayIndex: expectedIndex) == key, "key(dayIndex:) mismatch on \(key)")
                #expect(CalendarDates.weekday(key) == expectedWeekday, "weekday mismatch on \(key)")
                #expect(CalendarDates.isWeekend(key) == (expectedWeekday == 0 || expectedWeekday == 6))
            }
        }
    }

    @Test func addDays_addMonths_addYears_and_monthGrid_match_foundation() {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt

        func refKey(_ date: Date) -> String {
            let p = utc.dateComponents([.year, .month, .day], from: date)
            return String(format: "%04d-%02d-%02d", p.year!, p.month!, p.day!)
        }

        let anchors = [
            "1900-02-28", "2000-02-29", "2024-01-31", "2024-02-29",
            "2026-01-31", "2026-03-08", "2026-11-01", "2026-12-31"
        ]
        let dayDeltas = [-400, -31, -7, -1, 0, 1, 7, 31, 400]
        let monthDeltas = [-25, -12, -1, 0, 1, 2, 12, 25]
        let yearDeltas = [-4, -1, 0, 1, 4]

        for anchor in anchors {
            let p = anchor.split(separator: "-").compactMap { Int($0) }
            let base = utc.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))!

            for delta in dayDeltas {
                let expected = refKey(utc.date(byAdding: .day, value: delta, to: base)!)
                #expect(CalendarDates.addDays(anchor, delta) == expected, "addDays(\(anchor), \(delta))")
            }
            for delta in monthDeltas {
                let expected = refKey(utc.date(byAdding: .month, value: delta, to: base)!)
                #expect(CalendarDates.addMonths(anchor, delta) == expected, "addMonths(\(anchor), \(delta))")
            }
            for delta in yearDeltas {
                let expected = refKey(utc.date(byAdding: .year, value: delta, to: base)!)
                #expect(CalendarDates.addYears(anchor, delta) == expected, "addYears(\(anchor), \(delta))")
            }
            for weekStartsOn in [0, 1] {
                let grid = CalendarDates.monthGrid(anchor, weekStartsOn: weekStartsOn)
                let first = String(anchor.prefix(7)) + "-01"
                let fp = first.split(separator: "-").compactMap { Int($0) }
                let firstDate = utc.date(from: DateComponents(year: fp[0], month: fp[1], day: fp[2]))!
                let leading = ((utc.component(.weekday, from: firstDate) - 1) - weekStartsOn + 7) % 7
                let days = utc.range(of: .day, in: .month, for: firstDate)!.count
                let cells = Int((Double(leading + days) / 7).rounded(.up)) * 7
                let expected = (0 ..< cells).map { refKey(utc.date(byAdding: .day, value: $0 - leading, to: firstDate)!) }
                #expect(grid == expected, "monthGrid(\(anchor), weekStartsOn: \(weekStartsOn))")
            }
        }
    }

    @Test func key_minutes_and_daySpan_match_foundation_across_dst_and_extreme_timezones() throws {
        let zoneIds = [
            "UTC",
            "America/New_York",
            "Europe/Istanbul",
            "Pacific/Auckland",
            "Asia/Kathmandu",
            "Pacific/Honolulu",
            "America/Havana"
        ]
        // Instants around spring-forward, fall-back, midnight boundaries, leap day, and pre-1970.
        let baseTimestamps: [TimeInterval] = [
            -0.5,                                // 1969-12-31T23:59:59.500Z
            -86_400.25,                          // 1969-12-30T23:59:59.750Z
            0,                                   // 1970-01-01T00:00:00Z
            CalendarDates.date("2024-02-29T00:00:00.000Z")!.timeIntervalSince1970,
            CalendarDates.date("2026-03-08T06:59:59.000Z")!.timeIntervalSince1970, // NY spring-forward -1s
            CalendarDates.date("2026-03-08T07:00:00.000Z")!.timeIntervalSince1970, // NY spring-forward exact
            CalendarDates.date("2026-03-08T04:59:59.000Z")!.timeIntervalSince1970, // Havana midnight DST -1s
            CalendarDates.date("2026-03-08T05:00:00.000Z")!.timeIntervalSince1970, // Havana midnight DST exact
            CalendarDates.date("2026-04-05T13:59:59.000Z")!.timeIntervalSince1970, // Auckland fall-back
            CalendarDates.date("2026-09-27T14:00:00.000Z")!.timeIntervalSince1970, // Auckland spring-forward
            CalendarDates.date("2026-11-01T05:30:00.000Z")!.timeIntervalSince1970, // NY fall-back ambiguous hour
            CalendarDates.date("2026-11-01T06:30:00.000Z")!.timeIntervalSince1970  // NY fall-back post
        ]

        for zoneId in zoneIds {
            let tz = try #require(TimeZone(identifier: zoneId))
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = tz

            for ts in baseTimestamps {
                let date = Date(timeIntervalSince1970: ts)
                let p = cal.dateComponents([.year, .month, .day, .hour, .minute], from: date)
                let expectedKey = String(format: "%04d-%02d-%02d", p.year!, p.month!, p.day!)
                let expectedMinutes = p.hour! * 60 + p.minute!

                #expect(CalendarDates.key(date, timeZone: tz) == expectedKey, "key mismatch in \(zoneId) at \(ts)")
                #expect(CalendarDates.minutes(date, timeZone: tz) == expectedMinutes, "minutes mismatch in \(zoneId) at \(ts)")
            }

            // Test daySpan across local all-day, UTC all-day, midnight ends, sub-ms ends, and multi-day DST spans.
            let localStart = CalendarDates.iso(CalendarDates.start(of: "2026-03-07", timeZone: tz))
            let localEndAcrossDst = CalendarDates.iso(CalendarDates.start(of: "2026-03-10", timeZone: tz))
            let localMidnightEnd = CalendarDates.iso(CalendarDates.start(of: "2026-03-09", timeZone: tz))
            let localHalfMsPastMidnight = CalendarDates.iso(CalendarDates.start(of: "2026-03-09", timeZone: tz).addingTimeInterval(0.0005))
            let localTwoMsPastMidnight = CalendarDates.iso(CalendarDates.start(of: "2026-03-09", timeZone: tz).addingTimeInterval(0.002))

            let samples: [CalendarItem] = [
                perfItem("utc-all-day-1", start: "2026-10-12T00:00:00.000Z", end: "2026-10-13T00:00:00.000Z", allDay: true),
                perfItem("utc-all-day-3", start: "2026-03-07T00:00:00.000Z", end: "2026-03-10T00:00:00.000Z", allDay: true),
                perfItem("local-all-day-dst", start: localStart, end: localEndAcrossDst, allDay: true),
                perfItem("timed-midnight-end", start: localStart, end: localMidnightEnd, allDay: false),
                perfItem("timed-subms-end", start: localStart, end: localHalfMsPastMidnight, allDay: false),
                perfItem("timed-2ms-end", start: localStart, end: localTwoMsPastMidnight, allDay: false),
                perfItem("timed-no-end", start: "2026-11-01T05:30:00.000Z", end: nil, allDay: false),
                perfItem("inverted-end", start: "2026-11-02T12:00:00.000Z", end: "2026-11-01T12:00:00.000Z", allDay: false)
            ]

            for sample in samples {
                let got = CalendarDates.daySpan(sample, timeZone: tz)
                let expected = referenceDaySpan(sample, timeZone: tz)
                #expect(got.start == expected.start, "spanStart mismatch for \(sample.sourceId) in \(zoneId)")
                #expect(got.end == expected.end, "spanEnd mismatch for \(sample.sourceId) in \(zoneId)")
                #expect(got.days == expected.days, "spanDays mismatch for \(sample.sourceId) in \(zoneId)")
            }
        }
    }

    @Test func dayNumber_and_accessibleDay_match_formatStyle_across_locales() {
        let locales = ["en_US", "tr_TR", "de_DE", "ja_JP", "ar_SA", "ru_RU", "fr_FR"]
        let days = ["2024-02-29", "2026-01-01", "2026-03-08", "2026-09-24", "2026-12-31"]

        for locId in locales {
            let locale = Locale(identifier: locId)
            var utc = Calendar(identifier: .gregorian)
            utc.timeZone = .gmt
            utc.locale = locale

            var dayStyle = Date.FormatStyle.dateTime.day()
            dayStyle.locale = locale
            dayStyle.calendar = utc
            dayStyle.timeZone = .gmt

            var a11yStyle = Date.FormatStyle.dateTime.weekday(.wide).month(.wide).day()
            a11yStyle.locale = locale
            a11yStyle.calendar = utc
            a11yStyle.timeZone = .gmt

            for day in days {
                let utcDate = CalendarDates.utcMidnight(dayIndex: CalendarDates.dayIndex(day))
                #expect(CalendarDates.dayNumber(day, locale: locale) == dayStyle.format(utcDate), "dayNumber \(locId) \(day)")
                #expect(CalendarDates.accessibleDay(day, locale: locale) == a11yStyle.format(utcDate), "accessibleDay \(locId) \(day)")
            }
        }
    }
}

@MainActor
@Suite("Calendar bucketing, dots, and TimelineModel parity")
struct CalendarBucketingAndTimelineTests {
    @Test func monthBuckets_match_naive_filtering_across_timezones() throws {
        let grid = CalendarDates.monthGrid("2026-03-15", weekStartsOn: 1)
        let items: [CalendarItem] = [
            perfItem("single", start: "2026-03-08T14:00:00.000Z", end: "2026-03-08T15:00:00.000Z"),
            perfItem("allday-1", start: "2026-03-08T00:00:00.000Z", end: "2026-03-09T00:00:00.000Z", allDay: true),
            perfItem("multi-dst", start: "2026-03-07T00:00:00.000Z", end: "2026-03-11T00:00:00.000Z", allDay: true),
            perfItem("cross-month", start: "2026-02-20T00:00:00.000Z", end: "2026-03-03T00:00:00.000Z", allDay: true),
            perfItem("year-long", start: "2025-06-01T00:00:00.000Z", end: "2027-06-01T00:00:00.000Z", allDay: true),
            perfItem("outside", start: "2026-05-10T10:00:00.000Z", end: "2026-05-10T11:00:00.000Z"),
            perfItem("late-night", start: "2026-03-15T23:30:00.000Z", end: "2026-03-16T01:30:00.000Z")
        ]

        for zoneId in ["UTC", "America/New_York", "Asia/Kathmandu", "Pacific/Auckland"] {
            let tz = try #require(TimeZone(identifier: zoneId))
            let buckets = CalendarMonthBuckets(items: items, grid: grid, timeZone: tz)
            let refSpans = Dictionary(uniqueKeysWithValues: items.map { ($0.projectionId, referenceDaySpan($0, timeZone: tz)) })

            for day in grid {
                let expected = items.filter { item in
                    let s = refSpans[item.projectionId]!
                    return day >= s.start && day <= s.end
                }
                #expect(buckets.items(on: day).map(\.projectionId) == expected.map(\.projectionId), "items(on: \(day)) in \(zoneId)")

                let expectedOwn = expected
                    .filter { item in
                        let s = refSpans[item.projectionId]!
                        return !(s.days > 1)
                    }
                    .sorted { ($0.isAllDay ? 0 : 1, $0.startAt) < ($1.isAllDay ? 0 : 1, $1.startAt) }
                #expect(buckets.ownItems(on: day).map(\.projectionId) == expectedOwn.map(\.projectionId), "ownItems(on: \(day)) in \(zoneId)")
            }

            let expectedSpans = items.filter { refSpans[$0.projectionId]!.days > 1 }
            for row in 0 ..< grid.count / 7 {
                let week = Array(grid[row * 7 ..< row * 7 + 7])
                let expectedBars = CalendarLayout.spanRows(
                    expectedSpans,
                    week: week,
                    key: \.projectionId,
                    first: { refSpans[$0.projectionId]!.start },
                    last: { refSpans[$0.projectionId]!.end }
                )
                #expect(buckets.weekBars[row].map { "\($0.id):\($0.startColumn):\($0.endColumn):\($0.row)" }
                    == expectedBars.map { "\($0.id):\($0.startColumn):\($0.endColumn):\($0.row)" },
                    "weekBars[\(row)] in \(zoneId)")
            }
        }
    }

    @Test func yearBusyDays_matches_naive_expansion_including_400_day_cap_and_leap_year() throws {
        let tz = try #require(TimeZone(identifier: "America/New_York"))
        let items: [CalendarItem] = [
            perfItem("leap-day", start: "2024-02-29T12:00:00.000Z", end: "2024-02-29T13:00:00.000Z"),
            perfItem("cross-start", start: "2023-12-30T00:00:00.000Z", end: "2024-01-03T00:00:00.000Z", allDay: true),
            perfItem("cross-end", start: "2024-12-30T00:00:00.000Z", end: "2025-01-04T00:00:00.000Z", allDay: true),
            // Starts > 400 days before 2024-06-01: naive `spanDays` caps at 400 so it ends before June 2024.
            perfItem("long-cap", start: "2023-01-01T00:00:00.000Z", end: "2025-01-01T00:00:00.000Z", allDay: true)
        ]

        let busy = CalendarYearBusyDays(items: items, year: 2024, timeZone: tz)
        let naive = Set(items.flatMap { item -> [String] in
            let s = referenceDaySpan(item, timeZone: tz)
            return (0 ..< s.days).map { CalendarDates.addDays(s.start, $0) }
        })

        let startIdx = CalendarDates.dayIndex("2024-01-01")
        for offset in 0 ..< 366 {
            let day = CalendarDates.key(dayIndex: startIdx + offset)
            #expect(busy.contains(day) == naive.contains(day), "yearBusy mismatch on \(day)")
        }
        #expect(!busy.contains("2023-12-31"))
        #expect(!busy.contains("2025-01-01"))
    }

    @Test func dayDots_distinctHues_matches_reference_order_and_limit() {
        let items = [
            perfItem("n1", start: "2026-09-24T09:00:00.000Z", end: nil, type: "note"),
            perfItem("t1", start: "2026-09-24T10:00:00.000Z", end: nil, type: "task"),
            perfItem("e1", start: "2026-09-24T11:00:00.000Z", end: nil, type: "event", displayColor: "#ef4444"),
            perfItem("e2", start: "2026-09-24T12:00:00.000Z", end: nil, type: "event"),
            perfItem("r1", start: "2026-09-24T13:00:00.000Z", end: nil, type: "reminder")
        ]
        let order = CalendarVisualType.allCases.map(\.rawValue)
        var expected: [Tokens.Calendar.Hue] = []
        for item in items.sorted(by: { (order.firstIndex(of: $0.visualType) ?? 9) < (order.firstIndex(of: $1.visualType) ?? 9) }) {
            let hue = CalendarItemStyle.hue(item)
            if !expected.contains(hue) { expected.append(hue) }
        }
        #expect(CalendarDayDots.distinctHues(items, limit: 3) == Array(expected.prefix(3)))
        #expect(CalendarDayDots.distinctHues(items, limit: 5) == expected)
    }

    @Test func timelineModel_groups_preserves_exact_ordering_and_grouping_across_all_modes() {
        let projects = [
            perfProject("p1", "Alpha", statuses: [
                StatusItem(id: "s-todo", name: "Todo", color: "#888", position: 0, isDefault: true, isDone: false, statusType: "todo"),
                StatusItem(id: "s-prog", name: "Doing", color: "#00f", position: 1, isDefault: false, isDone: false, statusType: "in_progress"),
                StatusItem(id: "s-done", name: "Done", color: "#0f0", position: 2, isDefault: false, isDone: true, statusType: "done")
            ]),
            perfProject("p2", "Beta", color: "#22c55e")
        ]
        let tasks = [
            perfTask("t10", title: "Task 10", project: "p1", statusId: "s-todo", priority: 2, start: "2026-09-05", due: "2026-09-08"),
            perfTask("t2", title: "Task 2", project: "p1", statusId: "s-todo", priority: 2, start: "2026-09-05", due: "2026-09-08"),
            perfTask("t-short", title: "Task 1", project: "p1", statusId: "s-prog", priority: 4, start: "2026-09-05", due: "2026-09-06"),
            perfTask("t-sub", title: "Subtask A", project: "p1", statusId: "s-prog", parent: "t2", priority: 1, due: "2026-09-04"),
            perfTask("t-open", title: "Open Start", project: "p1", statusId: "s-todo", priority: 3, start: "2026-09-05"),
            perfTask("t-undated-b", title: "Zeta", project: "p1", statusId: "s-todo", priority: 0),
            perfTask("t-undated-a", title: "Alpha", project: "p1", statusId: "s-todo", priority: 0),
            perfTask("t-done", title: "Finished", project: "p1", statusId: "s-done", priority: 1, due: "2026-09-03", completedAt: "2026-09-03T10:00:00.000Z"),
            perfTask("t-overdue", title: "Late", project: "p2", priority: 4, due: "2026-06-01")
        ]
        let events = [
            perfItem("ev2", title: "Summit B", start: "2026-09-10T00:00:00.000Z", end: "2026-09-12T00:00:00.000Z", allDay: true),
            perfItem("ev1", title: "Summit A", start: "2026-09-10T00:00:00.000Z", end: "2026-09-11T00:00:00.000Z", allDay: true)
        ]
        let window = TimelineModel.window(anchor: "2026-09-15", zoom: .months, weekStartsOn: 1)

        // Verify natural numeric tie-break ("Task 2" before "Task 10") and shorter end bound first ("Task 1" before "Task 2").
        var settings = TimelineSettings()
        settings.showSubtasks = true
        settings.showCompleted = true
        settings.showUndated = true
        settings.showEvents = true

        for groupBy in TimelineGroupBy.allCases {
            for orderBy in TimelineOrderBy.allCases {
                settings.groupBy = groupBy
                settings.orderBy = orderBy
                let groups = TimelineModel.groups(
                    tasks: tasks,
                    projects: projects,
                    events: events,
                    window: window,
                    today: "2026-09-15",
                    settings: settings
                )
                #expect(groups.first?.id == "events")
                if groupBy == .project && orderBy == .start {
                    let p1 = groups.first { $0.id == "project:p1" }!
                    let titles = p1.rows.compactMap { row -> String? in
                        if case let .task(t) = row { return t.task.title }
                        return nil
                    }
                    #expect(titles == ["Finished", "Task 1", "Task 2", "Subtask A", "Task 10", "Open Start", "Alpha", "Zeta"])
                }
                if groupBy == .status {
                    #expect(groups.dropFirst().map { $0.id } == ["status:todo", "status:in_progress", "status:done"])
                }
                if groupBy == .priority {
                    let ids = groups.dropFirst().map { $0.id }
                    #expect(ids == ["priority:4", "priority:3", "priority:2", "priority:1", "priority:0"])
                }
            }
        }
    }

    @Test func renderCache_invalidates_on_filter_timezone_and_task_mutations() throws {
        let cache = CalendarRenderCache()
        let window = CalendarWindow(startAt: "2026-03-01T00:00:00.000Z", endAt: "2026-04-01T00:00:00.000Z")
        let grid = CalendarDates.monthGrid("2026-03-15", weekStartsOn: 1)
        let event = perfItem("late", start: "2026-03-15T23:30:00.000Z", end: "2026-03-16T00:30:00.000Z")
        var state = CalendarViewState()

        let utc = try #require(TimeZone(identifier: "UTC"))
        let ny = try #require(TimeZone(identifier: "America/New_York"))
        let istanbul = try #require(TimeZone(identifier: "Europe/Istanbul"))

        let bucketsUtc = cache.monthBuckets(window: window, grid: grid, visibleItems: [event], state: state, timeZone: utc)
        let bucketsIstanbul = cache.monthBuckets(window: window, grid: grid, visibleItems: [event], state: state, timeZone: istanbul)
        #expect(bucketsUtc.items(on: "2026-03-15").count == 1)
        #expect(bucketsIstanbul.items(on: "2026-03-16").count == 1)
        #expect(bucketsIstanbul.items(on: "2026-03-15").isEmpty)

        // Filter change invalidates visibleItems cache.
        let visibleAll = cache.visibleItems(window: window, raw: [event], state: state, sources: [])
        #expect(visibleAll.count == 1)
        state.showMemryItems = false
        let visibleNone = cache.visibleItems(window: window, raw: [event], state: state, sources: [])
        #expect(visibleNone.isEmpty)
        state.showMemryItems = true

        // Timeline snapshot invalidates when tasks array mutates via COW or timezone changes.
        let projects = [perfProject("p1", "Launch")]
        var tasks = [perfTask("t1", start: "2026-03-10", due: "2026-03-12")]
        let snap1 = cache.timelineSnapshot(
            anchor: "2026-03-15", today: "2026-03-15", weekStartsOn: 1,
            state: state, range: window, events: [event], tasks: tasks, projects: projects, timeZone: ny
        )
        #expect(snap1.taskCount == 1)

        tasks.append(perfTask("t2", start: "2026-03-14", due: "2026-03-16"))
        let snap2 = cache.timelineSnapshot(
            anchor: "2026-03-15", today: "2026-03-15", weekStartsOn: 1,
            state: state, range: window, events: [event], tasks: tasks, projects: projects, timeZone: ny
        )
        #expect(snap2.taskCount == 2)
    }

    @Test func large_scale_month_year_and_timeline_stay_fast() {
        let grid = CalendarDates.monthGrid("2026-12-15", weekStartsOn: 1)
        let decStart = CalendarDates.dayIndex("2026-12-01")
        let monthItems: [CalendarItem] = (0 ..< 1_766).map { i in
            let dayIdx = decStart + (i % 31)
            let s = CalendarDates.key(dayIndex: dayIdx)
            let e = (i % 20 == 0) ? CalendarDates.key(dayIndex: dayIdx + 2) : s
            return perfItem("m\(i)", start: "\(s)T09:00:00.000Z", end: "\(e)T10:00:00.000Z", allDay: i % 10 == 0)
        }
        let clock = ContinuousClock()
        let monthDuration = clock.measure {
            let buckets = CalendarMonthBuckets(items: monthItems, grid: grid)
            var count = 0
            for day in grid {
                count += buckets.items(on: day).count + CalendarDates.dayNumber(day).count
            }
            #expect(count > 0)
        }

        let yearStart = CalendarDates.dayIndex("2026-01-01")
        let yearItems: [CalendarItem] = (0 ..< 5_000).map { i in
            let dayIdx = yearStart + (i % 365)
            let s = CalendarDates.key(dayIndex: dayIdx)
            let e = (i % 25 == 0) ? CalendarDates.key(dayIndex: dayIdx + 2) : s
            return perfItem("y\(i)", start: "\(s)T09:00:00.000Z", end: "\(e)T10:00:00.000Z", allDay: i % 10 == 0)
        }
        let yearDuration = clock.measure {
            let busy = CalendarYearBusyDays(items: yearItems, year: 2026)
            var busyCount = 0
            for offset in 0 ..< 365 {
                if busy.contains(dayIndex: yearStart + offset) { busyCount += 1 }
            }
            #expect(busyCount == 365)
        }

        // Generous bounds for debug simulator parallel runs (still catch any O(N^2) or Foundation-alloc regression).
        #expect(monthDuration < .milliseconds(500), "month bucketing took \(monthDuration)")
        #expect(yearDuration < .milliseconds(500), "year busy set took \(yearDuration)")
    }
}
