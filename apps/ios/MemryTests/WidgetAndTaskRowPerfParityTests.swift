import Foundation
import MemryCore
import Testing

@testable import Memry

// Parity and edge-case tests for:
// 1. CalendarWidgetExporter single-pass O(N) marks/agenda + CalendarZoneOffsets
// 2. TaskBlockRow.dueLabel cached locale/calendar formatting
// 3. QuickAddTrigger static regex matching across Unicode, emoji, and RTL

private func makeCalendarItem(
    _ id: String,
    start: String,
    end: String?,
    allDay: Bool = false,
    type: String = "event"
) -> CalendarItem {
    CalendarItem(
        projectionId: "\(type):\(id)",
        sourceType: type,
        sourceId: id,
        title: "Title \(id)",
        descriptionPreview: nil,
        startAt: start,
        endAt: end,
        isAllDay: allDay,
        timezone: "UTC",
        visualType: type,
        editability: CalendarEditability(
            canMove: true,
            canResize: true,
            canEditText: true,
            canDelete: true
        ),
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
        displayColor: "#3e63dd",
        noteId: nil,
        anchorId: nil,
        isTriggered: nil
    )
}

private func edgeCaseCalendarItems() -> [CalendarItem] {
    [
        // Multi-day starting before window, ending inside
        makeCalendarItem("pre-in", start: "2024-01-25T00:00:00.000Z", end: "2024-02-05T00:00:00.000Z", allDay: true),
        // Multi-day starting before window, ending after entire 2-month window
        makeCalendarItem("full-span", start: "2024-01-01T10:00:00.000Z", end: "2024-05-01T10:00:00.000Z"),
        // Multi-day starting inside window, ending after window
        makeCalendarItem("in-post", start: "2024-03-25T12:00:00.000Z", end: "2024-04-10T12:00:00.000Z"),
        // Completely outside window
        makeCalendarItem("before", start: "2024-01-10T10:00:00.000Z", end: "2024-01-11T10:00:00.000Z"),
        makeCalendarItem("after", start: "2024-04-05T10:00:00.000Z", end: "2024-04-06T10:00:00.000Z"),
        // Leap day Feb 29 2024
        makeCalendarItem("leap", start: "2024-02-29T14:00:00.000Z", end: "2024-02-29T15:00:00.000Z"),
        // DST spring-forward in America/New_York (2024-03-10)
        makeCalendarItem("dst-spring", start: "2024-03-10T06:30:00.000Z", end: "2024-03-10T08:30:00.000Z"),
        // Zero-duration and inverted start > end
        makeCalendarItem("zero", start: "2024-02-28T15:00:00.000Z", end: "2024-02-28T15:00:00.000Z"),
        makeCalendarItem("inverted", start: "2024-02-28T16:00:00.000Z", end: "2024-02-28T14:00:00.000Z"),
        // Point reminder (endAt = nil)
        makeCalendarItem("reminder", start: "2024-02-28T18:00:00.000Z", end: nil, type: "reminder"),
        // Note property (tests stand-in redaction with showContent = false)
        makeCalendarItem(
            "prop",
            start: "2024-03-01T00:00:00.000Z",
            end: "2024-03-02T00:00:00.000Z",
            allDay: true,
            type: "note"
        ),
        // Task must be excluded from both agenda and marks
        makeCalendarItem(
            "task-excluded",
            start: "2024-02-28T10:00:00.000Z",
            end: "2024-02-28T11:00:00.000Z",
            type: "task"
        ),
        // Tie-breaking (identical startDate)
        makeCalendarItem("tie-first", start: "2024-03-01T14:00:00.000Z", end: "2024-03-01T15:00:00.000Z"),
        makeCalendarItem("tie-second", start: "2024-03-01T14:00:00.000Z", end: "2024-03-01T16:00:00.000Z"),
        // Already ended before `now` (counted in marks, excluded from agenda)
        makeCalendarItem("ended-today", start: "2024-02-28T01:00:00.000Z", end: "2024-02-28T02:00:00.000Z"),
        // Malformed startAt
        makeCalendarItem("malformed", start: "not-a-date", end: nil)
    ]
}

/// Reference day-by-day schedule computation matching the pre-optimization
/// `JournalDayScheduleItems.on` + `CalendarWidgetExporter` loops.
private func referenceSchedule(
    visible: [CalendarItem],
    window: CalendarWidgetExporter.ScheduleWindow,
    showContent: Bool
) -> CalendarWidgetExporter.ScheduleResult {
    func onDay(_ day: String) -> [CalendarItem] {
        visible
            .filter { item in
                guard item.visualType != "task" else { return false }
                let span = CalendarDates.daySpan(item, timeZone: window.timeZone)
                return day >= span.start && day <= span.end
            }
            .sorted { lhs, rhs in
                let leftSpan = lhs.isAllDay || CalendarDates.daySpan(lhs, timeZone: window.timeZone).isMultiDay
                let rightSpan = rhs.isAllDay || CalendarDates.daySpan(rhs, timeZone: window.timeZone).isMultiDay
                return leftSpan != rightSpan ? leftSpan : lhs.startDate < rhs.startDate
            }
    }

    var ids: [String: String] = [:]
    var items: [String: CalendarSnapshot.Item] = [:]
    var days: [CalendarSnapshot.Day] = []

    for offset in 0 ..< CalendarSnapshot.dayCount {
        let day = CalendarDates.addDays(window.today, offset)
        let left = onDay(day).filter { item in
            let snap = CalendarSnapshot.Item(
                title: nil,
                startAt: item.startDate,
                endAt: item.endDate,
                isAllDay: item.isAllDay,
                color: item.displayColor,
                kind: item.visualType
            )
            return !snap.hasEnded(at: window.now)
        }
        let agenda = left.prefix(CalendarWidgetExporter.idLimit)
        for item in agenda where ids[item.projectionId] == nil {
            let id = showContent || !item.projectionId.hasPrefix("note:")
                ? item.projectionId : "\(CalendarSnapshot.standInPrefix)\(ids.count)"
            ids[item.projectionId] = id
            items[id] = CalendarSnapshot.Item(
                title: showContent ? item.title : nil,
                startAt: item.startDate,
                endAt: item.endDate,
                isAllDay: item.isAllDay,
                color: item.displayColor,
                kind: item.visualType
            )
        }
        days.append(CalendarSnapshot.Day(
            date: day,
            items: agenda.compactMap { ids[$0.projectionId] },
            startAt: CalendarDates.start(of: day, timeZone: window.timeZone),
            count: left.count,
            coveredUntil: left.dropFirst(CalendarWidgetExporter.idLimit).map(\.startDate).min()
        ))
    }

    var marks: [String: Int] = [:]
    var cursor = window.marksStart
    while cursor < window.marksEnd {
        let count = onDay(cursor).count
        if count > 0 { marks[cursor] = count }
        cursor = CalendarDates.addDays(cursor, 1)
    }
    return CalendarWidgetExporter.ScheduleResult(days: days, items: items, marks: marks)
}

private func referenceDueLabel(_ text: String, locale: Locale, calendar: Calendar) -> String? {
    let parser = DateFormatter()
    parser.dateFormat = "yyyy-MM-dd"
    parser.locale = Locale(identifier: "en_US_POSIX")
    parser.calendar = Calendar(identifier: .gregorian)
    parser.timeZone = .gmt
    guard let date = parser.date(from: String(text.prefix(10))) else { return nil }
    var style = Date.FormatStyle(locale: locale, calendar: calendar).month(.abbreviated).day()
    style.timeZone = .gmt
    return date.formatted(style)
}

@Suite("Widget calendar, task block row, and quick-add parity")
struct WidgetAndTaskRowPerfParityTests {
    // MARK: - 1. CalendarWidgetExporter

    @Test("single-pass schedule and marks match reference across DST, extreme zones, multi-day, and edge events")
    func calendarExporterParityAcrossZonesAndEdgeCases() throws {
        let items = edgeCaseCalendarItems()
        let now = try #require(CalendarDates.date("2024-02-28T12:00:00.000Z"))
        let zones = [
            "UTC",
            "America/New_York",
            "Europe/Istanbul",
            "Australia/Lord_Howe",
            "Pacific/Chatham",
            "Pacific/Kiritimati",
            "Pacific/Niue",
            "Asia/Tokyo"
        ]

        for zoneId in zones {
            let timeZone = try #require(TimeZone(identifier: zoneId))
            let window = CalendarWidgetExporter.ScheduleWindow(
                today: "2024-02-28",
                marksStart: "2024-02-01",
                marksEnd: "2024-04-01",
                now: now,
                timeZone: timeZone
            )
            for showContent in [true, false] {
                let actual = CalendarWidgetExporter.snapshotSchedule(
                    visible: items,
                    window: window,
                    showContent: showContent
                )
                let expected = referenceSchedule(visible: items, window: window, showContent: showContent)
                #expect(actual == expected, "schedule mismatch in \(zoneId) showContent=\(showContent)")
            }
            let actualMarks = CalendarWidgetExporter.marks(
                from: "2024-02-01",
                to: "2024-04-01",
                in: items,
                timeZone: timeZone
            )
            let expectedMarks = referenceSchedule(visible: items, window: window, showContent: true).marks
            #expect(actualMarks == expectedMarks, "marks mismatch in \(zoneId)")
        }
    }

    @Test("snapshotSchedule matches JournalDayScheduleItems.on in current zone including fall-back DST")
    func calendarExporterMatchesJournalDayScheduleItems() throws {
        let items = [
            makeCalendarItem("a", start: "2024-11-03T05:30:00.000Z", end: "2024-11-03T07:30:00.000Z"),
            makeCalendarItem("b", start: "2024-11-03T06:00:00.000Z", end: "2024-11-04T02:00:00.000Z"),
            makeCalendarItem("c", start: "2024-11-03T00:00:00.000Z", end: "2024-11-04T00:00:00.000Z", allDay: true),
            makeCalendarItem(
                "d",
                start: "2024-11-03T12:00:00.000Z",
                end: "2024-11-03T13:00:00.000Z",
                type: "task"
            )
        ]
        let now = try #require(CalendarDates.date("2024-11-03T00:00:01.000Z"))
        let window = CalendarWidgetExporter.ScheduleWindow(
            today: "2024-11-03",
            marksStart: "2024-11-01",
            marksEnd: "2025-01-01",
            now: now,
            timeZone: .current
        )
        let actual = CalendarWidgetExporter.snapshotSchedule(visible: items, window: window, showContent: true)
        for day in actual.days {
            let expectedIds = JournalDayScheduleItems.on(day.date, in: items).map(\.projectionId)
            #expect(day.items == expectedIds, "day \(day.date)")
        }
        #expect(CalendarWidgetExporter.marks(from: "2024-11-01", to: "2024-11-01", in: items).isEmpty)
        #expect(CalendarWidgetExporter.marks(from: "2024-12-01", to: "2024-11-01", in: items).isEmpty)
        #expect(CalendarWidgetExporter.marks(from: "bad", to: "2024-12-01", in: items).isEmpty)
    }

    @Test("CalendarZoneOffsets matches TimeZone.secondsFromGMT across DST transitions and out-of-window dates")
    func zoneOffsetsMatchesFoundationAcrossTransitions() throws {
        let start = try #require(CalendarDates.date("2024-01-01T00:00:00.000Z"))
        let end = try #require(CalendarDates.date("2025-01-01T00:00:00.000Z"))
        let zones = ["America/New_York", "Europe/London", "Australia/Lord_Howe", "Pacific/Chatham", "UTC"]
        for zoneId in zones {
            let timeZone = try #require(TimeZone(identifier: zoneId))
            let offsets = CalendarZoneOffsets(timeZone: timeZone, from: start, to: end)
            var cursor = start.addingTimeInterval(-10 * 86_400)
            while cursor <= end.addingTimeInterval(10 * 86_400) {
                #expect(offsets.secondsFromGMT(for: cursor) == timeZone.secondsFromGMT(for: cursor))
                cursor = cursor.addingTimeInterval(12 * 3600)
            }
            var probe = start
            while let transition = timeZone.nextDaylightSavingTimeTransition(after: probe), transition <= end {
                for delta in [-1.0, -0.001, 0.0, 0.001, 1.0] {
                    let instant = transition.addingTimeInterval(delta)
                    #expect(offsets.secondsFromGMT(for: instant) == timeZone.secondsFromGMT(for: instant))
                }
                probe = transition
            }
        }
    }

    // MARK: - 2. TaskBlockRow.dueLabel

    @Test("TaskBlockRow.dueLabel matches reference DateFormatter + FormatStyle across locales and calendars")
    func taskBlockRowDueLabelLocaleParity() {
        let locales = ["en_US", "tr_TR", "de_DE", "ja_JP", "ar_SA", "fr_FR", "zh_CN", "he_IL"]
        let validDates = [
            "2026-01-01", "2024-02-29", "2000-02-29", "2026-05-09",
            "2026-10-03", "2026-12-31", "2026-01-14T15:30:00.000Z", "0001-01-01", "9999-12-31"
        ]
        let invalidDates = [
            "", "not-a-date", "2025-02-29", "1900-02-29", "2026-00-10",
            "2026-13-01", "2026-04-31", "0000-01-01", "2026-01", "2026-01-14\u{0301}"
        ]

        for localeId in locales {
            let locale = Locale(identifier: localeId)
            var gregorian = Calendar(identifier: .gregorian)
            gregorian.locale = locale
            gregorian.timeZone = .gmt
            for input in validDates {
                let actual = TaskBlockRow.dueLabel(input, locale: locale, calendar: gregorian)
                let expected = referenceDueLabel(input, locale: locale, calendar: gregorian)
                #expect(actual == expected, "locale=\(localeId) input=\(input)")
            }
            for input in invalidDates {
                #expect(TaskBlockRow.dueLabel(input, locale: locale, calendar: gregorian) == nil, "input=\(input)")
            }
        }

        let islamicLocale = Locale(identifier: "ar_SA")
        var islamic = Calendar(identifier: .islamicUmmAlQura)
        islamic.locale = islamicLocale
        islamic.timeZone = .gmt
        for input in ["2024-03-11", "2025-03-01", "2026-02-18"] {
            let actual = TaskBlockRow.dueLabel(input, locale: islamicLocale, calendar: islamic)
            let expected = referenceDueLabel(input, locale: islamicLocale, calendar: islamic)
            #expect(actual == expected, "islamic input=\(input)")
        }
        let enUS = Locale(identifier: "en_US")
        let greg = Calendar(identifier: .gregorian)
        #expect(TaskBlockRow.dueLabel("2026-10-03", locale: enUS, calendar: greg) == "Oct 3")
    }

    // MARK: - 3. QuickAddTrigger

    @Test("QuickAddTrigger.detect handles case-insensitive every, multiline, Unicode, emoji UTF-16 offsets, and RTL")
    func quickAddTriggerEdgeCases() {
        #expect(
            QuickAddTrigger.detect("plan EVERY Monday and every Friday")
                == QuickAddTrigger(kind: .repeat, query: "every Friday", start: 22)
        )
        #expect(QuickAddTrigger.detect("tell everybody about everything") == nil)
        #expect(QuickAddTrigger.detect("chevery day") == nil)
        #expect(QuickAddTrigger.detect("every day\nplain second line") == nil)
        #expect(
            QuickAddTrigger.detect("first line\nrun every morning")
                == QuickAddTrigger(kind: .repeat, query: "every morning", start: 15)
        )
        #expect(
            QuickAddTrigger.detect("🎉 every week")
                == QuickAddTrigger(kind: .repeat, query: "every week", start: 3)
        )
        let arabic = "كل every يوم"
        let arabicOffset = (arabic as NSString).range(of: "every").location
        #expect(
            QuickAddTrigger.detect(arabic)
                == QuickAddTrigger(kind: .repeat, query: "every يوم", start: arabicOffset)
        )
        let hebrew = "כל EVERY יום"
        let hebrewOffset = (hebrew as NSString).range(of: "EVERY").location
        #expect(
            QuickAddTrigger.detect(hebrew)
                == QuickAddTrigger(kind: .repeat, query: "EVERY יום", start: hebrewOffset)
        )
        #expect(
            QuickAddTrigger.detect("run every week @tomorrow")
                == QuickAddTrigger(kind: .datePhrase, query: "tomorrow", start: 15)
        )
        #expect(
            QuickAddTrigger.detect("run @tomorrow every week")
                == QuickAddTrigger(kind: .repeat, query: "every week", start: 14)
        )
        #expect(QuickAddTrigger.detect("ship !urgent") == QuickAddTrigger(kind: .priority, query: "urgent", start: 5))
        #expect(QuickAddTrigger.detect("ship +ios") == QuickAddTrigger(kind: .project, query: "ios", start: 5))
        #expect(QuickAddTrigger.detect("ship #perf") == QuickAddTrigger(kind: .tag, query: "perf", start: 5))
        let noteLink = QuickAddTrigger(kind: .noteLink, query: "Spec every", start: 5)
        #expect(QuickAddTrigger.detect("read [[Spec every") == noteLink)
    }
}
