import Foundation

// Spec 007 CL015, #4926. The `YYYY-MM-DD` day-key arithmetic and the month
// grid of `CalendarDates`, free of `MemryCore` so the widget extension
// compiles them: the app's month view and the Month widget call the same
// functions. The rest of `CalendarDates` is in the app's
// `Features/Calendar/CalendarDates.swift`.

enum CalendarDates {
    /// Days from 0000-03-01 to 2020-01-01 in Howard Hinnant's proleptic
    /// Gregorian civil calendar: 719_468 (to 1970-01-01) + 18_262.
    private static let epoch2020Offset = 737_730
    /// Days from 2001-01-01 (`Date.timeIntervalSinceReferenceDate`) to 2020-01-01.
    private static let epoch2001To2020 = 6_939

    /// The user's calendar, fixed to the Gregorian system desktop computes in.
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    @inline(__always)
    static func isLeapYear(_ year: Int) -> Bool {
        (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
    }

    @inline(__always)
    static func daysInMonth(year: Int, month: Int) -> Int {
        switch month {
        case 1, 3, 5, 7, 8, 10, 12: 31
        case 4, 6, 9, 11: 30
        case 2: isLeapYear(year) ? 29 : 28
        default: 0
        }
    }

    /// Parses a strict `YYYY-MM-DD` key into validated Gregorian components.
    @inline(__always)
    static func parseYMD(_ key: String) -> (year: Int, month: Int, day: Int)? {
        let utf8 = key.utf8
        guard utf8.count == 10 else { return nil }
        var index = utf8.startIndex
        @inline(__always) func digit() -> Int? {
            let byte = utf8[index]
            guard byte >= 48, byte <= 57 else { return nil }
            index = utf8.index(after: index)
            return Int(byte - 48)
        }
        guard let y0 = digit(), let y1 = digit(), let y2 = digit(), let y3 = digit() else { return nil }
        guard utf8[index] == 45 else { return nil }
        index = utf8.index(after: index)
        guard let m0 = digit(), let m1 = digit() else { return nil }
        guard utf8[index] == 45 else { return nil }
        index = utf8.index(after: index)
        guard let d0 = digit(), let d1 = digit() else { return nil }
        let year = y0 * 1000 + y1 * 100 + y2 * 10 + y3
        let month = m0 * 10 + m1
        let day = d0 * 10 + d1
        guard (1 ... 12).contains(month), day >= 1, day <= daysInMonth(year: year, month: month) else { return nil }
        return (year, month, day)
    }

    /// Formats a proleptic Gregorian date into `YYYY-MM-DD` without heap
    /// allocations for 4-digit years (10 ASCII bytes fit in Swift's inline string).
    @inline(__always)
    static func formatYMD(year: Int, month: Int, day: Int) -> String {
        guard (0 ... 9999).contains(year) else {
            return String(format: "%04d-%02d-%02d", year, month, day)
        }
        return String(unsafeUninitializedCapacity: 10) { buffer in
            buffer[0] = UInt8(48 + (year / 1000) % 10)
            buffer[1] = UInt8(48 + (year / 100) % 10)
            buffer[2] = UInt8(48 + (year / 10) % 10)
            buffer[3] = UInt8(48 + year % 10)
            buffer[4] = 45
            buffer[5] = UInt8(48 + month / 10)
            buffer[6] = UInt8(48 + month % 10)
            buffer[7] = 45
            buffer[8] = UInt8(48 + day / 10)
            buffer[9] = UInt8(48 + day % 10)
            return 10
        }
    }

    /// Howard Hinnant `days_from_civil`, rebased to `2020-01-01 == 0`.
    @inline(__always)
    static func dayIndex(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let mp = month > 2 ? month - 3 : month + 9
        let doy = (153 * mp + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - epoch2020Offset
    }

    /// Howard Hinnant `civil_from_days`, inverted from `dayIndex` (`2020-01-01 == 0`).
    @inline(__always)
    static func civil(dayIndex: Int) -> (year: Int, month: Int, day: Int) {
        let z = dayIndex + epoch2020Offset
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365
        let y = yoe + era * 400
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let day = doy - (153 * mp + 2) / 5 + 1
        let month = mp + (mp < 10 ? 3 : -9)
        return (y + (month <= 2 ? 1 : 0), month, day)
    }

    @inline(__always)
    static func key(dayIndex: Int) -> String {
        let (year, month, day) = civil(dayIndex: dayIndex)
        return formatYMD(year: year, month: month, day: day)
    }

    /// Day index for an instant in `timeZone`, relative to `2020-01-01`.
    /// Uses `timeIntervalSinceReferenceDate` directly (the native storage of
    /// `Date`) so sub-millisecond boundaries near midnight never lose a bit of
    /// IEEE 754 precision when adding the 1970->2001 epoch offset.
    @inline(__always)
    static func dayIndex(_ date: Date, timeZone: TimeZone) -> Int {
        let floored = Int64(date.timeIntervalSinceReferenceDate.rounded(.down))
        let local = floored + Int64(timeZone.secondsFromGMT(for: date))
        let daysSince2001 = local >= 0 ? local / 86_400 : (local - 86_399) / 86_400
        return Int(daysSince2001) - epoch2001To2020
    }

    /// UTC midnight `Date` for a `dayIndex` (for timezone-independent civil formatting).
    @inline(__always)
    static func utcMidnight(dayIndex: Int) -> Date {
        Date(timeIntervalSinceReferenceDate: TimeInterval((dayIndex + epoch2001To2020) * 86_400))
    }

    /// `toLocalDateString`.
    static func key(_ date: Date) -> String {
        key(date, timeZone: .current)
    }

    static func key(_ date: Date, timeZone: TimeZone) -> String {
        let seconds = date.timeIntervalSinceReferenceDate
        guard seconds > -63_113_800_000, seconds < 252_423_900_000 else {
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = timeZone
            let parts = cal.dateComponents([.year, .month, .day], from: date)
            return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
        }
        return key(dayIndex: dayIndex(date, timeZone: timeZone))
    }

    /// `parseLocalDate`: local midnight of a day key.
    static func start(of key: String) -> Date {
        start(of: key, timeZone: .current)
    }

    static func start(of key: String, timeZone: TimeZone) -> Date {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        if let (year, month, day) = parseYMD(key) {
            return cal.date(from: DateComponents(year: year, month: month, day: day)) ?? Date()
        }
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return Date() }
        return cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) ?? Date()
    }

    static func addDays(_ key: String, _ amount: Int) -> String {
        if let (year, month, day) = parseYMD(key) {
            return Self.key(dayIndex: dayIndex(year: year, month: month, day: day) + amount)
        }
        return Self.key(calendar.date(byAdding: .day, value: amount, to: start(of: key)) ?? start(of: key))
    }

    static func addMonths(_ key: String, _ amount: Int) -> String {
        if let (year, month, day) = parseYMD(key) {
            let totalMonths = year * 12 + (month - 1) + amount
            let newYear = totalMonths >= 0 ? totalMonths / 12 : (totalMonths - 11) / 12
            let newMonth = totalMonths - newYear * 12 + 1
            let newDay = min(day, daysInMonth(year: newYear, month: newMonth))
            return formatYMD(year: newYear, month: newMonth, day: newDay)
        }
        return Self.key(calendar.date(byAdding: .month, value: amount, to: start(of: key)) ?? start(of: key))
    }

    static func addYears(_ key: String, _ amount: Int) -> String {
        if let (year, month, day) = parseYMD(key) {
            let newYear = year + amount
            let newDay = min(day, daysInMonth(year: newYear, month: month))
            return formatYMD(year: newYear, month: month, day: newDay)
        }
        return Self.key(calendar.date(byAdding: .year, value: amount, to: start(of: key)) ?? start(of: key))
    }

    /// `getDay()`: 0 = Sunday.
    @inline(__always)
    static func weekday(dayIndex: Int) -> Int {
        let remainder = (dayIndex + 3) % 7
        return remainder < 0 ? remainder + 7 : remainder
    }

    static func weekday(_ key: String) -> Int {
        if let (year, month, day) = parseYMD(key) {
            return weekday(dayIndex: dayIndex(year: year, month: month, day: day))
        }
        return calendar.component(.weekday, from: start(of: key)) - 1
    }

    /// `getStartOfWeek`.
    static func startOfWeek(_ key: String, weekStartsOn: Int) -> String {
        if let (year, month, day) = parseYMD(key) {
            let idx = dayIndex(year: year, month: month, day: day)
            let delta = (weekday(dayIndex: idx) - weekStartsOn + 7) % 7
            return Self.key(dayIndex: idx - delta)
        }
        return addDays(key, -((weekday(key) - weekStartsOn + 7) % 7))
    }

    /// `getMonthGridDays`: whole weeks covering the anchor's month.
    static func monthGrid(_ key: String, weekStartsOn: Int) -> [String] {
        if let (year, month, _) = parseYMD(key) {
            let firstIndex = dayIndex(year: year, month: month, day: 1)
            let leading = (weekday(dayIndex: firstIndex) - weekStartsOn + 7) % 7
            let days = daysInMonth(year: year, month: month)
            let cells = ((leading + days + 6) / 7) * 7
            var result: [String] = []
            result.reserveCapacity(cells)
            let startIndex = firstIndex - leading
            for offset in 0 ..< cells {
                result.append(Self.key(dayIndex: startIndex + offset))
            }
            return result
        }
        let first = String(key.prefix(7)) + "-01"
        let leading = (weekday(first) - weekStartsOn + 7) % 7
        let days = calendar.range(of: .day, in: .month, for: start(of: first))?.count ?? 30
        let cells = Int((Double(leading + days) / 7).rounded(.up)) * 7
        return (0 ..< cells).map { addDays(first, $0 - leading) }
    }

    /// The weeks of a `monthGrid`, seven days each.
    static func weeks(_ grid: [String]) -> [[String]] {
        stride(from: 0, to: grid.count, by: 7).map { Array(grid[$0 ..< min($0 + 7, grid.count)]) }
    }

    /// `dayIndexFromDate` relative to 2020-01-01, zone-free.
    static func dayIndex(_ key: String) -> Int {
        if let (year, month, day) = parseYMD(key) {
            return dayIndex(year: year, month: month, day: day)
        }
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return 0 }
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC") ?? .current
        let date = utc.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) ?? Date()
        let epoch = utc.date(from: DateComponents(year: 2020, month: 1, day: 1)) ?? Date()
        return Int((date.timeIntervalSince(epoch) / 86_400).rounded())
    }

    @inline(__always)
    static func isWeekend(dayIndex: Int) -> Bool {
        let day = weekday(dayIndex: dayIndex)
        return day == 0 || day == 6
    }

    static func isWeekend(_ key: String) -> Bool {
        let day = weekday(key)
        return day == 0 || day == 6
    }
}
