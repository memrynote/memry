import Foundation

// Spec 007 CL015, #4926. The `YYYY-MM-DD` day-key arithmetic and the month
// grid of `CalendarDates`, free of `MemryCore` so the widget extension
// compiles them: the app's month view and the Month widget call the same
// functions. The rest of `CalendarDates` is in the app's
// `Features/Calendar/CalendarDates.swift`.

enum CalendarDates {
    /// The user's calendar, fixed to the Gregorian system desktop computes in.
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    /// `toLocalDateString`.
    static func key(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
    }

    /// `parseLocalDate`: local midnight of a day key.
    static func start(of key: String) -> Date {
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return Date() }
        let components = DateComponents(year: parts[0], month: parts[1], day: parts[2])
        return calendar.date(from: components) ?? Date()
    }

    static func addDays(_ key: String, _ amount: Int) -> String {
        Self.key(calendar.date(byAdding: .day, value: amount, to: start(of: key)) ?? start(of: key))
    }

    static func addMonths(_ key: String, _ amount: Int) -> String {
        Self.key(calendar.date(byAdding: .month, value: amount, to: start(of: key)) ?? start(of: key))
    }

    static func addYears(_ key: String, _ amount: Int) -> String {
        Self.key(calendar.date(byAdding: .year, value: amount, to: start(of: key)) ?? start(of: key))
    }

    /// `getDay()`: 0 = Sunday.
    static func weekday(_ key: String) -> Int {
        calendar.component(.weekday, from: start(of: key)) - 1
    }

    /// `getStartOfWeek`.
    static func startOfWeek(_ key: String, weekStartsOn: Int) -> String {
        addDays(key, -((weekday(key) - weekStartsOn + 7) % 7))
    }

    /// `getMonthGridDays`: whole weeks covering the anchor's month.
    static func monthGrid(_ key: String, weekStartsOn: Int) -> [String] {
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
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return 0 }
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC") ?? .current
        let date = utc.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) ?? Date()
        let epoch = utc.date(from: DateComponents(year: 2020, month: 1, day: 1)) ?? Date()
        return Int((date.timeIntervalSince(epoch) / 86_400).rounded())
    }

    static func isWeekend(_ key: String) -> Bool {
        let day = weekday(key)
        return day == 0 || day == 6
    }
}
