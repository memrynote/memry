import Foundation
import os
import MemryCore

// Spec 007 CL015. The local-calendar arithmetic the views share, in the
// shapes desktop's `date-utils.ts` uses: a day is a `YYYY-MM-DD` key in the
// user's zone, an instant is an ISO string in UTC with milliseconds
// (`toISOString()`), which is what the core compares and sorts. The day-key
// arithmetic and the month grid are in `MemryWidgetsShared/CalendarDayKeys.swift`,
// which the widget extension compiles too.

struct CalendarDaySpan: Equatable, Sendable {
    let start: String
    let end: String
    let startIndex: Int
    let endIndex: Int

    var days: Int { min(max(endIndex - startIndex + 1, 1), 400) }
    var isMultiDay: Bool { days > 1 }
}

extension CalendarDates {
    // ISO8601DateFormatter is documented thread-safe once configured.
    nonisolated(unsafe) private static let isoFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter
    }()

    nonisolated(unsafe) private static let isoPlain: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    /// `Date.toISOString()`.
    static func iso(_ date: Date) -> String { isoFormatter.string(from: date) }

    /// An ISO instant (with or without fractions or an offset).
    static func date(_ iso: String) -> Date? {
        utcInstant(iso) ?? isoFormatter.date(from: iso) ?? isoPlain.date(from: iso)
    }

    /// The core's own shape, `YYYY-MM-DDTHH:MM:SS[.sss]Z`, by arithmetic.
    /// The grid reads every item's days on each pass; a formatter parse per
    /// call cost ~200 ms for a week of 200 items (CL092), this costs none.
    private static func utcInstant(_ iso: String) -> Date? {
        let utf8 = iso.utf8
        let count = utf8.count
        guard count == 20 || count == 24 else { return nil }
        var index = utf8.startIndex
        @inline(__always) func byte() -> UInt8 {
            let value = utf8[index]
            index = utf8.index(after: index)
            return value
        }
        @inline(__always) func number(_ digits: Int) -> Int? {
            var value = 0
            for _ in 0 ..< digits {
                let ascii = byte()
                guard ascii >= 48, ascii <= 57 else { return nil }
                value = value * 10 + Int(ascii - 48)
            }
            return value
        }
        guard let year = number(4), byte() == 45,
              let month = number(2), byte() == 45,
              let day = number(2), byte() == 84,
              let hour = number(2), byte() == 58,
              let minute = number(2), byte() == 58,
              let second = number(2),
              (1 ... 12).contains(month), (1 ... 31).contains(day),
              hour < 24, minute < 60, second < 61
        else { return nil }
        var millis = 0
        if count == 24 {
            guard byte() == 46, let fraction = number(3) else { return nil }
            millis = fraction
        }
        guard byte() == 90 else { return nil }
        let days = dayIndex(year: year, month: month, day: day) + 18_262
        let seconds = days * 86_400 + hour * 3600 + minute * 60 + second
        return Date(timeIntervalSince1970: TimeInterval(seconds) + TimeInterval(millis) / 1000)
    }

    // MARK: Spans (`date-utils.ts`)

    private struct SpanKey: Hashable {
        let start: String
        let end: String?
        let allDay: Bool
        let zone: String
    }

    /// Each item's first and last day, remembered: the grid, strips, month and
    /// year ask for them per day per item on every pass (CL092).
    private static let spanCache = OSAllocatedUnfairLock(initialState: [SpanKey: CalendarDaySpan]())

    static func daySpan(_ item: CalendarItem) -> CalendarDaySpan {
        let timeZone = TimeZone.current
        let key = SpanKey(start: item.startAt, end: item.endAt, allDay: item.isAllDay, zone: timeZone.identifier)
        if let hit = spanCache.withLock({ $0[key] }) { return hit }
        let value = daySpan(startAt: item.startAt, endAt: item.endAt, isAllDay: item.isAllDay, timeZone: timeZone)
        spanCache.withLock { cache in
            if cache.count > 4096 { cache.removeAll(keepingCapacity: true) }
            cache[key] = value
        }
        return value
    }

    /// Lock-free single-pass span computation for batch bucketing with a
    /// caller-resolved `TimeZone`.
    static func daySpan(_ item: CalendarItem, timeZone: TimeZone) -> CalendarDaySpan {
        daySpan(startAt: item.startAt, endAt: item.endAt, isAllDay: item.isAllDay, timeZone: timeZone)
    }

    /// Lock-free, string-free span computation for single-pass window bucketing
    /// with precomputed `CalendarZoneOffsets`.
    static func daySpanSlice(_ item: CalendarItem, offsets: CalendarZoneOffsets) -> CalendarSpanSlice? {
        let startDate = date(item.startAt)
        let endDate = item.endAt.flatMap(date)
        let utcAllDay = isUtcAllDay(
            isAllDay: item.isAllDay,
            startDate: startDate,
            endDate: endDate,
            secondsFromGMT: offsets.secondsFromGMT(for:)
        )
        let startIndex: Int
        if utcAllDay || startDate == nil {
            guard let parts = parseYMD(String(item.startAt.prefix(10))) else { return nil }
            startIndex = dayIndex(year: parts.year, month: parts.month, day: parts.day)
        } else if let startDate {
            startIndex = dayIndex(startDate, offsetSeconds: offsets.secondsFromGMT(for: startDate))
        } else {
            return nil
        }
        guard let endDate else {
            return CalendarSpanSlice(startIndex: startIndex, endIndex: startIndex, startDate: startDate, endDate: nil)
        }
        let endIndex = resolveEndIndex(
            endDate: endDate,
            isAllDay: item.isAllDay,
            utcAllDay: utcAllDay,
            startIndex: startIndex,
            secondsFromGMT: offsets.secondsFromGMT(for:)
        )
        return CalendarSpanSlice(startIndex: startIndex, endIndex: endIndex, startDate: startDate, endDate: endDate)
    }

    @inline(__always)
    private static func dayIndex(_ date: Date, offsetSeconds: Int) -> Int {
        let floored = Int64(date.timeIntervalSinceReferenceDate.rounded(.down))
        let local = floored + Int64(offsetSeconds)
        let daysSince2001 = local >= 0 ? local / 86_400 : (local - 86_399) / 86_400
        return Int(daysSince2001) - 6_939
    }

    static func daySpan(startAt: String, endAt: String?, isAllDay: Bool, timeZone: TimeZone) -> CalendarDaySpan {
        let startDate = date(startAt)
        let endDate = endAt.flatMap(date)
        let utcAllDay = isUtcAllDay(
            isAllDay: isAllDay,
            startDate: startDate,
            endDate: endDate,
            secondsFromGMT: timeZone.secondsFromGMT(for:)
        )

        let startKey: String
        let startIndex: Int
        if utcAllDay {
            startKey = String(startAt.prefix(10))
            startIndex = dayIndex(startKey)
        } else if let startDate {
            startIndex = dayIndex(startDate, timeZone: timeZone)
            startKey = key(dayIndex: startIndex)
        } else {
            startKey = String(startAt.prefix(10))
            startIndex = dayIndex(startKey)
        }

        guard let endDate else {
            return CalendarDaySpan(start: startKey, end: startKey, startIndex: startIndex, endIndex: startIndex)
        }
        let endIndex = resolveEndIndex(
            endDate: endDate,
            isAllDay: isAllDay,
            utcAllDay: utcAllDay,
            startIndex: startIndex,
            secondsFromGMT: timeZone.secondsFromGMT(for:)
        )
        if endIndex <= startIndex {
            return CalendarDaySpan(start: startKey, end: startKey, startIndex: startIndex, endIndex: startIndex)
        }
        return CalendarDaySpan(
            start: startKey,
            end: key(dayIndex: endIndex),
            startIndex: startIndex,
            endIndex: endIndex
        )
    }

    private static func resolveEndIndex(
        endDate: Date,
        isAllDay: Bool,
        utcAllDay: Bool,
        startIndex: Int,
        secondsFromGMT: (Date) -> Int
    ) -> Int {
        if utcAllDay {
            return max(startIndex, dayIndex(endDate.addingTimeInterval(-1), offsetSeconds: 0))
        }
        let seconds = endDate.timeIntervalSinceReferenceDate
        let floored = Int64(seconds.rounded(.down))
        let fraction = seconds - Double(floored)
        let endOffset = secondsFromGMT(endDate)
        let local = floored + Int64(endOffset)
        let secOfDay = ((local % 86_400) + 86_400) % 86_400
        let midnight = secOfDay == 0 && fraction < 0.001
        let inclusive = isAllDay || midnight ? endDate.addingTimeInterval(-0.001) : endDate
        let inclusiveOffset = isAllDay || midnight ? secondsFromGMT(inclusive) : endOffset
        return max(startIndex, dayIndex(inclusive, offsetSeconds: inclusiveOffset))
    }

    static func spanStart(_ item: CalendarItem) -> String { daySpan(item).start }

    /// `spanEndDateKey`: an all-day or midnight end is exclusive.
    static func spanEnd(_ item: CalendarItem) -> String { daySpan(item).end }

    /// An imported all-day event is stored at UTC midnights (Google's and
    /// iCalendar's DATE, desktop `toInstant`), so its days are the UTC ones.
    /// Read as local days it would spill into a second day east of UTC and
    /// start a day early west of it (§6 CL051). Memry's own all-day items
    /// carry local midnights and keep the local reading.
    static func isUtcAllDay(_ item: CalendarItem, timeZone: TimeZone = .current) -> Bool {
        isUtcAllDay(
            isAllDay: item.isAllDay,
            startDate: date(item.startAt),
            endDate: item.endAt.flatMap(date),
            secondsFromGMT: timeZone.secondsFromGMT(for:)
        )
    }

    private static func isUtcAllDay(
        isAllDay: Bool,
        startDate: Date?,
        endDate: Date?,
        secondsFromGMT: (Date) -> Int
    ) -> Bool {
        guard isAllDay, let startDate else { return false }
        let startsAtUtcMidnight = Int64(startDate.timeIntervalSince1970).isMultiple(of: 86_400)
        let endsAtUtcMidnight = endDate.map { Int64($0.timeIntervalSince1970).isMultiple(of: 86_400) } ?? true
        return startsAtUtcMidnight && endsAtUtcMidnight && secondsFromGMT(startDate) != 0
    }

    static func spanDays(_ item: CalendarItem) -> Int { daySpan(item).days }

    static func isMultiDay(_ item: CalendarItem) -> Bool { daySpan(item).isMultiDay }

    static func covers(_ item: CalendarItem, _ day: String) -> Bool {
        let span = daySpan(item)
        return day >= span.start && day <= span.end
    }

    /// Minutes since local midnight.
    static func minutes(_ date: Date) -> Int {
        minutes(date, timeZone: .current)
    }

    static func minutes(_ date: Date, timeZone: TimeZone) -> Int {
        let floored = Int64(date.timeIntervalSinceReferenceDate.rounded(.down))
        let local = floored + Int64(timeZone.secondsFromGMT(for: date))
        let secOfDay = ((local % 86_400) + 86_400) % 86_400
        return Int(secOfDay / 60)
    }

    // MARK: Locale-aware cached civil labels

    private struct DayFormatCache: @unchecked Sendable {
        var localeIdentifier = ""
        var dayNumbers: [String] = []
        var accessibleFormatter: DateFormatter?
        var accessibleDays: [Int: String] = [:]

        mutating func ensureLocale(_ locale: Locale) {
            let identifier = locale.identifier
            guard localeIdentifier != identifier else { return }
            localeIdentifier = identifier
            accessibleDays.removeAll(keepingCapacity: true)

            var utc = Calendar(identifier: .gregorian)
            utc.timeZone = .gmt
            utc.locale = locale

            var dayStyle = Date.FormatStyle.dateTime.day()
            dayStyle.locale = locale
            dayStyle.calendar = utc
            dayStyle.timeZone = .gmt
            dayNumbers = (0 ..< 31).map { dayStyle.format(CalendarDates.utcMidnight(dayIndex: $0)) }

            let formatter = DateFormatter()
            formatter.calendar = utc
            formatter.timeZone = .gmt
            formatter.locale = locale
            formatter.setLocalizedDateFormatFromTemplate("EEEEMMMMd")
            accessibleFormatter = formatter
        }
    }

    private static let formatCache = OSAllocatedUnfairLock(initialState: DayFormatCache())

    /// Locale-exact day number (`1`..`31`), cached per `Locale.identifier`.
    static func dayNumber(_ key: String) -> String {
        dayNumber(key, locale: .current)
    }

    static func dayNumber(_ key: String, locale: Locale) -> String {
        guard let (_, _, day) = parseYMD(key) else {
            var style = Date.FormatStyle.dateTime.day()
            style.locale = locale
            return start(of: key).formatted(style)
        }
        return formatCache.withLock { cache in
            cache.ensureLocale(locale)
            return cache.dayNumbers[day - 1]
        }
    }

    /// Locale-exact VoiceOver day label (wide weekday, wide month, day),
    /// formatted via UTC civil midnight and cached per `(locale, dayIndex)`.
    static func accessibleDay(_ key: String) -> String {
        accessibleDay(key, locale: .current)
    }

    static func accessibleDay(_ key: String, locale: Locale) -> String {
        guard let (year, month, day) = parseYMD(key) else {
            var style = Date.FormatStyle.dateTime.weekday(.wide).month(.wide).day()
            style.locale = locale
            return start(of: key).formatted(style)
        }
        let idx = dayIndex(year: year, month: month, day: day)
        return formatCache.withLock { cache in
            cache.ensureLocale(locale)
            if let hit = cache.accessibleDays[idx] { return hit }
            let formatted = cache.accessibleFormatter?.string(from: utcMidnight(dayIndex: idx)) ?? key
            if cache.accessibleDays.count > 1024 { cache.accessibleDays.removeAll(keepingCapacity: true) }
            cache.accessibleDays[idx] = formatted
            return formatted
        }
    }

    // MARK: Zone for the core

    /// The zone over `[from, to]` as the core takes it (spec 007 §6 CL002):
    /// the offset before the window, then each DST transition inside it.
    static func zone(from: Date, to: Date, timeZone: TimeZone = .current) -> CalendarZone {
        let start = from.addingTimeInterval(-3 * 86_400)
        let end = to.addingTimeInterval(3 * 86_400)
        var transitions: [CalendarZoneTransition] = []
        var cursor = start
        while let next = timeZone.nextDaylightSavingTimeTransition(after: cursor), next <= end {
            transitions.append(CalendarZoneTransition(
                atMs: Int64(next.timeIntervalSince1970 * 1000),
                offsetMs: Int64(timeZone.secondsFromGMT(for: next)) * 1000
            ))
            cursor = next.addingTimeInterval(1)
        }
        return CalendarZone(
            identifier: timeZone.identifier,
            baseOffsetMs: Int64(timeZone.secondsFromGMT(for: start)) * 1000,
            transitions: transitions
        )
    }
}
